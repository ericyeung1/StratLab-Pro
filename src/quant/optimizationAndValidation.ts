import { runBacktest } from './backtester.ts';
import { floorQty, isCryptoUniverse, roundPrice } from './cryptoUtils.ts';
import type {
  ApprovalGateCheck,
  BacktestConfig,
  BacktestTrade,
  MonteCarloSummary,
  OHLCVBar,
  OptimizationCell,
  OptimizationResult,
  RiskSimulationInput,
  RiskSimulationOutput,
  StressTestRow,
  ValidationResult,
  WalkForwardWindowResult,
} from './types.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface OptimizationRequest {
  baseConfig: BacktestConfig;
  paramXName: string;
  xValues: number[];
  paramYName: string;
  yValues: number[];
  method: 'grid' | 'random';
  objective: 'sharpe' | 'profitFactor' | 'netPnl';
  maxSamples?: number;
}

export function runParameterOptimization(
  req: OptimizationRequest,
  barsBySymbol: Record<string, OHLCVBar[]>
): OptimizationResult {
  const { baseConfig, paramXName, xValues, paramYName, yValues, method, objective } = req;
  const cells: OptimizationCell[] = [];

  const pairs: Array<[number, number]> = [];
  for (const x of xValues) {
    for (const y of yValues) {
      pairs.push([x, y]);
    }
  }

  let selectedPairs = pairs;
  if (method === 'random' && req.maxSamples && req.maxSamples < pairs.length) {
    const rand = mulberry32(baseConfig.seed ?? 1337);
    const shuffled = [...pairs].sort(() => rand() - 0.5);
    selectedPairs = shuffled.slice(0, req.maxSamples);
  }

  for (const [xv, yv] of selectedPairs) {
    const res = runBacktest(
      {
        ...baseConfig,
        parameterOverrides: {
          ...(baseConfig.parameterOverrides ?? {}),
          [paramXName]: xv,
          [paramYName]: yv,
        },
      },
      barsBySymbol
    );

    cells.push({
      paramXName,
      paramXValue: xv,
      paramYName,
      paramYValue: yv,
      sharpe: res.metrics.sharpeRatio,
      profitFactor: res.metrics.profitFactor,
      netPnl: res.metrics.netPnl,
      maxDrawdownPct: res.metrics.maxDrawdownPct,
      winRatePct: res.metrics.winRatePct,
      trades: res.metrics.totalTrades,
      neighborhoodScore: 0,
      isStableRegion: false,
      isIsolatedPeak: false,
    });
  }

  const metricOf = (c: OptimizationCell): number =>
    objective === 'sharpe' ? c.sharpe : objective === 'profitFactor' ? c.profitFactor : c.netPnl;

  // Build 2D lookup for neighborhood stability scoring (3x3 plateau score)
  const cellMap = new Map<string, OptimizationCell>();
  for (const c of cells) {
    cellMap.set(`${c.paramXValue}|${c.paramYValue}`, c);
  }

  for (const c of cells) {
    const xi = xValues.indexOf(c.paramXValue);
    const yi = yValues.indexOf(c.paramYValue);
    const neighbors: number[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const nx = xValues[xi + dx];
        const ny = yValues[yi + dy];
        if (nx === undefined || ny === undefined) continue;
        const nCell = cellMap.get(`${nx}|${ny}`);
        if (nCell) neighbors.push(metricOf(nCell));
      }
    }
    const meanN = neighbors.reduce((a, b) => a + b, 0) / Math.max(1, neighbors.length);
    const cellVal = metricOf(c);
    c.neighborhoodScore = Number(meanN.toFixed(2));
    // Stable region: solid neighborhood mean, adequate trade count, and cell isn't a jagged outlier
    const diffRatio = Math.abs(cellVal - meanN) / Math.max(0.25, Math.abs(meanN));
    c.isStableRegion =
      c.trades >= 12 &&
      c.sharpe > 0.35 &&
      meanN > 0.3 &&
      diffRatio < 0.45;
    c.isIsolatedPeak = cellVal > meanN * 1.45 && neighbors.length >= 4;
  }

  const sortedByObjective = [...cells].sort((a, b) => metricOf(b) - metricOf(a));
  const sortedByStability = [...cells].sort((a, b) => b.neighborhoodScore - a.neighborhoodScore);
  const stableCandidate =
    sortedByStability.find((c) => c.isStableRegion) ?? sortedByStability[0] ?? null;

  return {
    paramXName,
    paramYName,
    xValues,
    yValues,
    method,
    objective,
    cells,
    topResults: sortedByObjective.slice(0, 8),
    stableCandidate,
    overfittingWarning:
      'Do not select the single highest-scoring cell. Isolated peaks typically reflect curve-fitting to historical noise; prefer cells inside a broad, green plateau with stable neighbor scores and adequate trade count.',
  };
}

