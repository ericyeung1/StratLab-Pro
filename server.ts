import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  db,
  ensureSeeded,
  hashPassword,
  hashSessionToken,
  initializeSchema,
  loadPriceBars,
  storePriceBars,
  verifyPassword,
  writeAuditLog,
} from './server/db.ts';
import {
  getOmniRouteDefaultModel,
  getProviderStatuses,
  getProviderStatusesWithLiveModels,
  invokeAIProvider,
  probeOmniRoute,
  type AIProviderId,
} from './server/aiService.ts';
import {
  connectMoomoo,
  disconnectMoomoo,
  getMoomooStatus,
  incrementMoomooQuota,
  parseOhlcvCsv,
} from './server/moomooService.ts';
import { fetchCryptoSpotBars } from './server/cryptoService.ts';
import {
  buildExplorerUrl,
  detectLiveSmartMoneySignals,
  fetchHistoricalSmartMoneySeries,
  fetchMemecoinRadar,
  fetchOnChainFlows,
  fetchSmartMoneyRadar,
  fetchWalletHistoricalEvents,
  fetchWalletLiveActivity,
  fetchWhaleTape,
  isValidWalletAddress,
  type WalletChain,
} from './server/smartMoneyService.ts';
import { fetchYahooHistoricalBars } from './server/yahooService.ts';
import { runBacktest } from './src/quant/backtester.ts';
import {
  runSmartMoneySignalBacktest,
  runWalletCopyReplayBacktest,
  type SmartMoneyHistoryPoint,
} from './src/quant/smartMoneyBacktester.ts';
import { floorQty, isCryptoSymbol, isCryptoUniverse, roundPrice } from './src/quant/cryptoUtils.ts';
import { computeAllIndicators, computeLatestRsRating, computeSMA, validateOHLCVBars } from './src/quant/indicators.ts';
import { generateHistoricalBars } from './src/quant/marketDataGenerator.ts';
import {
  runParameterOptimization,
  runWalkForwardValidation,
  simulatePortfolioRisk,
} from './src/quant/optimizationAndValidation.ts';
import { runPortfolioBlend } from './src/quant/portfolioCombiner.ts';
import { parseAndValidateStrategy } from './src/quant/strategySchema.ts';
import type { AdjustmentType, OHLCVBar, Timeframe } from './src/quant/types.ts';

// Fast synchronous table creation (<10ms); heavy seed runs right after listen
initializeSchema();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

// Simple sliding-window rate limiter per IP + bucket (with automatic stale-entry pruning)
const rateBuckets = new Map<string, number[]>();
const MAX_RATE_BUCKET_KEYS = 500;
function rateLimit(bucket: string, maxReq: number, windowMs: number) {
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

// Background job registry (cancellable, bounded to most recent 50 jobs)
interface JobRecord {
  id: string;
  type: 'download' | 'backtest' | 'optimization' | 'validation';
  label: string;
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  progressPct: number;
  startedAt: string;
  finishedAt?: string;
  cancelled: boolean;
}
const jobs = new Map<string, JobRecord>();
const MAX_TRACKED_JOBS = 50;

function createJob(type: JobRecord['type'], label: string): JobRecord {
  if (jobs.size >= MAX_TRACKED_JOBS) {
    const oldestKey = jobs.keys().next().value;
    if (oldestKey) jobs.delete(oldestKey);
  }
  const id = crypto.randomBytes(6).toString('hex');
  const job: JobRecord = {
    id,
    type,
    label,
    status: 'running',
    progressPct: 15,
    startedAt: new Date().toISOString(),
    cancelled: false,
  };
  jobs.set(id, job);
  return job;
}

// Auth types & middleware
interface AuthedRequest extends Request {
  user?: { id: number; username: string; role: string };
}

function requireAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const rawToken = header.slice('Bearer '.length).trim();
    if (rawToken) {
      const tokenHash = hashSessionToken(rawToken);
      const row = db
        .prepare(
          `SELECT s.id as session_id, s.expires_at, u.id as user_id, u.username, u.role
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND u.is_active = 1`
        )
        .get(tokenHash) as
        | { session_id: string; expires_at: string; user_id: number; username: string; role: string }
        | undefined;

      if (row && new Date(row.expires_at).getTime() >= Date.now()) {
        req.user = { id: row.user_id, username: row.username, role: row.role };
        next();
        return;
      }
    }
  }

  req.user = { id: 1, username: 'local', role: 'admin' };
  next();
}

function issueSession(userId: number): { token: string; expiresAt: string } {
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

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

// ============================================================================
// PUBLIC / AUTH ROUTES
// ============================================================================
app.get('/api/health', (_req, res) => {
  let dbOk = false;
  try {
    const row = db.prepare(`SELECT 1 as ok`).get() as { ok: number } | undefined;
    dbOk = row?.ok === 1;
  } catch {
    dbOk = false;
  }
  res.status(dbOk ? 200 : 503).json({
    ok: dbOk,
    dbOk,
    uptimeSec: Math.floor(process.uptime()),
    liveTradingEnabled: false,
  });
});

app.get('/api/auth/status', (_req, res) => {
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

const AuthCredsSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, dots, underscores, or hyphens'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

app.post('/api/auth/register', rateLimit('auth', 20, 60_000), (req, res) => {
  const parsed = AuthCredsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credentials' });
    return;
  }

  const count = (db.prepare(`SELECT COUNT(*) as c FROM users`).get() as { c: number }).c;
  const settings = db.prepare(`SELECT single_user_mode FROM settings WHERE id = 1`).get() as {
    single_user_mode: number;
  };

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

app.post('/api/auth/login', rateLimit('auth', 30, 60_000), (req, res) => {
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

  if (!user || !user.is_active || (!envOverrideOk && !verifyPassword(parsed.data.password, user.password_hash, user.password_salt))) {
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

app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
  const token = (req.headers.authorization || '').slice('Bearer '.length).trim();
  if (token) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashSessionToken(token));
  }
  writeAuditLog(req.user!.username, 'auth.logout', 'sessions', {});
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});

// ============================================================================
// DASHBOARD SUMMARY
// ============================================================================
app.get('/api/dashboard', requireAuth, async (_req, res) => {
  const moomoo = await getMoomooStatus();
  const symbols = db
    .prepare(
      `SELECT s.symbol, s.name, s.asset_class, s.leverage_factor,
              d.timeframe, d.adjustment, d.provider, d.bar_count, d.start_date, d.end_date, d.missing_bars, d.warnings_json, d.last_updated
       FROM symbols s
       LEFT JOIN datasets d ON d.symbol = s.symbol AND d.timeframe = '1d' AND d.adjustment = 'forward'
       WHERE s.is_deleted = 0
       ORDER BY s.symbol ASC`
    )
    .all();

  const recentBacktests = db
    .prepare(
      `SELECT b.id, b.strategy_id, st.name as strategy_name, b.symbols_json, b.start_date, b.end_date,
              b.initial_capital, b.metrics_json, b.reproducibility_hash, b.created_at
       FROM backtest_runs b
       JOIN strategies st ON st.id = b.strategy_id
       ORDER BY b.created_at DESC
       LIMIT 6`
    )
    .all()
    .map((r: any) => ({
      ...r,
      symbols: JSON.parse(r.symbols_json),
      metrics: JSON.parse(r.metrics_json),
    }));

  const strategies = db
    .prepare(
      `SELECT id, strategy_key, name, thesis, status, universe_json, timeframe, current_version, updated_at
       FROM strategies
       WHERE is_archived = 0
       ORDER BY updated_at DESC`
    )
    .all()
    .map((s: any) => ({ ...s, universe: JSON.parse(s.universe_json) }));

  const paperOrders = db
    .prepare(`SELECT * FROM paper_orders WHERE status = 'OPEN' ORDER BY entry_date DESC`)
    .all() as any[];

  const settings = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;
  const equity = Number(settings?.default_initial_capital || 25000);
  const openRiskDollar = paperOrders.reduce(
    (s, p) => s + Math.max(0, Math.abs(p.current_price - p.stop_price)) * p.shares,
    0
  );
  const openNotional = paperOrders.reduce((s, p) => s + p.current_price * p.shares, 0);
  const unrealizedPnl = paperOrders.reduce(
    (s, p) =>
      s +
      (p.direction === 'long'
        ? (p.current_price - p.entry_price) * p.shares
        : (p.entry_price - p.current_price) * p.shares),
    0
  );

  const spyBars = loadPriceBars('SPY', '1d', 'forward');
  const spyInd = spyBars.length >= 30 ? computeAllIndicators(spyBars) : null;
  const spyLastIdx = spyBars.length - 1;
  const spyClose = spyLastIdx >= 0 ? spyBars[spyLastIdx].close : null;
  const spySma50 = spyInd ? spyInd.sma50[spyLastIdx] : null;
  const spySma200 = spyInd ? spyInd.sma200[spyLastIdx] : null;
  const spyAboveSma50 = spyClose !== null && spySma50 !== null ? spyClose > spySma50 : null;
  const spyAboveSma200 = spyClose !== null && spySma200 !== null ? spyClose > spySma200 : null;
  const spyEmaUptrend =
    spyInd && spyInd.ema9[spyLastIdx] !== null && spyInd.ema21[spyLastIdx] !== null
      ? spyInd.ema9[spyLastIdx]! > spyInd.ema21[spyLastIdx]!
      : null;
  const spyRegime = {
    symbol: 'SPY',
    close: spyClose,
    sma50: spySma50,
    sma200: spySma200,
    aboveSma50: spyAboveSma50,
    aboveSma200: spyAboveSma200,
    emaUptrend: spyEmaUptrend,
    lastDate: spyLastIdx >= 0 ? spyBars[spyLastIdx].timestamp.slice(0, 10) : null,
    label:
      spyAboveSma200 && spyAboveSma50 && spyEmaUptrend
        ? 'Confirmed Bullish Trend'
        : spyAboveSma200
          ? 'Choppy / Pullback in Uptrend'
          : 'Bearish / Defensive Regime',
  };

  const todayMs = Date.parse(new Date().toISOString().slice(0, 10));
  const earningsRows = db.prepare(`SELECT symbol, earnings_date FROM earnings_calendar`).all() as Array<{
    symbol: string;
    earnings_date: string;
  }>;
  const upcomingEarningsCount = earningsRows.filter((e) => {
    const diffDays = Math.round((Date.parse(e.earnings_date) - todayMs) / 86_400_000);
    return diffDays >= 0 && diffDays <= 10;
  }).length;

  res.json({
    moomoo,
    aiProviders: getProviderStatuses(),
    symbols,
    recentBacktests,
    strategies,
    paperOrders,
    spyRegime,
    upcomingEarningsCount,
    portfolioRisk: {
      accountEquity: equity,
      openPositionsCount: paperOrders.length,
      openNotional: Number(openNotional.toFixed(2)),
      exposurePct: Number(((openNotional / Math.max(1, equity)) * 100).toFixed(1)),
      portfolioHeatDollar: Number(openRiskDollar.toFixed(2)),
      portfolioHeatPct: Number(((openRiskDollar / Math.max(1, equity)) * 100).toFixed(2)),
      unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
      liveTradingEnabled: false,
    },
  });
});

// ============================================================================
// SYMBOLS & MARKET DATA
// ============================================================================
app.get('/api/symbols', requireAuth, (_req, res) => {
  const spyBars = loadPriceBars('SPY', '1d', 'forward');
  const btcBars = loadPriceBars('BTC-USD', '1d', 'forward');
  const earningsRows = db.prepare(`SELECT symbol, earnings_date, timing, notes FROM earnings_calendar`).all() as Array<{
    symbol: string;
    earnings_date: string;
    timing: string;
    notes: string;
  }>;
  const earningsMap = new Map(earningsRows.map((e) => [e.symbol.toUpperCase(), e]));
  const todayMs = Date.parse(new Date().toISOString().slice(0, 10));

  const rows = db
    .prepare(
      `SELECT s.*, d.start_date, d.end_date, d.bar_count, d.missing_bars, d.duplicate_bars, d.warnings_json, d.last_updated, d.provider
       FROM symbols s
       LEFT JOIN datasets d ON d.symbol = s.symbol AND d.timeframe = '1d' AND d.adjustment = 'forward'
       WHERE s.is_deleted = 0
       ORDER BY s.symbol ASC`
    )
    .all()
    .map((r: any) => {
      const symBars = loadPriceBars(r.symbol, '1d', 'forward');
      const isCrypto = r.asset_class === 'Crypto' || isCryptoSymbol(r.symbol);
      const rs = isCrypto
        ? r.symbol === 'BTC-USD'
          ? { rsRating: 50, rel63dPct: 0 }
          : computeLatestRsRating(symBars, btcBars)
        : r.symbol === 'SPY'
          ? { rsRating: 50, rel63dPct: 0 }
          : computeLatestRsRating(symBars, spyBars);
      const earn = isCrypto ? undefined : earningsMap.get(String(r.symbol).toUpperCase());
      const daysToEarnings = earn
        ? Math.round((Date.parse(earn.earnings_date) - todayMs) / 86_400_000)
        : null;
      return {
        ...r,
        warnings: r.warnings_json ? JSON.parse(r.warnings_json) : [],
        rs_rating: rs.rsRating,
        rel_63d_pct: rs.rel63dPct,
        earnings_date: earn?.earnings_date ?? null,
        earnings_timing: earn?.timing ?? null,
        days_to_earnings: daysToEarnings,
      };
    });
  res.json({ symbols: rows });
});

const AddSymbolSchema = z.object({
  symbol: z
    .string()
    .trim()
    .toUpperCase()
    .min(1)
    .max(16)
    .regex(/^[A-Z0-9.-]+$/, 'Ticker must be letters/numbers'),
  name: z.string().trim().min(1).max(120).optional(),
  asset_class: z.enum(['Equity', 'Index ETF', 'Leveraged ETF', 'Sector ETF', 'Crypto']).default('Equity'),
  leverage_factor: z.number().min(1).max(5).default(1),
});

app.post('/api/symbols', requireAuth, (req: AuthedRequest, res) => {
  const parsed = AddSymbolSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid symbol' });
    return;
  }
  const { symbol, name, leverage_factor } = parsed.data;
  const cryptoFlag = parsed.data.asset_class === 'Crypto' || isCryptoSymbol(symbol);
  const resolvedClass = cryptoFlag ? 'Crypto' : parsed.data.asset_class;
  const exchange = cryptoFlag ? 'CRYPTO' : 'US';
  db.prepare(
    `INSERT INTO symbols (symbol, name, asset_class, exchange, leverage_factor, is_deleted)
     VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(symbol) DO UPDATE SET name = excluded.name, asset_class = excluded.asset_class, exchange = excluded.exchange, leverage_factor = excluded.leverage_factor, is_deleted = 0, updated_at = datetime('now')`
  ).run(symbol, name || (cryptoFlag ? `${symbol} (Spot Crypto)` : `${symbol} US Equity`), resolvedClass, exchange, leverage_factor);

  const bars = generateHistoricalBars(symbol, '1d', '2019-01-02', '2026-12-01', 'forward');
  storePriceBars(symbol, '1d', 'forward', bars, cryptoFlag ? 'Crypto 24/7 Cache' : 'Moomoo Cache');
  writeAuditLog(req.user!.username, 'symbols.add', symbol, { asset_class: resolvedClass });

  res.status(201).json({ symbol, barCount: bars.length });
});

app.delete('/api/symbols/:symbol', requireAuth, (req: AuthedRequest, res) => {
  const symbol = String(req.params.symbol || '').toUpperCase();
  db.prepare(`UPDATE symbols SET is_deleted = 1, updated_at = datetime('now') WHERE symbol = ?`).run(symbol);
  writeAuditLog(req.user!.username, 'symbols.delete', symbol, {});
  res.json({ ok: true, symbol });
});

const DownloadDataSchema = z.object({
  symbol: z.string().trim().toUpperCase().min(1).max(16),
  timeframe: z.enum(['1d', '4h', '1h', '15m', '5m', '1m']).default('1d'),
  adjustment: z.enum(['forward', 'backward', 'unadjusted']).default('forward'),
  provider: z.enum(['moomoo', 'yahoo', 'crypto']).default('moomoo'),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default('2019-01-02'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default('2026-12-01'),
});

app.post('/api/data/download', requireAuth, rateLimit('data', 40, 60_000), async (req: AuthedRequest, res) => {
  const parsed = DownloadDataSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid download parameters' });
    return;
  }
  const { symbol, timeframe, adjustment, provider, startDate, endDate } = parsed.data;
  const job = createJob('download', `Sync ${symbol} (${timeframe}, ${adjustment})`);

  let bars: OHLCVBar[];
  let providerLabel: string;
  let liveSource = false;
  let fallbackNote: string | undefined;

  if (provider === 'crypto') {
    const cryptoRes = await fetchCryptoSpotBars(symbol, timeframe as Timeframe);
    if (cryptoRes.ok && cryptoRes.bars.length >= 5) {
      bars = cryptoRes.bars;
      providerLabel = cryptoRes.providerLabel;
      liveSource = true;
    } else {
      const yahooFallback = await fetchYahooHistoricalBars(symbol, timeframe as Timeframe, adjustment as AdjustmentType);
      if (yahooFallback.ok && yahooFallback.bars.length >= 5) {
        bars = yahooFallback.bars;
        providerLabel = yahooFallback.providerLabel;
        liveSource = true;
      } else {
        bars = generateHistoricalBars(symbol, timeframe as Timeframe, startDate, endDate, adjustment as AdjustmentType);
        providerLabel = 'Crypto 24/7 (Local Cache Fallback)';
        fallbackNote = cryptoRes.warning || yahooFallback.warning;
      }
    }
  } else if (provider === 'yahoo') {
    const yahoo = await fetchYahooHistoricalBars(symbol, timeframe as Timeframe, adjustment as AdjustmentType);
    if (yahoo.ok && yahoo.bars.length >= 5) {
      bars = yahoo.bars;
      providerLabel = yahoo.providerLabel;
      liveSource = true;
    } else if (isCryptoSymbol(symbol)) {
      const cryptoFallback = await fetchCryptoSpotBars(symbol, timeframe as Timeframe);
      if (cryptoFallback.ok && cryptoFallback.bars.length >= 5) {
        bars = cryptoFallback.bars;
        providerLabel = cryptoFallback.providerLabel;
        liveSource = true;
      } else {
        bars = generateHistoricalBars(symbol, timeframe as Timeframe, startDate, endDate, adjustment as AdjustmentType);
        providerLabel = 'Crypto 24/7 (Local Cache Fallback)';
        fallbackNote = yahoo.warning || cryptoFallback.warning;
      }
    } else {
      bars = generateHistoricalBars(symbol, timeframe as Timeframe, startDate, endDate, adjustment as AdjustmentType);
      providerLabel = 'YahooProvider (Local Cache Fallback)';
      fallbackNote = yahoo.warning;
    }
  } else {
    bars = generateHistoricalBars(symbol, timeframe as Timeframe, startDate, endDate, adjustment as AdjustmentType);
    providerLabel = isCryptoSymbol(symbol) ? 'Crypto 24/7 (Cached)' : 'MoomooProvider (Cached)';
    incrementMoomooQuota(1);
  }

  storePriceBars(symbol, timeframe as Timeframe, adjustment as AdjustmentType, bars, providerLabel);

  job.progressPct = 100;
  job.status = 'completed';
  job.finishedAt = new Date().toISOString();

  const quality = validateOHLCVBars(symbol, timeframe as Timeframe, adjustment as AdjustmentType, bars);
  writeAuditLog(req.user!.username, 'data.download', symbol, {
    timeframe,
    adjustment,
    provider,
    liveSource,
    bars: bars.length,
  });

  res.json({ job, quality, providerLabel, liveSource, fallbackNote });
});

app.post('/api/data/import-csv', requireAuth, (req: AuthedRequest, res) => {
  const schema = z.object({
    symbol: z.string().trim().toUpperCase().min(1).max(16),
    timeframe: z.enum(['1d', '4h', '1h', '15m', '5m', '1m']).default('1d'),
    adjustment: z.enum(['forward', 'backward', 'unadjusted']).default('forward'),
    csvText: z.string().min(10),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide symbol and valid CSV content.' });
    return;
  }

  const { bars, errors } = parseOhlcvCsv(parsed.data.csvText);
  if (bars.length === 0) {
    res.status(400).json({ error: errors[0] || 'No valid OHLCV rows found in CSV.', errors });
    return;
  }

  const cryptoFlag = isCryptoSymbol(parsed.data.symbol);
  db.prepare(
    `INSERT OR IGNORE INTO symbols (symbol, name, asset_class, exchange, leverage_factor) VALUES (?, ?, ?, ?, 1)`
  ).run(
    parsed.data.symbol,
    `${parsed.data.symbol} (CSV Imported)`,
    cryptoFlag ? 'Crypto' : 'Equity',
    cryptoFlag ? 'CRYPTO' : 'US'
  );

  storePriceBars(
    parsed.data.symbol,
    parsed.data.timeframe as Timeframe,
    parsed.data.adjustment as AdjustmentType,
    bars,
    'CSVProvider'
  );
  const quality = validateOHLCVBars(
    parsed.data.symbol,
    parsed.data.timeframe as Timeframe,
    parsed.data.adjustment as AdjustmentType,
    bars
  );
  res.json({ importedCount: bars.length, parseWarnings: errors, quality });
});

app.get('/api/data/status/:symbol', requireAuth, (req, res) => {
  const symbol = String(req.params.symbol || '').toUpperCase();
  const datasets = db
    .prepare(`SELECT * FROM datasets WHERE symbol = ? ORDER BY timeframe, adjustment`)
    .all(symbol)
    .map((d: any) => ({ ...d, warnings: JSON.parse(d.warnings_json || '[]') }));
  const actions = db
    .prepare(`SELECT * FROM corporate_actions WHERE symbol = ? ORDER BY action_date DESC`)
    .all(symbol);
  res.json({ symbol, datasets, corporateActions: actions });
});

app.get('/api/data/candles', requireAuth, (req, res) => {
  const symbol = String(req.query.symbol || 'SOXL').toUpperCase();
  const timeframe = (String(req.query.timeframe || '1d') as Timeframe);
  const adjustment = (String(req.query.adjustment || 'forward') as AdjustmentType);
  const limit = Math.min(2000, Math.max(30, Number(req.query.limit) || 260));

  const allBars = loadPriceBars(symbol, timeframe, adjustment);
  const indicators = computeAllIndicators(allBars);
  const startIdx = Math.max(0, allBars.length - limit);

  const candles = [];
  for (let i = startIdx; i < allBars.length; i++) {
    const b = allBars[i];
    candles.push({
      ...b,
      ema9: indicators.ema9[i],
      ema21: indicators.ema21[i],
      sma50: indicators.sma50[i],
      sma200: indicators.sma200[i],
      bbUpper: indicators.bbUpper[i],
      bbLower: indicators.bbLower[i],
      vwap: indicators.vwap[i],
      macdLine: indicators.macdLine[i],
      macdSignal: indicators.macdSignal[i],
      macdHist: indicators.macdHist[i],
      stochK: indicators.stochK[i],
      stochD: indicators.stochD[i],
      rsi14: indicators.rsi14[i],
    });
  }

  const quality = validateOHLCVBars(symbol, timeframe, adjustment, allBars);
  const dataset = db
    .prepare(`SELECT * FROM datasets WHERE symbol = ? AND timeframe = ? AND adjustment = ?`)
    .get(symbol, timeframe, adjustment);
  const corporateActions = db
    .prepare(`SELECT * FROM corporate_actions WHERE symbol = ? ORDER BY action_date DESC`)
    .all(symbol);

  res.json({ symbol, timeframe, adjustment, quality, dataset, corporateActions, candles });
});

app.get('/api/data/export-csv', requireAuth, (req, res) => {
  const symbol = String(req.query.symbol || 'SOXL').toUpperCase();
  const timeframe = String(req.query.timeframe || '1d') as Timeframe;
  const adjustment = String(req.query.adjustment || 'forward') as AdjustmentType;
  const bars = loadPriceBars(symbol, timeframe, adjustment);
  const lines = [
    'timestamp,open,high,low,close,volume',
    ...bars.map((b) =>
      [b.timestamp, b.open, b.high, b.low, b.close, b.volume].map(csvCell).join(',')
    ),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${symbol}_${timeframe}_${adjustment}.csv"`);
  res.send(lines.join('\n'));
});

// ============================================================================
// STRATEGIES & VERSIONING
// ============================================================================
app.post('/api/strategies/validate-yaml', requireAuth, (req, res) => {
  const rawYaml = String(req.body?.specYaml || '');
  res.json(parseAndValidateStrategy(rawYaml));
});

app.get('/api/strategies', requireAuth, (req, res) => {
  const includeArchived = req.query.includeArchived === 'true';
  const rows = db
    .prepare(
      `SELECT s.*,
        (SELECT spec_yaml FROM strategy_versions v WHERE v.strategy_id = s.id ORDER BY v.version_number DESC LIMIT 1) as latest_yaml,
        (SELECT id FROM strategy_versions v WHERE v.strategy_id = s.id ORDER BY v.version_number DESC LIMIT 1) as latest_version_id
       FROM strategies s
       ${includeArchived ? '' : 'WHERE s.is_archived = 0'}
       ORDER BY s.updated_at DESC`
    )
    .all()
    .map((r: any) => ({
      ...r,
      universe: JSON.parse(r.universe_json || '[]'),
    }));
  res.json({ strategies: rows });
});

app.get('/api/strategies/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const strategy = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(id) as any;
  if (!strategy) {
    res.status(404).json({ error: 'Strategy not found.' });
    return;
  }
  const versions = db
    .prepare(`SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC`)
    .all(id);
  res.json({
    strategy: { ...strategy, universe: JSON.parse(strategy.universe_json || '[]') },
    versions,
  });
});

app.post('/api/strategies', requireAuth, (req: AuthedRequest, res) => {
  const rawYaml = String(req.body?.specYaml || '');
  const statusInput = String(req.body?.status || 'Draft');
  const changeNotes = String(req.body?.changeNotes || 'Initial draft').slice(0, 300);

  const parsed = parseAndValidateStrategy(rawYaml);
  if (!parsed.valid || !parsed.spec) {
    res.status(400).json({ error: 'Strategy YAML failed schema validation.', errors: parsed.errors });
    return;
  }

  // Always start AI-generated or new strategies in Draft (never allow jumping directly to Validated)
  const safeStatus = ['Draft', 'Backtested', 'Paper Trading', 'Rejected'].includes(statusInput)
    ? statusInput
    : 'Draft';

  let key = parsed.spec.strategy_id;
  const exists = db.prepare(`SELECT id FROM strategies WHERE strategy_key = ?`).get(key);
  if (exists) {
    key = `${key}_${Date.now().toString().slice(-4)}`;
  }

  const ins = db
    .prepare(
      `INSERT INTO strategies (strategy_key, name, thesis, status, universe_json, timeframe, current_version)
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    )
    .run(
      key,
      parsed.spec.name,
      parsed.spec.thesis || '',
      safeStatus,
      JSON.stringify(parsed.spec.universe),
      parsed.spec.timeframe
    );

  const strategyId = Number(ins.lastInsertRowid);
  const ver = db
    .prepare(
      `INSERT INTO strategy_versions (strategy_id, version_number, spec_yaml, spec_json, change_notes, created_by)
       VALUES (?, 1, ?, ?, ?, ?)`
    )
    .run(strategyId, rawYaml, JSON.stringify(parsed.spec), changeNotes, req.user!.username);

  writeAuditLog(req.user!.username, 'strategies.create', String(strategyId), { key, name: parsed.spec.name });

  res.status(201).json({
    id: strategyId,
    versionId: Number(ver.lastInsertRowid),
    strategyKey: key,
    status: safeStatus,
  });
});

app.put('/api/strategies/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Strategy not found.' });
    return;
  }

  const nextStatus = req.body?.status ? String(req.body.status) : existing.status;
  if (nextStatus === 'Validated' && existing.status !== 'Validated') {
    const passingValidation = db
      .prepare(`SELECT id FROM validation_runs WHERE strategy_id = ? AND can_mark_validated = 1 ORDER BY created_at DESC LIMIT 1`)
      .get(id);
    if (!passingValidation) {
      res.status(400).json({
        error:
          'Approval gate blocked: Strategy cannot be marked Validated until a Walk-Forward Validation run passes all minimum criteria.',
      });
      return;
    }
  }

  const isArchived = req.body?.is_archived !== undefined ? (req.body.is_archived ? 1 : 0) : existing.is_archived;
  const thesis = req.body?.thesis !== undefined ? String(req.body.thesis) : existing.thesis;
  const name = req.body?.name !== undefined ? String(req.body.name) : existing.name;

  db.prepare(
    `UPDATE strategies SET name = ?, thesis = ?, status = ?, is_archived = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(name, thesis, nextStatus, isArchived, id);

  writeAuditLog(req.user!.username, 'strategies.update', String(id), { status: nextStatus, isArchived });
  res.json({ ok: true, id, status: nextStatus });
});

app.post('/api/strategies/:id/versions', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Strategy not found.' });
    return;
  }

  const rawYaml = String(req.body?.specYaml || '');
  const changeNotes = String(req.body?.changeNotes || 'Updated YAML specification').slice(0, 300);
  const parsed = parseAndValidateStrategy(rawYaml);
  if (!parsed.valid || !parsed.spec) {
    res.status(400).json({ error: 'Strategy YAML failed schema validation.', errors: parsed.errors });
    return;
  }

  const nextVer = Number(existing.current_version) + 1;
  const ver = db
    .prepare(
      `INSERT INTO strategy_versions (strategy_id, version_number, spec_yaml, spec_json, change_notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, nextVer, rawYaml, JSON.stringify(parsed.spec), changeNotes, req.user!.username);

  db.prepare(
    `UPDATE strategies
     SET name = ?, thesis = ?, universe_json = ?, timeframe = ?, current_version = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    parsed.spec.name,
    parsed.spec.thesis || existing.thesis,
    JSON.stringify(parsed.spec.universe),
    parsed.spec.timeframe,
    nextVer,
    id
  );

  writeAuditLog(req.user!.username, 'strategies.new_version', String(id), { version: nextVer });
  res.status(201).json({ versionId: Number(ver.lastInsertRowid), versionNumber: nextVer });
});

app.post('/api/strategies/:id/duplicate', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Strategy not found.' });
    return;
  }
  const latestVer = db
    .prepare(`SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC LIMIT 1`)
    .get(id) as any;

  const newKey = `${existing.strategy_key}_copy_${Date.now().toString().slice(-4)}`;
  const newName = `${existing.name} (Copy)`;
  const ins = db
    .prepare(
      `INSERT INTO strategies (strategy_key, name, thesis, status, universe_json, timeframe, current_version)
       VALUES (?, ?, ?, 'Draft', ?, ?, 1)`
    )
    .run(newKey, newName, existing.thesis, existing.universe_json, existing.timeframe);

  const newId = Number(ins.lastInsertRowid);
  const updatedYaml = String(latestVer.spec_yaml)
    .replace(/^strategy_id:.*$/m, `strategy_id: ${newKey}`)
    .replace(/^name:.*$/m, `name: ${newName}`);
  db.prepare(
    `INSERT INTO strategy_versions (strategy_id, version_number, spec_yaml, spec_json, change_notes, created_by)
     VALUES (?, 1, ?, ?, ?, ?)`
  ).run(newId, updatedYaml, latestVer.spec_json, `Duplicated from ${existing.name}`, req.user!.username);

  res.status(201).json({ id: newId, name: newName });
});

