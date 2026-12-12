import express from 'express';
import { z } from 'zod';
import { loadPriceBars, storePriceBars, writeAuditLog } from '../db.ts';
import {
  canReadOwned,
  canWriteOwned,
  isAdminUser,
  rateLimit,
  requireAdmin,
  requireAuth,
  type AuthedRequest,
} from '../middleware/auth.ts';
import { incrementMoomooQuota, parseOhlcvCsv } from '../moomooService.ts';
import { fetchCryptoSpotBars } from '../cryptoService.ts';
import { fetchYahooHistoricalBars } from '../yahooService.ts';
import { completeJob, createJob, failJob } from '../services/jobService.ts';
import { csvCell } from '../utils/csv.ts';
import { getUtcDateString } from '../utils/clock.ts';
import type { ProvenanceClass } from '../provenance.ts';
import {
  ensureSymbolExists,
  getDataset,
  listActiveSymbolsWithDatasets,
  listAllEarnings,
  listCorporateActionsBySymbol,
  listDatasetsBySymbol,
  softDeleteSymbol,
  upsertSymbol,
} from '../repositories/marketDataRepo.ts';
import { isCryptoSymbol } from '../../src/quant/cryptoUtils.ts';
import { computeAllIndicators, computeLatestRsRating, validateOHLCVBars } from '../../src/quant/indicators.ts';
import { generateHistoricalBars } from '../../src/quant/marketDataGenerator.ts';
import type { AdjustmentType, OHLCVBar, Timeframe } from '../../src/quant/types.ts';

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
  demoMode: z.boolean().optional().default(false),
});

