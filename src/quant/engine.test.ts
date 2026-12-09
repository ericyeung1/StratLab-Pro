import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEMA,
  computeMACD,
  computeRelativeStrengthSeries,
  computeRSI,
  computeStochRSI,
  validateOHLCVBars,
} from './indicators.ts';
import { EXAMPLE_STRATEGY_YAMLS, parseAndValidateStrategy } from './strategySchema.ts';
import { generateHistoricalBars } from './marketDataGenerator.ts';
import { runBacktest } from './backtester.ts';
import { runPortfolioBlend } from './portfolioCombiner.ts';
import {
  runParameterOptimization,
  runWalkForwardValidation,
  simulatePortfolioRisk,
} from './optimizationAndValidation.ts';
import type { OHLCVBar } from './types.ts';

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

test('backtester uses SPY benchmark even when SPY is outside traded universe and computes bounded RS ratings', () => {
  const parsed = parseAndValidateStrategy(EXAMPLE_STRATEGY_YAMLS[0].yaml);
  assert.ok(parsed.spec);
  const soxlBars = generateHistoricalBars('SOXL', '1d', '2021-01-04', '2025-12-31');
  const spyBars = generateHistoricalBars('SPY', '1d', '2021-01-04', '2025-12-31');

  const rs = computeRelativeStrengthSeries(soxlBars, spyBars);
  const validRs = rs.filter((v): v is number => v !== null);
  assert.ok(validRs.length > 50, 'Expected computed RS values');
  for (const val of validRs) {
    assert.ok(val >= 1 && val <= 99, `RS Rating out of bounds: ${val}`);
  }

  const bt = runBacktest(
    {
      strategySpec: parsed.spec,
      symbols: ['SOXL'],
      startDate: '2022-01-03',
      endDate: '2025-12-31',
      initialCapital: 10000,
      commissionPerShare: 0.005,
      slippageBps: 5,
      sameBarResolution: 'stop_first',
      seed: 42,
      benchmarkBars: spyBars,
    },
    { SOXL: soxlBars }
  );

  // Verify benchmark follows SPY return rather than SOXL return
  const spyStart = spyBars.find((b) => b.timestamp.slice(0, 10) >= '2022-01-03')!;
  const spyEnd = spyBars[spyBars.length - 1];
  const expectedBenchFinal = 10000 * (spyEnd.close / spyStart.close);
  const actualBenchFinal = bt.equityCurve[bt.equityCurve.length - 1].benchmarkEquity;
  assert.ok(
    Math.abs(actualBenchFinal - expectedBenchFinal) / expectedBenchFinal < 0.01,
    `Expected SPY benchmark ~${expectedBenchFinal.toFixed(2)}, got ${actualBenchFinal}`
  );
});

test('backtester carries forward lastKnownPrice on missing-bar dates without snapping back to entry price', () => {
  const mkBars = (symbol: string, skipDate?: string): OHLCVBar[] => {
    const base = generateHistoricalBars(symbol, '1d', '2023-01-03', '2023-06-30');
    return skipDate ? base.filter((b) => b.timestamp.slice(0, 10) !== skipDate) : base;
  };
  const qqq = mkBars('QQQ');
  const spy = mkBars('SPY');
  // Create a synthetic steadily-rising asset missing one mid-window bar
  const rising: OHLCVBar[] = qqq
    .map((b, i) => {
      const px = 100 + i * 1.5;
      return {
        timestamp: b.timestamp,
        open: px,
        high: px + 1,
        low: px - 0.5,
        close: px + 0.5,
        volume: 2_000_000,
      };
    })
    .filter((_, idx) => idx !== 60);

  const spec = {
    strategy_id: 'test-always-long',
    name: 'Test Always Long',
    universe: ['RISE'],
    timeframe: '1d' as const,
    data_start: '2023-01-03',
    data_end: '2023-06-30',
    direction: 'long' as const,
    entry: { require_all: [{ close_above_sma: 10 }] },
    exit: { any_of: [{ time_stop_days: 90 }] },
    risk: {
      position_sizing: 'percent_equity_risk' as const,
      risk_per_trade: 2,
      stop_loss_pct: 10,
      max_position_pct_equity: 80,
      max_open_positions: 2,
      daily_loss_limit_pct: 10,
    },
    costs: {
      commission_per_share: 0,
      slippage_bps: 0,
    },
  };

  const res = runBacktest(
    {
      strategySpec: spec,
      symbols: ['RISE', 'QQQ'],
      startDate: qqq[35].timestamp.slice(0, 10),
      endDate: qqq[80].timestamp.slice(0, 10),
      initialCapital: 10000,
      commissionPerShare: 0,
      slippageBps: 0,
      sameBarResolution: 'stop_first',
      seed: 42,
      benchmarkBars: spy,
    },
    { RISE: rising, QQQ: qqq }
  );

  // On missing date (qqq[60]), equity should NOT drop sharply toward initialCapital
  const skippedDate = qqq[60].timestamp.slice(0, 10);
  const idx = res.equityCurve.findIndex((p) => p.date === skippedDate);
  assert.ok(idx > 0, 'Skipped date should exist on combined timeline');
  const prevEq = res.equityCurve[idx - 1].equity;
  const skipEq = res.equityCurve[idx].equity;
  assert.ok(
    Math.abs(skipEq - prevEq) / prevEq < 0.05,
    `Unexpected equity jump on missing bar date: prev=${prevEq}, skipped=${skipEq}`
  );
});