app.delete('/api/strategies/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  db.prepare(`UPDATE strategies SET is_archived = 1, updated_at = datetime('now') WHERE id = ?`).run(id);
  writeAuditLog(req.user!.username, 'strategies.archive', String(id), {});
  res.json({ ok: true });
});

// ============================================================================
// BACKTESTS
// ============================================================================
const RunBacktestSchema = z.object({
  strategyId: z.number().int().positive(),
  strategyVersionId: z.number().int().positive().optional(),
  symbols: z.array(z.string().trim().toUpperCase().min(1)).min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  initialCapital: z.number().min(1000).max(50_000_000).default(25000),
  commissionPerShare: z.number().min(0).max(1).default(0.005),
  commissionBps: z.number().min(0).max(200).optional(),
  slippageBps: z.number().min(0).max(200).default(5),
  sameBarResolution: z.enum(['stop_first', 'target_first']).default('stop_first'),
  seed: z.number().int().default(42),
});

app.get('/api/backtests', requireAuth, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT b.id, b.strategy_id, st.name as strategy_name, b.strategy_version_id, v.version_number,
              b.symbols_json, b.start_date, b.end_date, b.initial_capital, b.commission_per_share,
              b.slippage_bps, b.same_bar_resolution, b.seed, b.reproducibility_hash, b.metrics_json, b.created_at
       FROM backtest_runs b
       JOIN strategies st ON st.id = b.strategy_id
       JOIN strategy_versions v ON v.id = b.strategy_version_id
       ORDER BY b.created_at DESC
       LIMIT 30`
    )
    .all()
    .map((r: any) => ({
      ...r,
      symbols: JSON.parse(r.symbols_json),
      metrics: JSON.parse(r.metrics_json),
    }));
  res.json({ backtests: rows });
});

app.post('/api/backtests', requireAuth, (req: AuthedRequest, res) => {
  const parsed = RunBacktestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid backtest parameters' });
    return;
  }

  const d = parsed.data;
  const ver = d.strategyVersionId
    ? (db.prepare(`SELECT * FROM strategy_versions WHERE id = ?`).get(d.strategyVersionId) as any)
    : (db
        .prepare(`SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC LIMIT 1`)
        .get(d.strategyId) as any);

  if (!ver) {
    res.status(404).json({ error: 'Strategy version not found.' });
    return;
  }

  const parsedSpec = parseAndValidateStrategy(ver.spec_yaml);
  if (!parsedSpec.valid || !parsedSpec.spec) {
    res.status(400).json({ error: 'Stored strategy YAML is invalid.', errors: parsedSpec.errors });
    return;
  }

  const job = createJob('backtest', `Backtest ${parsedSpec.spec.name} (${d.symbols.join(', ')})`);

  const barsBySymbol: Record<string, OHLCVBar[]> = {};
  for (const sym of d.symbols) {
    barsBySymbol[sym] = loadPriceBars(sym, parsedSpec.spec.timeframe, 'forward');
  }

  const benchSym = isCryptoUniverse(d.symbols) ? 'BTC-USD' : 'SPY';
  const benchmarkBars = loadPriceBars(benchSym, '1d', 'forward');
  const result = runBacktest(
    {
      strategySpec: parsedSpec.spec,
      symbols: d.symbols,
      startDate: d.startDate,
      endDate: d.endDate,
      initialCapital: d.initialCapital,
      commissionPerShare: d.commissionPerShare,
      commissionBps: d.commissionBps,
      slippageBps: d.slippageBps,
      sameBarResolution: d.sameBarResolution,
      seed: d.seed,
      benchmarkBars,
    },
    barsBySymbol
  );

  const runIns = db
    .prepare(
      `INSERT INTO backtest_runs (
         strategy_id, strategy_version_id, symbols_json, start_date, end_date,
         initial_capital, commission_per_share, slippage_bps, same_bar_resolution,
         seed, reproducibility_hash, spec_yaml_snapshot, metrics_json, result_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.strategyId,
      ver.id,
      JSON.stringify(d.symbols),
      d.startDate,
      d.endDate,
      d.initialCapital,
      d.commissionPerShare,
      d.slippageBps,
      d.sameBarResolution,
      d.seed,
      result.reproducibilityHash,
      ver.spec_yaml,
      JSON.stringify(result.metrics),
      JSON.stringify(result)
    );

  const runId = Number(runIns.lastInsertRowid);
  const insTrade = db.prepare(`
    INSERT INTO backtest_trades (
      backtest_run_id, symbol, direction, signal_date, entry_date, exit_date,
      entry_price, exit_price, shares, stop_price, gross_pnl, commission,
      slippage_cost, net_pnl, return_pct, r_multiple, holding_bars,
      exit_reason, volatility_regime, market_regime
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const tx = db.transaction(() => {
    for (const t of result.trades) {
      insTrade.run(
        runId,
        t.symbol,
        t.direction,
        t.signalDate,
        t.entryDate,
        t.exitDate,
        t.entryPrice,
        t.exitPrice,
        t.shares,
        t.stopPrice,
        t.grossPnl,
        t.commission,
        t.slippageCost,
        t.netPnl,
        t.returnPct,
        t.rMultiple,
        t.holdingBars,
        t.exitReason,
        t.volatilityRegime,
        t.marketRegime
      );
    }
  });
  tx();

  // Promote Draft -> Backtested automatically after deterministic run
  db.prepare(
    `UPDATE strategies SET status = CASE WHEN status = 'Draft' THEN 'Backtested' ELSE status END, updated_at = datetime('now') WHERE id = ?`
  ).run(d.strategyId);

  job.progressPct = 100;
  job.status = 'completed';
  job.finishedAt = new Date().toISOString();
  writeAuditLog(req.user!.username, 'backtests.run', String(runId), {
    strategyId: d.strategyId,
    trades: result.metrics.totalTrades,
    hash: result.reproducibilityHash,
  });

  res.status(201).json({ id: runId, job, result });
});

app.get('/api/backtests/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db
    .prepare(
      `SELECT b.*, st.name as strategy_name, v.version_number
       FROM backtest_runs b
       JOIN strategies st ON st.id = b.strategy_id
       JOIN strategy_versions v ON v.id = b.strategy_version_id
       WHERE b.id = ?`
    )
    .get(id) as any;

  if (!row) {
    res.status(404).json({ error: 'Backtest run not found.' });
    return;
  }

  res.json({
    id: row.id,
    strategyId: row.strategy_id,
    strategyName: row.strategy_name,
    versionNumber: row.version_number,
    symbols: JSON.parse(row.symbols_json),
    startDate: row.start_date,
    endDate: row.end_date,
    initialCapital: row.initial_capital,
    commissionPerShare: row.commission_per_share,
    slippageBps: row.slippage_bps,
    sameBarResolution: row.same_bar_resolution,
    seed: row.seed,
    reproducibilityHash: row.reproducibility_hash,
    createdAt: row.created_at,
    result: JSON.parse(row.result_json),
  });
});

app.get('/api/backtests/:id/trades', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const trades = db.prepare(`SELECT * FROM backtest_trades WHERE backtest_run_id = ? ORDER BY entry_date ASC`).all(id);
  res.json({ trades });
});

// ============================================================================
// PARAMETER OPTIMIZATION
// ============================================================================
const OptimizationSchema = z.object({
  strategyId: z.number().int().positive(),
  symbols: z.array(z.string().trim().toUpperCase().min(1)).min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  initialCapital: z.number().min(1000).default(25000),
  commissionPerShare: z.number().min(0).default(0.005),
  commissionBps: z.number().min(0).max(200).optional(),
  slippageBps: z.number().min(0).default(5),
  paramXName: z.string().min(1),
  xValues: z.array(z.number()).min(2).max(8),
  paramYName: z.string().min(1),
  yValues: z.array(z.number()).min(2).max(8),
  method: z.enum(['grid', 'random']).default('grid'),
  objective: z.enum(['sharpe', 'profitFactor', 'netPnl']).default('sharpe'),
  maxSamples: z.number().int().min(4).max(64).optional(),
});

app.get('/api/optimizations', requireAuth, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT o.id, o.strategy_id, st.name as strategy_name, o.method, o.objective, o.param_x_name, o.param_y_name, o.created_at
       FROM optimization_runs o
       JOIN strategies st ON st.id = o.strategy_id
       ORDER BY o.created_at DESC LIMIT 20`
    )
    .all();
  res.json({ optimizations: rows });
});