export interface ValidationRequest {
  baseConfig: BacktestConfig;
  mode: 'rolling' | 'anchored';
  trainDays: number;
  testDays: number;
  stepDays: number;
  purgeBars: number;
  embargoBars: number;
  holdoutPct: number;
  unlockFinalHoldout: boolean;
  approvalCriteria?: {
    minTrades: number;
    minOosExpectancyR: number;
    maxDrawdownPct: number;
    minProfitFactor: number;
    minSharpe: number;
  };
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function runWalkForwardValidation(
  req: ValidationRequest,
  barsBySymbol: Record<string, OHLCVBar[]>
): ValidationResult {
  const criteria = req.approvalCriteria ?? {
    minTrades: 20,
    minOosExpectancyR: 0.05,
    maxDrawdownPct: 25,
    minProfitFactor: 1.15,
    minSharpe: 0.5,
  };

  // Build unified date index across requested symbols
  const dateSet = new Set<string>();
  for (const sym of req.baseConfig.symbols) {
    for (const b of barsBySymbol[sym] ?? []) {
      const d = b.timestamp.slice(0, 10);
      if (d >= req.baseConfig.startDate && d <= req.baseConfig.endDate) {
        dateSet.add(d);
      }
    }
  }
  const allDates = Array.from(dateSet).sort();
  const isCrypto = isCryptoUniverse(req.baseConfig.symbols);
  const daysPerYear = isCrypto ? 365 : 252;

  const holdoutSplitIdx = Math.max(
    60,
    Math.floor(allDates.length * (1 - req.holdoutPct / 100))
  );
  const devDates = allDates.slice(0, holdoutSplitIdx);
  const holdoutDates = allDates.slice(holdoutSplitIdx);
  const holdoutStart = holdoutDates[0] ?? req.baseConfig.endDate;
  const holdoutEnd = holdoutDates[holdoutDates.length - 1] ?? req.baseConfig.endDate;

  const trainBars = Math.max(60, Math.round((req.trainDays / 365) * daysPerYear));
  const testBars = Math.max(25, Math.round((req.testDays / 365) * daysPerYear));
  const stepBars = Math.max(20, Math.round((req.stepDays / 365) * daysPerYear));

  const windows: WalkForwardWindowResult[] = [];
  const allOosTrades: BacktestTrade[] = [];

  let cursor = 0;
  let winIdx = 1;
  while (cursor + trainBars + req.purgeBars + testBars <= devDates.length && winIdx <= 10) {
    const trainStartIdx = req.mode === 'anchored' ? 0 : cursor;
    const trainEndIdx = cursor + trainBars - 1;
    const testStartIdx = trainEndIdx + 1 + req.purgeBars;
    const testEndIdx = Math.min(devDates.length - 1, testStartIdx + testBars - 1);

    const trainStart = devDates[trainStartIdx];
    const trainEnd = devDates[trainEndIdx];
    const testStart = devDates[testStartIdx];
    const testEnd = devDates[testEndIdx];

    const isRes = runBacktest(
      { ...req.baseConfig, startDate: trainStart, endDate: trainEnd },
      barsBySymbol
    );
    const oosRes = runBacktest(
      { ...req.baseConfig, startDate: testStart, endDate: testEnd },
      barsBySymbol
    );

    allOosTrades.push(...oosRes.trades);

    windows.push({
      windowIndex: winIdx++,
      trainStart,
      trainEnd,
      testStart,
      testEnd,
      inSampleReturnPct: isRes.metrics.totalReturnPct,
      inSampleSharpe: isRes.metrics.sharpeRatio,
      inSampleTrades: isRes.metrics.totalTrades,
      outOfSampleReturnPct: oosRes.metrics.totalReturnPct,
      outOfSampleSharpe: oosRes.metrics.sharpeRatio,
      outOfSampleDrawdownPct: oosRes.metrics.maxDrawdownPct,
      outOfSampleProfitFactor: oosRes.metrics.profitFactor,
      outOfSampleExpectancyR: oosRes.metrics.expectancyR,
      outOfSampleTrades: oosRes.metrics.totalTrades,
    });

    cursor += stepBars + req.embargoBars;
  }

  // Fallback single split if date range was narrow
  if (windows.length === 0 && devDates.length >= 40) {
    const mid = Math.floor(devDates.length * 0.65);
    const isRes = runBacktest(
      { ...req.baseConfig, startDate: devDates[0], endDate: devDates[mid - 1] },
      barsBySymbol
    );
    const oosRes = runBacktest(
      {
        ...req.baseConfig,
        startDate: devDates[Math.min(devDates.length - 1, mid + req.purgeBars)],
        endDate: devDates[devDates.length - 1],
      },
      barsBySymbol
    );
    allOosTrades.push(...oosRes.trades);
    windows.push({
      windowIndex: 1,
      trainStart: devDates[0],
      trainEnd: devDates[mid - 1],
      testStart: devDates[Math.min(devDates.length - 1, mid + req.purgeBars)],
      testEnd: devDates[devDates.length - 1],
      inSampleReturnPct: isRes.metrics.totalReturnPct,
      inSampleSharpe: isRes.metrics.sharpeRatio,
      inSampleTrades: isRes.metrics.totalTrades,
      outOfSampleReturnPct: oosRes.metrics.totalReturnPct,
      outOfSampleSharpe: oosRes.metrics.sharpeRatio,
      outOfSampleDrawdownPct: oosRes.metrics.maxDrawdownPct,
      outOfSampleProfitFactor: oosRes.metrics.profitFactor,
      outOfSampleExpectancyR: oosRes.metrics.expectancyR,
      outOfSampleTrades: oosRes.metrics.totalTrades,
    });
  }

  const avg = (nums: number[]) =>
    nums.length > 0 ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;

  const isAvgRet = avg(windows.map((w) => w.inSampleReturnPct));
  const isAvgSharpe = avg(windows.map((w) => w.inSampleSharpe));
  const isTotalTrades = windows.reduce((s, w) => s + w.inSampleTrades, 0);

  const oosAvgRet = avg(windows.map((w) => w.outOfSampleReturnPct));
  const oosAvgSharpe = avg(windows.map((w) => w.outOfSampleSharpe));
  const oosAvgPf = avg(windows.map((w) => w.outOfSampleProfitFactor));
  const oosAvgExpR = avg(windows.map((w) => w.outOfSampleExpectancyR));
  const oosMaxDd = windows.reduce((m, w) => Math.max(m, w.outOfSampleDrawdownPct), 0);
  const oosTotalTrades = windows.reduce((s, w) => s + w.outOfSampleTrades, 0);
  const efficiencyRatio =
    Math.abs(isAvgSharpe) > 0.05 ? oosAvgSharpe / Math.max(0.1, isAvgSharpe) : 0;

  // Final Holdout — ONLY evaluated when explicitly unlocked by the user
  const holdoutResult = req.unlockFinalHoldout
    ? runBacktest(
        { ...req.baseConfig, startDate: holdoutStart, endDate: holdoutEnd },
        barsBySymbol
      ).metrics
    : null;

  // Full development-set backtest for cost stress & regime breakdown (excludes holdout!)
  const devEnd = devDates[devDates.length - 1] ?? addDays(holdoutStart, -1);
  const baseDevRes = runBacktest(
    { ...req.baseConfig, endDate: devEnd },
    barsBySymbol
  );

  const stressScenarios = [
    { scenario: 'Baseline Friction (1x)', cMult: 1, sMult: 1 },
    { scenario: 'Elevated Slippage (2x Slippage)', cMult: 1, sMult: 2 },
    { scenario: 'Severe Stress (2x Comm, 3x Slippage)', cMult: 2, sMult: 3 },
  ];

  const baseCommBps =
    req.baseConfig.commissionBps ??
    req.baseConfig.strategySpec.costs.commission_bps ??
    (isCrypto ? 10 : undefined);

  const stressTests: StressTestRow[] = stressScenarios.map((sc) => {
    const r = runBacktest(
      {
        ...req.baseConfig,
        endDate: devEnd,
        commissionPerShare: req.baseConfig.commissionPerShare * sc.cMult,
        commissionBps: baseCommBps !== undefined ? baseCommBps * sc.cMult : undefined,
        slippageBps: req.baseConfig.slippageBps * sc.sMult,
      },
      barsBySymbol
    );
    return {
      scenario: sc.scenario,
      commissionMultiplier: sc.cMult,
      slippageMultiplier: sc.sMult,
      netPnl: r.metrics.netPnl,
      profitFactor: r.metrics.profitFactor,
      sharpe: r.metrics.sharpeRatio,
      maxDrawdownPct: r.metrics.maxDrawdownPct,
    };
  });

  // Remove best/worst trades robustness
  const tradesForRobustness = allOosTrades.length >= 6 ? allOosTrades : baseDevRes.trades;
  const sortedByPnl = [...tradesForRobustness].sort((a, b) => b.netPnl - a.netPnl);
  const dropCount = Math.min(3, Math.floor(sortedByPnl.length / 5));

  const calcPfPnl = (list: BacktestTrade[]) => {
    const net = list.reduce((s, t) => s + t.netPnl, 0);
    const gw = list.filter((t) => t.netPnl > 0).reduce((s, t) => s + t.netPnl, 0);
    const gl = Math.abs(list.filter((t) => t.netPnl <= 0).reduce((s, t) => s + t.netPnl, 0));
    return {
      remainingNetPnl: Number(net.toFixed(2)),
      remainingProfitFactor: Number((gl > 0 ? gw / gl : gw > 0 ? 5 : 0).toFixed(2)),
    };
  };

  const withoutBest = calcPfPnl(sortedByPnl.slice(dropCount));
  const withoutWorst = calcPfPnl(sortedByPnl.slice(0, Math.max(0, sortedByPnl.length - dropCount)));

  // Deterministic Monte Carlo trade reshuffling (200 iterations)
  const monteCarlo = runMonteCarloTrades(
    tradesForRobustness,
    req.baseConfig.initialCapital,
    200,
    req.baseConfig.seed ?? 99
  );

  const severeStressOk = (stressTests[2]?.profitFactor ?? 0) >= 1.0;

  const approvalChecks: ApprovalGateCheck[] = [
    {
      criterion: 'Minimum OOS Trade Count',
      required: `>= ${criteria.minTrades} trades`,
      actual: `${oosTotalTrades} trades`,
      passed: oosTotalTrades >= criteria.minTrades,
    },
    {
      criterion: 'Positive OOS Expectancy (R)',
      required: `>= ${criteria.minOosExpectancyR.toFixed(2)}R`,
      actual: `${oosAvgExpR.toFixed(2)}R`,
      passed: oosAvgExpR >= criteria.minOosExpectancyR,
    },
    {
      criterion: 'OOS Max Drawdown Limit',
      required: `<= ${criteria.maxDrawdownPct}%`,
      actual: `${oosMaxDd.toFixed(1)}%`,
      passed: oosMaxDd <= criteria.maxDrawdownPct,
    },
    {
      criterion: 'Minimum OOS Profit Factor',
      required: `>= ${criteria.minProfitFactor.toFixed(2)}`,
      actual: `${oosAvgPf.toFixed(2)}`,
      passed: oosAvgPf >= criteria.minProfitFactor,
    },
    {
      criterion: 'Minimum OOS Sharpe Ratio',
      required: `>= ${criteria.minSharpe.toFixed(2)}`,
      actual: `${oosAvgSharpe.toFixed(2)}`,
      passed: oosAvgSharpe >= criteria.minSharpe,
    },
    {
      criterion: 'Cost Stress Resilience (3x Slippage)',
      required: 'Profit Factor >= 1.00',
      actual: `PF ${(stressTests[2]?.profitFactor ?? 0).toFixed(2)}`,
      passed: severeStressOk,
    },
  ];

  const passCount = approvalChecks.filter((c) => c.passed).length;
  const canMarkValidated = passCount === approvalChecks.length;
  const verdict: 'Promising' | 'Needs Work' | 'Reject' =
    passCount >= 5 ? 'Promising' : passCount >= 3 ? 'Needs Work' : 'Reject';

  return {
    mode: req.mode,
    purgeBars: req.purgeBars,
    embargoBars: req.embargoBars,
    holdoutPct: req.holdoutPct,
    holdoutLocked: !req.unlockFinalHoldout,
    holdoutDateRange: { start: holdoutStart, end: holdoutEnd },
    windows,
    inSampleAggregate: {
      avgReturnPct: Number(isAvgRet.toFixed(2)),
      avgSharpe: Number(isAvgSharpe.toFixed(2)),
      totalTrades: isTotalTrades,
    },
    outOfSampleAggregate: {
      avgReturnPct: Number(oosAvgRet.toFixed(2)),
      avgSharpe: Number(oosAvgSharpe.toFixed(2)),
      avgProfitFactor: Number(oosAvgPf.toFixed(2)),
      avgExpectancyR: Number(oosAvgExpR.toFixed(2)),
      maxDrawdownPct: Number(oosMaxDd.toFixed(2)),
      totalTrades: oosTotalTrades,
      efficiencyRatio: Number(efficiencyRatio.toFixed(2)),
    },
    holdoutResult,
    stressTests,
    removeBestTradesImpact: { removedCount: dropCount, ...withoutBest },
    removeWorstTradesImpact: { removedCount: dropCount, ...withoutWorst },
    monteCarlo,
    regimeBreakdown: baseDevRes.byMarketRegime,
    approvalChecks,
    verdict,
    canMarkValidated,
  };
}

function runMonteCarloTrades(
  trades: BacktestTrade[],
  initialCapital: number,
  iterations: number,
  seed: number
): MonteCarloSummary {
  if (trades.length === 0) {
    return {
      iterations,
      medianFinalEquity: initialCapital,
      p5FinalEquity: initialCapital,
      p95FinalEquity: initialCapital,
      medianMaxDrawdownPct: 0,
      p95MaxDrawdownPct: 0,
      probOfProfitPct: 0,
    };
  }

  const rand = mulberry32(seed);
  const finals: number[] = [];
  const dds: number[] = [];
  let profitableRuns = 0;

  for (let it = 0; it < iterations; it++) {
    let eq = initialCapital;
    let peak = eq;
    let maxDd = 0;
    for (let k = 0; k < trades.length; k++) {
      const idx = Math.floor(rand() * trades.length);
      eq += trades[idx].netPnl;
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
    }
    finals.push(eq);
    dds.push(maxDd);
    if (eq > initialCapital) profitableRuns++;
  }

  finals.sort((a, b) => a - b);
  dds.sort((a, b) => a - b);
  const pct = (arr: number[], p: number) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];

