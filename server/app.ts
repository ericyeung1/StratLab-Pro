import express, { type NextFunction, type Request, type Response } from 'express';
import {
  db,
  ensureSeeded,
  initializeSchema,
  loadPriceBars,
  storePriceBars,
  writeAuditLog,
} from './db.ts';
import { fetchCryptoSpotBars } from './cryptoService.ts';
import {
  CollectorController,
  createSmartMoneyRouter,
  createSmartMoneyTerminalReadRouter,
  createSqliteCollectorStateStore,
  createSqliteSmartMoneyStorage,
} from '../src/modules/smart-money/index.ts';
import { createAiAndAdminRouter } from './routes/aiAndAdmin.ts';
import { createEcosystemRouter } from './routes/ecosystem.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createMarketDataRouter } from './routes/marketData.ts';
import { createResearchRouter } from './routes/research.ts';
import { createStrategiesRouter } from './routes/strategies.ts';
import { createTradingAndPortfolioRouter } from './routes/tradingAndPortfolio.ts';
import { createSmartMoneySnapshotsRouter } from './routes/smartMoneySnapshots.ts';
import { createSmartMoneyCutoverProxyMiddleware } from './services/smartMoneyCutoverProxy.ts';
import { reclaimExpiredLeases } from './services/jobService.ts';
import { getEffectiveCapabilities } from './utils/clock.ts';
import {
  assertLocalNoAuthSafe,
  issueSession,
  rateLimit,
  requireAdmin,
  requireAuth,
  resolveUser,
  type AuthedRequest,
} from './middleware/auth.ts';

export interface CreateAppOptions {
  /**
   * When true (default), attaches the global JSON error handler at the end of the middleware chain.
   * Set to false when the caller (e.g. server.ts) needs to mount Vite/static frontend middleware
   * before calling `app.use(globalErrorHandler)`.
   */
  attachErrorHandler?: boolean;
}

export function globalErrorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const maybeErr = err as { type?: string; status?: number; statusCode?: number; message?: string } | null;
  const isJsonSyntaxError =
    err instanceof SyntaxError &&
    (maybeErr?.status === 400 || maybeErr?.statusCode === 400 || maybeErr?.type === 'entity.parse.failed');
  const isPayloadTooLarge = maybeErr?.type === 'entity.too.large' || maybeErr?.status === 413;

  if (res.headersSent) return;

  if (isJsonSyntaxError) {
    res.status(400).json({ error: 'Malformed JSON request body.' });
    return;
  }
  if (isPayloadTooLarge) {
    res.status(413).json({ error: 'Request payload exceeds the 5 MB limit.' });
    return;
  }

  console.error(`[Server Error] ${req.method} ${req.originalUrl}:`, maybeErr?.message || err);
  if (req.originalUrl.startsWith('/api')) {
    res.status(500).json({ error: 'An unexpected server error occurred. Please retry.' });
    return;
  }
  res.status(500).type('text/plain').send('Internal Server Error');
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const { attachErrorHandler = true } = options;

  // Fast synchronous table creation (<10ms); heavy seed runs on first API request or after listen
  initializeSchema();
  reclaimExpiredLeases();
  assertLocalNoAuthSafe();

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // Ensure initial demo data is seeded before serving non-health API requests
  app.use('/api', (req, _res, next) => {
    if (req.path === '/health') {
      next();
      return;
    }
    try {
      ensureSeeded();
      next();
    } catch (err) {
      next(err);
    }
  });

  // Security headers & lightweight API timing logs (iframe-compatible, no sensitive payloads logged)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (req.path.startsWith('/api') && req.path !== '/api/health') {
      const startMs = Date.now();
      res.on('finish', () => {
        const durationMs = Date.now() - startMs;
        if (res.statusCode >= 400 || durationMs >= 300) {
          console.log(`[API] ${req.method} ${req.path} -> ${res.statusCode} (${durationMs}ms)`);
        }
      });
    }
    next();
  });

  // PUBLIC / AUTH ROUTES
  app.get('/api/health', (_req, res) => {
    let dbOk = false;
    try {
      const row = db.prepare(`SELECT 1 as ok`).get() as { ok: number } | undefined;
      dbOk = row?.ok === 1;
    } catch {
      dbOk = false;
    }
    const caps = getEffectiveCapabilities();
    res.status(dbOk ? 200 : 503).json({
      ok: dbOk,
      service: 'stratlab',
      version: '1.0.0',
      contractVersion: '1.0.0',
      dbOk,
      uptimeSec: Math.floor(process.uptime()),
      liveTradingEnabled: caps.liveTradingEnabled,
      engineVersion: caps.engineVersion,
      capabilities: caps.capabilities,
    });
  });

  app.get('/api/capabilities', (_req, res) => {
    res.json({
      ...getEffectiveCapabilities(),
      ecosystemShellUrl: process.env.ECOSYSTEM_SHELL_URL?.trim() || null,
      terminalWebUrl: process.env.TERMINAL_WEB_URL?.trim() || process.env.TERMINAL_PUBLIC_URL?.trim() || null,
    });
  });

  app.use('/api/auth', createAuthRouter({ rateLimit, requireAuth, resolveUser, issueSession }));

  // DOMAIN ROUTERS (order preserved from monolithic server.ts)
  app.use('/api', createTradingAndPortfolioRouter());
  app.use('/api', createMarketDataRouter());
  app.use('/api/strategies', createStrategiesRouter());
  app.use('/api', createResearchRouter());
  app.use('/api', createAiAndAdminRouter());
  app.use('/api', createEcosystemRouter());

  // PORTABLE CRYPTO & MEMECOIN SMART MONEY TRACKER MODULE
  const smartMoneyStorage = createSqliteSmartMoneyStorage(db);
  const smartMoneyCollectorStore = createSqliteCollectorStateStore(db);
  const smartMoneyCollector = new CollectorController(smartMoneyCollectorStore);

  // Stage S05: Temporary authenticated, strictly allowlisted read-only API for Terminal shadow-read
  app.use(
    '/api/smart-money/terminal-read',
    createSmartMoneyTerminalReadRouter({
      storage: smartMoneyStorage,
      collector: smartMoneyCollector,
      rateLimitMiddleware: rateLimit,
    })
  );

  // Stage S06: Immutable historical Smart Money research snapshots & point-in-time backtest adapter
  app.use('/api/smart-money/snapshots', createSmartMoneySnapshotsRouter());

  app.use(
    '/api/smart-money',
    requireAuth,
    createSmartMoneyCutoverProxyMiddleware(),
    createSmartMoneyRouter({
      storage: smartMoneyStorage,
      collector: smartMoneyCollector,
      requireAdminMiddleware: requireAdmin,
      loadPriceBars: (symbol) => loadPriceBars(symbol, '1d', 'forward'),
      onRefreshSpotBars: async (symbol) => {
        const liveSpot = await fetchCryptoSpotBars(symbol, '1d');
        if (liveSpot.ok && liveSpot.bars.length >= 30) {
          storePriceBars(symbol, '1d', 'forward', liveSpot.bars, liveSpot.providerLabel, null, {
            provenanceClass: 'REAL',
            isQuarantined: false,
            retrievedAt: new Date().toISOString(),
            sourceArtifact: 'smart_money:live_spot',
          });
        }
      },
      onAudit: (req, action, target, meta) => {
        writeAuditLog((req as AuthedRequest).user?.username || 'local', action, target, meta);
      },
      rateLimitMiddleware: rateLimit,
    })
  );

  // Return clean JSON 404 for unknown API routes instead of falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (attachErrorHandler) {
    app.use(globalErrorHandler);
  }

  return app;
}