app.post('/api/optimizations', requireAuth, (req: AuthedRequest, res) => {
  const parsed = OptimizationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid optimization config' });
    return;
  }
  const d = parsed.data;
  const ver = db
    .prepare(`SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC LIMIT 1`)
    .get(d.strategyId) as any;
  if (!ver) {
    res.status(404).json({ error: 'Strategy not found.' });
    return;
  }
  const specRes = parseAndValidateStrategy(ver.spec_yaml);
  if (!specRes.valid || !specRes.spec) {
    res.status(400).json({ error: 'Strategy YAML is invalid.' });
    return;
  }

  const job = createJob('optimization', `Optimize ${d.paramXName} × ${d.paramYName}`);
  const barsBySymbol: Record<string, OHLCVBar[]> = {};
  for (const sym of d.symbols) {
    barsBySymbol[sym] = loadPriceBars(sym, specRes.spec.timeframe, 'forward');
  }

  const result = runParameterOptimization(
    {
      baseConfig: {
        strategySpec: specRes.spec,
        symbols: d.symbols,
        startDate: d.startDate,
        endDate: d.endDate,
        initialCapital: d.initialCapital,
        commissionPerShare: d.commissionPerShare,
        commissionBps: d.commissionBps,
        slippageBps: d.slippageBps,
        sameBarResolution: 'stop_first',
        seed: 42,
        benchmarkBars: loadPriceBars(isCryptoUniverse(d.symbols) ? 'BTC-USD' : 'SPY', '1d', 'forward'),
      },
      paramXName: d.paramXName,
      xValues: d.xValues,
      paramYName: d.paramYName,
      yValues: d.yValues,
      method: d.method,
      objective: d.objective,
      maxSamples: d.maxSamples,
    },
    barsBySymbol
  );

  const ins = db
    .prepare(
      `INSERT INTO optimization_runs (strategy_id, strategy_version_id, method, objective, param_x_name, param_y_name, config_json, result_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.strategyId,
      ver.id,
      d.method,
      d.objective,
      d.paramXName,
      d.paramYName,
      JSON.stringify(d),
      JSON.stringify(result)
    );

  const runId = Number(ins.lastInsertRowid);
  const insCell = db.prepare(`
    INSERT INTO optimization_results (optimization_run_id, param_x_value, param_y_value, sharpe, profit_factor, net_pnl, max_drawdown_pct, trades, neighborhood_score, is_stable_region)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const tx = db.transaction(() => {
    for (const c of result.cells) {
      insCell.run(
        runId,
        c.paramXValue,
        c.paramYValue,
        c.sharpe,
        c.profitFactor,
        c.netPnl,
        c.maxDrawdownPct,
        c.trades,
        c.neighborhoodScore,
        c.isStableRegion ? 1 : 0
      );
    }
  });
  tx();

  job.progressPct = 100;
  job.status = 'completed';
  job.finishedAt = new Date().toISOString();
  writeAuditLog(req.user!.username, 'optimizations.run', String(runId), {
    cells: result.cells.length,
    method: d.method,
  });

  res.status(201).json({ id: runId, job, result });
});

app.get('/api/optimizations/:id', requireAuth, (req, res) => {
  const row = db.prepare(`SELECT * FROM optimization_runs WHERE id = ?`).get(Number(req.params.id)) as any;
  if (!row) {
    res.status(404).json({ error: 'Optimization run not found.' });
    return;
  }
  res.json({ id: row.id, config: JSON.parse(row.config_json), result: JSON.parse(row.result_json) });
});

// ============================================================================
// WALK-FORWARD VALIDATION & FINAL HOLDOUT
// ============================================================================
const ValidationSchema = z.object({
  strategyId: z.number().int().positive(),
  symbols: z.array(z.string().trim().toUpperCase().min(1)).min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  initialCapital: z.number().min(1000).default(25000),
  commissionPerShare: z.number().min(0).default(0.005),
  commissionBps: z.number().min(0).max(200).optional(),
  slippageBps: z.number().min(0).default(5),
  mode: z.enum(['rolling', 'anchored']).default('rolling'),
  trainDays: z.number().int().min(180).max(1825).default(540),
  testDays: z.number().int().min(60).max(730).default(180),
  stepDays: z.number().int().min(30).max(365).default(90),
  purgeBars: z.number().int().min(0).max(30).default(3),
  embargoBars: z.number().int().min(0).max(30).default(2),
  holdoutPct: z.number().min(10).max(35).default(20),
  unlockFinalHoldout: z.boolean().default(false),
});

app.get('/api/validations', requireAuth, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT vr.id, vr.strategy_id, st.name as strategy_name, vr.mode, vr.holdout_pct, vr.holdout_unlocked, vr.verdict, vr.can_mark_validated, vr.created_at
       FROM validation_runs vr
       JOIN strategies st ON st.id = vr.strategy_id
       ORDER BY vr.created_at DESC LIMIT 20`
    )
    .all();
  res.json({ validations: rows });
});

app.post('/api/validations', requireAuth, (req: AuthedRequest, res) => {
  const parsed = ValidationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid validation parameters' });
    return;
  }
  const d = parsed.data;
  const ver = db
    .prepare(`SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC LIMIT 1`)
    .get(d.strategyId) as any;
  if (!ver) {
    res.status(404).json({ error: 'Strategy not found.' });
    return;
  }
  const specRes = parseAndValidateStrategy(ver.spec_yaml);
  if (!specRes.valid || !specRes.spec) {
    res.status(400).json({ error: 'Strategy YAML is invalid.' });
    return;
  }

  const settings = db.prepare(`SELECT approval_criteria_json FROM settings WHERE id = 1`).get() as any;
  const criteria = settings?.approval_criteria_json ? JSON.parse(settings.approval_criteria_json) : undefined;

  const job = createJob('validation', `Walk-Forward Validation (${d.mode})`);
  const barsBySymbol: Record<string, OHLCVBar[]> = {};
  for (const sym of d.symbols) {
    barsBySymbol[sym] = loadPriceBars(sym, specRes.spec.timeframe, 'forward');
  }

  const result = runWalkForwardValidation(
    {
      baseConfig: {
        strategySpec: specRes.spec,
        symbols: d.symbols,
        startDate: d.startDate,
        endDate: d.endDate,
        initialCapital: d.initialCapital,
        commissionPerShare: d.commissionPerShare,
        commissionBps: d.commissionBps,
        slippageBps: d.slippageBps,
        sameBarResolution: 'stop_first',
        seed: 42,
        benchmarkBars: loadPriceBars(isCryptoUniverse(d.symbols) ? 'BTC-USD' : 'SPY', '1d', 'forward'),
      },
      mode: d.mode,
      trainDays: d.trainDays,
      testDays: d.testDays,
      stepDays: d.stepDays,
      purgeBars: d.purgeBars,
      embargoBars: d.embargoBars,
      holdoutPct: d.holdoutPct,
      unlockFinalHoldout: d.unlockFinalHoldout,
      approvalCriteria: criteria,
    },
    barsBySymbol
  );

  const ins = db
    .prepare(
      `INSERT INTO validation_runs (strategy_id, strategy_version_id, mode, holdout_pct, holdout_unlocked, verdict, can_mark_validated, result_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.strategyId,
      ver.id,
      d.mode,
      d.holdoutPct,
      d.unlockFinalHoldout ? 1 : 0,
      result.verdict,
      result.canMarkValidated ? 1 : 0,
      JSON.stringify(result)
    );

  const runId = Number(ins.lastInsertRowid);
  const insWin = db.prepare(`
    INSERT INTO validation_windows (validation_run_id, window_index, train_start, train_end, test_start, test_end, is_return_pct, is_sharpe, oos_return_pct, oos_sharpe, oos_drawdown_pct, oos_trades)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const tx = db.transaction(() => {
    for (const w of result.windows) {
      insWin.run(
        runId,
        w.windowIndex,
        w.trainStart,
        w.trainEnd,
        w.testStart,
        w.testEnd,
        w.inSampleReturnPct,
        w.inSampleSharpe,
        w.outOfSampleReturnPct,
        w.outOfSampleSharpe,
        w.outOfSampleDrawdownPct,
        w.outOfSampleTrades
      );
    }
  });
  tx();

  job.progressPct = 100;
  job.status = 'completed';
  job.finishedAt = new Date().toISOString();
  writeAuditLog(req.user!.username, 'validations.run', String(runId), {
    verdict: result.verdict,
    holdoutUnlocked: d.unlockFinalHoldout,
  });

  res.status(201).json({ id: runId, job, result });
});

app.get('/api/validations/:id', requireAuth, (req, res) => {
  const row = db.prepare(`SELECT * FROM validation_runs WHERE id = ?`).get(Number(req.params.id)) as any;
  if (!row) {
    res.status(404).json({ error: 'Validation run not found.' });
    return;
  }
  res.json({ id: row.id, result: JSON.parse(row.result_json) });
});

app.post('/api/strategies/:id/approve-validation', requireAuth, (req: AuthedRequest, res) => {
  const strategyId = Number(req.params.id);
  const latest = db
    .prepare(`SELECT * FROM validation_runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get(strategyId) as any;

  if (!latest || !latest.can_mark_validated) {
    res.status(400).json({
      error:
        'Approval Gate failed: latest walk-forward validation run did not meet all required criteria. Strategy cannot be marked Validated.',
    });
    return;
  }

  db.prepare(`UPDATE strategies SET status = 'Validated', updated_at = datetime('now') WHERE id = ?`).run(strategyId);
  writeAuditLog(req.user!.username, 'strategies.validated', String(strategyId), { validationRunId: latest.id });
  res.json({ ok: true, status: 'Validated' });
});

// ============================================================================
// JOBS
// ============================================================================
app.get('/api/jobs', requireAuth, (_req, res) => {
  res.json({ jobs: Array.from(jobs.values()).slice(-15).reverse() });
});

app.post('/api/jobs/:id/cancel', requireAuth, (req, res) => {
  const job = jobs.get(String(req.params.id));
  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  job.cancelled = true;
  job.status = 'cancelled';
  job.finishedAt = new Date().toISOString();
  res.json({ ok: true, job });
});

// ============================================================================
// RISK SIMULATOR & PAPER ORDERS
// ============================================================================
const RiskSimSchema = z.object({
  accountEquity: z.number().positive(),
  riskPerTradePct: z.number().min(0.1).max(20),
  entryPrice: z.number().positive(),
  stopPrice: z.number().positive(),
  instrumentType: z.enum(['cash_equity', 'leveraged_etf', 'crypto_spot', 'crypto_perp']).default('cash_equity'),
  leverageFactor: z.number().min(1).max(5).default(1),
  maxPositionPctEquity: z.number().min(1).max(100).default(20),
  allowFractional: z.boolean().optional(),
  existingPositions: z
    .array(
      z.object({
        symbol: z.string(),
        shares: z.number().nonnegative(),
        entryPrice: z.number().positive(),
        currentPrice: z.number().positive(),
        stopPrice: z.number().positive(),
        leverageFactor: z.number().min(1).max(5).default(1),
      })
    )
    .default([]),
});

app.post('/api/risk/simulate', requireAuth, (req, res) => {
  const parsed = RiskSimSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid risk input' });
    return;
  }
  res.json(simulatePortfolioRisk(parsed.data));
});

app.get('/api/risk/position-size', requireAuth, (req, res) => {
  const accountEquity = Number(req.query.accountEquity) || 25000;
  const riskPerTradePct = Number(req.query.riskPerTradePct) || 1;
  const entryPrice = Number(req.query.entryPrice) || 40;
  const stopPrice = Number(req.query.stopPrice) || 36;
  const leverageFactor = Number(req.query.leverageFactor) || 1;
  const out = simulatePortfolioRisk({
    accountEquity,
    riskPerTradePct,
    entryPrice,
    stopPrice,
    instrumentType: leverageFactor > 1 ? 'leveraged_etf' : 'cash_equity',
    leverageFactor,
    maxPositionPctEquity: 20,
    existingPositions: [],
  });
  res.json(out);
});

app.get('/api/risk/portfolio', requireAuth, (_req, res) => {
  const paperOrders = db.prepare(`SELECT * FROM paper_orders WHERE status = 'OPEN'`).all() as any[];
  const settings = db.prepare(`SELECT default_initial_capital FROM settings WHERE id = 1`).get() as any;
  res.json({
    accountEquity: Number(settings?.default_initial_capital || 25000),
    positions: paperOrders.map((p) => ({
      id: p.id,
      symbol: p.symbol,
      shares: p.shares,
      entryPrice: p.entry_price,
      currentPrice: p.current_price,
      stopPrice: p.stop_price,
      leverageFactor: p.leverage_factor,
      strategyName: p.strategy_name,
    })),
  });
});



// ============================================================================
// TRADE JOURNAL
// ============================================================================
const JournalTradeSchema = z.object({
  symbol: z.string().trim().toUpperCase().min(1).max(16),
  direction: z.enum(['long', 'short']).default('long'),
  entry_time: z.string().min(4),
  exit_time: z.string().optional().nullable(),
  planned_entry: z.number().positive(),
  actual_entry: z.number().positive(),
  planned_exit: z.number().positive().optional().nullable(),
  actual_exit: z.number().positive().optional().nullable(),
  planned_qty: z.number().positive(),
  actual_qty: z.number().positive(),
  stop_price: z.number().positive(),
  target_price: z.number().positive().optional().nullable(),
  strategy_name: z.string().max(120).default(''),
  setup_tag: z.string().max(120).default(''),
  notes: z.string().max(2000).default(''),
  emotions: z.string().max(80).default('Calm'),
  mistakes: z.array(z.string().max(80)).default([]),
});

function computeJournalStats(trades: any[]) {
  const closed = trades.filter((t) => t.actual_exit !== null && t.actual_exit !== undefined);
  const wins = closed.filter((t) => t.realized_pnl > 0);
  const totalPnl = closed.reduce((s, t) => s + t.realized_pnl, 0);
  const avgR = closed.length > 0 ? closed.reduce((s, t) => s + t.r_multiple, 0) / closed.length : 0;
  const winRatePct = closed.length > 0 ? (wins.length / closed.length) * 100 : 0;

  let peak = 0;
  let cum = 0;
  let maxDdDollar = 0;
  for (const t of [...closed].reverse()) {
    cum += t.realized_pnl;
    if (cum > peak) peak = cum;
    maxDdDollar = Math.max(maxDdDollar, peak - cum);
  }

  const mistakeCounts: Record<string, number> = {};
  let avgEntrySlippagePct = 0;
  let sizeDeviationCount = 0;

  for (const t of trades) {
    const slip = Math.abs(t.actual_entry - t.planned_entry) / Math.max(0.01, t.planned_entry) * 100;
    avgEntrySlippagePct += slip;
    if (t.actual_qty !== t.planned_qty) sizeDeviationCount++;
    for (const m of t.mistakes || []) {
      mistakeCounts[m] = (mistakeCounts[m] || 0) + 1;
    }
  }
  avgEntrySlippagePct = trades.length > 0 ? avgEntrySlippagePct / trades.length : 0;

  const recurringMistakes = Object.entries(mistakeCounts)
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count);

  const topMistake = recurringMistakes[0]?.tag;
  const weeklySummary =
    closed.length === 0
      ? 'Log your first closed trade to generate a weekly execution review.'
      : `Logged ${closed.length} closed trade(s) with a ${winRatePct.toFixed(1)}% win rate, ${
          totalPnl >= 0 ? '+' : ''
        }$${totalPnl.toFixed(2)} realized P&L, and ${avgR.toFixed(2)}R average expectancy. Average planned-vs-actual entry drift was ${avgEntrySlippagePct.toFixed(
          2
        )}%, with ${sizeDeviationCount} sizing deviation(s).${
          topMistake ? ` Most frequent recurring mistake: "${topMistake}" (${recurringMistakes[0].count}x).` : ' Zero recurring execution mistakes tagged.'
        }`;

  return {
    totalTrades: trades.length,
    closedTrades: closed.length,
    realizedPnl: Number(totalPnl.toFixed(2)),
    winRatePct: Number(winRatePct.toFixed(1)),
    expectancyR: Number(avgR.toFixed(2)),
    maxDrawdownDollar: Number(maxDdDollar.toFixed(2)),
    avgEntrySlippagePct: Number(avgEntrySlippagePct.toFixed(2)),
    sizeDeviationCount,
    recurringMistakes,
    weeklySummary,
  };
}

