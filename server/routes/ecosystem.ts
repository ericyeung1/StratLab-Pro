import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { db } from '../db.ts';
import { verifyEcoSessionToken } from '../services/ecosystemSso.ts';

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getRequestId(req: express.Request): string {
  const inbound = String(req.headers['x-request-id'] || '').trim();
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return uuidRe.test(inbound) ? inbound : crypto.randomUUID();
}

function sendEcoError(res: express.Response, status: number, code: string, message: string, requestId: string) {
  res.status(status).json({ error: { code, message, request_id: requestId } });
}

function requireServiceScope(req: express.Request, res: express.Response, requiredScope: string): { ok: true; requestId: string; appUserId: string } | { ok: false } {
  const requestId = getRequestId(req);
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const expected = process.env.STRATLAB_SERVICE_KEY?.trim() || '';
  if (!expected || !token || !timingSafeEqualStr(token, expected)) {
    sendEcoError(res, 401, 'unauthorized', 'Invalid or missing service bearer token.', requestId);
    return { ok: false };
  }
  const scopes = String(process.env.STRATLAB_SERVICE_SCOPES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!scopes.includes(requiredScope)) {
    sendEcoError(res, 403, 'forbidden_scope', `Missing required scope ${requiredScope}`, requestId);
    return { ok: false };
  }
  const appUserId = String(req.headers['x-app-user-id'] || '').trim() || (process.env.ECOSYSTEM_OWNER_SUB?.trim() || 'owner');
  return { ok: true, requestId, appUserId };
}

