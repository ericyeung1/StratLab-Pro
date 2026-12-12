/**
 * Portable Crypto & Memecoin Smart Money Module — Authenticated Allowlisted Terminal Read API
 *
 * Temporary Stage S05 bridge for Terminal shadow-read and staging validation:
 * - Strictly read-only (rejects non-GET with 405 Method Not Allowed).
 * - Dedicated Bearer token from env (`TERMINAL_READ_TOKEN` by default), checked with
 *   constant-time digest comparison. NEVER permits localhost or LOCAL_NO_AUTH bypass.
 * - Strictly allowlisted paths only: /health, /wallets, /signals, /history, /snapshot.
 */
import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { CollectorController } from './collectorControl.ts';
import { SIGNAL_ALGORITHM_VERSION } from './signals.ts';
import type { SmartMoneyStorageAdapter } from './types.ts';

export interface CreateTerminalReadRouterOptions {
  storage: SmartMoneyStorageAdapter;
  collector?: CollectorController;
  /** Environment variable holding the Terminal read-only bearer token (default: TERMINAL_READ_TOKEN) */
  tokenEnvVar?: string;
  rateLimitMiddleware?: (key: string, maxRequests: number, windowMs: number) => RequestHandler;
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function sha256Canonical(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function createSmartMoneyTerminalReadRouter(
  options: CreateTerminalReadRouterOptions
): express.Router {
  const router = express.Router();
  const tokenEnvVar = options.tokenEnvVar ?? 'TERMINAL_READ_TOKEN';

  if (options.rateLimitMiddleware) {
    router.use(options.rateLimitMiddleware('terminal-read', 120, 60_000));
  }

  // Dedicated service-token authentication (NEVER bypassed by LOCAL_NO_AUTH or loopback)
  router.use((req: Request, res: Response, next: NextFunction) => {
    if (process.env.TERMINAL_READ_PROXY_DISABLED === 'true') {
      res.status(410).json({
        error: 'Terminal read proxy bridge has been retired after cutover.',
        code: 'TERMINAL_READ_PROXY_RETIRED',
      });
      return;
    }
    const expected = (process.env[tokenEnvVar] || '').trim();
    if (!expected) {
      res.status(503).json({
        error: `Terminal read API is disabled until ${tokenEnvVar} is configured on the server.`,
      });
      return;
    }

    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Bearer token required for Terminal read API.' });
      return;
    }
    const provided = header.slice('Bearer '.length).trim();
    if (!provided || !constantTimeTokenMatch(provided, expected)) {
      res.status(401).json({ error: 'Invalid Terminal read bearer token.' });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET');
      res.status(405).json({ error: 'Terminal read API is strictly read-only.' });
      return;
    }

    next();
  });

  const getCollectorState = () => options.collector?.getStatus().state ?? 'running';

  router.get('/health', (_req, res) => {
    const status = options.collector?.getStatus();
    res.json({
      ok: true,
      readOnly: true,
      algorithmVersion: SIGNAL_ALGORITHM_VERSION,
      collectorState: status?.state ?? 'running',
      stoppedAt: status?.stoppedAt ?? null,
      checkedAt: new Date().toISOString(),
    });
  });

  router.get('/wallets', async (_req, res) => {
    const wallets = await options.storage.listWallets();
    res.json({
      readOnly: true,
      collectorState: getCollectorState(),
      count: wallets.length,
      wallets,
    });
  });

  router.get('/signals', async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.round(rawLimit))) : 100;
    const signals = await options.storage.listSignals(limit);
    res.json({
      readOnly: true,
      collectorState: getCollectorState(),
      count: signals.length,
      signals,
    });
  });

  router.get('/history', async (req, res) => {
    const rawSym = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : undefined;
    if (rawSym && !/^[A-Z0-9-]{2,16}$/.test(rawSym)) {
      res.status(400).json({ error: 'Invalid symbol query parameter.' });
      return;
    }
    const rawLimit = Number(req.query.limit ?? 500);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(2000, Math.round(rawLimit))) : 500;
    const history = options.storage.listAllHistory
      ? await options.storage.listAllHistory(rawSym, limit)
      : rawSym
      ? (await options.storage.loadHistory(rawSym)).slice(0, limit).map((pt) => ({ symbol: rawSym, ...pt }))
      : [];
    res.json({
      readOnly: true,
      collectorState: getCollectorState(),
      count: history.length,
      history,
    });
  });

  router.get('/snapshot', async (_req, res) => {
    const [wallets, signals, history] = await Promise.all([
      options.storage.listWallets(),
      options.storage.listSignals(500),
      options.storage.listAllHistory ? options.storage.listAllHistory(undefined, 2000) : [],
    ]);

    const contentDigest = sha256Canonical({ wallets, signals, history });
    res.json({
      readOnly: true,
      schemaVersion: '1.0',
      algorithmVersion: SIGNAL_ALGORITHM_VERSION,
      collectorState: getCollectorState(),
      capturedAt: new Date().toISOString(),
      counts: {
        wallets: wallets.length,
        signals: signals.length,
        history: history.length,
      },
      wallets,
      signals,
      history,
      contentDigest,
    });
  });

  // Strict allowlist catch-all
  router.use((_req, res) => {
    res.status(404).json({ error: 'Endpoint is not in the Terminal read API allowlist.' });
  });

  return router;
}