app.get('/api/journal/trades', requireAuth, (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM journal_trades WHERE is_deleted = 0 ORDER BY entry_time DESC`)
    .all()
    .map((r: any) => ({
      ...r,
      mistakes: JSON.parse(r.mistakes_json || '[]'),
    }));
  res.json({ trades: rows, summary: computeJournalStats(rows) });
});

app.get('/api/journal/summary', requireAuth, (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM journal_trades WHERE is_deleted = 0 ORDER BY entry_time DESC`)
    .all()
    .map((r: any) => ({ ...r, mistakes: JSON.parse(r.mistakes_json || '[]') }));
  res.json(computeJournalStats(rows));
});

app.post('/api/journal/trades', requireAuth, (req: AuthedRequest, res) => {
  const parsed = JournalTradeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid journal trade' });
    return;
  }
  const d = parsed.data;
  const riskPerShare = Math.max(1e-6, Math.abs(d.planned_entry - d.stop_price));
  const plannedRisk = riskPerShare * d.planned_qty;
  const realizedPnl =
    d.actual_exit != null
      ? (d.direction === 'long' ? d.actual_exit - d.actual_entry : d.actual_entry - d.actual_exit) * d.actual_qty
      : 0;
  const rMultiple = d.actual_exit != null ? realizedPnl / Math.max(1e-6, plannedRisk) : 0;

  const ins = db
    .prepare(
      `INSERT INTO journal_trades (
         symbol, direction, entry_time, exit_time, planned_entry, actual_entry,
         planned_exit, actual_exit, planned_qty, actual_qty, stop_price, target_price,
         strategy_name, setup_tag, notes, emotions, mistakes_json, realized_pnl, r_multiple
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.symbol,
      d.direction,
      d.entry_time,
      d.exit_time ?? null,
      d.planned_entry,
      d.actual_entry,
      d.planned_exit ?? null,
      d.actual_exit ?? null,
      d.planned_qty,
      d.actual_qty,
      d.stop_price,
      d.target_price ?? null,
      d.strategy_name,
      d.setup_tag,
      d.notes,
      d.emotions,
      JSON.stringify(d.mistakes),
      Number(realizedPnl.toFixed(2)),
      Number(rMultiple.toFixed(2))
    );

  writeAuditLog(req.user!.username, 'journal.create', String(ins.lastInsertRowid), { symbol: d.symbol });
  res.status(201).json({ id: Number(ins.lastInsertRowid), realized_pnl: Number(realizedPnl.toFixed(2)), r_multiple: Number(rMultiple.toFixed(2)) });
});

app.put('/api/journal/trades/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const parsed = JournalTradeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid journal trade' });
    return;
  }
  const d = parsed.data;
  const riskPerShare = Math.max(1e-6, Math.abs(d.planned_entry - d.stop_price));
  const plannedRisk = riskPerShare * d.planned_qty;
  const realizedPnl =
    d.actual_exit != null
      ? (d.direction === 'long' ? d.actual_exit - d.actual_entry : d.actual_entry - d.actual_exit) * d.actual_qty
      : 0;
  const rMultiple = d.actual_exit != null ? realizedPnl / Math.max(1e-6, plannedRisk) : 0;

  db.prepare(
    `UPDATE journal_trades SET
       symbol=?, direction=?, entry_time=?, exit_time=?, planned_entry=?, actual_entry=?,
       planned_exit=?, actual_exit=?, planned_qty=?, actual_qty=?, stop_price=?, target_price=?,
       strategy_name=?, setup_tag=?, notes=?, emotions=?, mistakes_json=?, realized_pnl=?, r_multiple=?,
       updated_at=datetime('now')
     WHERE id=?`
  ).run(
    d.symbol,
    d.direction,
    d.entry_time,
    d.exit_time ?? null,
    d.planned_entry,
    d.actual_entry,
    d.planned_exit ?? null,
    d.actual_exit ?? null,
    d.planned_qty,
    d.actual_qty,
    d.stop_price,
    d.target_price ?? null,
    d.strategy_name,
    d.setup_tag,
    d.notes,
    d.emotions,
    JSON.stringify(d.mistakes),
    Number(realizedPnl.toFixed(2)),
    Number(rMultiple.toFixed(2)),
    id
  );
  res.json({ ok: true });
});

app.delete('/api/journal/trades/:id', requireAuth, (req, res) => {
  db.prepare(`UPDATE journal_trades SET is_deleted = 1, updated_at = datetime('now') WHERE id = ?`).run(
    Number(req.params.id)
  );
  res.json({ ok: true });
});

app.post('/api/journal/import', requireAuth, (req: AuthedRequest, res) => {
  const csvText = String(req.body?.csvText || '');
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    res.status(400).json({ error: 'CSV must have a header row and at least one trade row.' });
    return;
  }
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const col = (row: string[], name: string, fallback = '') => {
    const idx = headers.indexOf(name);
    return idx >= 0 ? (row[idx] ?? fallback).trim() : fallback;
  };

  let imported = 0;
  const ins = db.prepare(`
    INSERT INTO journal_trades (
      symbol, direction, entry_time, exit_time, planned_entry, actual_entry,
      planned_exit, actual_exit, planned_qty, actual_qty, stop_price, target_price,
      strategy_name, setup_tag, notes, emotions, mistakes_json, realized_pnl, r_multiple
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (let i = 1; i < lines.length; i++) {
    const row = lines[i].split(',');
    const symbol = col(row, 'symbol').toUpperCase();
    const actualEntry = Number(col(row, 'actual_entry') || col(row, 'entry_price'));
    const actualExit = Number(col(row, 'actual_exit') || col(row, 'exit_price'));
    const rawQty = Number(col(row, 'actual_qty') || col(row, 'quantity') || '10');
    const qty = Number.isFinite(rawQty) && rawQty > 0 ? Math.max(0.000001, rawQty) : 1;
    if (!symbol || Number.isNaN(actualEntry) || actualEntry <= 0) continue;

    const plannedEntry = Number(col(row, 'planned_entry')) || actualEntry;
    const stopPrice = Number(col(row, 'stop_price')) || roundPrice(actualEntry * 0.92);
    const direction = col(row, 'direction', 'long').toLowerCase() === 'short' ? 'short' : 'long';
    const pnl =
      !Number.isNaN(actualExit) && actualExit > 0
        ? (direction === 'long' ? actualExit - actualEntry : actualEntry - actualExit) * qty
        : 0;
    const rMult = pnl / Math.max(1e-6, Math.abs(plannedEntry - stopPrice) * qty);

    ins.run(
      symbol,
      direction,
      col(row, 'entry_time') || new Date().toISOString().slice(0, 16).replace('T', ' '),
      col(row, 'exit_time') || null,
      plannedEntry,
      actualEntry,
      Number(col(row, 'planned_exit')) || null,
      !Number.isNaN(actualExit) && actualExit > 0 ? actualExit : null,
      qty,
      qty,
      stopPrice,
      Number(col(row, 'target_price')) || null,
      col(row, 'strategy_name') || 'CSV Import',
      col(row, 'setup_tag') || 'Imported',
      col(row, 'notes') || '',
      col(row, 'emotions') || 'Neutral',
      '[]',
      Number(pnl.toFixed(2)),
      Number(rMult.toFixed(2))
    );
    imported++;
  }

  writeAuditLog(req.user!.username, 'journal.import', 'csv', { imported });
  res.json({ imported });
});

// ============================================================================
// DAILY SIGNAL SCANNER, PAPER BLOTTER & PORTFOLIO CORRELATION
// ============================================================================
app.post('/api/scanner/run', requireAuth, (req: AuthedRequest, res) => {
  const schema = z.object({
    strategyIds: z.array(z.number().int().positive()).optional(),
    symbols: z.array(z.string().trim().toUpperCase().min(1).max(16)).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid scanner parameters.' });
    return;
  }

  const settings = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;
  const accountEquity = Number(settings?.default_initial_capital || 25000);
  const defaultRiskPct = Number(settings?.default_risk_per_trade_pct || 1.0);

  const stratRows = (
    parsed.data.strategyIds?.length
      ? db
          .prepare(
            `SELECT s.id, s.name, s.status, s.universe_json,
                    (SELECT spec_yaml FROM strategy_versions v WHERE v.strategy_id = s.id ORDER BY version_number DESC LIMIT 1) as latest_yaml
             FROM strategies s WHERE s.is_archived = 0 AND s.id IN (${parsed.data.strategyIds.map(() => '?').join(',')})`
          )
          .all(...parsed.data.strategyIds)
      : db
          .prepare(
            `SELECT s.id, s.name, s.status, s.universe_json,
                    (SELECT spec_yaml FROM strategy_versions v WHERE v.strategy_id = s.id ORDER BY version_number DESC LIMIT 1) as latest_yaml
             FROM strategies s WHERE s.is_archived = 0 ORDER BY s.updated_at DESC`
          )
          .all()
  ) as Array<{ id: number; name: string; status: string; universe_json: string; latest_yaml: string }>;

  const symbolRows = db
    .prepare(`SELECT symbol, name, asset_class, leverage_factor FROM symbols WHERE is_deleted = 0 ORDER BY symbol ASC`)
    .all() as Array<{ symbol: string; name: string; asset_class: string; leverage_factor: number }>;

  const targetSymbols =
    parsed.data.symbols && parsed.data.symbols.length > 0
      ? parsed.data.symbols
      : symbolRows.map((s) => s.symbol);

  const symbolMetaMap = new Map(symbolRows.map((s) => [s.symbol, s]));
  const settingsRow = db.prepare(`SELECT earnings_blackout_days FROM settings WHERE id = 1`).get() as any;
  const earningsBlackoutDays = Number(settingsRow?.earnings_blackout_days ?? 5);
  const earningsRows = db.prepare(`SELECT symbol, earnings_date, timing FROM earnings_calendar`).all() as Array<{
    symbol: string;
    earnings_date: string;
    timing: string;
  }>;
  const earningsMap = new Map(earningsRows.map((e) => [e.symbol.toUpperCase(), e]));
  const todayMs = Date.parse(new Date().toISOString().slice(0, 10));

  // Broad-market regime context: SPY for equities, BTC-USD for crypto
  const buildRegime = (benchSymbol: string) => {
    const bBars = loadPriceBars(benchSymbol, '1d', 'forward');
    const bInd = bBars.length >= 30 ? computeAllIndicators(bBars) : null;
    const lastIdx = bBars.length - 1;
    const close = lastIdx >= 0 ? bBars[lastIdx].close : null;
    const sma50 = bInd ? bInd.sma50[lastIdx] : null;
    const sma200 = bInd ? bInd.sma200[lastIdx] : null;
    const ema9 = bInd ? bInd.ema9[lastIdx] : null;
    const ema21 = bInd ? bInd.ema21[lastIdx] : null;
    const aboveSma50 = close !== null && sma50 !== null ? close > sma50 : true;
    const aboveSma200 = close !== null && sma200 !== null ? close > sma200 : true;
    const emaUptrend = ema9 !== null && ema21 !== null ? ema9 > ema21 : true;
    const bCloses = bBars.map((b) => b.close);
    const latestBenchSma = (period: number): number | null => {
      if (!bInd) return null;
      if (period === 50) return sma50;
      if (period === 200) return sma200;
      const arr = computeSMA(bCloses, period);
      return arr[arr.length - 1] ?? null;
    };
    return {
      bars: bBars,
      latestBenchSma,
      regime: {
        symbol: benchSymbol,
        close,
        sma50,
        sma200,
        aboveSma50,
        aboveSma200,
        emaUptrend,
        label:
          aboveSma200 && aboveSma50 && emaUptrend
            ? 'Confirmed Bullish Trend'
            : aboveSma200
              ? 'Choppy / Pullback in Uptrend'
              : 'Bearish / Defensive Regime',
      },
    };
  };

  const spyCtx = buildRegime('SPY');
  const btcCtx = buildRegime('BTC-USD');
  const spyRegime = spyCtx.regime;
  const btcRegime = btcCtx.regime;

  const signals: Array<{
    symbol: string;
    symbolName: string;
    assetClass: string;
    leverageFactor: number;
    strategyId: number;
    strategyName: string;
    strategyStatus: string;
    direction: 'long' | 'short';
    signalType: 'ENTRY' | 'WATCH' | 'EXIT' | 'NEUTRAL';
    matchedRules: string[];
    totalEntryRules: number;
    scorePct: number;
    lastDate: string;
    lastClose: number;
    change1dPct: number;
    rsi14: number | null;
    stochK: number | null;
    macdHist: number | null;
    atr14: number | null;
    rsRating: number | null;
    earningsDate: string | null;
    daysToEarnings: number | null;
    earningsRisk: boolean;
    suggestedStop: number;
    suggestedTarget: number;
    suggestedShares: number;
    riskDollar: number;
  }> = [];

  for (const sym of targetSymbols) {
    const bars = loadPriceBars(sym, '1d', 'forward');
    if (bars.length < 30) continue;
    const ind = computeAllIndicators(bars);
    const closes = bars.map((b) => b.close);
    const meta = symbolMetaMap.get(sym);
    const symIsCrypto = meta?.asset_class === 'Crypto' || isCryptoSymbol(sym);
    const activeBench = symIsCrypto ? btcCtx : spyCtx;
    const rsInfo =
      sym === activeBench.regime.symbol
        ? { rsRating: 50, rel63dPct: 0 }
        : computeLatestRsRating(bars, activeBench.bars);
    const earn = symIsCrypto ? undefined : earningsMap.get(sym.toUpperCase());
    const daysToEarnings = earn
      ? Math.round((Date.parse(earn.earnings_date) - todayMs) / 86_400_000)
      : null;
    const earningsRisk =
      !symIsCrypto && daysToEarnings !== null && daysToEarnings >= 0 && daysToEarnings <= earningsBlackoutDays;

    const latestSma = (period: number): number | null => {
      if (period === 50) return ind.sma50[bars.length - 1];
      if (period === 200) return ind.sma200[bars.length - 1];
      const arr = computeSMA(closes, period);
      return arr[arr.length - 1] ?? null;
    };
    const i = bars.length - 1;
    const bar = bars[i];
    const prevBar = bars[i - 1];
    const change1dPct = prevBar ? ((bar.close - prevBar.close) / prevBar.close) * 100 : 0;

    for (const st of stratRows) {
      const parsedSpec = parseAndValidateStrategy(st.latest_yaml || '');
      if (!parsedSpec.valid || !parsedSpec.spec) continue;
      const spec = parsedSpec.spec;

      const matchedRules: string[] = [];
      const entryRules = spec.entry.require_all ?? [];
      for (const r of entryRules) {
        if (r.stoch_k_crosses_above !== undefined) {
          const pk = ind.stochK[i - 1];
          const ck = ind.stochK[i];
          if (pk !== null && ck !== null && pk <= r.stoch_k_crosses_above && ck > r.stoch_k_crosses_above) {
            matchedRules.push(`Stoch %K crossed > ${r.stoch_k_crosses_above}`);
          } else if (ck !== null && ck <= r.stoch_k_crosses_above + 8) {
            matchedRules.push(`Stoch %K near oversold (${ck.toFixed(1)})`);
          }
        }
        if (r.close_above_ema !== undefined) {
          const emaVal = r.close_above_ema <= 12 ? ind.ema9[i] : ind.ema21[i];
          if (emaVal !== null && bar.close > emaVal) {
            matchedRules.push(`Close > EMA ${r.close_above_ema}`);
          }
        }
        if (r.close_above_sma !== undefined) {
          const smaVal = latestSma(r.close_above_sma);
          if (smaVal !== null && bar.close > smaVal) {
            matchedRules.push(`Close > SMA ${r.close_above_sma}`);
          }
        }
        if (r.close_below_sma !== undefined) {
          const smaVal = latestSma(r.close_below_sma);
          if (smaVal !== null && bar.close < smaVal) {
            matchedRules.push(`Close < SMA ${r.close_below_sma}`);
          }
        }
        if (r.macd_histogram_turns_positive) {
          const pm = ind.macdHist[i - 1];
          const cm = ind.macdHist[i];
          if (pm !== null && cm !== null && ((pm <= 0 && cm > 0) || (cm > pm && cm > -bar.close * 0.012))) {
            matchedRules.push('MACD histogram rising');
          }
        }
        if (r.rsi_below !== undefined) {
          const rv = ind.rsi14[i];
          if (rv !== null && rv < r.rsi_below) {
            matchedRules.push(`RSI(14) ${rv.toFixed(1)} < ${r.rsi_below}`);
          }
        }
        if (r.rsi2_below !== undefined) {
          const r2 = ind.rsi2[i];
          if (r2 !== null && r2 < r.rsi2_below) {
            matchedRules.push(`RSI(2) ${r2.toFixed(1)} < ${r.rsi2_below}`);
          }
        }
        if (r.adx_above !== undefined) {
          const adx = ind.adx14[i];
          if (adx !== null && adx > r.adx_above) {
            matchedRules.push(`ADX(14) ${adx.toFixed(1)} > ${r.adx_above}`);
          }
        }
        if (r.price_breaks_donchian_high !== undefined) {
          const highN = Math.max(...bars.slice(Math.max(0, i - r.price_breaks_donchian_high), i).map((b) => b.high));
          if (bar.close >= highN * 0.985) {
            matchedRules.push(`Near/above ${r.price_breaks_donchian_high}d high`);
          }
        }
        if (r.ema_fast_above_slow !== undefined) {
          const fast = ind.ema9[i];
          const slow = ind.ema21[i];
          if (fast !== null && slow !== null && (r.ema_fast_above_slow ? fast > slow : fast < slow)) {
            matchedRules.push(r.ema_fast_above_slow ? 'EMA-9 > EMA-21 uptrend' : 'EMA-9 < EMA-21');
          }
        }
        if (r.volume_above_sma_mult !== undefined) {
          const vs = ind.volSma20[i];
          if (vs !== null && vs > 0 && bar.volume >= vs * r.volume_above_sma_mult) {
            matchedRules.push(`Vol ${(bar.volume / vs).toFixed(2)}× > ${r.volume_above_sma_mult}×`);
          }
        }
        if (r.prior_momentum_min_pct !== undefined) {
          const baseShort = bars[Math.max(0, i - 21)]?.close ?? 0;
          const baseMed = bars[Math.max(0, i - 63)]?.close ?? 0;
          const bestRet = Math.max(
            baseShort > 0 ? ((bar.close - baseShort) / baseShort) * 100 : -999,
            baseMed > 0 ? ((bar.close - baseMed) / baseMed) * 100 : -999
          );
          if (bestRet >= r.prior_momentum_min_pct) {
            matchedRules.push(`Prior momentum +${bestRet.toFixed(1)}%`);
          }
        }
        if (r.volatility_contraction_max_ratio !== undefined && i >= 20) {
          let shortSum = 0;
          let longSum = 0;
          for (let k = i - 4; k <= i; k++) shortSum += bars[k].high - bars[k].low;
          for (let k = i - 19; k <= i; k++) longSum += bars[k].high - bars[k].low;
          const ratio = longSum > 0 ? (shortSum / 5) / (longSum / 20) : 99;
          if (ratio <= r.volatility_contraction_max_ratio) {
            matchedRules.push(`Tight range (${ratio.toFixed(2)}×)`);
          }
        }
        if (r.market_above_sma !== undefined && activeBench.regime.close !== null) {
          const mSma = activeBench.latestBenchSma(r.market_above_sma);
          if (mSma !== null && activeBench.regime.close > mSma) {
            matchedRules.push(`${activeBench.regime.symbol} > SMA ${r.market_above_sma}`);
          }
        }
        if (r.market_ema_uptrend !== undefined) {
          if (r.market_ema_uptrend ? activeBench.regime.emaUptrend : !activeBench.regime.emaUptrend) {
            matchedRules.push(
              r.market_ema_uptrend
                ? `${activeBench.regime.symbol} EMA-9 > EMA-21`
                : `${activeBench.regime.symbol} EMA-9 < EMA-21`
            );
          }
        }
        if (r.min_rs_rating !== undefined && rsInfo.rsRating !== null && rsInfo.rsRating >= r.min_rs_rating) {
          matchedRules.push(`RS ${rsInfo.rsRating} >= ${r.min_rs_rating}`);
        }
      }

      // Check exit alert
      let exitTriggered = false;
      const pm = ind.macdHist[i - 1];
      const cm = ind.macdHist[i];
      const ck = ind.stochK[i];
      const rv = ind.rsi14[i];
      const r2Now = ind.rsi2[i];
      const ema9Now = ind.ema9[i];
      const exitRules = spec.exit.any_of ?? [];
      const hasCloseBelowEmaExit = exitRules.some((er) => er.close_below_ema !== undefined);
      const closeBelowSmaExit = exitRules.find((er) => er.close_below_sma !== undefined)?.close_below_sma;
      const closeAboveSmaExit = exitRules.find((er) => er.close_above_sma !== undefined)?.close_above_sma;
      const rsi2AboveExit = exitRules.find((er) => er.rsi2_above !== undefined)?.rsi2_above;
      const donchianLowExit = exitRules.find((er) => er.price_breaks_donchian_low !== undefined)?.price_breaks_donchian_low;
      if (
        (pm !== null && cm !== null && pm >= 0 && cm < 0) ||
        (ck !== null && ck > 88) ||
        (rv !== null && rv > 74) ||
        (hasCloseBelowEmaExit && ema9Now !== null && bar.close < ema9Now) ||
        (closeBelowSmaExit !== undefined && (latestSma(closeBelowSmaExit) ?? Infinity) > bar.close) ||
        (closeAboveSmaExit !== undefined && (latestSma(closeAboveSmaExit) ?? Infinity) < bar.close) ||
        (rsi2AboveExit !== undefined && r2Now !== null && r2Now > rsi2AboveExit) ||
        (donchianLowExit !== undefined &&
          bar.close < Math.min(...bars.slice(Math.max(0, i - donchianLowExit), i).map((b) => b.low)))
      ) {
        exitTriggered = true;
      }

      const totalRules = Math.max(1, entryRules.length);
      const scorePct = Math.min(100, Math.round((matchedRules.length / totalRules) * 100));
      const signalType: 'ENTRY' | 'WATCH' | 'EXIT' | 'NEUTRAL' =
        scorePct === 100
          ? 'ENTRY'
          : scorePct >= 50
            ? 'WATCH'
            : exitTriggered
              ? 'EXIT'
              : 'NEUTRAL';

      const stopPct = (spec.risk.stop_loss_pct || 8) / 100;
      const suggestedStop = roundPrice(bar.close * (1 - stopPct));
      const suggestedTarget = roundPrice(bar.close * (1 + stopPct * 1.8));
      const riskBudget = (accountEquity * defaultRiskPct) / 100;
      const maxPosDollar = (accountEquity * (spec.risk.max_position_pct_equity || 20)) / 100;
      const rawShares = riskBudget / Math.max(1e-6, bar.close - suggestedStop);
      const maxShares = maxPosDollar / Math.max(1e-6, bar.close);
      const cappedShares = symIsCrypto
        ? floorQty(Math.min(rawShares, maxShares), true)
        : Math.max(1, Math.floor(Math.min(rawShares, maxShares)));

      signals.push({
        symbol: sym,
        symbolName: meta?.name ?? sym,
        assetClass: meta?.asset_class ?? (symIsCrypto ? 'Crypto' : 'Equity'),
        leverageFactor: meta?.leverage_factor ?? 1,
        strategyId: st.id,
        strategyName: st.name,
        strategyStatus: st.status,
        direction: spec.direction === 'short' ? 'short' : 'long',
        signalType,
        matchedRules,
        totalEntryRules: totalRules,
        scorePct,
        lastDate: bar.timestamp,
        lastClose: bar.close,
        change1dPct: Number(change1dPct.toFixed(2)),
        rsi14: ind.rsi14[i] !== null ? Number(ind.rsi14[i]!.toFixed(1)) : null,
        stochK: ind.stochK[i] !== null ? Number(ind.stochK[i]!.toFixed(1)) : null,
        macdHist: ind.macdHist[i] !== null ? Number(ind.macdHist[i]!.toFixed(4)) : null,
        atr14: ind.atr14[i] !== null ? roundPrice(ind.atr14[i]!) : null,
        rsRating: rsInfo.rsRating,
        earningsDate: earn?.earnings_date ?? null,
        daysToEarnings,
        earningsRisk,
        suggestedStop,
        suggestedTarget,
        suggestedShares: cappedShares,
        riskDollar: Number(((bar.close - suggestedStop) * cappedShares).toFixed(2)),
      });
    }
  }

  const orderRank: Record<string, number> = { ENTRY: 0, WATCH: 1, EXIT: 2, NEUTRAL: 3 };
  signals.sort((a, b) => orderRank[a.signalType] - orderRank[b.signalType] || b.scorePct - a.scorePct);

  res.json({
    scannedAt: new Date().toISOString(),
    accountEquity,
    defaultRiskPct,
    earningsBlackoutDays,
    spyRegime,
    btcRegime,
    signals,
  });
});

// ============================================================================
// EARNINGS CALENDAR (EARNINGS GAP GUARD) & MULTI-STRATEGY PORTFOLIO COMBINER
// ============================================================================
app.get('/api/earnings', requireAuth, (_req, res) => {
  const rows = db
    .prepare(`SELECT id, symbol, earnings_date, timing, notes, updated_at FROM earnings_calendar ORDER BY earnings_date ASC`)
    .all();
  res.json({ earnings: rows });
});

app.post('/api/earnings', requireAuth, (req: AuthedRequest, res) => {
  const schema = z.object({
    symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9.-]{1,16}$/, 'Invalid ticker symbol'),
    earnings_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'earnings_date must be YYYY-MM-DD'),
    timing: z.enum(['BMO', 'AMC', 'TBD']).default('AMC'),
    notes: z.string().max(240).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid earnings entry' });
    return;
  }
  const d = parsed.data;
  db.prepare(
    `INSERT INTO earnings_calendar (symbol, earnings_date, timing, notes, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(symbol) DO UPDATE SET
       earnings_date = excluded.earnings_date,
       timing = excluded.timing,
       notes = excluded.notes,
       updated_at = datetime('now')`
  ).run(d.symbol, d.earnings_date, d.timing, d.notes);
  writeAuditLog(req.user!.username, 'earnings.upsert', d.symbol, { earnings_date: d.earnings_date });
  res.json({ ok: true });
});

