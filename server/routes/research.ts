import express from 'express';
import { z } from 'zod';
import { db, loadPriceBars, writeAuditLog } from '../db.ts';
import { canReadOwned, canWriteOwned, requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import {
  JobServiceError,
  completeJob,
  createJob,
  enqueueJob,
  getJobById,
  listJobsForUser,
  requestCancelJob,
} from '../services/jobService.ts';
import { evaluateDatasetProvenance } from '../services/provenanceGate.ts';
import { csvCell } from '../utils/csv.ts';
import { runBacktest } from '../../src/quant/backtester.ts';
import { isCryptoUniverse } from '../../src/quant/cryptoUtils.ts';
import { runParameterOptimization, runWalkForwardValidation } from '../../src/quant/optimizationAndValidation.ts';
import { parseAndValidateStrategy } from '../../src/quant/strategySchema.ts';
import type { OHLCVBar } from '../../src/quant/types.ts';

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
  allowDemoData: z.boolean().optional().default(false),
});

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
  allowDemoData: z.boolean().optional().default(false),
});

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
  allowDemoData: z.boolean().optional().default(false),
});

export function createResearchRouter(): express.Router {
  const router = express.Router();

  // BACKTESTS
  router.get('/backtests', requireAuth, (req: AuthedRequest, res) => {
    const rows = (
      db
        .prepare(
          `SELECT b.id, b.strategy_id, b.owner_user_id, st.owner_user_id as strategy_owner_id, st.name as strategy_name, b.strategy_version_id, v.version_number,
                  b.symbols_json, b.start_date, b.end_date, b.initial_capital, b.commission_per_share,
                  b.slippage_bps, b.same_bar_resolution, b.seed, b.reproducibility_hash, b.metrics_json,
                  b.provenance_class, b.is_demo_run, b.provenance_warning, b.created_at
           FROM backtest_runs b
           JOIN strategies st ON st.id = b.strategy_id
           JOIN strategy_versions v ON v.id = b.strategy_version_id
           ORDER BY b.created_at DESC
           LIMIT 50`
        )
        .all() as any[]
    )
      .filter((r) => canReadOwned(req.user, r.owner_user_id ?? r.strategy_owner_id))
      .slice(0, 30)
      .map((r: any) => ({
        ...r,
        symbols: JSON.parse(r.symbols_json),
        metrics: JSON.parse(r.metrics_json),
        provenanceClass: r.provenance_class || 'UNKNOWN',
        isDemoRun: Boolean(r.is_demo_run),
        provenanceWarning: r.provenance_warning || '',
      }));
    res.json({ backtests: rows });
  });

  router.post('/backtests', requireAuth, (req: AuthedRequest, res) => {
    const parsed = RunBacktestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid backtest parameters' });
      return;
    }

    const d = parsed.data;
    const strategyRow = db.prepare(`SELECT id, owner_user_id FROM strategies WHERE id = ?`).get(d.strategyId) as any;
    if (!strategyRow) {
      res.status(404).json({ error: 'Strategy not found.' });
      return;
    }
    if (!canReadOwned(req.user, strategyRow.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to run backtests on this strategy.' });
      return;
    }

    const ver = d.strategyVersionId
      ? (db.prepare(`SELECT * FROM strategy_versions WHERE id = ? AND strategy_id = ?`).get(d.strategyVersionId, d.strategyId) as any)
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

    const provGate = evaluateDatasetProvenance(d.symbols, parsedSpec.spec.timeframe, 'forward', d.allowDemoData);
    if (!provGate.ok) {
      res.status(422).json({ error: provGate.error, blockedDatasets: provGate.blockedDatasets });
      return;
    }

    const job = createJob('backtest', `Backtest ${parsedSpec.spec.name} (${d.symbols.join(', ')})`, req.user!.id, {
      strategyId: d.strategyId,
      strategyVersionId: ver.id,
      symbols: d.symbols,
      startDate: d.startDate,
      endDate: d.endDate,
    });

    const barsBySymbol: Record<string, OHLCVBar[]> = {};
    for (const sym of d.symbols) {
      barsBySymbol[sym] = loadPriceBars(sym, parsedSpec.spec.timeframe, 'forward', undefined, undefined, {
        allowDemoGenerate: d.allowDemoData,
      });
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
           seed, reproducibility_hash, spec_yaml_snapshot, metrics_json, result_json, owner_user_id,
           provenance_class, is_demo_run, provenance_warning
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        JSON.stringify(result),
        req.user!.id,
        provGate.provenanceClass,
        provGate.isDemoRun ? 1 : 0,
        provGate.provenanceWarning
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

    if (canWriteOwned(req.user, strategyRow.owner_user_id)) {
      db.prepare(
        `UPDATE strategies SET status = CASE WHEN status = 'Draft' THEN 'Backtested' ELSE status END, updated_at = datetime('now') WHERE id = ?`
      ).run(d.strategyId);
    }

    completeJob(job, { backtestRunId: runId, reproducibilityHash: result.reproducibilityHash });
    writeAuditLog(req.user!.username, 'backtests.run', String(runId), {
      strategyId: d.strategyId,
      trades: result.metrics.totalTrades,
      hash: result.reproducibilityHash,
      provenanceClass: provGate.provenanceClass,
      isDemoRun: provGate.isDemoRun,
    });

    res.status(201).json({
      id: runId,
      job,
      result,
      provenanceClass: provGate.provenanceClass,
      isDemoRun: provGate.isDemoRun,
      provenanceWarning: provGate.provenanceWarning,
    });
  });

  router.get('/backtests/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const row = db
      .prepare(
        `SELECT b.*, st.name as strategy_name, st.owner_user_id as strategy_owner_id, v.version_number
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
    if (!canReadOwned(req.user, row.owner_user_id ?? row.strategy_owner_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this backtest run.' });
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
      provenanceClass: row.provenance_class || 'UNKNOWN',
      isDemoRun: Boolean(row.is_demo_run),
      provenanceWarning: row.provenance_warning || '',
      createdAt: row.created_at,
      result: JSON.parse(row.result_json),
    });
  });

  router.get('/backtests/:id/trades', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const runRow = db
      .prepare(
        `SELECT b.id, b.owner_user_id, b.provenance_class, b.is_demo_run, b.reproducibility_hash, st.owner_user_id as strategy_owner_id
         FROM backtest_runs b
         JOIN strategies st ON st.id = b.strategy_id
         WHERE b.id = ?`
      )
      .get(id) as any;
    if (!runRow) {
      res.status(404).json({ error: 'Backtest run not found.' });
      return;
    }
    if (!canReadOwned(req.user, runRow.owner_user_id ?? runRow.strategy_owner_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this backtest run.' });
      return;
    }
    const provClass = runRow.provenance_class || 'UNKNOWN';
    const trades = db.prepare(`SELECT * FROM backtest_trades WHERE backtest_run_id = ? ORDER BY entry_date ASC`).all(id) as any[];
    if (req.query.format === 'csv') {
      const header =
        'symbol,direction,signal_date,entry_date,exit_date,entry_price,exit_price,shares,stop_price,gross_pnl,commission,slippage_cost,net_pnl,return_pct,r_multiple,holding_bars,exit_reason';
      const lines = [
        `# provenance_class=${provClass} is_demo_run=${runRow.is_demo_run ? 1 : 0} reproducibility_hash=${runRow.reproducibility_hash || ''}`,
        header,
        ...trades.map((t) =>
          [
            t.symbol,
            t.direction,
            t.signal_date,
            t.entry_date,
            t.exit_date,
            t.entry_price,
            t.exit_price,
            t.shares,
            t.stop_price,
            t.gross_pnl,
            t.commission,
            t.slippage_cost,
            t.net_pnl,
            t.return_pct,
            t.r_multiple,
            t.holding_bars,
            t.exit_reason,
          ]
            .map(csvCell)
            .join(',')
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('X-Data-Provenance', provClass);
      res.setHeader('Content-Disposition', `attachment; filename="backtest_${id}_trades.csv"`);
      res.send(lines.join('\n'));
      return;
    }
    res.json({ trades, provenanceClass: provClass, isDemoRun: Boolean(runRow.is_demo_run) });
  });

  // OPTIMIZATIONS
  router.get('/optimizations', requireAuth, (req: AuthedRequest, res) => {
    const rows = (
      db
        .prepare(
          `SELECT o.id, o.strategy_id, o.owner_user_id, st.owner_user_id as strategy_owner_id, st.name as strategy_name, o.method, o.objective, o.param_x_name, o.param_y_name, o.provenance_class, o.is_demo_run, o.created_at
           FROM optimization_runs o
           JOIN strategies st ON st.id = o.strategy_id
           ORDER BY o.created_at DESC LIMIT 40`
        )
        .all() as any[]
    )
      .filter((r) => canReadOwned(req.user, r.owner_user_id ?? r.strategy_owner_id))
      .slice(0, 20);
    res.json({ optimizations: rows });
  });

  router.post('/optimizations', requireAuth, (req: AuthedRequest, res) => {
    const parsed = OptimizationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid optimization config' });
      return;
    }
    const d = parsed.data;
    const strategyRow = db.prepare(`SELECT id, owner_user_id FROM strategies WHERE id = ?`).get(d.strategyId) as any;
    if (!strategyRow) {
      res.status(404).json({ error: 'Strategy not found.' });
      return;
    }
    if (!canReadOwned(req.user, strategyRow.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to optimize this strategy.' });
      return;
    }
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

    const provGate = evaluateDatasetProvenance(d.symbols, specRes.spec.timeframe, 'forward', d.allowDemoData);
    if (!provGate.ok) {
      res.status(422).json({ error: provGate.error, blockedDatasets: provGate.blockedDatasets });
      return;
    }

    const job = createJob('optimization', `Optimize ${d.paramXName} × ${d.paramYName}`, req.user!.id, {
      strategyId: d.strategyId,
      symbols: d.symbols,
      paramXName: d.paramXName,
      paramYName: d.paramYName,
    });
    const barsBySymbol: Record<string, OHLCVBar[]> = {};
    for (const sym of d.symbols) {
      barsBySymbol[sym] = loadPriceBars(sym, specRes.spec.timeframe, 'forward', undefined, undefined, {
        allowDemoGenerate: d.allowDemoData,
      });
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
        `INSERT INTO optimization_runs (strategy_id, strategy_version_id, method, objective, param_x_name, param_y_name, config_json, result_json, owner_user_id, provenance_class, is_demo_run, provenance_warning)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.strategyId,
        ver.id,
        d.method,
        d.objective,
        d.paramXName,
        d.paramYName,
        JSON.stringify(d),
        JSON.stringify(result),
        req.user!.id,
        provGate.provenanceClass,
        provGate.isDemoRun ? 1 : 0,
        provGate.provenanceWarning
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

    completeJob(job, { optimizationRunId: runId, cells: result.cells.length });
    writeAuditLog(req.user!.username, 'optimizations.run', String(runId), {
      cells: result.cells.length,
      method: d.method,
      provenanceClass: provGate.provenanceClass,
    });

    res.status(201).json({
      id: runId,
      job,
      result,
      provenanceClass: provGate.provenanceClass,
      isDemoRun: provGate.isDemoRun,
      provenanceWarning: provGate.provenanceWarning,
    });
  });

  router.get('/optimizations/:id', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare(
        `SELECT o.*, st.owner_user_id as strategy_owner_id
         FROM optimization_runs o
         JOIN strategies st ON st.id = o.strategy_id
         WHERE o.id = ?`
      )
      .get(Number(req.params.id)) as any;
    if (!row) {
      res.status(404).json({ error: 'Optimization run not found.' });
      return;
    }
    if (!canReadOwned(req.user, row.owner_user_id ?? row.strategy_owner_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this optimization run.' });
      return;
    }
    res.json({
      id: row.id,
      provenanceClass: row.provenance_class || 'UNKNOWN',
      isDemoRun: Boolean(row.is_demo_run),
      provenanceWarning: row.provenance_warning || '',
      config: JSON.parse(row.config_json),
      result: JSON.parse(row.result_json),
    });
  });

  // VALIDATIONS
  router.get('/validations', requireAuth, (req: AuthedRequest, res) => {
    const rows = (
      db
        .prepare(
          `SELECT vr.id, vr.strategy_id, vr.owner_user_id, st.owner_user_id as strategy_owner_id, st.name as strategy_name, vr.mode, vr.holdout_pct, vr.holdout_unlocked, vr.verdict, vr.can_mark_validated, vr.provenance_class, vr.is_demo_run, vr.created_at
           FROM validation_runs vr
           JOIN strategies st ON st.id = vr.strategy_id
           ORDER BY vr.created_at DESC LIMIT 40`
        )
        .all() as any[]
    )
      .filter((r) => canReadOwned(req.user, r.owner_user_id ?? r.strategy_owner_id))
      .slice(0, 20);
    res.json({ validations: rows });
  });

  router.post('/validations', requireAuth, (req: AuthedRequest, res) => {
    const parsed = ValidationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid validation parameters' });
      return;
    }
    const d = parsed.data;
    const strategyRow = db.prepare(`SELECT id, owner_user_id FROM strategies WHERE id = ?`).get(d.strategyId) as any;
    if (!strategyRow) {
      res.status(404).json({ error: 'Strategy not found.' });
      return;
    }
    if (!canReadOwned(req.user, strategyRow.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to validate this strategy.' });
      return;
    }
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

    const provGate = evaluateDatasetProvenance(d.symbols, specRes.spec.timeframe, 'forward', d.allowDemoData);
    if (!provGate.ok) {
      res.status(422).json({ error: provGate.error, blockedDatasets: provGate.blockedDatasets });
      return;
    }

    const settings = db.prepare(`SELECT approval_criteria_json FROM settings WHERE id = 1`).get() as any;
    const criteria = settings?.approval_criteria_json ? JSON.parse(settings.approval_criteria_json) : undefined;

    const job = createJob('validation', `Walk-Forward Validation (${d.mode})`, req.user!.id, {
      strategyId: d.strategyId,
      symbols: d.symbols,
      mode: d.mode,
    });
    const barsBySymbol: Record<string, OHLCVBar[]> = {};
    for (const sym of d.symbols) {
      barsBySymbol[sym] = loadPriceBars(sym, specRes.spec.timeframe, 'forward', undefined, undefined, {
        allowDemoGenerate: d.allowDemoData,
      });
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
        `INSERT INTO validation_runs (strategy_id, strategy_version_id, mode, holdout_pct, holdout_unlocked, verdict, can_mark_validated, result_json, owner_user_id, provenance_class, is_demo_run, provenance_warning)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.strategyId,
        ver.id,
        d.mode,
        d.holdoutPct,
        d.unlockFinalHoldout ? 1 : 0,
        result.verdict,
        result.canMarkValidated ? 1 : 0,
        JSON.stringify(result),
        req.user!.id,
        provGate.provenanceClass,
        provGate.isDemoRun ? 1 : 0,
        provGate.provenanceWarning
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

    completeJob(job, { validationRunId: runId, verdict: result.verdict });
    writeAuditLog(req.user!.username, 'validations.run', String(runId), {
      verdict: result.verdict,
      holdoutUnlocked: d.unlockFinalHoldout,
      provenanceClass: provGate.provenanceClass,
    });

    res.status(201).json({
      id: runId,
      job,
      result,
      provenanceClass: provGate.provenanceClass,
      isDemoRun: provGate.isDemoRun,
      provenanceWarning: provGate.provenanceWarning,
    });
  });

  router.get('/validations/:id', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare(
        `SELECT vr.*, st.owner_user_id as strategy_owner_id
         FROM validation_runs vr
         JOIN strategies st ON st.id = vr.strategy_id
         WHERE vr.id = ?`
      )
      .get(Number(req.params.id)) as any;
    if (!row) {
      res.status(404).json({ error: 'Validation run not found.' });
      return;
    }
    if (!canReadOwned(req.user, row.owner_user_id ?? row.strategy_owner_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this validation run.' });
      return;
    }
    res.json({
      id: row.id,
      provenanceClass: row.provenance_class || 'UNKNOWN',
      isDemoRun: Boolean(row.is_demo_run),
      provenanceWarning: row.provenance_warning || '',
      result: JSON.parse(row.result_json),
    });
  });

  // DURABLE RESEARCH JOBS (Stage S08: owner-scoped, bounded quotas, idempotent enqueue)
  router.get('/jobs', requireAuth, (req: AuthedRequest, res) => {
    const limit = Number(req.query.limit ?? 20);
    res.json({ jobs: listJobsForUser(req.user, Number.isFinite(limit) ? limit : 20) });
  });

  router.post('/jobs', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      type: z.enum(['download', 'backtest', 'optimization', 'validation', 'snapshot_backtest']),
      label: z.string().trim().min(1).max(200),
      inputRef: z.record(z.string(), z.unknown()).optional().default({}),
      idempotencyKey: z.string().trim().min(1).max(128).optional(),
      maxAttempts: z.number().int().min(1).max(10).optional().default(3),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid job submission.' });
      return;
    }
    try {
      const result = enqueueJob({
        type: parsed.data.type,
        label: parsed.data.label,
        ownerUserId: req.user!.id,
        inputRef: parsed.data.inputRef,
        idempotencyKey: parsed.data.idempotencyKey,
        maxAttempts: parsed.data.maxAttempts,
      });
      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err) {
      if (err instanceof JobServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Unable to enqueue research job.' });
    }
  });

  router.get('/jobs/:id', requireAuth, (req: AuthedRequest, res) => {
    try {
      const job = getJobById(String(req.params.id), req.user);
      res.json({ job });
    } catch (err) {
      if (err instanceof JobServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Unable to load job.' });
    }
  });

  router.get('/jobs/:id/stream', requireAuth, (req: AuthedRequest, res) => {
    const jobId = String(req.params.id);
    let initial;
    try {
      initial = getJobById(jobId, req.user);
    } catch (err) {
      if (err instanceof JobServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Unable to stream job.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let seq = Number(req.header('last-event-id') || 0);
    if (!Number.isFinite(seq) || seq < 0) seq = 0;

    const emit = (job: ReturnType<typeof getJobById>) => {
      seq += 1;
      res.write(`id: ${seq}\nevent: job\ndata: ${JSON.stringify(job)}\n\n`);
    };

    const isTerminal = (status: string) =>
      status === 'succeeded' || status === 'failed' || status === 'cancelled';

    emit(initial);
    if (isTerminal(initial.status)) {
      res.end();
      return;
    }

    let lastSig = `${initial.status}:${initial.progressPct}:${initial.attemptCount}:${initial.cancelRequested}`;
    const interval = setInterval(() => {
      try {
        const cur = getJobById(jobId, req.user);
        const sig = `${cur.status}:${cur.progressPct}:${cur.attemptCount}:${cur.cancelRequested}`;
        if (sig !== lastSig) {
          lastSig = sig;
          emit(cur);
        }
        if (isTerminal(cur.status)) {
          clearInterval(interval);
          res.end();
        }
      } catch {
        clearInterval(interval);
        res.end();
      }
    }, 250);

    req.on('close', () => {
      clearInterval(interval);
    });
  });

  router.post('/jobs/:id/cancel', requireAuth, (req: AuthedRequest, res) => {
    try {
      const job = requestCancelJob(String(req.params.id), req.user);
      res.json({ ok: true, job });
    } catch (err) {
      if (err instanceof JobServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Unable to cancel job.' });
    }
  });

  return router;
}
