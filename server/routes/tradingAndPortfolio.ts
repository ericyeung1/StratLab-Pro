import express from 'express';
import { z } from 'zod';
import { db, loadPriceBars, writeAuditLog } from '../db.ts';
import { getProviderStatuses } from '../aiService.ts';
import { getMoomooStatus } from '../moomooService.ts';
import { canReadOwned, canWriteOwned, rateLimit, requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import { evaluateDatasetProvenance } from '../services/provenanceGate.ts';
import { syncAndEnrichOpenPaperOrders } from '../services/paperMarkService.ts';
import { floorQty, isCryptoSymbol, isCryptoUniverse, roundPrice } from '../../src/quant/cryptoUtils.ts';
import { computeAllIndicators, computeLatestRsRating, computeSMA } from '../../src/quant/indicators.ts';
import { simulatePortfolioRisk } from '../../src/quant/optimizationAndValidation.ts';
import { runPortfolioBlend } from '../../src/quant/portfolioCombiner.ts';
import { parseAndValidateStrategy } from '../../src/quant/strategySchema.ts';
import type { OHLCVBar } from '../../src/quant/types.ts';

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
    const slip = (Math.abs(t.actual_entry - t.planned_entry) / Math.max(0.01, t.planned_entry)) * 100;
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
          topMistake
            ? ` Most frequent recurring mistake: "${topMistake}" (${recurringMistakes[0].count}x).`
            : ' Zero recurring execution mistakes tagged.'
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

export function createTradingAndPortfolioRouter(): express.Router {
  const router = express.Router();

  // DASHBOARD SUMMARY
  router.get('/dashboard', requireAuth, async (req: AuthedRequest, res) => {
    const moomoo = await getMoomooStatus();
    const symbols = (
      db
        .prepare(
          `SELECT s.symbol, s.name, s.asset_class, s.leverage_factor,
                  d.timeframe, d.adjustment, d.provider, d.bar_count, d.start_date, d.end_date, d.missing_bars, d.warnings_json, d.last_updated, d.owner_user_id,
                  d.provenance_class, d.is_quarantined, d.retrieved_at, d.content_digest
           FROM symbols s
           LEFT JOIN datasets d ON d.symbol = s.symbol AND d.timeframe = '1d' AND d.adjustment = 'forward'
           WHERE s.is_deleted = 0
           ORDER BY s.symbol ASC`
        )
        .all() as any[]
    ).filter((s) => canReadOwned(req.user, s.owner_user_id));

    const recentBacktests = (
      db
        .prepare(
          `SELECT b.id, b.strategy_id, b.owner_user_id, st.owner_user_id as strategy_owner_id, st.name as strategy_name, b.symbols_json, b.start_date, b.end_date,
                  b.initial_capital, b.metrics_json, b.reproducibility_hash, b.provenance_class, b.is_demo_run, b.provenance_warning, b.created_at
           FROM backtest_runs b
           JOIN strategies st ON st.id = b.strategy_id
           ORDER BY b.created_at DESC
           LIMIT 25`
        )
        .all() as any[]
    )
      .filter((r) => canReadOwned(req.user, r.owner_user_id ?? r.strategy_owner_id))
      .slice(0, 6)
      .map((r: any) => ({
        ...r,
        symbols: JSON.parse(r.symbols_json),
        metrics: JSON.parse(r.metrics_json),
      }));

    const strategies = (
      db
        .prepare(
          `SELECT id, strategy_key, name, thesis, status, universe_json, timeframe, current_version, updated_at, owner_user_id
           FROM strategies
           WHERE is_archived = 0
           ORDER BY updated_at DESC`
        )
        .all() as any[]
    )
      .filter((s) => canReadOwned(req.user, s.owner_user_id))
      .map((s: any) => ({ ...s, universe: JSON.parse(s.universe_json) }));

    const rawPaperOrders = (
      db
        .prepare(`SELECT * FROM paper_orders WHERE status = 'OPEN' ORDER BY entry_date DESC`)
        .all() as any[]
    ).filter((p) => canReadOwned(req.user, p.owner_user_id));
    const paperOrders = await syncAndEnrichOpenPaperOrders(rawPaperOrders);

    const settings = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;
    const equity = Number(settings?.default_initial_capital || 25000);
    const openRiskDollar = paperOrders.reduce((s, p) => s + Number(p.stop_risk_dollar || 0), 0);
    const openNotional = paperOrders.reduce((s, p) => s + Number(p.current_price) * Number(p.shares), 0);
    const unrealizedPnl = paperOrders.reduce((s, p) => s + Number(p.unrealized_pnl || 0), 0);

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

  // RISK SIMULATOR
  router.post('/risk/simulate', requireAuth, (req, res) => {
    const parsed = RiskSimSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid risk input' });
      return;
    }
    res.json(simulatePortfolioRisk(parsed.data));
  });

  router.get('/risk/position-size', requireAuth, (req, res) => {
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

  router.get('/risk/portfolio', requireAuth, async (req: AuthedRequest, res) => {
    const rawPaperOrders = (
      db.prepare(`SELECT * FROM paper_orders WHERE status = 'OPEN'`).all() as any[]
    ).filter((p) => canReadOwned(req.user, p.owner_user_id));
    const paperOrders = await syncAndEnrichOpenPaperOrders(rawPaperOrders);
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
        markSource: p.mark_source,
      })),
    });
  });

  // TRADE JOURNAL
  router.get('/journal/trades', requireAuth, (req: AuthedRequest, res) => {
    const rows = (
      db
        .prepare(`SELECT * FROM journal_trades WHERE is_deleted = 0 ORDER BY entry_time DESC`)
        .all() as any[]
    )
      .filter((r) => canReadOwned(req.user, r.owner_user_id))
      .map((r: any) => ({
        ...r,
        mistakes: JSON.parse(r.mistakes_json || '[]'),
      }));
    res.json({ trades: rows, summary: computeJournalStats(rows) });
  });

  router.get('/journal/summary', requireAuth, (req: AuthedRequest, res) => {
    const rows = (
      db
        .prepare(`SELECT * FROM journal_trades WHERE is_deleted = 0 ORDER BY entry_time DESC`)
        .all() as any[]
    )
      .filter((r) => canReadOwned(req.user, r.owner_user_id))
      .map((r: any) => ({ ...r, mistakes: JSON.parse(r.mistakes_json || '[]') }));
    res.json(computeJournalStats(rows));
  });

  router.post('/journal/trades', requireAuth, (req: AuthedRequest, res) => {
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
           strategy_name, setup_tag, notes, emotions, mistakes_json, realized_pnl, r_multiple, owner_user_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        Number(rMultiple.toFixed(2)),
        req.user!.id
      );

    writeAuditLog(req.user!.username, 'journal.create', String(ins.lastInsertRowid), { symbol: d.symbol });
    res
      .status(201)
      .json({ id: Number(ins.lastInsertRowid), realized_pnl: Number(realizedPnl.toFixed(2)), r_multiple: Number(rMultiple.toFixed(2)) });
  });

  router.put('/journal/trades/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT id, owner_user_id FROM journal_trades WHERE id = ? AND is_deleted = 0`).get(id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Journal trade not found.' });
      return;
    }
    if (!canWriteOwned(req.user, existing.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to edit this journal trade.' });
      return;
    }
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

  router.delete('/journal/trades/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT id, owner_user_id FROM journal_trades WHERE id = ?`).get(id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Journal trade not found.' });
      return;
    }
    if (!canWriteOwned(req.user, existing.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to delete this journal trade.' });
      return;
    }
    db.prepare(`UPDATE journal_trades SET is_deleted = 1, updated_at = datetime('now') WHERE id = ?`).run(id);
    res.json({ ok: true });
  });

  router.post('/journal/import', requireAuth, (req: AuthedRequest, res) => {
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

  // DAILY SIGNAL SCANNER
  router.post('/scanner/run', requireAuth, (req: AuthedRequest, res) => {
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
              `SELECT s.id, s.name, s.status, s.universe_json, s.owner_user_id,
                      (SELECT spec_yaml FROM strategy_versions v WHERE v.strategy_id = s.id ORDER BY version_number DESC LIMIT 1) as latest_yaml
               FROM strategies s WHERE s.is_archived = 0 AND s.id IN (${parsed.data.strategyIds.map(() => '?').join(',')})`
            )
            .all(...parsed.data.strategyIds)
        : db
            .prepare(
              `SELECT s.id, s.name, s.status, s.universe_json, s.owner_user_id,
                      (SELECT spec_yaml FROM strategy_versions v WHERE v.strategy_id = s.id ORDER BY version_number DESC LIMIT 1) as latest_yaml
               FROM strategies s WHERE s.is_archived = 0 ORDER BY s.updated_at DESC`
            )
            .all()
    ).filter((s: any) => canReadOwned(req.user, s.owner_user_id)) as Array<{ id: number; name: string; status: string; universe_json: string; owner_user_id: number | null; latest_yaml: string }>;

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
            const ratio = longSum > 0 ? shortSum / 5 / (longSum / 20) : 99;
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
          scorePct === 100 ? 'ENTRY' : scorePct >= 50 ? 'WATCH' : exitTriggered ? 'EXIT' : 'NEUTRAL';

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

  // EARNINGS CALENDAR
  router.get('/earnings', requireAuth, (_req, res) => {
    const rows = db
      .prepare(`SELECT id, symbol, earnings_date, timing, notes, updated_at FROM earnings_calendar ORDER BY earnings_date ASC`)
      .all();
    res.json({ earnings: rows });
  });

  router.post('/earnings', requireAuth, (req: AuthedRequest, res) => {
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

  router.delete('/earnings/:symbol', requireAuth, (req: AuthedRequest, res) => {
    const sym = String(req.params.symbol || '').trim().toUpperCase();
    if (!/^[A-Z0-9.-]{1,16}$/.test(sym)) {
      res.status(400).json({ error: 'Invalid symbol' });
      return;
    }
    db.prepare(`DELETE FROM earnings_calendar WHERE symbol = ?`).run(sym);
    writeAuditLog(req.user!.username, 'earnings.delete', sym, {});
    res.json({ ok: true });
  });

  // MULTI-STRATEGY PORTFOLIO COMBINER
  router.post('/portfolio/combine', requireAuth, (req: AuthedRequest, res) => {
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
          `SELECT s.id, s.name, s.owner_user_id, sv.spec_yaml
           FROM strategies s
           JOIN strategy_versions sv ON sv.strategy_id = s.id AND sv.version_number = s.current_version
           WHERE s.id = ?`
        )
        .get(alloc.strategyId) as { id: number; name: string; owner_user_id: number | null; spec_yaml: string } | undefined;
      if (!st || !canReadOwned(req.user, st.owner_user_id)) continue;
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
    const provGate = evaluateDatasetProvenance(allSelectedSyms, '1d', 'forward', Boolean((d as any).allowDemoData));
    if (!provGate.ok) {
      res.status(400).json({ error: provGate.error });
      return;
    }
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

  // PAPER ORDERS
  router.get('/paper-orders', requireAuth, async (req: AuthedRequest, res) => {
    const rows = (
      db
        .prepare(`SELECT * FROM paper_orders ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, entry_date DESC, id DESC`)
        .all() as any[]
    ).filter((r) => canReadOwned(req.user, r.owner_user_id));

    const enriched = await syncAndEnrichOpenPaperOrders(rows, false);
    res.json({
      orders: enriched,
      liveTradingEnabled: false,
      marksSyncedAt: new Date().toISOString(),
    });
  });

  router.post('/paper-orders/sync-marks', requireAuth, rateLimit('paper-sync', 30, 60_000), async (req: AuthedRequest, res) => {
    const rows = (
      db
        .prepare(`SELECT * FROM paper_orders ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, entry_date DESC, id DESC`)
        .all() as any[]
    ).filter((r) => canReadOwned(req.user, r.owner_user_id));

    const enriched = await syncAndEnrichOpenPaperOrders(rows, true);
    const syncedCount = enriched.filter((o) => o.status === 'OPEN' && o.mark_source?.includes('Live')).length;

    res.json({
      orders: enriched,
      syncedCount,
      syncedAt: new Date().toISOString(),
      liveTradingEnabled: false,
    });
  });

  router.post('/paper-orders', requireAuth, (req: AuthedRequest, res) => {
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
        `INSERT INTO paper_orders (symbol, direction, strategy_name, entry_date, entry_price, current_price, shares, stop_price, target_price, leverage_factor, status, owner_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`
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
        d.leverage_factor,
        req.user!.id
      );
    writeAuditLog(req.user!.username, 'paper_order.create', d.symbol, { shares: d.shares, entry: d.entry_price });
    res.status(201).json({ id: Number(result.lastInsertRowid), liveTradingEnabled: false });
  });

  router.patch('/paper-orders/:id', requireAuth, (req: AuthedRequest, res) => {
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
    if (!canWriteOwned(req.user, existing.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to edit this paper order.' });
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

  router.post('/paper-orders/:id/close-to-journal', requireAuth, (req: AuthedRequest, res) => {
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
    if (!canWriteOwned(req.user, po.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to close this paper position.' });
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
          strategy_name, setup_tag, notes, emotions, mistakes_json, realized_pnl, r_multiple, owner_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        Number(rMultiple.toFixed(2)),
        req.user!.id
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

  router.delete('/paper-orders/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT id, owner_user_id FROM paper_orders WHERE id = ?`).get(id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Paper order not found.' });
      return;
    }
    if (!canWriteOwned(req.user, existing.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to delete this paper order.' });
      return;
    }
    db.prepare(`DELETE FROM paper_orders WHERE id = ?`).run(id);
    writeAuditLog(req.user!.username, 'paper_order.delete', String(id), {});
    res.json({ ok: true });
  });

  // CORRELATION ANALYTICS
  router.get('/analytics/correlation', requireAuth, (req, res) => {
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

    const provGate = evaluateDatasetProvenance(symbols, '1d', 'forward', String(req.query.allowDemoData || '') === '1');
    if (!provGate.ok) {
      res.status(400).json({ error: provGate.error });
      return;
    }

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

  return router;
}