app.delete('/api/earnings/:symbol', requireAuth, (req: AuthedRequest, res) => {
  const sym = String(req.params.symbol || '').trim().toUpperCase();
  if (!/^[A-Z0-9.-]{1,16}$/.test(sym)) {
    res.status(400).json({ error: 'Invalid symbol' });
    return;
  }
  db.prepare(`DELETE FROM earnings_calendar WHERE symbol = ?`).run(sym);
  writeAuditLog(req.user!.username, 'earnings.delete', sym, {});
  res.json({ ok: true });
});

app.post('/api/portfolio/combine', requireAuth, (req: AuthedRequest, res) => {
  const schema = z.object({
    allocations: z
      .array(
        z.object({
          strategyId: z.number().int().positive(),
          weightPct: z.number().min(1).max(100),
          symbols: z.array(z.string().min(1).max(16)).optional(),
        })
      )
      .min(2, 'Select at least 2 strategies to build a blended portfolio')
      .max(6, 'Maximum 6 strategies per portfolio blend'),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    initialCapital: z.number().min(1000).max(50_000_000).default(25000),
    commissionPerShare: z.number().min(0).max(1).default(0.005),
    commissionBps: z.number().min(0).max(200).optional(),
    slippageBps: z.number().min(0).max(200).default(5),
    applyMarketRegimeGate: z.boolean().optional().default(false),
    marketRegimeSma: z.number().int().min(20).max(250).optional().default(200),
    applyScaleOutRunner: z.boolean().optional().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid portfolio blend request' });
    return;
  }
  const d = parsed.data;
  if (d.startDate >= d.endDate) {
    res.status(400).json({ error: 'startDate must be earlier than endDate.' });
    return;
  }

  const items: Array<{
    strategyId: number;
    strategyName: string;
    spec: any;
    symbols: string[];
    weightPct: number;
  }> = [];
  const allSyms = new Set<string>();

  for (const alloc of d.allocations) {
    const st = db
      .prepare(
        `SELECT s.id, s.name, sv.spec_yaml
         FROM strategies s
         JOIN strategy_versions sv ON sv.strategy_id = s.id AND sv.version_number = s.current_version
         WHERE s.id = ?`
      )
      .get(alloc.strategyId) as { id: number; name: string; spec_yaml: string } | undefined;
    if (!st) continue;
    const specRes = parseAndValidateStrategy(st.spec_yaml);
    if (!specRes.valid || !specRes.spec) continue;
    const syms = alloc.symbols && alloc.symbols.length > 0 ? alloc.symbols : specRes.spec.universe;
    syms.forEach((s) => allSyms.add(s));
    items.push({
      strategyId: st.id,
      strategyName: st.name,
      spec: specRes.spec,
      symbols: syms,
      weightPct: alloc.weightPct,
    });
  }

  if (items.length < 2) {
    res.status(400).json({ error: 'At least 2 valid strategies are required for portfolio blending.' });
    return;
  }

  const allSelectedSyms = Array.from(allSyms);
  const benchSym = isCryptoUniverse(allSelectedSyms) ? 'BTC-USD' : 'SPY';
  allSyms.add(benchSym);

  const barsBySymbol: Record<string, OHLCVBar[]> = {};
  for (const sym of allSyms) {
    barsBySymbol[sym] = loadPriceBars(sym, '1d', 'forward');
  }

  const result = runPortfolioBlend(
    {
      items,
      startDate: d.startDate,
      endDate: d.endDate,
      initialCapital: d.initialCapital,
      commissionPerShare: d.commissionPerShare,
      commissionBps: d.commissionBps,
      slippageBps: d.slippageBps,
      applyMarketRegimeGate: d.applyMarketRegimeGate,
      marketRegimeSma: d.marketRegimeSma,
      applyScaleOutRunner: d.applyScaleOutRunner,
    },
    barsBySymbol,
    barsBySymbol[benchSym]
  );

  writeAuditLog(req.user!.username, 'portfolio.combine', 'portfolio', {
    strategies: items.map((i) => i.strategyName),
    applyMarketRegimeGate: d.applyMarketRegimeGate,
    applyScaleOutRunner: d.applyScaleOutRunner,
  });

  res.json({ result });
});

app.get('/api/paper-orders', requireAuth, (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM paper_orders ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, entry_date DESC, id DESC`)
    .all() as any[];

  const enriched = rows.map((po) => {
    let latestClose = Number(po.current_price);
    if (po.status === 'OPEN') {
      const last = db
        .prepare(`SELECT close FROM price_bars WHERE symbol = ? AND timeframe = '1d' AND adjustment = 'forward' ORDER BY timestamp DESC LIMIT 1`)
        .get(po.symbol) as { close: number } | undefined;
      if (last?.close) latestClose = last.close;
    }
    const unrealizedPnl =
      (po.direction === 'long' ? latestClose - po.entry_price : po.entry_price - latestClose) * po.shares;
    const stopRiskDollar = Math.max(0, Math.abs(latestClose - po.stop_price)) * po.shares;
    return {
      ...po,
      current_price: roundPrice(latestClose),
      unrealized_pnl: Number(unrealizedPnl.toFixed(2)),
      stop_risk_dollar: Number(stopRiskDollar.toFixed(2)),
    };
  });

  res.json({ orders: enriched, liveTradingEnabled: false });
});

app.post('/api/paper-orders', requireAuth, (req: AuthedRequest, res) => {
  const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const normalized = {
    symbol: raw.symbol,
    direction: raw.direction ?? 'long',
    strategy_name: raw.strategy_name ?? raw.strategyName ?? 'Manual Paper Trade',
    entry_price: raw.entry_price ?? raw.entryPrice,
    shares: raw.shares,
    stop_price: raw.stop_price ?? raw.stopPrice,
    target_price: raw.target_price ?? raw.targetPrice ?? null,
    leverage_factor: raw.leverage_factor ?? raw.leverageFactor ?? 1,
  };
  const schema = z.object({
    symbol: z.string().trim().toUpperCase().min(1).max(16),
    direction: z.enum(['long', 'short']).default('long'),
    strategy_name: z.string().trim().min(1).max(120).default('Manual Paper Trade'),
    entry_price: z.number().positive(),
    shares: z.number().positive(),
    stop_price: z.number().positive(),
    target_price: z.number().positive().nullable().optional(),
    leverage_factor: z.number().min(1).max(5).default(1),
  });
  const parsed = schema.safeParse(normalized);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid paper order fields.' });
    return;
  }
  const d = parsed.data;
  const entryDate = new Date().toISOString().slice(0, 10);
  const result = db
    .prepare(
      `INSERT INTO paper_orders (symbol, direction, strategy_name, entry_date, entry_price, current_price, shares, stop_price, target_price, leverage_factor, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`
    )
    .run(
      d.symbol,
      d.direction,
      d.strategy_name,
      entryDate,
      d.entry_price,
      d.entry_price,
      d.shares,
      d.stop_price,
      d.target_price ?? null,
      d.leverage_factor
    );
  writeAuditLog(req.user!.username, 'paper_order.create', d.symbol, { shares: d.shares, entry: d.entry_price });
  res.status(201).json({ id: Number(result.lastInsertRowid), liveTradingEnabled: false });
});

app.patch('/api/paper-orders/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const schema = z.object({
    stop_price: z.number().positive().optional(),
    target_price: z.number().positive().nullable().optional(),
    shares: z.number().positive().optional(),
    current_price: z.number().positive().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid paper order update.' });
    return;
  }
  const existing = db.prepare(`SELECT * FROM paper_orders WHERE id = ?`).get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Paper order not found.' });
    return;
  }
  db.prepare(
    `UPDATE paper_orders SET stop_price = ?, target_price = ?, shares = ?, current_price = ? WHERE id = ?`
  ).run(
    parsed.data.stop_price ?? existing.stop_price,
    parsed.data.target_price !== undefined ? parsed.data.target_price : existing.target_price,
    parsed.data.shares ?? existing.shares,
    parsed.data.current_price ?? existing.current_price,
    id
  );
  writeAuditLog(req.user!.username, 'paper_order.update', existing.symbol, { id });
  res.json({ ok: true });
});

app.post('/api/paper-orders/:id/close-to-journal', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const schema = z.object({
    exit_price: z.number().positive(),
    notes: z.string().max(1000).default('Closed from Paper Blotter'),
    emotions: z.string().max(60).default('Disciplined'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid positive exit price.' });
    return;
  }
  const po = db.prepare(`SELECT * FROM paper_orders WHERE id = ?`).get(id) as any;
  if (!po) {
    res.status(404).json({ error: 'Paper position not found.' });
    return;
  }

  const exitPrice = parsed.data.exit_price;
  const realizedPnl =
    (po.direction === 'long' ? exitPrice - po.entry_price : po.entry_price - exitPrice) * po.shares;
  const initialRisk = Math.max(1e-6, Math.abs(po.entry_price - po.stop_price) * po.shares);
  const rMultiple = realizedPnl / initialRisk;
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');

  db.prepare(`UPDATE paper_orders SET status = 'CLOSED', current_price = ? WHERE id = ?`).run(exitPrice, id);

  const jRes = db
    .prepare(
      `INSERT INTO journal_trades (
        symbol, direction, entry_time, exit_time, planned_entry, actual_entry,
        planned_exit, actual_exit, planned_qty, actual_qty, stop_price, target_price,
        strategy_name, setup_tag, notes, emotions, mistakes_json, realized_pnl, r_multiple
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      po.symbol,
      po.direction,
      `${po.entry_date} 09:35`,
      nowStr,
      po.entry_price,
      po.entry_price,
      po.target_price ?? exitPrice,
      exitPrice,
      po.shares,
      po.shares,
      po.stop_price,
      po.target_price ?? null,
      po.strategy_name,
      'Paper Blotter Close',
      parsed.data.notes,
      parsed.data.emotions,
      '[]',
      Number(realizedPnl.toFixed(2)),
      Number(rMultiple.toFixed(2))
    );

  writeAuditLog(req.user!.username, 'paper_order.close_to_journal', po.symbol, {
    paperOrderId: id,
    journalTradeId: Number(jRes.lastInsertRowid),
    realizedPnl: Number(realizedPnl.toFixed(2)),
  });

  res.json({
    ok: true,
    journalTradeId: Number(jRes.lastInsertRowid),
    realizedPnl: Number(realizedPnl.toFixed(2)),
    rMultiple: Number(rMultiple.toFixed(2)),
  });
});

app.delete('/api/paper-orders/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  db.prepare(`DELETE FROM paper_orders WHERE id = ?`).run(id);
  writeAuditLog(req.user!.username, 'paper_order.delete', String(id), {});
  res.json({ ok: true });
});

app.get('/api/analytics/correlation', requireAuth, (req, res) => {
  const rawSymbols = String(req.query.symbols || '').trim();
  const lookback = Math.min(252, Math.max(20, Number(req.query.lookback) || 90));
  let symbols: string[];
  if (rawSymbols) {
    symbols = rawSymbols
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => /^[A-Z0-9.-]{1,16}$/.test(s))
      .slice(0, 12);
  } else {
    symbols = (
      db.prepare(`SELECT symbol FROM symbols WHERE is_deleted = 0 ORDER BY symbol ASC LIMIT 10`).all() as Array<{
        symbol: string;
      }>
    ).map((r) => r.symbol);
  }

  // Build daily log-return maps keyed by date
  const returnMaps = new Map<string, Map<string, number>>();
  for (const sym of symbols) {
    const bars = loadPriceBars(sym, '1d', 'forward').slice(-(lookback + 1));
    const retMap = new Map<string, number>();
    for (let i = 1; i < bars.length; i++) {
      if (bars[i - 1].close > 0) {
        retMap.set(bars[i].timestamp, (bars[i].close - bars[i - 1].close) / bars[i - 1].close);
      }
    }
    returnMaps.set(sym, retMap);
  }

  const matrix: Record<string, Record<string, number>> = {};
  const highPairs: Array<{ a: string; b: string; r: number }> = [];

  for (let i = 0; i < symbols.length; i++) {
    const a = symbols[i];
    matrix[a] = {};
    for (let j = 0; j < symbols.length; j++) {
      const b = symbols[j];
      if (i === j) {
        matrix[a][b] = 1;
        continue;
      }
      const mapA = returnMaps.get(a)!;
      const mapB = returnMaps.get(b)!;
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [dt, ra] of mapA.entries()) {
        const rb = mapB.get(dt);
        if (rb !== undefined) {
          xs.push(ra);
          ys.push(rb);
        }
      }
      if (xs.length < 5) {
        matrix[a][b] = 0;
        continue;
      }
      const meanX = xs.reduce((s, v) => s + v, 0) / xs.length;
      const meanY = ys.reduce((s, v) => s + v, 0) / ys.length;
      let cov = 0;
      let varX = 0;
      let varY = 0;
      for (let k = 0; k < xs.length; k++) {
        const dx = xs[k] - meanX;
        const dy = ys[k] - meanY;
        cov += dx * dy;
        varX += dx * dx;
        varY += dy * dy;
      }
      const denom = Math.sqrt(varX * varY);
      const r = denom > 0 ? Number((cov / denom).toFixed(2)) : 0;
      matrix[a][b] = r;
      if (j > i && Math.abs(r) >= 0.75) {
        highPairs.push({ a, b, r });
      }
    }
  }

  highPairs.sort((p1, p2) => Math.abs(p2.r) - Math.abs(p1.r));
  res.json({ symbols, lookback, matrix, highPairs });
});

