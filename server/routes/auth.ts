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
    res.json({
      hasUsers: count > 0,
      singleUserMode: Boolean(settings?.single_user_mode ?? 1),
      envPasscodeConfigured: Boolean(process.env.LOCAL_ADMIN_PASSCODE?.trim()),
    });
  });

  router.post('/register', rateLimit('auth', 20, 60_000), (req, res) => {
    const parsed = AuthCredsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credentials' });
      return;
    }

    const count = (db.prepare(`SELECT COUNT(*) as c FROM users`).get() as { c: number }).c;
    const settings = db.prepare(`SELECT single_user_mode FROM settings WHERE id = 1`).get() as {
      single_user_mode: number;
    };

    if (count > 0) {
      const caller = resolveUser(req);
      if (!caller || caller.role !== 'admin') {
        res.status(403).json({ error: 'Only an admin can create additional accounts.' });
        return;
      }
    }

    if (count > 0 && Boolean(settings?.single_user_mode)) {
      res.status(403).json({
        error: 'Single-user local mode is enabled and an account already exists. Please sign in.',
      });
      return;
    }

    const existing = db.prepare(`SELECT id FROM users WHERE username = ?`).get(parsed.data.username);
    if (existing) {
      res.status(409).json({ error: 'Username already exists.' });
      return;
    }

    const { hash, salt } = hashPassword(parsed.data.password);
    const role = count === 0 ? 'admin' : 'researcher';
    const result = db
      .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, ?)`)
      .run(parsed.data.username, hash, salt, role);

    const userId = Number(result.lastInsertRowid);
    const session = issueSession(userId);
    writeAuditLog(parsed.data.username, 'auth.register', 'users', { role });

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: { id: userId, username: parsed.data.username, role },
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
