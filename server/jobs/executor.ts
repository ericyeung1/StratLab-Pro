/**
 * Stage S08 — Out-of-Loop Durable Research Job Executor
 *
 * Runs validated quant computations (`backtest`, `optimization`, `validation`, `snapshot_backtest`)
 * inside the standalone worker process outside the Express HTTP event loop:
 * - Renews SQLite worker lease via periodic heartbeats
 * - Checks `checkpointCancel` at documented safe checkpoints before & between steps
 * - Persists immutable result artifacts & publishes `resultRef` guarded by `attempt_count`
 *   (stale/restarted workers cannot overwrite newer attempts or cancelled jobs)
 */
import { db, loadPriceBars, writeAuditLog } from '../db.ts';
import { canReadOwned } from '../middleware/auth.ts';
import {
  JobServiceError,
  checkpointCancel,
  failJobAttempt,
  heartbeatJob,
  publishJobResult,
  type JobRecord,
} from '../services/jobService.ts';
import { evaluateDatasetProvenance } from '../services/provenanceGate.ts';
import { runHistoricalSnapshotBacktest } from '../services/smartMoneySnapshotService.ts';
import { runBacktest } from '../../src/quant/backtester.ts';
import { isCryptoUniverse } from '../../src/quant/cryptoUtils.ts';
import {
  runParameterOptimization,
  runWalkForwardValidation,
} from '../../src/quant/optimizationAndValidation.ts';
import { parseAndValidateStrategy } from '../../src/quant/strategySchema.ts';
import type { OHLCVBar } from '../../src/quant/types.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getEffectiveDelayMs(inputRef: Record<string, unknown>): number {
  if (process.env.NODE_ENV === 'production') return 0;
  const raw = Number(inputRef.checkpointDelayMs ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(2_000, Math.floor(raw));
}

function resolveJobUser(ownerUserId: number | null): { id: number; role: string } | undefined {
  if (!ownerUserId) return undefined;
  const row = db.prepare(`SELECT id, role FROM users WHERE id = ?`).get(ownerUserId) as
    | { id: number; role: string }
    | undefined;
  return row ?? { id: ownerUserId, role: 'analyst' };
}