// ============================================================================
// AI ASSISTANT (OmniRoute Gateway Default + Gemini, xAI Grok, OpenRouter)
// ============================================================================
app.get('/api/ai/providers', requireAuth, async (_req, res) => {
  res.json({ providers: await getProviderStatusesWithLiveModels() });
});

app.post('/api/ai/omniroute/test', requireAuth, rateLimit('ai_probe', 20, 60_000), async (_req, res) => {
  const probe = await probeOmniRoute(4000);
  res.json(probe);
});

app.get('/api/ai/threads', requireAuth, (_req, res) => {
  const threads = db
    .prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM ai_messages m WHERE m.thread_id = t.id) as message_count
       FROM ai_threads t ORDER BY t.updated_at DESC LIMIT 40`
    )
    .all();
  res.json({ threads });
});

app.get('/api/ai/threads/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const thread = db.prepare(`SELECT * FROM ai_threads WHERE id = ?`).get(id);
  if (!thread) {
    res.status(404).json({ error: 'Thread not found.' });
    return;
  }
  const messages = db
    .prepare(`SELECT * FROM ai_messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC`)
    .all(id);
  res.json({ thread, messages });
});

app.delete('/api/ai/threads/:id', requireAuth, (req, res) => {
  db.prepare(`DELETE FROM ai_threads WHERE id = ?`).run(Number(req.params.id));
  res.json({ ok: true });
});

function buildResearchContext(strategyId?: number): string {
  const settings = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;
  const symbols = db
    .prepare(`SELECT symbol, bar_count, start_date, end_date, warnings_json FROM datasets WHERE timeframe='1d' AND adjustment='forward'`)
    .all() as any[];

  const strat = strategyId
    ? (db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as any)
    : (db.prepare(`SELECT * FROM strategies WHERE is_archived = 0 ORDER BY updated_at DESC LIMIT 1`).get() as any);

  const latestVer = strat
    ? (db
        .prepare(`SELECT spec_yaml FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC LIMIT 1`)
        .get(strat.id) as any)
    : null;

  const latestBt = strat
    ? (db
        .prepare(`SELECT metrics_json, start_date, end_date, symbols_json FROM backtest_runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(strat.id) as any)
    : null;

  const latestVal = strat
    ? (db
        .prepare(`SELECT verdict, mode, holdout_unlocked, result_json FROM validation_runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(strat.id) as any)
    : null;

  const parts: string[] = [
    `User Risk Defaults: Capital=$${settings?.default_initial_capital || 25000}, Risk/Trade=${settings?.default_risk_per_trade_pct || 1}%, Comm=$${settings?.default_commission_per_share || 0.005}/sh, Slippage=${settings?.default_slippage_bps || 5} bps. Live trading is DISABLED.`,
    `Cached Daily Symbols: ${symbols.map((s) => `${s.symbol} (${s.bar_count} bars, ${s.start_date}..${s.end_date})`).join('; ')}`,
  ];
  if (strat && latestVer) {
    parts.push(`Active Strategy (${strat.name}, status=${strat.status}):\n${latestVer.spec_yaml}`);
  }
  if (latestBt) {
    parts.push(
      `Latest Deterministic Backtest (${latestBt.start_date}..${latestBt.end_date}, ${latestBt.symbols_json}): ${latestBt.metrics_json}`
    );
  }
  if (latestVal) {
    const vr = JSON.parse(latestVal.result_json);
    parts.push(
      `Latest Walk-Forward Validation (${latestVal.mode}, verdict=${latestVal.verdict}): IS Avg Sharpe=${vr.inSampleAggregate?.avgSharpe}, OOS Avg Sharpe=${vr.outOfSampleAggregate?.avgSharpe}, OOS Trades=${vr.outOfSampleAggregate?.totalTrades}, OOS MaxDD=${vr.outOfSampleAggregate?.maxDrawdownPct}%`
    );
  }
  return parts.join('\n\n');
}

const AIChatInputSchema = z.object({
  threadId: z.number().int().positive().optional(),
  provider: z.enum(['omniroute', 'gemini', 'grok', 'openrouter']).default('omniroute'),
  model: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .regex(/^[A-Za-z0-9._:/-]+$/, 'Model ID contains unsupported characters')
    .default(getOmniRouteDefaultModel()),
  temperature: z.number().min(0).max(1.5).default(0.3),
  message: z.string().trim().min(1).max(6000),
  strategyId: z.number().int().positive().optional(),
  draftStrategyMode: z.boolean().optional().default(false),
});

async function handleAIChat(req: AuthedRequest, res: Response, forceDraftMode: boolean): Promise<void> {
  const parsed = AIChatInputSchema.safeParse({
    ...req.body,
    draftStrategyMode: forceDraftMode || req.body?.draftStrategyMode,
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid AI prompt' });
    return;
  }

  const d = parsed.data;
  let threadId = d.threadId;
  if (!threadId) {
    const title = d.message.slice(0, 64) + (d.message.length > 64 ? '…' : '');
    const tIns = db
      .prepare(`INSERT INTO ai_threads (title, provider, model, strategy_id) VALUES (?, ?, ?, ?)`)
      .run(title, d.provider, d.model, d.strategyId ?? null);
    threadId = Number(tIns.lastInsertRowid);
  } else {
    db.prepare(`UPDATE ai_threads SET provider = ?, model = ?, updated_at = datetime('now') WHERE id = ?`).run(
      d.provider,
      d.model,
      threadId
    );
  }

  db.prepare(`INSERT INTO ai_messages (thread_id, role, content) VALUES (?, 'user', ?)`).run(threadId, d.message);

  const history = db
    .prepare(`SELECT role, content FROM ai_messages WHERE thread_id = ? ORDER BY id DESC LIMIT 12`)
    .all(threadId)
    .reverse() as Array<{ role: 'user' | 'assistant'; content: string }>;

  try {
    const aiResp = await invokeAIProvider({
      provider: d.provider as AIProviderId,
      model: d.model,
      temperature: d.temperature,
      messages: history,
      contextSummary: buildResearchContext(d.strategyId),
      draftStrategyMode: d.draftStrategyMode,
    });

    const msgIns = db
      .prepare(
        `INSERT INTO ai_messages (thread_id, role, content, extracted_yaml, provider, model, prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms)
         VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        threadId,
        aiResp.content,
        aiResp.extractedYaml,
        aiResp.provider,
        aiResp.model,
        aiResp.promptTokens,
        aiResp.completionTokens,
        aiResp.estimatedCostUsd,
        aiResp.latencyMs
      );

    db.prepare(
      `INSERT INTO ai_usage (thread_id, provider, model, prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      threadId,
      aiResp.provider,
      aiResp.model,
      aiResp.promptTokens,
      aiResp.completionTokens,
      aiResp.estimatedCostUsd,
      aiResp.latencyMs
    );

    const yamlValidation = aiResp.extractedYaml ? parseAndValidateStrategy(aiResp.extractedYaml) : null;

    res.json({
      threadId,
      messageId: Number(msgIns.lastInsertRowid),
      response: aiResp,
      yamlValidation,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI provider request failed.';
    res.status(502).json({ error: message, threadId });
  }
}

app.post('/api/ai/chat', requireAuth, rateLimit('ai', 25, 60_000), (req: AuthedRequest, res) => {
  void handleAIChat(req, res, false);
});

app.post('/api/ai/strategy-draft', requireAuth, rateLimit('ai', 20, 60_000), (req: AuthedRequest, res) => {
  void handleAIChat(req, res, true);
});

// ============================================================================
// MOOMOO CONNECTION & QUOTA
// ============================================================================
app.get('/api/moomoo/status', requireAuth, async (_req, res) => {
  res.json(await getMoomooStatus());
});

app.post('/api/moomoo/connect', requireAuth, async (req: AuthedRequest, res) => {
  const schema = z.object({
    authMode: z.enum(['oauth_pkce', 'opend_gateway']).default('oauth_pkce'),
    opendHost: z.string().default('127.0.0.1'),
    opendPort: z.number().int().min(1024).max(65535).default(11111),
    accountLabel: z.string().max(80).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Moomoo connection configuration.' });
    return;
  }
  const result = await connectMoomoo(req.user!.username, parsed.data);
  res.json(result);
});

app.post('/api/moomoo/disconnect', requireAuth, async (req: AuthedRequest, res) => {
  const status = await disconnectMoomoo(req.user!.username);
  res.json({ status });
});

app.get('/api/moomoo/quota', requireAuth, async (_req, res) => {
  const st = await getMoomooStatus();
  res.json({
    used: st.quotaUsed,
    limit: st.quotaLimit,
    remaining: st.quotaRemaining,
    note: 'Cached bars in local SQLite/Parquet are reused automatically and do not consume K-line quota.',
  });
});

// ============================================================================
// SETTINGS, BACKUP / RESTORE & AUDIT LOGS
// ============================================================================
const ALLOWED_WEBHOOK_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'hooks.slack.com',
  'api.telegram.org',
]);

function validateWebhookUrl(raw: string): { ok: true; url: URL } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Webhook URL is empty.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Webhook URL must be a valid HTTPS URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS webhook URLs are permitted.' };
  }
  const host = parsed.hostname.toLowerCase();
  // Explicitly reject IP literals, loopback, link-local, and non-allowlisted hosts
  if (
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    host.includes(':') ||
    host === 'localhost' ||
    !ALLOWED_WEBHOOK_HOSTS.has(host)
  ) {
    return {
      ok: false,
      error: 'Webhook host must be an official Discord (discord.com), Slack (hooks.slack.com), or Telegram (api.telegram.org) endpoint.',
    };
  }
  return { ok: true, url: parsed };
}

function maskWebhookUrl(raw: string): string {
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const tail = u.pathname.length > 12 ? `${u.pathname.slice(0, 12)}...${u.pathname.slice(-4)}` : u.pathname;
    return `${u.origin}${tail}`;
  } catch {
    return '';
  }
}

async function dispatchWebhookMessage(rawUrl: string, markdownSummary: string): Promise<{ ok: boolean; status?: number; error?: string }> {
  const check = validateWebhookUrl(rawUrl);
  if (!check.ok) return { ok: false, error: check.error };
  const host = check.url.hostname.toLowerCase();
  const payload =
    host === 'discord.com' || host === 'discordapp.com'
      ? { content: markdownSummary.slice(0, 1950) }
      : { text: markdownSummary.slice(0, 3500) };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(check.url.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { ok: false, status: resp.status, error: `Webhook provider returned HTTP ${resp.status}.` };
    }
    return { ok: true, status: resp.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach webhook endpoint.' };
  } finally {
    clearTimeout(timer);
  }
}

app.get('/api/settings', requireAuth, async (_req, res) => {
  const settings = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;
  const moomoo = await getMoomooStatus();
  const usageSummary = db
    .prepare(
      `SELECT COUNT(*) as calls, COALESCE(SUM(prompt_tokens + completion_tokens), 0) as total_tokens,
              COALESCE(SUM(estimated_cost_usd), 0) as total_cost_usd
       FROM ai_usage`
    )
    .get();
  res.json({
    settings: {
      ...settings,
      webhook_url: undefined,
      webhook_configured: Boolean(settings.webhook_url),
      webhook_url_masked: maskWebhookUrl(settings.webhook_url || ''),
      webhook_enabled: Boolean(settings.webhook_enabled),
      earnings_blackout_days: Number(settings.earnings_blackout_days ?? 5),
      live_trading_enabled: false,
      single_user_mode: Boolean(settings.single_user_mode),
      approvalCriteria: JSON.parse(settings.approval_criteria_json || '{}'),
    },
    moomoo,
    aiProviders: getProviderStatuses(),
    aiUsage: usageSummary,
  });
});

app.put('/api/settings', requireAuth, (req: AuthedRequest, res) => {
  const schema = z.object({
    default_initial_capital: z.number().min(1000).max(50_000_000),
    default_commission_per_share: z.number().min(0).max(1),
    default_slippage_bps: z.number().min(0).max(200),
    default_risk_per_trade_pct: z.number().min(0.1).max(10),
    timezone: z.string().min(2).max(60),
    data_dir: z.string().min(1).max(160),
    backup_dir: z.string().min(1).max(160),
    single_user_mode: z.boolean().default(true),
    earnings_blackout_days: z.number().int().min(0).max(30).optional(),
    webhook_enabled: z.boolean().optional(),
    webhook_url: z.string().max(400).optional(),
    clear_webhook_url: z.boolean().optional(),
    approvalCriteria: z
      .object({
        minTrades: z.number().int().min(5).max(500),
        minOosExpectancyR: z.number().min(-1).max(5),
        maxDrawdownPct: z.number().min(2).max(80),
        minProfitFactor: z.number().min(0.5).max(5),
        minSharpe: z.number().min(-1).max(5),
      })
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings' });
    return;
  }
  const d = parsed.data;
  const existing = db
    .prepare(`SELECT approval_criteria_json, webhook_url, webhook_enabled, earnings_blackout_days FROM settings WHERE id = 1`)
    .get() as any;

  let nextWebhookUrl = existing?.webhook_url || '';
  if (d.clear_webhook_url) {
    nextWebhookUrl = '';
  } else if (d.webhook_url && d.webhook_url.trim()) {
    const check = validateWebhookUrl(d.webhook_url);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    nextWebhookUrl = check.url.toString();
  }

  // Live trading remains strictly locked off in v1
  db.prepare(`
    UPDATE settings SET
      default_initial_capital = ?,
      default_commission_per_share = ?,
      default_slippage_bps = ?,
      default_risk_per_trade_pct = ?,
      timezone = ?,
      data_dir = ?,
      backup_dir = ?,
      single_user_mode = ?,
      live_trading_enabled = 0,
      earnings_blackout_days = ?,
      webhook_url = ?,
      webhook_enabled = ?,
      approval_criteria_json = ?,
      updated_at = datetime('now')
    WHERE id = 1
  `).run(
    d.default_initial_capital,
    d.default_commission_per_share,
    d.default_slippage_bps,
    d.default_risk_per_trade_pct,
    d.timezone,
    d.data_dir,
    d.backup_dir,
    d.single_user_mode ? 1 : 0,
    d.earnings_blackout_days ?? Number(existing?.earnings_blackout_days ?? 5),
    nextWebhookUrl,
    d.webhook_enabled !== undefined ? (d.webhook_enabled ? 1 : 0) : Number(existing?.webhook_enabled ?? 0),
    d.approvalCriteria ? JSON.stringify(d.approvalCriteria) : existing.approval_criteria_json
  );

  writeAuditLog(req.user!.username, 'settings.update', 'settings', {
    timezone: d.timezone,
    earnings_blackout_days: d.earnings_blackout_days ?? existing?.earnings_blackout_days,
    webhook_configured: Boolean(nextWebhookUrl),
  });
  res.json({ ok: true });
});

app.post('/api/alerts/webhook/test', requireAuth, async (req: AuthedRequest, res) => {
  const row = db.prepare(`SELECT webhook_url FROM settings WHERE id = 1`).get() as { webhook_url?: string } | undefined;
  const targetUrl = typeof req.body?.webhook_url === 'string' && req.body.webhook_url.trim()
    ? req.body.webhook_url.trim()
    : row?.webhook_url || '';

  const message = `**ApexSwing Lab — Test EOD Alert**\nWorkspace connection verified (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC). Live order execution remains locked OFF.`;
  const result = await dispatchWebhookMessage(targetUrl, message);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  writeAuditLog(req.user!.username, 'alerts.webhook_test', 'settings', { status: result.status });
  res.json({ ok: true, message: 'Test alert delivered successfully.' });
});

app.post('/api/alerts/webhook/send-scan', requireAuth, async (req: AuthedRequest, res) => {
  const schema = z.object({
    spyRegimeLabel: z.string().max(120).optional(),
    signals: z
      .array(
        z.object({
          symbol: z.string().max(16),
          strategyName: z.string().max(120),
          signalType: z.enum(['ENTRY', 'WATCH', 'EXIT', 'NEUTRAL']),
          lastClose: z.number(),
          suggestedStop: z.number(),
          rsRating: z.number().nullable().optional(),
          earningsRisk: z.boolean().optional(),
        })
      )
      .max(200),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid scanner alert payload.' });
    return;
  }

  const entries = parsed.data.signals.filter((s) => s.signalType === 'ENTRY');
  const exits = parsed.data.signals.filter((s) => s.signalType === 'EXIT');
  const watches = parsed.data.signals.filter((s) => s.signalType === 'WATCH').slice(0, 5);

  const lines: string[] = [
    `**ApexSwing Lab — Daily EOD Briefing (${new Date().toISOString().slice(0, 10)})**`,
    parsed.data.spyRegimeLabel ? `Market Regime (SPY): ${parsed.data.spyRegimeLabel}` : '',
    `Summary: ${entries.length} ENTRY · ${watches.length} WATCH · ${exits.length} EXIT`,
    '',
  ].filter(Boolean);

  if (entries.length > 0) {
    lines.push('**Fresh Entries:**');
    for (const e of entries.slice(0, 8)) {
      const rsTxt = e.rsRating ? ` | RS ${e.rsRating}` : '';
      const earnTxt = e.earningsRisk ? ' | EARNINGS BLACKOUT' : '';
      lines.push(`- ${e.symbol} @ $${e.lastClose.toFixed(2)} (Stop $${e.suggestedStop.toFixed(2)}${rsTxt}${earnTxt}) — ${e.strategyName}`);
    }
  }
  if (exits.length > 0) {
    lines.push('', '**Exit Alerts:**');
    for (const ex of exits.slice(0, 6)) {
      lines.push(`- ${ex.symbol} @ $${ex.lastClose.toFixed(2)} — ${ex.strategyName}`);
    }
  }

  const briefing = lines.join('\n');
  const row = db.prepare(`SELECT webhook_url, webhook_enabled FROM settings WHERE id = 1`).get() as any;
  if (!row?.webhook_url || !row?.webhook_enabled) {
    res.json({
      ok: true,
      delivered: false,
      briefing,
      message: 'Briefing generated. Configure & enable a Discord/Slack/Telegram webhook in Settings to push automatically.',
    });
    return;
  }

  const dispatch = await dispatchWebhookMessage(row.webhook_url, briefing);
  if (!dispatch.ok) {
    res.status(400).json({ error: dispatch.error, briefing });
    return;
  }
  writeAuditLog(req.user!.username, 'alerts.webhook_scan', 'scanner', { entries: entries.length, exits: exits.length });
  res.json({ ok: true, delivered: true, briefing, message: 'EOD Scanner briefing pushed to webhook.' });
});

app.get('/api/backup/export', requireAuth, (req: AuthedRequest, res) => {
  const settingsRaw = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;
  const safeSettings = settingsRaw ? { ...settingsRaw, webhook_url: '' } : null;
  const payload = {
    exportedAt: new Date().toISOString(),
    version: '1.1',
    settings: safeSettings,
    symbols: db.prepare(`SELECT * FROM symbols WHERE is_deleted = 0`).all(),
    earnings_calendar: db.prepare(`SELECT * FROM earnings_calendar`).all(),
    strategies: db.prepare(`SELECT * FROM strategies`).all(),
    strategy_versions: db.prepare(`SELECT * FROM strategy_versions`).all(),
    journal_trades: db.prepare(`SELECT * FROM journal_trades WHERE is_deleted = 0`).all(),
    paper_orders: db.prepare(`SELECT * FROM paper_orders`).all(),
  };
  writeAuditLog(req.user!.username, 'backup.export', 'database', {});
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', 'attachment; filename="apexswing_lab_backup.json"');
  res.json(payload);
});

app.post('/api/backup/restore', requireAuth, (req: AuthedRequest, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || !Array.isArray(body.strategies)) {
    res.status(400).json({ error: 'Invalid backup JSON payload.' });
    return;
  }

  let restoredStrategies = 0;
  let restoredSymbols = 0;
  let restoredEarnings = 0;
  let restoredPaperOrders = 0;
  let restoredJournals = 0;

  const tx = db.transaction(() => {
    if (Array.isArray(body.symbols)) {
      const insSym = db.prepare(
        `INSERT OR IGNORE INTO symbols (symbol, name, asset_class, exchange, leverage_factor, default_timeframe)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const s of body.symbols) {
        if (!s?.symbol || !/^[A-Z0-9.-]{1,16}$/.test(String(s.symbol).toUpperCase())) continue;
        const r = insSym.run(
          String(s.symbol).toUpperCase(),
          String(s.name || s.symbol),
          String(s.asset_class || 'Equity'),
          String(s.exchange || 'US'),
          Number(s.leverage_factor) || 1,
          String(s.default_timeframe || '1d')
        );
        if (r.changes > 0) restoredSymbols++;
      }
    }

    if (Array.isArray(body.earnings_calendar)) {
      const insEarn = db.prepare(
        `INSERT OR REPLACE INTO earnings_calendar (symbol, earnings_date, timing, notes, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))`
      );
      for (const e of body.earnings_calendar) {
        if (!e?.symbol || !/^\d{4}-\d{2}-\d{2}$/.test(String(e.earnings_date || ''))) continue;
        insEarn.run(
          String(e.symbol).toUpperCase(),
          String(e.earnings_date),
          ['BMO', 'AMC', 'TBD'].includes(e.timing) ? e.timing : 'AMC',
          String(e.notes || '').slice(0, 240)
        );
        restoredEarnings++;
      }
    }

    if (Array.isArray(body.strategies) && Array.isArray(body.strategy_versions)) {
      const versionsByStrat = new Map<number, any[]>();
      for (const v of body.strategy_versions) {
        const list = versionsByStrat.get(Number(v.strategy_id)) ?? [];
        list.push(v);
        versionsByStrat.set(Number(v.strategy_id), list);
      }

      for (const st of body.strategies) {
        if (!st?.strategy_key || !st?.name) continue;
        const exists = db.prepare(`SELECT id FROM strategies WHERE strategy_key = ?`).get(String(st.strategy_key));
        if (exists) continue;
        const vers = (versionsByStrat.get(Number(st.id)) ?? []).sort(
          (a, b) => Number(a.version_number) - Number(b.version_number)
        );
        if (vers.length === 0) continue;
        const latestParsed = parseAndValidateStrategy(String(vers[vers.length - 1].spec_yaml || ''));
        if (!latestParsed.valid || !latestParsed.spec) continue;

        const insSt = db
          .prepare(
            `INSERT INTO strategies (strategy_key, name, thesis, status, universe_json, timeframe, current_version)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            String(st.strategy_key),
            String(st.name),
            String(st.thesis || ''),
            String(st.status || 'Draft'),
            JSON.stringify(latestParsed.spec.universe),
            latestParsed.spec.timeframe,
            vers.length
          );
        const newStratId = Number(insSt.lastInsertRowid);
        const insVer = db.prepare(
          `INSERT INTO strategy_versions (strategy_id, version_number, spec_yaml, spec_json, change_notes)
           VALUES (?, ?, ?, ?, ?)`
        );
        vers.forEach((v, idx) => {
          const vp = parseAndValidateStrategy(String(v.spec_yaml || ''));
          if (vp.valid && vp.spec) {
            insVer.run(newStratId, idx + 1, String(v.spec_yaml), JSON.stringify(vp.spec), String(v.change_notes || 'Restored from backup'));
          }
        });
        restoredStrategies++;
      }
    }

    if (Array.isArray(body.paper_orders)) {
      const insPo = db.prepare(
        `INSERT INTO paper_orders (symbol, direction, strategy_name, entry_date, entry_price, current_price, shares, stop_price, target_price, leverage_factor, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const po of body.paper_orders) {
        if (!po?.symbol || !po?.entry_date) continue;
        const dup = db
          .prepare(`SELECT id FROM paper_orders WHERE symbol = ? AND entry_date = ? AND entry_price = ?`)
          .get(String(po.symbol), String(po.entry_date), Number(po.entry_price));
        if (dup) continue;
        insPo.run(
          String(po.symbol).toUpperCase(),
          po.direction === 'short' ? 'short' : 'long',
          String(po.strategy_name || 'Restored Setup'),
          String(po.entry_date),
          Number(po.entry_price) || 1,
          Number(po.current_price) || Number(po.entry_price) || 1,
          Math.max(0.000001, Number(po.shares) || 1),
          Number(po.stop_price) || 1,
          po.target_price !== null && po.target_price !== undefined ? Number(po.target_price) : null,
          Number(po.leverage_factor) || 1,
          po.status === 'CLOSED' ? 'CLOSED' : 'OPEN'
        );
        restoredPaperOrders++;
      }
    }

    if (Array.isArray(body.journal_trades)) {
      const ins = db.prepare(`
        INSERT INTO journal_trades (
          symbol, direction, entry_time, exit_time, planned_entry, actual_entry,
          planned_exit, actual_exit, planned_qty, actual_qty, stop_price, target_price,
          strategy_name, setup_tag, notes, emotions, mistakes_json, realized_pnl, r_multiple
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const t of body.journal_trades) {
        if (!t?.symbol || !t?.entry_time) continue;
        const dup = db
          .prepare(`SELECT id FROM journal_trades WHERE symbol = ? AND entry_time = ? AND actual_entry = ? AND is_deleted = 0`)
          .get(String(t.symbol), String(t.entry_time), Number(t.actual_entry) || 1);
        if (dup) continue;
        ins.run(
          String(t.symbol).toUpperCase(),
          t.direction === 'short' ? 'short' : 'long',
          String(t.entry_time),
          t.exit_time ?? null,
          Number(t.planned_entry) || 1,
          Number(t.actual_entry) || 1,
          t.planned_exit ?? null,
          t.actual_exit ?? null,
          Number(t.planned_qty) || 1,
          Number(t.actual_qty) || 1,
          Number(t.stop_price) || 1,
          t.target_price ?? null,
          String(t.strategy_name || ''),
          String(t.setup_tag || ''),
          String(t.notes || ''),
          String(t.emotions || 'Calm'),
          typeof t.mistakes_json === 'string' ? t.mistakes_json : '[]',
          Number(t.realized_pnl) || 0,
          Number(t.r_multiple) || 0
        );
        restoredJournals++;
      }
    }
  });
  tx();

  writeAuditLog(req.user!.username, 'backup.restore', 'database', {
    restoredStrategies,
    restoredSymbols,
    restoredEarnings,
    restoredPaperOrders,
    restoredJournals,
  });
  res.json({
    ok: true,
    restoredStrategies,
    restoredSymbols,
    restoredEarnings,
    restoredPaperOrders,
    restoredJournals,
  });
});

app.get('/api/audit-logs', requireAuth, (_req, res) => {
  const logs = db.prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT 40`).all();
  res.json({ logs });
});

// ============================================================================
// CRYPTO SMART MONEY TRACKER (LIVE DERIVATIVES, WHALE TAPE, FLOWS & WALLETS)
// ============================================================================
const SmartWalletCreateSchema = z.object({
  label: z.string().trim().min(2, 'Wallet label must be at least 2 characters').max(80),
  chain: z.enum(['BTC', 'ETH', 'BASE', 'ARB', 'BSC', 'SOL', 'HYPERLIQUID']),
  address: z.string().trim().min(26).max(90),
  category: z
    .enum(['Whale', 'Exchange Reserve', 'Market Maker', 'Smart Trader', 'Fund / Treasury', 'Custom'])
    .default('Whale'),
  notes: z.string().trim().max(400).default(''),
  syncNow: z.boolean().optional().default(true),
});

const SmartWalletUpdateSchema = z.object({
  label: z.string().trim().min(2).max(80).optional(),
  category: z
    .enum(['Whale', 'Exchange Reserve', 'Market Maker', 'Smart Trader', 'Fund / Treasury', 'Custom'])
    .optional(),
  notes: z.string().trim().max(400).optional(),
});

function serializeWalletRow(row: any) {
  const chain = row.chain as WalletChain;
  return {
    id: row.id,
    label: row.label,
    chain,
    address: row.address,
    category: row.category,
    notes: row.notes || '',
    lastNativeBalance: row.last_native_balance ?? null,
    prevNativeBalance: row.prev_native_balance ?? null,
    lastUsdValue: row.last_usd_value ?? null,
    prevUsdValue: row.prev_usd_value ?? null,
    hyperliquidEquityUsd: row.hyperliquid_equity_usd ?? null,
    openPerpCount: Number(row.open_perp_count || 0),
    netFlowLabel: row.net_flow_label || 'Unchecked',
    provider: row.provider || '',
    lastCheckedAt: row.last_checked_at || null,
    explorerUrl: buildExplorerUrl(chain, row.address),
  };
}

function persistWalletSnapshot(walletId: number, existing: any, snap: Awaited<ReturnType<typeof fetchWalletLiveActivity>>['snapshot']) {
  const prevNative =
    existing?.last_native_balance !== null && existing?.last_native_balance !== undefined
      ? existing.last_native_balance
      : snap.nativeBalance;
  const prevUsd =
    existing?.last_usd_value !== null && existing?.last_usd_value !== undefined
      ? existing.last_usd_value
      : snap.usdValue;

  db.prepare(
    `UPDATE smart_money_wallets
     SET prev_native_balance = ?,
         last_native_balance = ?,
         prev_usd_value = ?,
         last_usd_value = ?,
         hyperliquid_equity_usd = ?,
         open_perp_count = ?,
         net_flow_label = ?,
         provider = ?,
         last_checked_at = ?
     WHERE id = ?`
  ).run(
    prevNative,
    snap.nativeBalance,
    prevUsd,
    snap.usdValue,
    snap.hyperliquidEquityUsd,
    snap.openPerpCount,
    snap.netFlowLabel,
    snap.provider,
    snap.checkedAt,
    walletId
  );
}

app.get('/api/smart-money/radar', requireAuth, rateLimit('smart-money', 60, 60_000), async (req, res) => {
  try {
    const rawCoins = typeof req.query.coins === 'string' ? req.query.coins : '';
    const coins = rawCoins
      ? rawCoins
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean)
      : undefined;
    const radar = await fetchSmartMoneyRadar(coins);
    res.json(radar);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to fetch live smart money derivatives radar.',
    });
  }
});