  return {
    iterations,
    medianFinalEquity: Number(pct(finals, 0.5).toFixed(2)),
    p5FinalEquity: Number(pct(finals, 0.05).toFixed(2)),
    p95FinalEquity: Number(pct(finals, 0.95).toFixed(2)),
    medianMaxDrawdownPct: Number(pct(dds, 0.5).toFixed(2)),
    p95MaxDrawdownPct: Number(pct(dds, 0.95).toFixed(2)),
    probOfProfitPct: Number(((profitableRuns / iterations) * 100).toFixed(1)),
  };
}

export function simulatePortfolioRisk(input: RiskSimulationInput): RiskSimulationOutput {
  const warnings: string[] = [];
  const isCrypto = input.instrumentType === 'crypto_spot' || input.instrumentType === 'crypto_perp';
  const fractional = input.allowFractional ?? isCrypto;
  const riskBudgetDollar = input.accountEquity * (input.riskPerTradePct / 100);
  const stopDistanceDollar = Math.abs(input.entryPrice - input.stopPrice);
  const stopDistancePct =
    input.entryPrice > 0 ? (stopDistanceDollar / input.entryPrice) * 100 : 0;

  const rawShares = stopDistanceDollar > 0 ? floorQty(riskBudgetDollar / stopDistanceDollar, fractional) : 0;
  const maxPositionDollars = input.accountEquity * (input.maxPositionPctEquity / 100);
  const maxSharesByCap =
    input.entryPrice > 0 ? floorQty(maxPositionDollars / input.entryPrice, fractional) : 0;

  const recommendedShares = Math.max(0, Math.min(rawShares, maxSharesByCap));
  const cappedByMaxPosition = rawShares > maxSharesByCap && maxSharesByCap > 0;
  const positionNotional = recommendedShares * input.entryPrice;
  const positionPctEquity =
    input.accountEquity > 0 ? (positionNotional / input.accountEquity) * 100 : 0;
  const effectiveRiskDollar = recommendedShares * stopDistanceDollar;

  const existingOpenRiskDollar = input.existingPositions.reduce((sum, p) => {
    const riskPerShare = Math.max(0, Math.abs(p.currentPrice - p.stopPrice));
    return sum + riskPerShare * p.shares;
  }, 0);

  const totalPortfolioHeatDollar = existingOpenRiskDollar + effectiveRiskDollar;
  const totalPortfolioHeatPct =
    input.accountEquity > 0 ? (totalPortfolioHeatDollar / input.accountEquity) * 100 : 0;

  const effLev =
    input.instrumentType === 'leveraged_etf' || input.instrumentType === 'crypto_perp'
      ? Math.max(1, input.leverageFactor)
      : 1;

  const underlyingGaps = isCrypto ? [-10, -20, -30, -40] : [-3, -5, -8, -12];
  const gapScenarios = underlyingGaps.map((uGap) => {
    const effectiveGapPct = Math.max(-95, uGap * effLev);
    const newPosGapLoss = positionNotional * (Math.abs(effectiveGapPct) / 100);
    const existingGapLoss = input.existingPositions.reduce((sum, p) => {
      const pGapPct = Math.min(95, Math.abs(uGap) * Math.max(1, p.leverageFactor));
      return sum + p.shares * p.currentPrice * (pGapPct / 100);
    }, 0);
    const projectedLossDollar = newPosGapLoss + existingGapLoss;
    const projectedLossPctEquity =
      input.accountEquity > 0 ? (projectedLossDollar / input.accountEquity) * 100 : 0;
    return {
      underlyingGapPct: uGap,
      effectiveGapPct,
      projectedLossDollar: Number(projectedLossDollar.toFixed(2)),
      projectedLossPctEquity: Number(projectedLossPctEquity.toFixed(2)),
      exceedsPlannedStopByDollar: Number(
        Math.max(0, projectedLossDollar - totalPortfolioHeatDollar).toFixed(2)
      ),
    };
  });

  if (totalPortfolioHeatPct > 6) {
    warnings.push(
      `Total portfolio heat (${totalPortfolioHeatPct.toFixed(1)}%) exceeds the 6% swing-trading threshold.`
    );
  }
  if (input.instrumentType === 'leveraged_etf' && effLev >= 3) {
    warnings.push(
      `${effLev}x leveraged ETF carries overnight gap amplification and volatility decay; stop orders will not protect against an open gap below stop.`
    );
  }
  if (input.instrumentType === 'crypto_perp' && effLev > 1) {
    const approxLiqPct = (100 / effLev) * 0.9;
    warnings.push(
      `${effLev}x crypto perpetual carries 24/7 liquidation risk (~${approxLiqPct.toFixed(0)}% adverse move) plus 8-hour funding rate drag.`
    );
  }
  if (isCrypto && stopDistancePct > 0 && stopDistancePct < 4) {
    warnings.push('Tight crypto stop (< 4%) has high stop-hunt / wick-out probability in 24/7 markets.');
  } else if (!isCrypto && stopDistancePct < 1.5 && stopDistancePct > 0) {
    warnings.push('Very tight stop distance (< 1.5%) increases whip-saw stop-out probability.');
  }
  if (cappedByMaxPosition) {
    warnings.push(
      `Position size was capped by max position exposure (${input.maxPositionPctEquity}% of equity).`
    );
  }

  return {
    riskBudgetDollar: Number(riskBudgetDollar.toFixed(2)),
    stopDistanceDollar: roundPrice(stopDistanceDollar),
    stopDistancePct: Number(stopDistancePct.toFixed(2)),
    recommendedShares,
    positionNotional: Number(positionNotional.toFixed(2)),
    positionPctEquity: Number(positionPctEquity.toFixed(2)),
    cappedByMaxPosition,
    effectiveRiskDollar: Number(effectiveRiskDollar.toFixed(2)),
    existingOpenRiskDollar: Number(existingOpenRiskDollar.toFixed(2)),
    totalPortfolioHeatDollar: Number(totalPortfolioHeatDollar.toFixed(2)),
    totalPortfolioHeatPct: Number(totalPortfolioHeatPct.toFixed(2)),
    maxLossAllStopsDollar: Number(totalPortfolioHeatDollar.toFixed(2)),
    maxLossAllStopsPct: Number(totalPortfolioHeatPct.toFixed(2)),
    gapScenarios,
    warnings,
  };
}
