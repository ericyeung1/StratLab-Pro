import test from 'node:test';
import assert from 'node:assert/strict';
import { computeEMA, computeMACD, computeRSI, computeStochRSI, validateOHLCVBars } from './indicators';
import { EXAMPLE_STRATEGY_YAMLS, parseAndValidateStrategy } from './strategySchema';
import { generateHistoricalBars } from './marketDataGenerator';
import { runBacktest } from './backtester';
import {
  runParameterOptimization,
  runWalkForwardValidation,
  simulatePortfolioRisk,
} from './optimizationAndValidation';
import type { OHLCVBar } from './types';

test('indicator math: EMA, RSI, Stoch RSI, and MACD produce bounded, non-NaN series', () => {
  const bars = generateHistoricalBars('SOXL', '1d', '2022-01-03', '2024-12-31');
  const closes = bars.map((b) => b.close);
  const ema9 = computeEMA(closes, 9);
  const rsi = computeRSI(closes, 14);
  const stoch = computeStochRSI(closes, 14, 14, 3, 3);
  const macd = computeMACD(closes, 12, 26, 9);

  assert.equal(ema9[0], null);
  assert.ok(typeof ema9[20] === 'number' && !Number.isNaN(ema9[20]));
  for (const v of rsi) {
    if (v !== null) assert.ok(v >= 0 && v <= 100, `RSI out of bounds: ${v}`);
  }
  for (const v of stoch.k) {
    if (v !== null) assert.ok(v >= 0 && v <= 100, `Stoch K out of bounds: ${v}`);
  }
  assert.ok(macd.hist.some((v) => v !== null));
});

test('OHLCV validator catches invalid high/low, negative volume, and duplicate timestamps', () => {
  const badBars: OHLCVBar[] = [
    { timestamp: '2025-01-02', open: 10, high: 12, low: 9, close: 11, volume: 1000 },
    { timestamp: '2025-01-02', open: 11, high: 10, low: 12, close: 11, volume: -5 },
  ];
  const report = validateOHLCVBars('TEST', '1d', 'forward', badBars);
  assert.equal(report.duplicateBars, 1);
  assert.equal(report.invalidOhlcBars, 1);
  assert.equal(report.negativeVolumeBars, 1);
  assert.ok(report.warnings.length >= 3);
});

test('YAML strategy parser validates example specs and rejects invalid schema', () => {
  for (const ex of EXAMPLE_STRATEGY_YAMLS) {
    const parsed = parseAndValidateStrategy(ex.yaml);
    assert.equal(parsed.valid, true, `Expected valid YAML for ${ex.id}: ${parsed.errors.join(', ')}`);
    assert.ok(parsed.spec);
  }
  const bad = parseAndValidateStrategy('name: Broken\nuniverse: []\n');
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length > 0);
});

test('backtester enforces next-bar-open execution (zero lookahead) and reproducibility', () => {
  const parsed = parseAndValidateStrategy(EXAMPLE_STRATEGY_YAMLS[0].yaml);
  assert.ok(parsed.spec);
  const barsBySymbol = {
    SOXL: generateHistoricalBars('SOXL', '1d', '2020-01-02', '2026-12-01'),
    QQQ: generateHistoricalBars('QQQ', '1d', '2020-01-02', '2026-12-01'),
  };

  const cfg = {
    strategySpec: parsed.spec,
    symbols: ['SOXL', 'QQQ'],
    startDate: '2021-01-04',
    endDate: '2026-11-30',
    initialCapital: 25000,
    commissionPerShare: 0.005,
    slippageBps: 5,
    sameBarResolution: 'stop_first' as const,
    seed: 42,
  };

  const run1 = runBacktest(cfg, barsBySymbol);
  const run2 = runBacktest(cfg, barsBySymbol);

  assert.equal(run1.reproducibilityHash, run2.reproducibilityHash);
  assert.equal(run1.metrics.finalEquity, run2.metrics.finalEquity);
  assert.ok(run1.trades.length > 0, 'Expected at least 1 trade on SOXL/QQQ swing strategy');
  for (const tr of run1.trades) {
    assert.ok(tr.entryDate > tr.signalDate, `Entry ${tr.entryDate} must occur after signal ${tr.signalDate}`);
  }
});

test('optimization heatmap computes neighborhood stability and walk-forward locks holdout by default', () => {
  const parsed = parseAndValidateStrategy(EXAMPLE_STRATEGY_YAMLS[0].yaml);
  assert.ok(parsed.spec);
  const barsBySymbol = {
    SOXL: generateHistoricalBars('SOXL', '1d', '2020-01-02', '2026-12-01'),
  };
  const baseConfig = {
    strategySpec: parsed.spec,
    symbols: ['SOXL'],
    startDate: '2021-01-04',
    endDate: '2026-11-30',
    initialCapital: 25000,
    commissionPerShare: 0.005,
    slippageBps: 5,
    sameBarResolution: 'stop_first' as const,
    seed: 42,
  };

  const opt = runParameterOptimization(
    {
      baseConfig,
      paramXName: 'stop_loss_pct',
      xValues: [8, 10, 12],
      paramYName: 'time_stop_days',
      yValues: [10, 15, 20],
      method: 'grid',
      objective: 'sharpe',
    },
    barsBySymbol
  );
  assert.equal(opt.cells.length, 9);
  assert.ok(opt.overfittingWarning.includes('single highest-scoring cell'));

  const wfLocked = runWalkForwardValidation(
    {
      baseConfig,
      mode: 'rolling',
      trainDays: 540,
      testDays: 180,
      stepDays: 120,
      purgeBars: 3,
      embargoBars: 2,
      holdoutPct: 20,
      unlockFinalHoldout: false,
    },
    barsBySymbol
  );
  assert.equal(wfLocked.holdoutLocked, true);
  assert.equal(wfLocked.holdoutResult, null);
  assert.ok(wfLocked.windows.length >= 1);

  const wfUnlocked = runWalkForwardValidation(
    {
      baseConfig,
      mode: 'rolling',
      trainDays: 540,
      testDays: 180,
      stepDays: 120,
      purgeBars: 3,
      embargoBars: 2,
      holdoutPct: 20,
      unlockFinalHoldout: true,
    },
    barsBySymbol
  );
  assert.equal(wfUnlocked.holdoutLocked, false);
  assert.ok(wfUnlocked.holdoutResult !== null);
});

test('risk simulator calculates position sizing, portfolio heat, and 3x leveraged ETF overnight gap stress', () => {
  const out = simulatePortfolioRisk({
    accountEquity: 50000,
    riskPerTradePct: 1,
    entryPrice: 40,
    stopPrice: 36,
    instrumentType: 'leveraged_etf',
    leverageFactor: 3,
    maxPositionPctEquity: 20,
    existingPositions: [
      { symbol: 'QQQ', shares: 20, entryPrice: 480, currentPrice: 490, stopPrice: 470, leverageFactor: 1 },
    ],
  });

  // Risk budget = $500, stop dist = $4 -> 125 shares ($5,000 notional = 10% equity)
  assert.equal(out.riskBudgetDollar, 500);
  assert.equal(out.recommendedShares, 125);
  assert.equal(out.existingOpenRiskDollar, 400);
  assert.equal(out.totalPortfolioHeatDollar, 900);
  assert.equal(out.gapScenarios[1].effectiveGapPct, -15); // -5% underlying * 3x
  assert.ok(out.warnings.some((w) => w.includes('3x leveraged ETF')));
});