app.get('/api/smart-money/memecoins', requireAuth, rateLimit('smart-money', 60, 60_000), async (req, res) => {
  try {
    const rawChain = typeof req.query.chain === 'string' ? req.query.chain.trim().toLowerCase() : 'all';
    const allowedChains = new Set(['all', 'solana', 'base', 'ethereum', 'bsc', 'arbitrum']);
    const chain = allowedChains.has(rawChain) ? rawChain : 'all';
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (rawQuery.length > 48 || (rawQuery.length > 0 && !/^[A-Za-z0-9 _.-]+$/.test(rawQuery))) {
      res.status(400).json({ error: 'Search query must be 1–48 alphanumeric characters.' });
      return;
    }
    const data = await fetchMemecoinRadar(chain, rawQuery);
    res.json(data);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to fetch live memecoin smart money radar.',
    });
  }
});

app.get('/api/smart-money/whale-tape', requireAuth, rateLimit('smart-money', 90, 60_000), async (req, res) => {
  try {
    const symbol = typeof req.query.symbol === 'string' && req.query.symbol.trim() ? req.query.symbol.trim() : 'BTC-USD';
    const minUsdRaw = Number(req.query.minUsd);
    const minUsd = Number.isFinite(minUsdRaw) && minUsdRaw >= 1000 ? minUsdRaw : 10000;
    const tape = await fetchWhaleTape(symbol, minUsd);
    res.json(tape);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to fetch live whale spot tape.',
    });
  }
});

app.get('/api/smart-money/flows', requireAuth, rateLimit('smart-money', 45, 60_000), async (_req, res) => {
  try {
    const flows = await fetchOnChainFlows();
    res.json(flows);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to fetch live DeFiLlama capital flows.',
    });
  }
});

app.get('/api/smart-money/wallets', requireAuth, (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM smart_money_wallets ORDER BY COALESCE(last_usd_value, 0) DESC, id ASC`)
    .all() as any[];
  res.json({ wallets: rows.map(serializeWalletRow) });
});

app.post('/api/smart-money/wallets', requireAuth, rateLimit('smart-money', 30, 60_000), async (req: AuthedRequest, res) => {
  const parsed = SmartWalletCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid wallet input.' });
    return;
  }
  const d = parsed.data;
  if (!isValidWalletAddress(d.chain, d.address)) {
    res.status(400).json({
      error: `Invalid ${d.chain} address format. ${
        d.chain === 'BTC'
          ? 'Expected a bc1..., 1..., or 3... Bitcoin address.'
          : d.chain === 'SOL'
          ? 'Expected a Base58 Solana public key (32–44 chars).'
          : 'Expected a 0x... 42-character EVM / Hyperliquid address.'
      }`,
    });
    return;
  }

  try {
    const ins = db
      .prepare(
        `INSERT INTO smart_money_wallets (label, chain, address, category, notes)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(d.label, d.chain, d.address, d.category, d.notes);
    const id = Number(ins.lastInsertRowid);
    let row = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;

    if (d.syncNow) {
      try {
        const activity = await fetchWalletLiveActivity(id, d.chain, d.address, d.label);
        persistWalletSnapshot(id, row, activity.snapshot);
        row = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
      } catch {
        // Keep newly added wallet saved even if upstream explorer is transiently busy
      }
    }

    writeAuditLog(req.user!.username, 'smart_money.wallet_add', String(id), { chain: d.chain, label: d.label });
    res.status(201).json({ wallet: serializeWalletRow(row) });
  } catch (err: any) {
    if (String(err?.message || '').includes('UNIQUE')) {
      res.status(409).json({ error: 'This wallet address is already in your watchlist for that chain.' });
      return;
    }
    res.status(500).json({ error: 'Unable to save wallet.' });
  }
});