export function createEcosystemRouter(): express.Router {
  const router = express.Router();

  db.exec(`
    CREATE TABLE IF NOT EXISTS ecosystem_fills (
      fill_id TEXT PRIMARY KEY,
      owner_sub TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // E3 — GET /api/signals/overlay
  router.get('/signals/overlay', (req, res) => {
    const requestId = getRequestId(req);
    if (process.env.ECO_SIGNALS_OVERLAY !== '1') {
      sendEcoError(res, 404, 'not_found', 'ECO_SIGNALS_OVERLAY is disabled.', requestId);
      return;
    }
    const auth = requireServiceScope(req, res, 'signals.overlay.read');
    if (!auth.ok) return;

    const instrumentId = String(req.query.instrumentId || '').trim();
    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();
    if (!instrumentId || !from || !to) {
      sendEcoError(res, 422, 'validation_failed', 'instrumentId, from, and to are required.', requestId);
      return;
    }

    res.json({ schemaVersion: 1, signals: [] });
  });

  // E4 — POST /api/journal/fills
  const fillSchema = z.object({
    schemaVersion: z.literal(1),
    fillId: z.string().uuid(),
    orderId: z.string().max(64),
    ownerSub: z.string().regex(/^[a-zA-Z0-9._@-]{1,128}$/),
    instrumentId: z.string().min(3),
    side: z.enum(['long', 'short']),
    qty: z.number().positive(),
    entryPrice: z.number().positive(),
    exitPrice: z.number().positive(),
    entryTime: z.string(),
    exitTime: z.string(),
    fees: z.number().min(0),
    currency: z.string().min(1),
    slippageBps: z.number(),
    source: z.enum(['paper', 'live']),
    venue: z.string().min(1),
    strategyId: z.string().max(64).optional(),
    signalSourceEventId: z.string().max(128).optional(),
    notes: z.string().max(500).optional(),
  });

  router.post('/journal/fills', (req, res) => {
    const requestId = getRequestId(req);
    if (process.env.ECO_FILLS_INGEST !== '1') {
      sendEcoError(res, 404, 'not_found', 'ECO_FILLS_INGEST is disabled.', requestId);
      return;
    }
    const auth = requireServiceScope(req, res, 'journal.fills.write');
    if (!auth.ok) return;

    const bodySchema = z.object({
      schemaVersion: z.literal(1),
      fills: z.array(fillSchema).min(1).max(500),
    });
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendEcoError(res, 422, 'validation_failed', 'Invalid fills payload.', requestId);
      return;
    }

    let accepted = 0;
    let duplicates = 0;
    const rejected: Array<{ fillId: string; code: string; message: string }> = [];

    const insertFill = db.prepare(
      `INSERT OR IGNORE INTO ecosystem_fills (fill_id, owner_sub, payload_json) VALUES (?, ?, ?)`
    );

    for (const fill of parsed.data.fills) {
      if (fill.source === 'live') {
        rejected.push({ fillId: fill.fillId, code: 'live_not_enabled', message: 'Live trading is not enabled in this phase.' });
        continue;
      }
      const resInsert = insertFill.run(fill.fillId, fill.ownerSub, JSON.stringify(fill));
      if (resInsert.changes === 1) {
        accepted += 1;
      } else {
        duplicates += 1;
      }
    }

    res.json({ accepted, duplicates, rejected });
  });

  // E5 — GET /api/eco/summary
  router.options('/eco/summary', (_req, res) => {
    const shellUrl = process.env.ECOSYSTEM_SHELL_URL?.trim();
    if (shellUrl) {
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Origin', new URL(shellUrl).origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Accept, X-Request-Id');
    }
    res.status(204).end();
  });

  router.get('/eco/summary', (req, res) => {
    const requestId = getRequestId(req);
    if (process.env.ECO_SUMMARY !== '1') {
      sendEcoError(res, 404, 'not_found', 'ECO_SUMMARY is disabled.', requestId);
      return;
    }
    const shellUrl = process.env.ECOSYSTEM_SHELL_URL?.trim();
    if (shellUrl) {
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Origin', new URL(shellUrl).origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }

    const cookieHeader = String(req.headers.cookie || '');
    const match = cookieHeader.match(/(?:^|;\s*)eco_session=([^;]+)/);
    if (!match) {
      sendEcoError(res, 401, 'unauthorized', 'Missing eco_session cookie.', requestId);
      return;
    }
    const verified = verifyEcoSessionToken(decodeURIComponent(match[1]));
    if (!verified.ok) {
      sendEcoError(res, 401, 'unauthorized', `Invalid eco_session (${verified.reason}).`, requestId);
      return;
    }

    const recentBacktests = (
      db
        .prepare(
          `SELECT b.id, s.name as strategyName, b.metrics_json as metricsJson, b.created_at as finishedAt
           FROM backtest_runs b
           JOIN strategies s ON s.id = b.strategy_id
           ORDER BY b.id DESC LIMIT 5`
        )
        .all() as any[]
    ).map((r) => {
      let metrics: Record<string, unknown> = {};
      try {
        metrics = typeof r.metricsJson === 'string' ? JSON.parse(r.metricsJson) : {};
      } catch {
        metrics = {};
      }
      return {
        id: String(r.id),
        strategyName: String(r.strategyName || 'Strategy'),
        cagrPct: Number(metrics?.cagrPct ?? metrics?.cagr ?? 0),
        maxDrawdownPct: Number(metrics?.maxDrawdownPct ?? metrics?.maxDrawdown ?? 0),
        finishedAt: String(r.finishedAt || new Date().toISOString()),
      };
    });

    const runningRow = db.prepare(`SELECT COUNT(*) as c FROM research_jobs WHERE status IN ('queued', 'running')`).get() as { c: number } | undefined;
    const fillsRow = db.prepare(`SELECT COUNT(*) as c FROM ecosystem_fills WHERE created_at >= datetime('now', '-7 days')`).get() as { c: number } | undefined;

    res.json({
      service: 'stratlab',
      generatedAt: new Date().toISOString(),
      recentBacktests,
      runningJobs: Number(runningRow?.c ?? 0),
      fillsLast7d: Number(fillsRow?.c ?? 0),
      driftWarnings: 0,
    });
  });

  return router;
}
