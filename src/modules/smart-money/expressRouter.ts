/**
 * Portable Crypto & Memecoin Smart Money Module — Drop-in Express Router
 *
 * Mount onto ANY Express app in 1 line:
 *   import { createSmartMoneyRouter } from './src/modules/smart-money';
 *   app.use('/api/smart-money', createSmartMoneyRouter());
 *
 * Works out of the box with zero DB (InMemorySmartMoneyStorage + live Coinbase 1D OHLCV fallback),
 * or plug in SQLite/Postgres via `storage` and custom OHLCV loaders via `loadPriceBars`.
 */
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { runSmartMoneySignalBacktest, runWalletCopyReplayBacktest } from './backtester.ts';
import {
  detectLiveSmartMoneySignals,
  fetchHistoricalSmartMoneySeries,
  fetchMemecoinRadar,
  fetchOnChainFlows,
  fetchSmartMoneyRadar,
  fetchWalletHistoricalEvents,
  fetchWalletLiveActivity,
  fetchWhaleTape,
  isValidWalletAddress,
} from './services.ts';
import { InMemorySmartMoneyStorage } from './storage.ts';
import type { OHLCVBar, SmartMoneyStorageAdapter, WalletChain } from './types.ts';
import { roundPrice } from './utils.ts';

export interface CreateSmartMoneyRouterOptions {
  /** Persistence adapter (defaults to zero-DB InMemorySmartMoneyStorage) */
  storage?: SmartMoneyStorageAdapter;
  /** Optional historical 1D OHLCV bar loader (defaults to live Coinbase Exchange 1D candle fetch) */
  loadPriceBars?: (symbol: string) => Promise<OHLCVBar[]> | OHLCVBar[];
  /** Optional hook called during history sync / wallet replay to refresh host OHLCV cache */
  onRefreshSpotBars?: (symbol: string) => Promise<void> | void;
  /** Optional audit logging callback */
  onAudit?: (req: Request, action: string, target: string, meta?: Record<string, unknown>) => void;
  /** Optional custom rate limiter factory */
  rateLimitMiddleware?: (key: string, maxRequests: number, windowMs: number) => RequestHandler;
}

const SmartWalletCreateSchema = z.object({
  label: z.string().trim().min(2).max(80),
  chain: z.enum(['BTC', 'ETH', 'BASE', 'ARB', 'BSC', 'SOL', 'HYPERLIQUID']),
  address: z.string().trim().min(20).max(80),
  category: z
    .enum(['Whale', 'Exchange Reserve', 'Market Maker', 'Smart Trader', 'Fund / Treasury', 'Custom'])
    .default('Whale'),
  notes: z.string().trim().max(300).default(''),
  syncNow: z.boolean().optional().default(true),
});