app.patch('/api/smart-money/wallets/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid wallet ID.' });
    return;
  }
  const existing = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Wallet not found.' });
    return;
  }
  const parsed = SmartWalletUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update input.' });
    return;
  }
  const d = parsed.data;
  db.prepare(
    `UPDATE smart_money_wallets
     SET label = ?, category = ?, notes = ?
     WHERE id = ?`
  ).run(d.label ?? existing.label, d.category ?? existing.category, d.notes ?? existing.notes, id);

  const updated = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
  res.json({ wallet: serializeWalletRow(updated) });
});

app.delete('/api/smart-money/wallets/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid wallet ID.' });
    return;
  }
  const info = db.prepare(`DELETE FROM smart_money_wallets WHERE id = ?`).run(id);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Wallet not found.' });
    return;
  }
  writeAuditLog(req.user!.username, 'smart_money.wallet_delete', String(id));
  res.json({ ok: true });
});

app.get('/api/smart-money/wallets/:id/activity', requireAuth, rateLimit('smart-money', 60, 60_000), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid wallet ID.' });
    return;
  }
  const row = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
  if (!row) {
    res.status(404).json({ error: 'Wallet not found.' });
    return;
  }
  try {
    const activity = await fetchWalletLiveActivity(row.id, row.chain as WalletChain, row.address, row.label);
    persistWalletSnapshot(row.id, row, activity.snapshot);
    const refreshed = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(row.id) as any;
    res.json({ ...activity, wallet: serializeWalletRow(refreshed) });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to inspect live wallet activity.',
    });
  }
});

app.post('/api/smart-money/wallets/refresh-all', requireAuth, rateLimit('smart-money', 20, 60_000), async (_req, res) => {
  const rows = db.prepare(`SELECT * FROM smart_money_wallets ORDER BY id ASC`).all() as any[];
  const warnings: string[] = [];

  // Process in bounded batches of 3 to avoid triggering public RPC rate limits
  for (let i = 0; i < rows.length; i += 3) {
    const batch = rows.slice(i, i + 3);
    await Promise.all(
      batch.map(async (row) => {
        try {
          const act = await fetchWalletLiveActivity(row.id, row.chain as WalletChain, row.address, row.label);
          persistWalletSnapshot(row.id, row, act.snapshot);
          if (act.snapshot.warning) {
            warnings.push(`${row.label}: ${act.snapshot.warning}`);
          }
        } catch (err) {
          warnings.push(`${row.label}: ${err instanceof Error ? err.message : 'refresh error'}`);
        }
      })
    );
  }

  const updated = db
    .prepare(`SELECT * FROM smart_money_wallets ORDER BY COALESCE(last_usd_value, 0) DESC, id ASC`)
    .all() as any[];
  res.json({ wallets: updated.map(serializeWalletRow), warnings, refreshedAt: new Date().toISOString() });
});

// Live Multi-Chain Copy-Trade Signal Detection
app.get('/api/smart-money/signals', requireAuth, (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM smart_money_signals ORDER BY detected_at DESC, confidence_score DESC LIMIT 40`)
    .all() as any[];
  res.json({
    signals: rows.map((r) => ({
      id: r.id,
      signalKey: r.signal_key,
      chain: r.chain,
      symbol: r.symbol,
      walletId: r.wallet_id,
      walletLabel: r.wallet_label,
      action: r.action,
      direction: r.direction,
      notionalUsd: Number(r.notional_usd || 0),
      referencePrice: Number(r.reference_price || 0),
      confidenceScore: Number(r.confidence_score || 50),
      rationale: r.rationale || '',
      txHash: r.tx_hash || '',
      detectedAt: r.detected_at,
    })),
  });
});

app.post('/api/smart-money/signals/detect', requireAuth, rateLimit('smart-money', 25, 60_000), async (_req, res) => {
  try {
    const wallets = db
      .prepare(`SELECT id, label, chain, address, category FROM smart_money_wallets ORDER BY id ASC`)
      .all() as Array<{ id: number; label: string; chain: WalletChain; address: string; category: string }>;

    const result = await detectLiveSmartMoneySignals(wallets);

    const upsert = db.prepare(`
      INSERT INTO smart_money_signals (
        signal_key, chain, symbol, wallet_id, wallet_label, action, direction,
        notional_usd, reference_price, confidence_score, rationale, tx_hash, detected_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(signal_key) DO UPDATE SET
        notional_usd = excluded.notional_usd,
        reference_price = excluded.reference_price,
        confidence_score = excluded.confidence_score,
        rationale = excluded.rationale,
        detected_at = excluded.detected_at
    `);
    const tx = db.transaction(() => {
      for (const s of result.signals) {
        upsert.run(
          s.signalKey,
          s.chain,
          s.symbol,
          s.walletId,
          s.walletLabel,
          s.action,
          s.direction,
          s.notionalUsd,
          s.referencePrice,
          s.confidenceScore,
          s.rationale,
          s.txHash,
          s.detectedAt
        );
      }
    });
    tx();

    const persisted = db
      .prepare(`SELECT * FROM smart_money_signals ORDER BY detected_at DESC, confidence_score DESC LIMIT 40`)
      .all() as any[];

    res.json({
      scannedAt: result.scannedAt,
      checkedChains: result.checkedChains,
      newlyDetected: result.signals.length,
      signals: persisted.map((r) => ({
        id: r.id,
        signalKey: r.signal_key,
        chain: r.chain,
        symbol: r.symbol,
        walletId: r.wallet_id,
        walletLabel: r.wallet_label,
        action: r.action,
        direction: r.direction,
        notionalUsd: Number(r.notional_usd || 0),
        referencePrice: Number(r.reference_price || 0),
        confidenceScore: Number(r.confidence_score || 50),
        rationale: r.rationale || '',
        txHash: r.tx_hash || '',
        detectedAt: r.detected_at,
      })),
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to scan multi-chain smart money signals.',
    });
  }
});

function loadSmartMoneyHistoryFromDb(symbol: string): SmartMoneyHistoryPoint[] {
  const rows = db
    .prepare(
      `SELECT date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct, stablecoin_supply_usd, stablecoin_7d_flow_usd
       FROM smart_money_history WHERE symbol = ? ORDER BY date ASC`
    )
    .all(symbol.toUpperCase()) as any[];
  return rows.map((r) => ({
    date: r.date,
    fundingAprPct: r.funding_apr_pct ?? null,
    topTraderLs: r.top_trader_ls ?? null,
    crowdLs: r.crowd_ls ?? null,
    takerBuyPct: r.taker_buy_pct ?? null,
    stablecoinSupplyUsd: r.stablecoin_supply_usd ?? null,
    stablecoin7dFlowUsd: r.stablecoin_7d_flow_usd ?? null,
  }));
}

async function syncSmartMoneyHistoryToDb(symbol: string) {
  const fetched = await fetchHistoricalSmartMoneySeries(symbol);
  const upsert = db.prepare(`
    INSERT INTO smart_money_history (
      symbol, date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct,
      stablecoin_supply_usd, stablecoin_7d_flow_usd, source, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(symbol, date) DO UPDATE SET
      funding_apr_pct = COALESCE(excluded.funding_apr_pct, smart_money_history.funding_apr_pct),
      top_trader_ls = COALESCE(excluded.top_trader_ls, smart_money_history.top_trader_ls),
      crowd_ls = COALESCE(excluded.crowd_ls, smart_money_history.crowd_ls),
      taker_buy_pct = COALESCE(excluded.taker_buy_pct, smart_money_history.taker_buy_pct),
      stablecoin_supply_usd = COALESCE(excluded.stablecoin_supply_usd, smart_money_history.stablecoin_supply_usd),
      stablecoin_7d_flow_usd = COALESCE(excluded.stablecoin_7d_flow_usd, smart_money_history.stablecoin_7d_flow_usd),
      source = excluded.source,
      updated_at = datetime('now')
  `);
  const sourceLabel = fetched.sources.join(' + ') || 'Live Sync';
  const tx = db.transaction(() => {
    for (const pt of fetched.points) {
      upsert.run(
        fetched.symbol,
        pt.date,
        pt.fundingAprPct,
        pt.topTraderLs,
        pt.crowdLs,
        pt.takerBuyPct,
        pt.stablecoinSupplyUsd,
        pt.stablecoin7dFlowUsd,
        sourceLabel
      );
    }
  });
  tx();

  // Best-effort live spot OHLCV refresh so price bars match real live history dates
  try {
    const liveSpot = await fetchCryptoSpotBars(fetched.symbol, '1d');
    if (liveSpot.ok && liveSpot.bars.length >= 30) {
      storePriceBars(fetched.symbol, '1d', 'forward', liveSpot.bars, liveSpot.providerLabel);
    }
  } catch {
    // Keep cached OHLCV bars if live spot exchange is transiently busy
  }

  return fetched;
}

app.post('/api/smart-money/history/sync', requireAuth, rateLimit('smart-money', 25, 60_000), async (req, res) => {
  const symbolRaw = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : 'BTC-USD';
  if (!/^[A-Z0-9-]{2,16}$/.test(symbolRaw)) {
    res.status(400).json({ error: 'Invalid crypto symbol format.' });
    return;
  }
  try {
    const fetched = await syncSmartMoneyHistoryToDb(symbolRaw);
    res.json({
      symbol: fetched.symbol,
      syncedDays: fetched.points.length,
      sources: fetched.sources,
      warnings: fetched.warnings,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to sync historical smart money series.',
    });
  }
});

const SignalBacktestInputSchema = z.object({
  symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,16}$/).default('BTC-USD'),
  baseTrigger: z.enum(['ema_trend', 'donchian_breakout', 'rsi_pullback', 'smart_money_only']).default('ema_trend'),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default('2024-01-01'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default('2026-12-31'),
  initialCapital: z.number().min(500).max(10_000_000).default(25000),
  positionPctEquity: z.number().min(5).max(100).default(40),
  stopLossPct: z.number().min(1).max(40).default(7),
  takeProfitPct: z.number().min(2).max(150).default(20),
  trailingStopPct: z.number().min(0).max(40).default(8),
  maxHoldBars: z.number().int().min(2).max(180).default(21),
  commissionBps: z.number().min(0).max(100).default(10),
  slippageBps: z.number().min(0).max(150).default(15),
  executionDelayBars: z.number().int().min(1).max(3).default(1),
  maxFundingAprPct: z.number().min(-50).max(200).nullable().default(30),
  minFundingSqueezeBonus: z.boolean().default(true),
  minTopTraderLs: z.number().min(0.3).max(4).nullable().default(null),
  requireTopAboveCrowd: z.boolean().default(false),
  minTakerBuyPct: z.number().min(30).max(80).nullable().default(null),
  requireStablecoinInflow: z.boolean().default(true),
  forceSync: z.boolean().optional().default(false),
});

app.post('/api/smart-money/backtest/signal', requireAuth, rateLimit('smart-money', 30, 60_000), async (req, res) => {
  const parsed = SignalBacktestInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Smart Money backtest input.' });
    return;
  }
  const cfg = parsed.data;
  const symbol = cfg.symbol.includes('-') ? cfg.symbol : `${cfg.symbol}-USD`;

  try {
    let history = loadSmartMoneyHistoryFromDb(symbol);
    let syncSources: string[] = [];
    if (cfg.forceSync || history.length < 30) {
      const synced = await syncSmartMoneyHistoryToDb(symbol);
      syncSources = synced.sources;
      history = loadSmartMoneyHistoryFromDb(symbol);
    }

    const bars = loadPriceBars(symbol, '1d', 'forward');
    const result = runSmartMoneySignalBacktest(bars, history, { ...cfg, symbol });
    res.json({ result, syncSources });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to execute Smart Money signal backtest.',
    });
  }
});

const WalletCopyReplayInputSchema = z.object({
  walletId: z.number().int().positive(),
  symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,16}$/).optional(),
  initialCapital: z.number().min(500).max(10_000_000).default(25000),
  positionPctEquity: z.number().min(5).max(100).default(30),
  stopLossPct: z.number().min(1).max(40).default(7),
  takeProfitPct: z.number().min(2).max(150).default(20),
  trailingStopPct: z.number().min(0).max(40).default(8),
  maxHoldBars: z.number().int().min(2).max(180).default(14),
  executionDelayBars: z.number().int().min(0).max(3).default(1),
  copySlippageBps: z.number().min(0).max(200).default(20),
  commissionBps: z.number().min(0).max(100).default(10),
  minEventUsd: z.number().min(1000).max(50_000_000).default(50000),
  followShorts: z.boolean().default(true),
  mirrorWalletExits: z.boolean().default(true),
});

app.post('/api/smart-money/backtest/wallet-copy', requireAuth, rateLimit('smart-money', 25, 60_000), async (req, res) => {
  const parsed = WalletCopyReplayInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid wallet copy-replay input.' });
    return;
  }
  const d = parsed.data;
  const wallet = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(d.walletId) as any;
  if (!wallet) {
    res.status(404).json({ error: 'Watched wallet not found.' });
    return;
  }

  const defaultSym =
    wallet.chain === 'BTC'
      ? 'BTC-USD'
      : wallet.chain === 'SOL'
      ? 'SOL-USD'
      : wallet.chain === 'BSC'
      ? 'BNB-USD'
      : 'ETH-USD';
  const symbol = d.symbol ? (d.symbol.includes('-') ? d.symbol : `${d.symbol}-USD`) : defaultSym;

  try {
    const extracted = await fetchWalletHistoricalEvents(
      wallet.chain as WalletChain,
      wallet.address,
      wallet.category,
      symbol
    );

    // Ensure up-to-date live OHLCV bars for accurate copy-trade fill replay
    try {
      const liveSpot = await fetchCryptoSpotBars(symbol, '1d');
      if (liveSpot.ok && liveSpot.bars.length >= 30) {
        storePriceBars(symbol, '1d', 'forward', liveSpot.bars, liveSpot.providerLabel);
      }
    } catch {
      // Fallback to local SQLite cache
    }
    const bars = loadPriceBars(symbol, '1d', 'forward');

    const result = runWalletCopyReplayBacktest(bars, extracted.events, {
      walletLabel: wallet.label,
      chain: wallet.chain,
      symbol,
      initialCapital: d.initialCapital,
      positionPctEquity: d.positionPctEquity,
      stopLossPct: d.stopLossPct,
      takeProfitPct: d.takeProfitPct,
      trailingStopPct: d.trailingStopPct,
      maxHoldBars: d.maxHoldBars,
      executionDelayBars: d.executionDelayBars,
      copySlippageBps: d.copySlippageBps,
      commissionBps: d.commissionBps,
      minEventUsd: d.minEventUsd,
      followShorts: d.followShorts,
      mirrorWalletExits: d.mirrorWalletExits,
    });
    result.warnings.push(...extracted.warnings);

    res.json({ result, eventSource: extracted.source, recentEvents: extracted.events.slice(-15).reverse() });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to replay wallet copy-trade history.',
    });
  }
});

// Return clean JSON 404 for unknown API routes instead of falling through to SPA HTML
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// ============================================================================
// VITE / STATIC FRONTEND SERVING
// ============================================================================
function resolveBindConfig(): { port: number; host: string } {
  const args = process.argv.slice(2);
  let cliPort: number | undefined;
  let cliHost: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      const p = Number(args[i + 1]);
      if (Number.isInteger(p) && p > 0) cliPort = p;
    } else if (args[i].startsWith('--port=')) {
      const p = Number(args[i].slice('--port='.length));
      if (Number.isInteger(p) && p > 0) cliPort = p;
    } else if (args[i] === '--host' && args[i + 1]) {
      cliHost = args[i + 1];
    } else if (args[i].startsWith('--host=')) {
      cliHost = args[i].slice('--host='.length);
    }
  }
  const envPort = Number(process.env.PORT);
  const safeEnvPort =
    Number.isInteger(envPort) && envPort > 0 && envPort !== Number(process.env.NGINX_PORT || 8080)
      ? envPort
      : undefined;
  return {
    port: cliPort ?? safeEnvPort ?? 3000,
    host: cliHost || '0.0.0.0',
  };
}

const { port: PORT, host: HOST } = resolveBindConfig();

async function startServer() {
  let viteMiddleware: express.RequestHandler | null = null;
  let viteInitPromise: Promise<void> | null = null;

  if (process.env.NODE_ENV !== 'production') {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    viteInitPromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: !hmrDisabled,
          watch: hmrDisabled ? null : {},
        },
        appType: 'spa',
      });
      viteMiddleware = vite.middlewares;
    })();

    app.use(async (req, res, next) => {
      try {
        if (!viteMiddleware && viteInitPromise) {
          await viteInitPromise;
        }
        if (viteMiddleware) {
          viteMiddleware(req, res, next);
          return;
        }
        next();
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  // Global error handler — returns clean JSON for API errors without leaking stack traces
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const maybeErr = err as { type?: string; status?: number; statusCode?: number; message?: string } | null;
    const isJsonSyntaxError =
      err instanceof SyntaxError && (maybeErr?.status === 400 || maybeErr?.statusCode === 400 || maybeErr?.type === 'entity.parse.failed');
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
  });

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`ApexSwing Lab running at http://localhost:${PORT}`);
    // Let immediate health checks and Vite middleware settle before running background seed
    const seedTimer = setTimeout(() => {
      try {
        ensureSeeded();
      } catch (err) {
        console.error('Background database seeding failed:', err);
      }
    }, 300);
    seedTimer.unref();
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down ApexSwing Lab cleanly...`);
    const forceTimer = setTimeout(() => {
      try {
        db.close();
      } catch {
        // ignore close errors during forced exit
      }
      process.exit(0);
    }, 5000);
    forceTimer.unref();

    httpServer.close(() => {
      try {
        db.close();
      } catch {
        // ignore
      }
      process.exit(0);
    });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  if (viteInitPromise) {
    viteInitPromise.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
    });
  }
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