const DownloadDataSchema = z.object({
  symbol: z.string().trim().toUpperCase().min(1).max(16),
  timeframe: z.enum(['1d', '4h', '1h', '15m', '5m', '1m']).default('1d'),
  adjustment: z.enum(['forward', 'backward', 'unadjusted']).default('forward'),
  provider: z.enum(['moomoo', 'yahoo', 'crypto', 'demo']).default('moomoo'),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default('2019-01-02'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(() => getUtcDateString()),
  demoMode: z.boolean().optional().default(false),
});

export function createMarketDataRouter(): express.Router {
  const router = express.Router();

  router.get('/symbols', requireAuth, (_req, res) => {
    const spyBars = loadPriceBars('SPY', '1d', 'forward');
    const btcBars = loadPriceBars('BTC-USD', '1d', 'forward');
    const earningsRows = listAllEarnings();
    const earningsMap = new Map(earningsRows.map((e) => [e.symbol.toUpperCase(), e]));
    const todayMs = Date.parse(new Date().toISOString().slice(0, 10));

    const rows = listActiveSymbolsWithDatasets().map((r: any) => {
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

  router.post('/symbols', requireAuth, (req: AuthedRequest, res) => {
    const parsed = AddSymbolSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid symbol' });
      return;
    }
    const { symbol, name, leverage_factor, demoMode } = parsed.data;
    const cryptoFlag = parsed.data.asset_class === 'Crypto' || isCryptoSymbol(symbol);
    const resolvedClass = cryptoFlag ? 'Crypto' : parsed.data.asset_class;
    const exchange = cryptoFlag ? 'CRYPTO' : 'US';
    upsertSymbol(
      symbol,
      name || (cryptoFlag ? `${symbol} (Spot Crypto)` : `${symbol} US Equity`),
      resolvedClass,
      exchange,
      leverage_factor
    );

    let barCount = 0;
    let provenanceClass: ProvenanceClass | null = null;
    let contentDigest: string | null = null;
    if (demoMode) {
      const bars = generateHistoricalBars(symbol, '1d', '2019-01-02', '2026-12-01', 'forward');
      const stored = storePriceBars(
        symbol,
        '1d',
        'forward',
        bars,
        'SYNTHETIC (generated demo data)',
        isAdminUser(req.user) ? null : req.user!.id,
        {
          provenanceClass: 'SYNTHETIC',
          isQuarantined: true,
          sourceArtifact: 'marketDataGenerator:explicit_demo',
        }
      );
      barCount = bars.length;
      provenanceClass = stored.provenanceClass;
      contentDigest = stored.contentDigest;
    }
    writeAuditLog(req.user!.username, 'symbols.add', symbol, { asset_class: resolvedClass, demoMode, barCount });

    res.status(201).json({ symbol, barCount, provenanceClass, contentDigest });
  });

  router.delete('/symbols/:symbol', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const symbol = String(req.params.symbol || '').toUpperCase();
    softDeleteSymbol(symbol);
    writeAuditLog(req.user!.username, 'symbols.delete', symbol, {});
    res.json({ ok: true, symbol });
  });

  router.post('/data/download', requireAuth, rateLimit('data', 40, 60_000), async (req: AuthedRequest, res) => {
    const parsed = DownloadDataSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid download parameters' });
      return;
    }
    const { symbol, timeframe, adjustment, provider, startDate, endDate, demoMode } = parsed.data;
    const job = createJob('download', `Sync ${symbol} (${timeframe}, ${adjustment})`, req.user!.id, {
      symbol,
      timeframe,
      adjustment,
      provider,
    });

    let bars: OHLCVBar[] | null = null;
    let providerLabel = '';
    let liveSource = false;
    let provenanceClass: ProvenanceClass = 'SYNTHETIC';
    let failureReason: string | undefined;

    if (provider === 'demo') {
      bars = generateHistoricalBars(symbol, timeframe as Timeframe, startDate, endDate, adjustment as AdjustmentType);
      providerLabel = 'SYNTHETIC (generated demo data)';
      provenanceClass = 'SYNTHETIC';
    } else if (provider === 'crypto') {
      const cryptoRes = await fetchCryptoSpotBars(symbol, timeframe as Timeframe);
      if (cryptoRes.ok && cryptoRes.bars.length >= 5) {
        bars = cryptoRes.bars;
        providerLabel = cryptoRes.providerLabel;
        liveSource = true;
        provenanceClass = 'REAL';
      } else {
        const yahooFallback = await fetchYahooHistoricalBars(symbol, timeframe as Timeframe, adjustment as AdjustmentType);
        if (yahooFallback.ok && yahooFallback.bars.length >= 5) {
          bars = yahooFallback.bars;
          providerLabel = yahooFallback.providerLabel;
          liveSource = true;
          provenanceClass = 'REAL';
        } else {
          failureReason = cryptoRes.warning || yahooFallback.warning || 'Live crypto & Yahoo market data providers are unavailable.';
        }
      }
    } else if (provider === 'yahoo') {
      const yahoo = await fetchYahooHistoricalBars(symbol, timeframe as Timeframe, adjustment as AdjustmentType);
      if (yahoo.ok && yahoo.bars.length >= 5) {
        bars = yahoo.bars;
        providerLabel = yahoo.providerLabel;
        liveSource = true;
        provenanceClass = 'REAL';
      } else if (isCryptoSymbol(symbol)) {
        const cryptoFallback = await fetchCryptoSpotBars(symbol, timeframe as Timeframe);
        if (cryptoFallback.ok && cryptoFallback.bars.length >= 5) {
          bars = cryptoFallback.bars;
          providerLabel = cryptoFallback.providerLabel;
          liveSource = true;
          provenanceClass = 'REAL';
        } else {
          failureReason = yahoo.warning || cryptoFallback.warning || 'Live Yahoo and crypto market data providers are unavailable.';
        }
      } else {
        failureReason = yahoo.warning || 'Live Yahoo Finance provider is unavailable.';
      }
    } else {
      failureReason =
        'Moomoo live historical K-line download is unavailable. Use Yahoo, Crypto Spot, CSV import, or explicitly enable demoMode to generate synthetic demo bars.';
    }

    if (!bars) {
      if (!demoMode) {
        failJob(job, failureReason || 'Upstream market data provider unavailable.', 'PROVIDER_UNAVAILABLE');
        writeAuditLog(req.user!.username, 'data.download_failed', symbol, {
          timeframe,
          adjustment,
          provider,
          error: failureReason,
        });
        res.status(503).json({
          error: failureReason || 'Upstream market data provider unavailable. Silent synthetic fallback is disabled.',
          provider,
          liveSource: false,
          job,
        });
        return;
      }
      bars = generateHistoricalBars(symbol, timeframe as Timeframe, startDate, endDate, adjustment as AdjustmentType);
      providerLabel = 'SYNTHETIC (explicit demo fallback)';
      provenanceClass = 'SYNTHETIC';
      if (provider === 'moomoo') incrementMoomooQuota(1);
    }

    const stored = storePriceBars(
      symbol,
      timeframe as Timeframe,
      adjustment as AdjustmentType,
      bars,
      providerLabel,
      isAdminUser(req.user) ? null : req.user!.id,
      {
        provenanceClass,
        isQuarantined: provenanceClass !== 'REAL',
        retrievedAt: new Date().toISOString(),
        sourceArtifact: liveSource ? `provider:${provider}` : 'marketDataGenerator:explicit_demo',
      }
    );

    completeJob(job, { symbol, bars: bars.length, provenanceClass: stored.provenanceClass });

    const quality = validateOHLCVBars(symbol, timeframe as Timeframe, adjustment as AdjustmentType, bars);
    writeAuditLog(req.user!.username, 'data.download', symbol, {
      timeframe,
      adjustment,
      provider,
      liveSource,
      provenanceClass: stored.provenanceClass,
      bars: bars.length,
    });

    res.json({
      job,
      quality,
      providerLabel,
      liveSource,
      provenanceClass: stored.provenanceClass,
      isQuarantined: stored.provenanceClass !== 'REAL',
      contentDigest: stored.contentDigest,
      retrievedAt: stored.retrievedAt,
      fallbackNote: failureReason,
    });
  });

  router.post('/data/import-csv', requireAuth, (req: AuthedRequest, res) => {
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
    ensureSymbolExists(
      parsed.data.symbol,
      `${parsed.data.symbol} (CSV Imported)`,
      cryptoFlag ? 'Crypto' : 'Equity',
      cryptoFlag ? 'CRYPTO' : 'US'
    );

    const existingDs = getDataset(
      parsed.data.symbol,
      parsed.data.timeframe as Timeframe,
      parsed.data.adjustment as AdjustmentType
    );
    if (existingDs && !canWriteOwned(req.user, existingDs.owner_user_id) && existingDs.owner_user_id !== null) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to overwrite this dataset.' });
      return;
    }

    const stored = storePriceBars(
      parsed.data.symbol,
      parsed.data.timeframe as Timeframe,
      parsed.data.adjustment as AdjustmentType,
      bars,
      'CSVProvider',
      isAdminUser(req.user) ? null : req.user!.id,
      {
        provenanceClass: 'REAL',
        isQuarantined: false,
        retrievedAt: new Date().toISOString(),
        sourceArtifact: 'csv_upload',
      }
    );
    const quality = validateOHLCVBars(
      parsed.data.symbol,
      parsed.data.timeframe as Timeframe,
      parsed.data.adjustment as AdjustmentType,
      bars
    );
    res.json({
      importedCount: bars.length,
      parseWarnings: errors,
      quality,
      provenanceClass: stored.provenanceClass,
      contentDigest: stored.contentDigest,
      retrievedAt: stored.retrievedAt,
    });
  });

  router.get('/data/status/:symbol', requireAuth, (req: AuthedRequest, res) => {
    const symbol = String(req.params.symbol || '').toUpperCase();
    const datasets = listDatasetsBySymbol(symbol)
      .filter((d) => canReadOwned(req.user, d.owner_user_id))
      .map((d: any) => ({ ...d, warnings: JSON.parse(d.warnings_json || '[]') }));
    const actions = listCorporateActionsBySymbol(symbol);
    res.json({ symbol, datasets, corporateActions: actions });
  });

  router.get('/data/candles', requireAuth, (req: AuthedRequest, res) => {
    const symbol = String(req.query.symbol || 'SOXL').toUpperCase();
    const timeframe = String(req.query.timeframe || '1d') as Timeframe;
    const adjustment = String(req.query.adjustment || 'forward') as AdjustmentType;
    const limit = Math.min(2000, Math.max(30, Number(req.query.limit) || 260));

    const dsRow = getDataset(symbol, timeframe, adjustment);
    if (dsRow && !canReadOwned(req.user, dsRow.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this dataset.' });
      return;
    }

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
    const dataset = getDataset(symbol, timeframe, adjustment);
    const corporateActions = listCorporateActionsBySymbol(symbol);

    res.json({ symbol, timeframe, adjustment, quality, dataset, corporateActions, candles });
  });

  router.get('/data/export-csv', requireAuth, (req: AuthedRequest, res) => {
    const symbol = String(req.query.symbol || 'SOXL').toUpperCase();
    const timeframe = String(req.query.timeframe || '1d') as Timeframe;
    const adjustment = String(req.query.adjustment || 'forward') as AdjustmentType;
    const dsRow = getDataset(symbol, timeframe, adjustment);
    if (dsRow && !canReadOwned(req.user, dsRow.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to export this dataset.' });
      return;
    }
    const provClass = dsRow?.provenance_class || 'UNKNOWN';
    const bars = loadPriceBars(symbol, timeframe, adjustment);
    const lines = [
      `# provenance_class=${provClass} provider=${dsRow?.provider || 'unknown'} quarantined=${dsRow?.is_quarantined ? 1 : 0} content_digest=${dsRow?.content_digest || ''} retrieved_at=${dsRow?.retrieved_at || ''}`,
      'timestamp,open,high,low,close,volume',
      ...bars.map((b) => [b.timestamp, b.open, b.high, b.low, b.close, b.volume].map(csvCell).join(',')),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('X-Data-Provenance', provClass);
    res.setHeader('Content-Disposition', `attachment; filename="${symbol}_${timeframe}_${adjustment}.csv"`);
    res.send(lines.join('\n'));
  });

  return router;
}