export async function executeClaimedJob(
  job: JobRecord,
  workerId: string,
  leaseMs = 30_000
): Promise<void> {
  const heartbeatIntervalMs = Math.max(250, Math.floor(leaseMs / 3));
  let lostLease = false;
  let cancelNoticed = false;

  const timer = setInterval(() => {
    try {
      const hb = heartbeatJob(job.id, job.attemptCount, workerId, leaseMs);
      if (!hb.ok) lostLease = true;
      if (hb.cancelRequested) cancelNoticed = true;
    } catch {
      lostLease = true;
    }
  }, heartbeatIntervalMs);
  timer.unref?.();

  const safeCheckpoint = async (progressPct: number): Promise<boolean> => {
    if (lostLease) return false;
    const hb = heartbeatJob(job.id, job.attemptCount, workerId, leaseMs, progressPct);
    if (!hb.ok) {
      lostLease = true;
      return false;
    }
    if (hb.cancelRequested || cancelNoticed) {
      checkpointCancel(job.id, job.attemptCount);
      return false;
    }
    const delayMs = getEffectiveDelayMs(job.inputRef);
    if (delayMs > 0) {
      const steps = Math.max(1, Math.ceil(delayMs / 150));
      const slice = Math.floor(delayMs / steps);
      for (let i = 0; i < steps; i++) {
        await sleep(slice);
        if (checkpointCancel(job.id, job.attemptCount)) {
          return false;
        }
      }
    }
    return !checkpointCancel(job.id, job.attemptCount);
  };

  try {
    if (!(await safeCheckpoint(10))) return;

    const ownerUser = resolveJobUser(job.ownerUserId);

    if (job.type === 'backtest') {
      const input = job.inputRef;
      const strategyId = Number(input.strategyId);
      const symbols = Array.isArray(input.symbols)
        ? input.symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
        : [];
      const startDate = String(input.startDate || '');
      const endDate = String(input.endDate || '');
      const initialCapital = Number(input.initialCapital ?? 25000);
      const commissionPerShare = Number(input.commissionPerShare ?? 0.005);
      const commissionBps = input.commissionBps !== undefined ? Number(input.commissionBps) : undefined;
      const slippageBps = Number(input.slippageBps ?? 5);
      const sameBarResolution = input.sameBarResolution === 'target_first' ? 'target_first' : 'stop_first';
      const seed = Number.isInteger(Number(input.seed)) ? Number(input.seed) : 42;
      const allowDemoData = Boolean(input.allowDemoData);

      if (!Number.isInteger(strategyId) || strategyId <= 0 || symbols.length === 0) {
        throw new Error('Invalid backtest job inputRef: strategyId and non-empty symbols are required.');
      }

      const strategyRow = db.prepare(`SELECT id, owner_user_id FROM strategies WHERE id = ?`).get(strategyId) as any;
      if (!strategyRow) throw new Error(`Strategy ${strategyId} not found.`);
      if (ownerUser && !canReadOwned(ownerUser, strategyRow.owner_user_id)) {
        throw new Error('Forbidden: job owner does not have access to this strategy.');
      }

      const ver = input.strategyVersionId
        ? (db
            .prepare(`SELECT * FROM strategy_versions WHERE id = ? AND strategy_id = ?`)
            .get(Number(input.strategyVersionId), strategyId) as any)
        : (db
            .prepare(`SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC LIMIT 1`)
            .get(strategyId) as any);
      if (!ver) throw new Error('Strategy version not found.');

      const parsedSpec = parseAndValidateStrategy(ver.spec_yaml);
      if (!parsedSpec.valid || !parsedSpec.spec) {
        throw new Error(`Stored strategy YAML is invalid: ${parsedSpec.errors.join('; ')}`);
      }

      const provGate = evaluateDatasetProvenance(symbols, parsedSpec.spec.timeframe, 'forward', allowDemoData);
      if (!provGate.ok) {
        throw new Error(provGate.error);
      }

      if (!(await safeCheckpoint(35))) return;

      const barsBySymbol: Record<string, OHLCVBar[]> = {};
      for (const sym of symbols) {
        barsBySymbol[sym] = loadPriceBars(sym, parsedSpec.spec.timeframe, 'forward', undefined, undefined, {
          allowDemoGenerate: allowDemoData,
        });
      }
      const benchSym = isCryptoUniverse(symbols) ? 'BTC-USD' : 'SPY';
      const benchmarkBars = loadPriceBars(benchSym, '1d', 'forward');

      if (!(await safeCheckpoint(65))) return;

      const result = runBacktest(
        {
          strategySpec: parsedSpec.spec,
          symbols,
          startDate,
          endDate,
          initialCapital,
          commissionPerShare,
          commissionBps,
          slippageBps,
          sameBarResolution,
          seed,
          benchmarkBars,
        },
        barsBySymbol
      );

      if (!(await safeCheckpoint(90))) return;

      const insertRun = db.transaction(() => {
        const ins = db
          .prepare(
            `INSERT INTO backtest_runs (
              strategy_id, strategy_version_id, symbols_json, start_date, end_date,
              initial_capital, commission_per_share, slippage_bps, same_bar_resolution, seed,
              reproducibility_hash, spec_yaml_snapshot, metrics_json, result_json,
              owner_user_id, provenance_class, is_demo_run, provenance_warning
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            strategyId,
            ver.id,
            JSON.stringify(symbols),
            startDate,
            endDate,
            initialCapital,
            commissionPerShare,
            slippageBps,
            sameBarResolution,
            seed,
            result.reproducibilityHash,
            ver.spec_yaml,
            JSON.stringify(result.metrics),
            JSON.stringify(result),
            job.ownerUserId,
            provGate.provenanceClass,
            provGate.isDemoRun ? 1 : 0,
            provGate.provenanceWarning
          );
        const runId = Number(ins.lastInsertRowid);
        const insTrade = db.prepare(
          `INSERT INTO backtest_trades (
            backtest_run_id, symbol, direction, signal_date, entry_date, exit_date,
            entry_price, exit_price, shares, stop_price, gross_pnl, commission,
            slippage_cost, net_pnl, return_pct, r_multiple, holding_bars,
            exit_reason, volatility_regime, market_regime
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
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
        return runId;
      });

      const runId = insertRun();
      publishJobResult(job.id, job.attemptCount, {
        runId,
        reproducibilityHash: result.reproducibilityHash,
        provenanceClass: provGate.provenanceClass,
        isDemoRun: provGate.isDemoRun,
        totalTrades: result.metrics.totalTrades,
        netPnl: result.metrics.netPnl,
      });
      writeAuditLog(`worker:${workerId}`, 'job.backtest.succeeded', `backtest:${runId}`, {
        jobId: job.id,
        attempt: job.attemptCount,
        reproducibilityHash: result.reproducibilityHash,
      });
      return;
    }

    if (job.type === 'optimization') {
      const input = job.inputRef as any;
      const strategyId = Number(input.strategyId);
      const symbols: string[] = Array.isArray(input.symbols) ? input.symbols.map((s: any) => String(s).toUpperCase()) : [];
      const allowDemoData = Boolean(input.allowDemoData);
      const ver = db
        .prepare(
          `SELECT sv.*, s.owner_user_id as strategy_owner_id
           FROM strategy_versions sv
           JOIN strategies s ON s.id = sv.strategy_id
           WHERE sv.strategy_id = ?
           ORDER BY sv.version_number DESC LIMIT 1`
        )
        .get(strategyId) as any;
      if (!ver) throw new Error('Strategy version not found.');
      if (job.ownerUserId && ver.strategy_owner_id && ver.strategy_owner_id !== job.ownerUserId) {
        throw new Error('Forbidden: strategy is not owned by job owner.');
      }
      const parsedSpec = parseAndValidateStrategy(ver.spec_yaml);
      if (!parsedSpec.valid || !parsedSpec.spec) throw new Error('Stored strategy YAML is invalid.');
      const provGate = evaluateDatasetProvenance(symbols, parsedSpec.spec.timeframe, 'forward', allowDemoData);
      if (!provGate.ok) throw new Error(provGate.error);

      if (!(await safeCheckpoint(40))) return;

      const barsBySymbol: Record<string, OHLCVBar[]> = {};
      for (const sym of symbols) {
        barsBySymbol[sym] = loadPriceBars(sym, parsedSpec.spec.timeframe, 'forward', undefined, undefined, {
          allowDemoGenerate: allowDemoData,
        });
      }

      const result = runParameterOptimization(
        {
          baseConfig: {
            strategySpec: parsedSpec.spec,
            symbols,
            startDate: String(input.startDate),
            endDate: String(input.endDate),
            initialCapital: Number(input.initialCapital ?? 25000),
            commissionPerShare: Number(input.commissionPerShare ?? 0.005),
            commissionBps: input.commissionBps !== undefined ? Number(input.commissionBps) : undefined,
            slippageBps: Number(input.slippageBps ?? 5),
            sameBarResolution: 'stop_first',
            seed: 42,
            benchmarkBars: loadPriceBars(isCryptoUniverse(symbols) ? 'BTC-USD' : 'SPY', '1d', 'forward'),
          },
          paramXName: String(input.paramXName),
          xValues: input.xValues,
          paramYName: String(input.paramYName),
          yValues: input.yValues,
          method: input.method === 'random' ? 'random' : 'grid',
          objective: input.objective || 'sharpe',
          maxSamples: input.maxSamples ? Number(input.maxSamples) : undefined,
        },
        barsBySymbol
      );

      if (!(await safeCheckpoint(90))) return;

      const ins = db
        .prepare(
          `INSERT INTO optimization_runs (
            strategy_id, strategy_version_id, method, objective,
            param_x_name, param_y_name, config_json, result_json, owner_user_id, provenance_class, is_demo_run, provenance_warning
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          strategyId,
          ver.id,
          input.method || 'grid',
          input.objective || 'sharpe',
          String(input.paramXName),
          String(input.paramYName),
          JSON.stringify(input),
          JSON.stringify(result),
          job.ownerUserId,
          provGate.provenanceClass,
          provGate.isDemoRun ? 1 : 0,
          provGate.provenanceWarning
        );
      const optRunId = Number(ins.lastInsertRowid);
      const insCell = db.prepare(`
        INSERT INTO optimization_results (optimization_run_id, param_x_value, param_y_value, sharpe, profit_factor, net_pnl, max_drawdown_pct, trades, neighborhood_score, is_stable_region)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const txCells = db.transaction(() => {
        for (const c of result.cells) {
          insCell.run(
            optRunId,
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
      txCells();
      publishJobResult(job.id, job.attemptCount, {
        optimizationRunId: optRunId,
        cells: result.cells.length,
        bestSharpe: result.topResults[0]?.sharpe ?? null,
      });
      return;
    }

    if (job.type === 'validation') {
      const input = job.inputRef as any;
      const strategyId = Number(input.strategyId);
      const symbols: string[] = Array.isArray(input.symbols) ? input.symbols.map((s: any) => String(s).toUpperCase()) : [];
      const allowDemoData = Boolean(input.allowDemoData);
      const ver = db
        .prepare(
          `SELECT sv.*, s.owner_user_id as strategy_owner_id
           FROM strategy_versions sv
           JOIN strategies s ON s.id = sv.strategy_id
           WHERE sv.strategy_id = ?
           ORDER BY sv.version_number DESC LIMIT 1`
        )
        .get(strategyId) as any;
      if (!ver) throw new Error('Strategy version not found.');
      if (job.ownerUserId && ver.strategy_owner_id && ver.strategy_owner_id !== job.ownerUserId) {
        throw new Error('Forbidden: strategy is not owned by job owner.');
      }
      const parsedSpec = parseAndValidateStrategy(ver.spec_yaml);
      if (!parsedSpec.valid || !parsedSpec.spec) throw new Error('Stored strategy YAML is invalid.');
      const provGate = evaluateDatasetProvenance(symbols, parsedSpec.spec.timeframe, 'forward', allowDemoData);
      if (!provGate.ok) throw new Error(provGate.error);

      if (!(await safeCheckpoint(40))) return;

      const settings = db.prepare(`SELECT approval_criteria_json FROM settings WHERE id = 1`).get() as any;
      const criteria = settings?.approval_criteria_json ? JSON.parse(settings.approval_criteria_json) : undefined;

      const barsBySymbol: Record<string, OHLCVBar[]> = {};
      for (const sym of symbols) {
        barsBySymbol[sym] = loadPriceBars(sym, parsedSpec.spec.timeframe, 'forward', undefined, undefined, {
          allowDemoGenerate: allowDemoData,
        });
      }

      const holdoutPct = Number(input.holdoutPct ?? 20);
      const result = runWalkForwardValidation(
        {
          baseConfig: {
            strategySpec: parsedSpec.spec,
            symbols,
            startDate: String(input.startDate),
            endDate: String(input.endDate),
            initialCapital: Number(input.initialCapital ?? 25000),
            commissionPerShare: Number(input.commissionPerShare ?? 0.005),
            commissionBps: input.commissionBps !== undefined ? Number(input.commissionBps) : undefined,
            slippageBps: Number(input.slippageBps ?? 5),
            sameBarResolution: 'stop_first',
            seed: 42,
            benchmarkBars: loadPriceBars(isCryptoUniverse(symbols) ? 'BTC-USD' : 'SPY', '1d', 'forward'),
          },
          mode: input.mode === 'anchored' ? 'anchored' : 'rolling',
          trainDays: Number(input.trainDays ?? 540),
          testDays: Number(input.testDays ?? 180),
          stepDays: Number(input.stepDays ?? 90),
          purgeBars: Number(input.purgeBars ?? 3),
          embargoBars: Number(input.embargoBars ?? 2),
          holdoutPct,
          unlockFinalHoldout: Boolean(input.unlockFinalHoldout),
          approvalCriteria: criteria,
        },
        barsBySymbol
      );

      if (!(await safeCheckpoint(90))) return;

      const ins = db
        .prepare(
          `INSERT INTO validation_runs (
            strategy_id, strategy_version_id, mode, holdout_pct, holdout_unlocked, verdict, can_mark_validated, result_json,
            owner_user_id, provenance_class, is_demo_run, provenance_warning
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          strategyId,
          ver.id,
          input.mode || 'rolling',
          holdoutPct,
          input.unlockFinalHoldout ? 1 : 0,
          result.verdict,
          result.canMarkValidated ? 1 : 0,
          JSON.stringify(result),
          job.ownerUserId,
          provGate.provenanceClass,
          provGate.isDemoRun ? 1 : 0,
          provGate.provenanceWarning
        );
      const validationRunId = Number(ins.lastInsertRowid);
      const insWin = db.prepare(`
        INSERT INTO validation_windows (
          validation_run_id, window_index, train_start, train_end, test_start, test_end,
          is_return_pct, is_sharpe, oos_return_pct, oos_sharpe, oos_drawdown_pct, oos_trades
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const txWin = db.transaction(() => {
        for (const w of result.windows || []) {
          insWin.run(
            validationRunId,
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
      txWin();
      publishJobResult(job.id, job.attemptCount, {
        validationRunId,
        verdict: result.verdict,
      });
      return;
    }

    if (job.type === 'snapshot_backtest') {
      const input = job.inputRef as any;
      const snapshotId = Number(input.snapshotId);
      if (!Number.isInteger(snapshotId) || snapshotId <= 0) {
        throw new Error('Invalid snapshot_backtest inputRef: snapshotId is required.');
      }
      if (!(await safeCheckpoint(50))) return;
      const result = runHistoricalSnapshotBacktest(
        snapshotId,
        {
          symbol: String(input.symbol || 'BTC-USD'),
          initialCapital: input.initialCapital ? Number(input.initialCapital) : undefined,
          minScoreToEnter: input.minScoreToEnter !== undefined ? Number(input.minScoreToEnter) : undefined,
          exitScoreThreshold: input.exitScoreThreshold !== undefined ? Number(input.exitScoreThreshold) : undefined,
          allowIncompleteAvailability: Boolean(input.allowIncompleteAvailability),
          allowIncompleteCoverage: Boolean(input.allowIncompleteCoverage),
          allowDemoData: Boolean(input.allowDemoData),
        },
        ownerUser
      );
      if (!(await safeCheckpoint(90))) return;
      publishJobResult(job.id, job.attemptCount, {
        snapshotId: result.snapshotId,
        reproducibilityHash: result.reproducibilityHash,
        metrics: result.metrics,
      });
      return;
    }

    throw new Error(`Unsupported research job type: ${job.type}`);
  } catch (err) {
    if (err instanceof JobServiceError && err.code === 'STALE_ATTEMPT') {
      // Another worker took over or job was cancelled; do not clobber newer state
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    try {
      failJobAttempt(job.id, job.attemptCount, { code: 'WORKER_EXECUTION_FAILED', message });
    } catch {
      // Ignore if attempt is already stale/cancelled
    }
  } finally {
    clearInterval(timer);
  }
}
