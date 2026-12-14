import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db, hashSessionToken } from '../db.ts';
import { getEcosystemSsoMode, verifyEcoSessionToken } from '../services/ecosystemSso.ts';

export interface AuthedRequest extends Request {
  user?: { id: number; username: string; role: string };
}

export function isLocalNoAuthEnabled(): boolean {
  if (process.env.LOCAL_NO_AUTH === 'false' || process.env.LOCAL_LOGIN === 'true') {
    return false;
  }
  return process.env.LOCAL_NO_AUTH === 'true' || process.env.LOCAL_LOGIN === 'false';
}

export function assertLocalNoAuthSafe(): void {
  if (isLocalNoAuthEnabled() && process.env.NODE_ENV === 'production') {
    console.error(
      'FATAL: LOCAL_NO_AUTH=true / LOCAL_LOGIN=false is strictly refused when NODE_ENV=production. Enable authentication to run in production.'
    );
    process.exit(1);
  }
}

export function isLoopbackAddress(hostOrAddr: string | undefined): boolean {
  if (!hostOrAddr) return true;
  const cleaned = hostOrAddr.trim().toLowerCase();
  if (cleaned === '127.0.0.1' || cleaned === 'localhost' || cleaned === '::1' || cleaned === '::ffff:127.0.0.1') {
    return true;
  }
  const hostname = cleaned.startsWith('[')
    ? cleaned.slice(1, cleaned.indexOf(']'))
    : cleaned.split(':')[0];
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

export function isLoopbackOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return isLoopbackAddress(u.hostname);
  } catch {
    return false;
  }
}

function getConfiguredAppHost(): string | null {
  const raw = process.env.APP_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).host.toLowerCase();
  } catch {
    return null;
  }
}

export function isAllowedLocalNoAuthRequest(req: Request): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  if (req.socket?.remoteAddress && !isLoopbackAddress(req.socket.remoteAddress)) {
    return false;
  }
  const appHost = getConfiguredAppHost();
  const hostHeader = (req.headers.host || '').trim().toLowerCase();
  const hostOk = !hostHeader || isLoopbackAddress(hostHeader) || (Boolean(appHost) && hostHeader === appHost);
  const originHeader = req.headers.origin as string | undefined;
  let originOk = isLoopbackOrigin(originHeader);
  if (!originOk && originHeader && appHost) {
    try {
      originOk = new URL(originHeader).host.toLowerCase() === appHost;
    } catch {
      originOk = false;
    }
  }
  return hostOk && originOk;
}

export function isAdminUser(user?: { id: number; username?: string; role: string }): boolean {
  return user?.role === 'admin';
}

export function canReadOwned(
  user: { id: number; username?: string; role: string } | undefined,
  ownerUserId: number | null | undefined
): boolean {
  if (!user) return false;
  if (isAdminUser(user)) return true;
  return ownerUserId === null || ownerUserId === undefined || Number(ownerUserId) === Number(user.id);
}

export function canWriteOwned(
  user: { id: number; username?: string; role: string } | undefined,
  ownerUserId: number | null | undefined
): boolean {
  if (!user) return false;
  if (isAdminUser(user)) return true;
  if (ownerUserId === null || ownerUserId === undefined) return false;
  return Number(ownerUserId) === Number(user.id);
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!isAdminUser(req.user)) {
    res.status(403).json({ error: 'Admin role is required for this operation.' });
    return;
  }
  next();
}

export function resolveUser(req: Request): { id: number; username: string; role: string } | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const rawToken = header.slice('Bearer '.length).trim();
    if (rawToken) {
      const row = db
        .prepare(
          `SELECT s.expires_at, u.id as user_id, u.username, u.role
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND u.is_active = 1`
        )
        .get(hashSessionToken(rawToken)) as
        | { expires_at: string; user_id: number; username: string; role: string }
        | undefined;
      if (row && new Date(row.expires_at).getTime() >= Date.now()) {
        return { id: row.user_id, username: row.username, role: row.role };
      }
    }
  }

  if (getEcosystemSsoMode() !== 'off') {
    const cookieHeader = String(req.headers.cookie || '');
    const match = cookieHeader.match(/(?:^|;\s*)eco_session=([^;]+)/);
    if (match) {
      const verified = verifyEcoSessionToken(decodeURIComponent(match[1]));
      if (verified.ok) {
        const sub = verified.claims.sub;
        const existing = db
          .prepare(`SELECT id, username, role, is_active FROM users WHERE external_subject = ?`)
          .get(sub) as { id: number; username: string; role: string; is_active: number } | undefined;
        if (existing && existing.is_active === 1) {
          return { id: existing.id, username: existing.username, role: existing.role };
        }
        if (verified.claims.roles?.includes('owner')) {
          const unboundAdmin = db
            .prepare(`SELECT id, username, role FROM users WHERE role = 'admin' AND is_active = 1 AND external_subject IS NULL ORDER BY id ASC LIMIT 1`)
            .get() as { id: number; username: string; role: string } | undefined;
          if (unboundAdmin) {
            db.prepare(`UPDATE users SET external_subject = ? WHERE id = ?`).run(sub, unboundAdmin.id);
            return unboundAdmin;
          }
        }
        const role = verified.claims.roles?.includes('owner') ? 'admin' : 'researcher';
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = crypto.scryptSync(crypto.randomBytes(32).toString('hex'), salt, 64).toString('hex');
        const baseUsername = sub.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 32) || 'owner';
        const conflict = db.prepare(`SELECT id FROM users WHERE username = ?`).get(baseUsername);
        const finalUsername = conflict ? `${baseUsername}_${crypto.randomBytes(3).toString('hex')}` : baseUsername;
        const inserted = db
          .prepare(`INSERT INTO users (username, password_hash, password_salt, role, external_subject) VALUES (?, ?, ?, ?, ?)`)
          .run(finalUsername, hash, salt, role, sub);
        return { id: Number(inserted.lastInsertRowid), username: finalUsername, role };
      }
    }
  }

  return null;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const resolved = resolveUser(req);
  if (resolved) {
    req.user = resolved;
    next();
    return;
  }

  if (isLocalNoAuthEnabled()) {
    if (process.env.NODE_ENV === 'production') {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!isAllowedLocalNoAuthRequest(req)) {
      res.status(403).json({ error: 'LOCAL_NO_AUTH is restricted to loopback requests only.' });
      return;
    }
    req.user = { id: 1, username: 'local', role: 'admin' };
    next();
    return;
  }

  res.status(401).json({ error: 'Authentication required.' });
}

export function issueSession(userId: number): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const sessionId = crypto.randomBytes(12).toString('hex');
  const expiresAt = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
  db.prepare(`INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`).run(
    sessionId,
    userId,
    tokenHash,
    expiresAt
  );
  return { token, expiresAt };
}

// Simple sliding-window rate limiter per IP + bucket (with automatic stale-entry pruning)
const rateBuckets = new Map<string, number[]>();
const MAX_RATE_BUCKET_KEYS = 500;

export function rateLimit(bucket: string, maxReq: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${bucket}:${req.ip || 'local'}`;
    const now = Date.now();
    if (rateBuckets.size > MAX_RATE_BUCKET_KEYS) {
      for (const [k, timestamps] of rateBuckets.entries()) {
        if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] > windowMs) {
          rateBuckets.delete(k);
        }
      }
    }
    const hits = (rateBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
    if (hits.length >= maxReq) {
      res.status(429).json({ error: 'Rate limit exceeded. Please wait briefly and try again.' });
      return;
    }
    hits.push(now);
    rateBuckets.set(key, hits);
    next();
  };
}