test('portfolio combiner preserves exact starting capital for small accounts and bounds correlation matrix', () => {
  const s1 = parseAndValidateStrategy(EXAMPLE_STRATEGY_YAMLS[0].yaml).spec!;
  const s2 = parseAndValidateStrategy(EXAMPLE_STRATEGY_YAMLS[1].yaml).spec!;
  const s3 = parseAndValidateStrategy(EXAMPLE_STRATEGY_YAMLS[2].yaml).spec!;

  const barsBySymbol = {
    SOXL: generateHistoricalBars('SOXL', '1d', '2021-01-04', '2025-12-31'),
    QQQ: generateHistoricalBars('QQQ', '1d', '2021-01-04', '2025-12-31'),
    NVDA: generateHistoricalBars('NVDA', '1d', '2021-01-04', '2025-12-31'),
    SPY: generateHistoricalBars('SPY', '1d', '2021-01-04', '2025-12-31'),
  };

  const blend = runPortfolioBlend(
    {
      items: [
        { strategyId: 1, strategyName: 'Strat A', spec: s1, symbols: ['SOXL'], weightPct: 33 },
        { strategyId: 2, strategyName: 'Strat B', spec: s2, symbols: ['QQQ'], weightPct: 33 },
        { strategyId: 3, strategyName: 'Strat C', spec: s3, symbols: ['NVDA'], weightPct: 34 },
      ],
      startDate: '2022-01-03',
      endDate: '2025-12-31',
      initialCapital: 2000,
      commissionPerShare: 0.005,
      slippageBps: 5,
    },
    barsBySymbol,
    barsBySymbol.SPY
  );

  assert.equal(blend.initialCapital, 2000);
  // First point equity should be right at $2,000 (never $3,000 from a $1,000 per-component floor)
  assert.ok(
    Math.abs(blend.equityCurve[0].blendedEquity - 2000) < 50,
    `Starting blended equity distorted: ${blend.equityCurve[0].blendedEquity}`
  );
  assert.equal(blend.correlationMatrix['Strat A']['Strat A'], 1);
  assert.ok(
    blend.avgPairwiseCorrelation >= -1 && blend.avgPairwiseCorrelation <= 1,
    `Out-of-bounds correlation: ${blend.avgPairwiseCorrelation}`
  );
});

test('top 5 recommended swing strategies parse cleanly and produce realistic zero-lookahead trades', () => {
  const targetIds = [
    'oneil_canslim_rs_leader_v1',
    'ttm_volatility_squeeze_v1',
    'institutional_21ema_pullback_v1',
    'bb_panic_snapback_v1',
    'bear_regime_short_breakdown_v1',
  ];

  const syms = ['SPY', 'QQQ', 'NVDA', 'AAPL', 'MSFT', 'TSLA', 'SOXL', 'IWM'];
  const barsMap: Record<string, OHLCVBar[]> = {};
  for (const s of syms) {
    barsMap[s] = generateHistoricalBars(s, '1d', '2019-01-02', '2026-12-01', 'forward');
  }

  for (const id of targetIds) {
    const ex = EXAMPLE_STRATEGY_YAMLS.find((e) => e.id === id);
    assert.ok(ex, `Missing strategy template: ${id}`);
    const parsed = parseAndValidateStrategy(ex.yaml);
    assert.equal(parsed.valid, true, `Invalid YAML for ${id}: ${parsed.errors.join(', ')}`);
    assert.ok(parsed.spec);

    const bt = runBacktest(
      {
        strategySpec: parsed.spec,
        symbols: parsed.spec.universe,
        startDate: '2021-01-04',
        endDate: '2026-11-30',
        initialCapital: 25000,
        commissionPerShare: parsed.spec.costs.commission_per_share,
        slippageBps: parsed.spec.costs.slippage_bps,
        sameBarResolution: 'stop_first',
        seed: 42,
        benchmarkBars: barsMap.SPY,
      },
      barsMap
    );

    assert.ok(bt.trades.length >= 20, `Expected >= 20 trades for ${id}, got ${bt.trades.length}`);
    for (const tr of bt.trades) {
      assert.ok(tr.entryDate > tr.signalDate, `${id}: entry ${tr.entryDate} must be after signal ${tr.signalDate}`);
      if (id === 'bear_regime_short_breakdown_v1') {
        assert.equal(tr.direction, 'short');
      } else {
        assert.equal(tr.direction, 'long');
      }
    }
  }
});

