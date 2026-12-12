import crypto from 'node:crypto';
import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import { db, hashPassword, hashSessionToken, verifyPassword, writeAuditLog } from '../db.ts';
import { isLocalNoAuthEnabled } from '../middleware/auth.ts';

export interface SessionUser {
  id: number;
  username: string;
  role: string;
}

export interface AuthedRequest extends Request {
  user?: SessionUser;
}

export interface AuthRouterDeps {
  rateLimit: (bucket: string, maxReq: number, windowMs: number) => RequestHandler;
  requireAuth: (req: AuthedRequest, res: Response, next: NextFunction) => void;
  resolveUser: (req: Request) => SessionUser | null;
  issueSession: (userId: number) => { token: string; expiresAt: string };
}

const AuthCredsSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, dots, underscores, or hyphens'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const { rateLimit, requireAuth, resolveUser, issueSession } = deps;
  const router = Router();

  router.get('/status', (_req, res) => {
    const count = (db.prepare(`SELECT COUNT(*) as c FROM users`).get() as { c: number }).c;
    const settings = db.prepare(`SELECT single_user_mode FROM settings WHERE id = 1`).get() as {
      single_user_mode: number;
    };
    const singleUserMode = Boolean(settings?.single_user_mode ?? 1);
    const registrationPolicy =
      count === 0 ? 'bootstrap_open' : singleUserMode ? 'disabled_single_user' : 'admin_only';

    const noAuth = process.env.NODE_ENV !== 'production' && isLocalNoAuthEnabled();
    res.json({
      hasUsers: count > 0,
      singleUserMode,
      registrationPolicy,
      localLogin: !noAuth,
      localNoAuth: noAuth,
      envPasscodeConfigured: Boolean(process.env.LOCAL_ADMIN_PASSCODE?.trim()),
    });
  });

  router.post('/register', rateLimit('auth', 20, 60_000), (req, res) => {
    const parsed = AuthCredsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credentials' });
      return;
    }

    const caller = resolveUser(req);
    const { hash, salt } = hashPassword(parsed.data.password);

    type RegOutcome =
      | { ok: true; userId: number; role: string }
      | { ok: false; status: number; error: string };

    const registerTx = db.transaction((): RegOutcome => {
      const count = (db.prepare(`SELECT COUNT(*) as c FROM users`).get() as { c: number }).c;
      const settings = db.prepare(`SELECT single_user_mode FROM settings WHERE id = 1`).get() as {
        single_user_mode: number;
      };
      const singleUserMode = Boolean(settings?.single_user_mode ?? 1);

      if (count > 0 && singleUserMode) {
        return {
          ok: false,
          status: 403,
          error:
            'Single-user mode is enabled and the initial admin account already exists. Registration is disabled.',
        };
      }

      if (count > 0) {
        if (!caller) {
          return { ok: false, status: 403, error: 'Only an authenticated admin can create additional accounts.' };
        }
        if (caller.role !== 'admin') {
          return { ok: false, status: 403, error: 'Admin role is required to create additional accounts.' };
        }
      }

      const existing = db.prepare(`SELECT id FROM users WHERE username = ?`).get(parsed.data.username);
      if (existing) {
        return { ok: false, status: 409, error: 'Username already exists.' };
      }

      const role = count === 0 ? 'admin' : 'researcher';
      const result = db
        .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, ?)`)
        .run(parsed.data.username, hash, salt, role);

      return { ok: true, userId: Number(result.lastInsertRowid), role };
    });

    const outcome = registerTx.immediate();
    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }

    const session = issueSession(outcome.userId);
    writeAuditLog(caller?.username || parsed.data.username, 'auth.register', 'users', {
      username: parsed.data.username,
      role: outcome.role,
    });

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: { id: outcome.userId, username: parsed.data.username, role: outcome.role },
    });
  });

  router.post('/login', rateLimit('auth', 30, 60_000), (req, res) => {
    const parsed = AuthCredsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid username and password (min 8 chars).' });
      return;
    }

    const user = db
      .prepare(`SELECT id, username, password_hash, password_salt, role, is_active FROM users WHERE username = ?`)
      .get(parsed.data.username) as
      | { id: number; username: string; password_hash: string; password_salt: string; role: string; is_active: number }
      | undefined;

    const envPasscode = process.env.LOCAL_ADMIN_PASSCODE?.trim();
    const envOverrideOk =
      Boolean(envPasscode) &&
      user?.role === 'admin' &&
      envPasscode!.length === parsed.data.password.length &&
      crypto.timingSafeEqual(Buffer.from(envPasscode!), Buffer.from(parsed.data.password));

    if (
      !user ||
      !user.is_active ||
      (!envOverrideOk && !verifyPassword(parsed.data.password, user.password_hash, user.password_salt))
    ) {
      writeAuditLog(parsed.data.username, 'auth.login_failed', 'sessions', {});
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const session = issueSession(user.id);
    writeAuditLog(user.username, 'auth.login', 'sessions', {});

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: { id: user.id, username: user.username, role: user.role },
    });
  });

  router.post('/logout', requireAuth, (req: AuthedRequest, res) => {
    const token = (req.headers.authorization || '').slice('Bearer '.length).trim();
    if (token) {
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashSessionToken(token));
    }
    writeAuditLog(req.user!.username, 'auth.logout', 'sessions', {});
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  return router;
}