const SmartWalletUpdateSchema = z.object({
  label: z.string().trim().min(2).max(80).optional(),
  category: z
    .enum(['Whale', 'Exchange Reserve', 'Market Maker', 'Smart Trader', 'Fund / Treasury', 'Custom'])
    .optional(),
  notes: z.string().trim().max(300).optional(),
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

function createBuiltInRateLimiter(key: string, maxRequests: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'local';
    const bucketKey = `${key}:${ip}`;
    const now = Date.now();
    const cur = hits.get(bucketKey);
    if (!cur || now > cur.resetAt) {
      hits.set(bucketKey, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (cur.count >= maxRequests) {
      res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and retry.' });
      return;
    }
    cur.count += 1;
    next();
  };
}

/**
 * Built-in zero-key Coinbase Exchange 1D OHLCV fetcher used as default
 * when the portable router is mounted standalone without a host market DB.
 */
async function fetchStandaloneCoinbaseDailyBars(symbol: string): Promise<OHLCVBar[]> {
  const pair = symbol.includes('-') ? symbol.toUpperCase() : `${symbol.toUpperCase()}-USD`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(
      `https://api.exchange.coinbase.com/products/${encodeURIComponent(pair)}/candles?granularity=86400`,
      {
        signal: controller.signal,
        headers: { Accept: 'application/json', 'User-Agent': 'SmartMoneyModule/1.0' },
      }
    );
    if (!res.ok) return [];
    const rows = (await res.json()) as Array<[number, number, number, number, number, number]>;
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((r) => Array.isArray(r) && r.length >= 6 && Number(r[4]) > 0)
      .map((r) => ({
        timestamp: new Date(Number(r[0]) * 1000).toISOString().slice(0, 10),
        low: roundPrice(Number(r[1])),
        high: roundPrice(Number(r[2])),
        open: roundPrice(Number(r[3])),
        close: roundPrice(Number(r[4])),
        volume: Number(r[5]) || 0,
      }))
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function createSmartMoneyRouter(options: CreateSmartMoneyRouterOptions = {}): express.Router {
  const router = express.Router();
  const storage: SmartMoneyStorageAdapter = options.storage ?? new InMemorySmartMoneyStorage(true);
  const limit = options.rateLimitMiddleware ?? createBuiltInRateLimiter;
  const loadBars = options.loadPriceBars ?? fetchStandaloneCoinbaseDailyBars;
  const audit = options.onAudit;

  router.get('/radar', limit('smart-money', 60, 60_000), async (req, res) => {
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

  router.get('/memecoins', limit('smart-money', 60, 60_000), async (req, res) => {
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

  router.get('/whale-tape', limit('smart-money', 90, 60_000), async (req, res) => {
    try {
      const symbol =
        typeof req.query.symbol === 'string' && req.query.symbol.trim() ? req.query.symbol.trim() : 'BTC-USD';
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

  router.get('/flows', limit('smart-money', 45, 60_000), async (_req, res) => {
    try {
      const flows = await fetchOnChainFlows();
      res.json(flows);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to fetch live DeFiLlama capital flows.',
      });
    }
  });

  router.get('/wallets', async (_req, res) => {
    const wallets = await storage.listWallets();
    res.json({ wallets });
  });

  router.post('/wallets', limit('smart-money', 30, 60_000), async (req, res) => {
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
      let wallet = await storage.createWallet({
        label: d.label,
        chain: d.chain,
        address: d.address,
        category: d.category,
        notes: d.notes,
      });

      if (d.syncNow) {
        try {
          const activity = await fetchWalletLiveActivity(wallet.id, d.chain, d.address, d.label);
          const refreshed = await storage.saveWalletSnapshot(wallet.id, activity.snapshot);
          if (refreshed) wallet = refreshed;
        } catch {
          // Keep newly added wallet saved even if upstream explorer is transiently busy
        }
      }

      audit?.(req, 'smart_money.wallet_add', String(wallet.id), { chain: d.chain, label: d.label });
      res.status(201).json({ wallet });
    } catch (err: any) {
      if (String(err?.message || '').includes('UNIQUE')) {
        res.status(409).json({ error: 'This wallet address is already in your watchlist for that chain.' });
        return;
      }
      res.status(500).json({ error: 'Unable to save wallet.' });
    }
  });

  router.patch('/wallets/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid wallet ID.' });
      return;
    }
    const parsed = SmartWalletUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update input.' });
      return;
    }
    const updated = await storage.updateWallet(id, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Wallet not found.' });
      return;
    }
    res.json({ wallet: updated });
  });

  router.delete('/wallets/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid wallet ID.' });
      return;
    }
    const removed = await storage.deleteWallet(id);
    if (!removed) {
      res.status(404).json({ error: 'Wallet not found.' });
      return;
    }
    audit?.(req, 'smart_money.wallet_delete', String(id));
    res.json({ ok: true });
  });

  router.get('/wallets/:id/activity', limit('smart-money', 60, 60_000), async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid wallet ID.' });
      return;
    }
    const wallet = await storage.getWallet(id);
    if (!wallet) {
      res.status(404).json({ error: 'Wallet not found.' });
      return;
    }
    try {
      const activity = await fetchWalletLiveActivity(wallet.id, wallet.chain as WalletChain, wallet.address, wallet.label);
      const refreshed = (await storage.saveWalletSnapshot(wallet.id, activity.snapshot)) ?? wallet;
      res.json({ ...activity, wallet: refreshed });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to inspect live wallet activity.',
      });
    }
  });

  router.post('/wallets/refresh-all', limit('smart-money', 20, 60_000), async (_req, res) => {
    const rows = await storage.listWallets();
    const warnings: string[] = [];

    for (let i = 0; i < rows.length; i += 3) {
      const batch = rows.slice(i, i + 3);
      await Promise.all(
        batch.map(async (row) => {
          try {
            const act = await fetchWalletLiveActivity(row.id, row.chain as WalletChain, row.address, row.label);
            await storage.saveWalletSnapshot(row.id, act.snapshot);
            if (act.snapshot.warning) {
              warnings.push(`${row.label}: ${act.snapshot.warning}`);
            }
          } catch (err) {
            warnings.push(`${row.label}: ${err instanceof Error ? err.message : 'refresh error'}`);
          }
        })
      );
    }

    const updated = await storage.listWallets();
    res.json({ wallets: updated, warnings, refreshedAt: new Date().toISOString() });
  });

  router.get('/signals', async (_req, res) => {
    const signals = await storage.listSignals(40);
    res.json({ signals });
  });

  router.post('/signals/detect', limit('smart-money', 25, 60_000), async (_req, res) => {
    try {
      const wallets = await storage.listWallets();
      const result = await detectLiveSmartMoneySignals(
        wallets.map((w) => ({
          id: w.id,
          label: w.label,
          chain: w.chain,
          address: w.address,
          category: w.category,
        }))
      );
      const persisted = await storage.upsertSignals(result.signals);
      res.json({
        scannedAt: result.scannedAt,
        checkedChains: result.checkedChains,
        newlyDetected: result.signals.length,
        signals: persisted,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to scan multi-chain smart money signals.',
      });
    }
  });

  async function syncHistory(symbolRaw: string) {
    const fetched = await fetchHistoricalSmartMoneySeries(symbolRaw);
    const sourceLabel = fetched.sources.join(' + ') || 'Live Sync';
    await storage.upsertHistory(fetched.symbol, fetched.points, sourceLabel);
    if (options.onRefreshSpotBars) {
      try {
        await options.onRefreshSpotBars(fetched.symbol);
      } catch {
        // Keep cached OHLCV bars if live spot exchange is transiently busy
      }
    }
    return fetched;
  }

  router.post('/history/sync', limit('smart-money', 25, 60_000), async (req, res) => {
    const symbolRaw = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : 'BTC-USD';
    if (!/^[A-Z0-9-]{2,16}$/.test(symbolRaw)) {
      res.status(400).json({ error: 'Invalid crypto symbol format.' });
      return;
    }
    try {
      const fetched = await syncHistory(symbolRaw);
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

  router.post('/backtest/signal', limit('smart-money', 30, 60_000), async (req, res) => {
    const parsed = SignalBacktestInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Smart Money backtest input.' });
      return;
    }
    const cfg = parsed.data;
    const symbol = cfg.symbol.includes('-') ? cfg.symbol : `${cfg.symbol}-USD`;

    try {
      let history = await storage.loadHistory(symbol);
      let syncSources: string[] = [];
      if (cfg.forceSync || history.length < 30) {
        const synced = await syncHistory(symbol);
        syncSources = synced.sources;
        history = await storage.loadHistory(symbol);
      }

      const bars = await loadBars(symbol);
      const result = runSmartMoneySignalBacktest(bars, history, { ...cfg, symbol });
      res.json({ result, syncSources });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to execute Smart Money signal backtest.',
      });
    }
  });

  router.post('/backtest/wallet-copy', limit('smart-money', 25, 60_000), async (req, res) => {
    const parsed = WalletCopyReplayInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid wallet copy-replay input.' });
      return;
    }
    const d = parsed.data;
    const wallet = await storage.getWallet(d.walletId);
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

      if (options.onRefreshSpotBars) {
        try {
          await options.onRefreshSpotBars(symbol);
        } catch {
          // Fallback to local cache
        }
      }
      const bars = await loadBars(symbol);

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

      res.json({
        result: { ...result, warnings: [...extracted.warnings, ...result.warnings] },
        eventSource: extracted.source,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to execute wallet copy-trade replay.',
      });
    }
  });

  return router;
}
