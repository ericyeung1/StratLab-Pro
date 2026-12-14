import {
  barsPerYearFor,
  floorQty,
  isCryptoSymbol,
  isCryptoUniverse,
  roundPrice,
} from './cryptoUtils.ts';
import {
  computeAllIndicators,
  computeDonchian,
  computeEMA,
  computeRelativeStrengthSeries,
  computeSMA,
} from './indicators.ts';
import type {
  BacktestConfig,
  BacktestMetrics,
  BacktestResult,
  BacktestTrade,
  BreakdownBucket,
  ConditionRule,
  EquityPoint,
  IndicatorSeries,
  MonthlyReturnCell,
  OHLCVBar,
  StrategySpec,
} from './types.ts';

function fnv1aHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

interface DynamicIndicatorCache {
  ema: Map<number, (number | null)[]>;
  sma: Map<number, (number | null)[]>;
  donchianHigh: Map<number, (number | null)[]>;
  donchianLow: Map<number, (number | null)[]>;
}

interface MarketBenchmarkContext {
  bars: OHLCVBar[];
  dates: string[];
  closes: number[];
  ema9: (number | null)[];
  ema21: (number | null)[];
  smaCache: Map<number, (number | null)[]>;
  byDate: Map<string, number>;
}

function findBenchmarkIdxOnOrBefore(ctx: MarketBenchmarkContext, dateKey: string): number | undefined {
  const exact = ctx.byDate.get(dateKey);
  if (exact !== undefined) return exact;
  let lo = 0;
  let hi = ctx.dates.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ctx.dates[mid] <= dateKey) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? best : undefined;
}

interface OpenPosition {
  symbol: string;
  direction: 'long' | 'short';
  signalDate: string;
  entryDate: string;
  entryBarIdx: number;
  entryPrice: number;
  lastKnownPrice: number;
  shares: number;
  stopPrice: number;
  initialRiskPerShare: number;
  peakPrice: number;
  troughPrice: number;
  entryCommission: number;
  entrySlippage: number;
  scaledOut: boolean;
  movedToBreakeven: boolean;
  volatilityRegime: 'Low' | 'Normal' | 'High';
  marketRegime: 'Uptrend' | 'Sideways' | 'Downtrend';
}

function getDynamicEma(closes: number[], period: number, cache: DynamicIndicatorCache): (number | null)[] {
  let arr = cache.ema.get(period);
  if (!arr) {
    arr = computeEMA(closes, period);
    cache.ema.set(period, arr);
  }
  return arr;
}

function getDynamicSma(closes: number[], period: number, cache: DynamicIndicatorCache): (number | null)[] {
  let arr = cache.sma.get(period);
  if (!arr) {
    arr = computeSMA(closes, period);
    cache.sma.set(period, arr);
  }
  return arr;
}

function getDynamicDonchian(
  bars: OHLCVBar[],
  period: number,
  cache: DynamicIndicatorCache
): { high: (number | null)[]; low: (number | null)[] } {
  let h = cache.donchianHigh.get(period);
  let l = cache.donchianLow.get(period);
  if (!h || !l) {
    const d = computeDonchian(bars, period);
    h = d.high;
    l = d.low;
    cache.donchianHigh.set(period, h);
    cache.donchianLow.set(period, l);
  }
  return { high: h, low: l };
}

function evaluateRule(
  rule: ConditionRule,
  i: number,
  bars: OHLCVBar[],
  closes: number[],
  ind: IndicatorSeries,
  cache: DynamicIndicatorCache,
  pos?: OpenPosition,
  marketCtx?: MarketBenchmarkContext | null,
  rsSeries?: (number | null)[] | null
): boolean {
  if (i < 1) return false;
  const bar = bars[i];

  // Profit-gating check for exit rules
  if (rule.require_min_profit_pct !== undefined && pos) {
    const openRetPct =
      pos.direction === 'long'
        ? ((bar.close - pos.entryPrice) / pos.entryPrice) * 100
        : ((pos.entryPrice - bar.close) / pos.entryPrice) * 100;
    if (openRetPct < rule.require_min_profit_pct) {
      return false;
    }
  }

  if (rule.stoch_k_crosses_above !== undefined) {
    const prevK = ind.stochK[i - 1];
    const currK = ind.stochK[i];
    if (prevK === null || currK === null) return false;
    // Trigger on genuine cross-up OR fresh recovery bounce out of oversold zone
    return prevK <= rule.stoch_k_crosses_above && currK > rule.stoch_k_crosses_above;
  }

  if (rule.stoch_k_crosses_below !== undefined) {
    const prevK = ind.stochK[i - 1];
    const currK = ind.stochK[i];
    if (prevK === null || currK === null) return false;
    return prevK >= rule.stoch_k_crosses_below && currK < rule.stoch_k_crosses_below;
  }

  if (rule.stoch_k_above !== undefined) {
    const currK = ind.stochK[i];
    if (currK === null) return false;
    return currK > rule.stoch_k_above;
  }

  if (rule.stoch_k_below !== undefined) {
    const currK = ind.stochK[i];
    if (currK === null) return false;
    return currK < rule.stoch_k_below;
  }

  if (rule.rsi_below !== undefined) {
    const r = ind.rsi14[i];
    if (r === null) return false;
    return r < rule.rsi_below;
  }

  if (rule.rsi_above !== undefined) {
    const r = ind.rsi14[i];
    if (r === null) return false;
    return r > rule.rsi_above;
  }

  if (rule.rsi2_below !== undefined) {
    const r2 = ind.rsi2[i];
    if (r2 === null) return false;
    return r2 < rule.rsi2_below;
  }

  if (rule.rsi2_above !== undefined) {
    const r2 = ind.rsi2[i];
    if (r2 === null) return false;
    return r2 > rule.rsi2_above;
  }

  if (rule.adx_above !== undefined) {
    const adx = ind.adx14[i];
    if (adx === null) return false;
    return adx > rule.adx_above;
  }

  if (rule.close_above_ema !== undefined) {
    const ema = getDynamicEma(closes, rule.close_above_ema, cache)[i];
    if (ema === null) return false;
    return bar.close > ema;
  }

  if (rule.close_below_ema !== undefined) {
    const ema = getDynamicEma(closes, rule.close_below_ema, cache)[i];
    if (ema === null) return false;
    return bar.close < ema;
  }

  if (rule.close_above_sma !== undefined) {
    const sma = getDynamicSma(closes, rule.close_above_sma, cache)[i];
    if (sma === null) return false;
    return bar.close > sma;
  }

  if (rule.close_below_sma !== undefined) {
    const sma = getDynamicSma(closes, rule.close_below_sma, cache)[i];
    if (sma === null) return false;
    return bar.close < sma;
  }

  if (rule.ema_fast_above_slow !== undefined) {
    const fast = ind.ema9[i];
    const slow = ind.ema21[i];
    if (fast === null || slow === null) return false;
    return rule.ema_fast_above_slow ? fast > slow : fast < slow;
  }

  if (rule.macd_histogram_turns_positive) {
    const prev = ind.macdHist[i - 1];
    const curr = ind.macdHist[i];
    if (prev === null || curr === null) return false;
    // Price-scale-invariant positive inflection (zero cross or rising momentum near inflection)
    return (prev <= 0 && curr > 0) || (curr > prev && curr > -bar.close * 0.012);
  }

  if (rule.macd_histogram_turns_negative) {
    const prev = ind.macdHist[i - 1];
    const curr = ind.macdHist[i];
    if (prev === null || curr === null) return false;
    return prev >= 0 && curr < 0;
  }

  if (rule.macd_above_signal !== undefined) {
    const m = ind.macdLine[i];
    const s = ind.macdSignal[i];
    if (m === null || s === null) return false;
    return rule.macd_above_signal ? m > s : m < s;
  }

  if (rule.price_breaks_donchian_high !== undefined) {
    const dh = getDynamicDonchian(bars, rule.price_breaks_donchian_high, cache).high[i];
    if (dh === null) return false;
    return bar.close > dh;
  }

  if (rule.price_breaks_donchian_low !== undefined) {
    const dl = getDynamicDonchian(bars, rule.price_breaks_donchian_low, cache).low[i];
    if (dl === null) return false;
    return bar.close < dl;
  }

  if (rule.close_below_bb_lower) {
    const lower = ind.bbLower[i];
    if (lower === null) return false;
    return bar.close < lower;
  }

  if (rule.close_above_bb_upper) {
    const upper = ind.bbUpper[i];
    if (upper === null) return false;
    return bar.close > upper;
  }

  if (rule.volume_above_sma_mult !== undefined) {
    const vs = ind.volSma20[i];
    if (vs === null || vs <= 0) return false;
    return bar.volume > vs * rule.volume_above_sma_mult;
  }

  if (rule.prior_momentum_min_pct !== undefined) {
    const lookbackShort = Math.max(0, i - 21);
    const lookbackMed = Math.max(0, i - 63);
    const baseShort = bars[lookbackShort]?.close ?? 0;
    const baseMed = bars[lookbackMed]?.close ?? 0;
    const retShort = baseShort > 0 ? ((bar.close - baseShort) / baseShort) * 100 : -999;
    const retMed = baseMed > 0 ? ((bar.close - baseMed) / baseMed) * 100 : -999;
    return Math.max(retShort, retMed) >= rule.prior_momentum_min_pct;
  }

  if (rule.volatility_contraction_max_ratio !== undefined) {
    if (i < 20) return false;
    let shortSum = 0;
    let longSum = 0;
    for (let k = i - 4; k <= i; k++) shortSum += bars[k].high - bars[k].low;
    for (let k = i - 19; k <= i; k++) longSum += bars[k].high - bars[k].low;
    const shortAvg = shortSum / 5;
    const longAvg = longSum / 20;
    if (longAvg <= 0) return false;
    return shortAvg / longAvg <= rule.volatility_contraction_max_ratio;
  }

  if (rule.market_above_sma !== undefined) {
    if (!marketCtx) return true;
    const dateKey = bar.timestamp.slice(0, 10);
    const mIdx = findBenchmarkIdxOnOrBefore(marketCtx, dateKey);
    if (mIdx === undefined) return false;
    let smaArr = marketCtx.smaCache.get(rule.market_above_sma);
    if (!smaArr) {
      smaArr = computeSMA(marketCtx.closes, rule.market_above_sma);
      marketCtx.smaCache.set(rule.market_above_sma, smaArr);
    }
    const smaVal = smaArr[mIdx];
    if (smaVal === null) return false;
    return marketCtx.bars[mIdx].close > smaVal;
  }

  if (rule.market_ema_uptrend !== undefined) {
    if (!marketCtx) return true;
    const dateKey = bar.timestamp.slice(0, 10);
    const mIdx = findBenchmarkIdxOnOrBefore(marketCtx, dateKey);
    if (mIdx === undefined) return false;
    const fast = marketCtx.ema9[mIdx];
    const slow = marketCtx.ema21[mIdx];
    if (fast === null || slow === null) return false;
    return rule.market_ema_uptrend ? fast > slow : fast < slow;
  }

  if (rule.min_rs_rating !== undefined) {
    if (!rsSeries) return true;
    const rs = rsSeries[i];
    if (rs === null) return false;
    return rs >= rule.min_rs_rating;
  }

  if (rule.time_stop_days !== undefined && pos) {
    if (bar.timestamp.length > 10 && pos.entryDate.length > 10) {
      const elapsedDays =
        (Date.parse(bar.timestamp) - Date.parse(pos.entryDate)) / 86_400_000;
      if (Number.isFinite(elapsedDays)) {
        return elapsedDays >= rule.time_stop_days;
      }
    }
    return i - pos.entryBarIdx >= rule.time_stop_days;
  }

  if (rule.take_profit_pct !== undefined && pos) {
    const retPct =
      pos.direction === 'long'
        ? ((bar.close - pos.entryPrice) / pos.entryPrice) * 100
        : ((pos.entryPrice - bar.close) / pos.entryPrice) * 100;
    return retPct >= rule.take_profit_pct;
  }

  if (rule.trailing_stop_pct !== undefined && pos) {
    if (pos.direction === 'long') {
      const trailLevel = pos.peakPrice * (1 - rule.trailing_stop_pct / 100);
      return bar.close <= trailLevel;
    } else {
      const trailLevel = pos.troughPrice * (1 + rule.trailing_stop_pct / 100);
      return bar.close >= trailLevel;
    }
  }

  return false;
}

function applyParameterOverrides(spec: StrategySpec, overrides?: Record<string, number>): StrategySpec {
  if (!overrides || Object.keys(overrides).length === 0) return spec;
  const cloned: StrategySpec = JSON.parse(JSON.stringify(spec));

  if (overrides.stop_loss_pct !== undefined) {
    cloned.risk.stop_loss_pct = overrides.stop_loss_pct;
  }
  if (overrides.risk_per_trade !== undefined) {
    cloned.risk.risk_per_trade = overrides.risk_per_trade;
  }
  if (overrides.max_position_pct_equity !== undefined) {
    cloned.risk.max_position_pct_equity = overrides.max_position_pct_equity;
  }
  if (overrides.take_profit_pct !== undefined) {
    cloned.risk.take_profit_pct = overrides.take_profit_pct;
  }

  const patchRules = (rules?: ConditionRule[]) => {
    if (!rules) return;
    for (const r of rules) {
      if (overrides.stoch_entry_level !== undefined && r.stoch_k_crosses_above !== undefined) {
        r.stoch_k_crosses_above = overrides.stoch_entry_level;
      }
      if (overrides.stoch_exit_level !== undefined && r.stoch_k_above !== undefined) {
        r.stoch_k_above = overrides.stoch_exit_level;
      }
      if (overrides.ema_period !== undefined && r.close_above_ema !== undefined) {
        r.close_above_ema = Math.round(overrides.ema_period);
      }
      if (overrides.ema_period !== undefined && r.close_below_ema !== undefined) {
        r.close_below_ema = Math.round(overrides.ema_period);
      }
      if (overrides.rsi_below !== undefined && r.rsi_below !== undefined) {
        r.rsi_below = overrides.rsi_below;
      }
      if (overrides.time_stop_days !== undefined && r.time_stop_days !== undefined) {
        r.time_stop_days = Math.round(overrides.time_stop_days);
      }
      if (overrides.donchian_period !== undefined && r.price_breaks_donchian_high !== undefined) {
        r.price_breaks_donchian_high = Math.round(overrides.donchian_period);
      }
      if (overrides.trailing_stop_pct !== undefined && r.trailing_stop_pct !== undefined) {
        r.trailing_stop_pct = overrides.trailing_stop_pct;
      }
    }
  };

  patchRules(cloned.entry.require_all);
  patchRules(cloned.entry.any_of);
  patchRules(cloned.exit.any_of);
  patchRules(cloned.exit.require_all);

  return cloned;
}

function classifyVolatilityRegime(
  atr: number | null,
  close: number,
  isCrypto = false
): 'Low' | 'Normal' | 'High' {
  if (!atr || close <= 0) return 'Normal';
  const atrPct = (atr / close) * 100;
  if (isCrypto) {
    if (atrPct < 3.0) return 'Low';
    if (atrPct > 7.0) return 'High';
    return 'Normal';
  }
  if (atrPct < 1.8) return 'Low';
  if (atrPct > 4.2) return 'High';
  return 'Normal';
}

function classifyMarketRegime(close: number, sma50: number | null, sma200: number | null): 'Uptrend' | 'Sideways' | 'Downtrend' {
  if (sma200 === null || sma50 === null) return 'Sideways';
  if (close > sma200 && sma50 > sma200 * 1.01) return 'Uptrend';
  if (close < sma200 && sma50 < sma200 * 0.99) return 'Downtrend';
  return 'Sideways';
}

function buildBreakdown(trades: BacktestTrade[], keyFn: (t: BacktestTrade) => string): BreakdownBucket[] {
  const groups = new Map<string, BacktestTrade[]>();
  for (const t of trades) {
    const k = keyFn(t);
    const list = groups.get(k) ?? [];
    list.push(t);
    groups.set(k, list);
  }

  return Array.from(groups.entries())
    .map(([label, list]) => {
      const wins = list.filter((t) => t.netPnl > 0);
      const grossWin = wins.reduce((s, t) => s + t.netPnl, 0);
      const grossLoss = Math.abs(list.filter((t) => t.netPnl <= 0).reduce((s, t) => s + t.netPnl, 0));
      const netPnl = list.reduce((s, t) => s + t.netPnl, 0);
      const avgRet = list.length > 0 ? list.reduce((s, t) => s + t.returnPct, 0) / list.length : 0;
      const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 5.0 : 0;
      return {
        label,
        trades: list.length,
        winRatePct: Number(((wins.length / Math.max(1, list.length)) * 100).toFixed(1)),
        netPnl: Number(netPnl.toFixed(2)),
        profitFactor: Number(pf.toFixed(2)),
        avgReturnPct: Number(avgRet.toFixed(2)),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function runBacktest(
  config: BacktestConfig,
  barsBySymbol: Record<string, OHLCVBar[]>
): BacktestResult {
  const seed = config.seed ?? 42;
  const spec = applyParameterOverrides(config.strategySpec, config.parameterOverrides);
  const activeSymbols = config.symbols.filter((s) => (barsBySymbol[s]?.length ?? 0) > 30);

  const isIntraday = spec.timeframe !== '1d';
  const keyOfBar = (b: OHLCVBar): string => (isIntraday ? b.timestamp : b.timestamp.slice(0, 10));

  const hashInput = JSON.stringify({
    spec,
    symbols: activeSymbols,
    startDate: config.startDate,
    endDate: config.endDate,
    initialCapital: config.initialCapital,
    commissionPerShare: config.commissionPerShare,
    commissionBps: config.commissionBps ?? spec.costs.commission_bps ?? null,
    slippageBps: config.slippageBps,
    sameBarResolution: config.sameBarResolution,
    seed,
  });
  const reproducibilityHash = fnv1aHash(hashInput);

  if (activeSymbols.length === 0) {
    return emptyBacktestResult(config.initialCapital, reproducibilityHash, seed, [
      'No market data bars found for selected symbols in the requested date range.',
    ]);
  }

  const allCrypto = isCryptoUniverse(activeSymbols);

  // Build broad-market benchmark context (BTC-USD for crypto universes, SPY for equities)
  const fallbackBenchBars = allCrypto
    ? (barsBySymbol['BTC-USD'] ?? barsBySymbol[activeSymbols[0]] ?? [])
    : (barsBySymbol['SPY'] ?? []);
  const rawBenchmark = (config.benchmarkBars ?? fallbackBenchBars)
    .filter((b) => b.timestamp.slice(0, 10) <= config.endDate)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  let marketCtx: MarketBenchmarkContext | null = null;
  if (rawBenchmark.length >= 30) {
    const bDates = rawBenchmark.map((b) => b.timestamp.slice(0, 10));
    const bCloses = rawBenchmark.map((b) => b.close);
    const bByDate = new Map<string, number>();
    bDates.forEach((dt, idx) => bByDate.set(dt, idx));
    marketCtx = {
      bars: rawBenchmark,
      dates: bDates,
      closes: bCloses,
      ema9: computeEMA(bCloses, 9),
      ema21: computeEMA(bCloses, 21),
      smaCache: new Map(),
      byDate: bByDate,
    };
  }

  // Filter bars to date range and precompute indicators per symbol
  const symData = new Map<
    string,
    {
      bars: OHLCVBar[];
      closes: number[];
      ind: IndicatorSeries;
      rsSeries: (number | null)[] | null;
      cache: DynamicIndicatorCache;
      byDate: Map<string, number>;
      isCrypto: boolean;
    }
  >();

  const dateSet = new Set<string>();
  let hasWeekendBars = false;
  for (const sym of activeSymbols) {
    const raw = barsBySymbol[sym] ?? [];
    // Include warmup bars prior to startDate so indicators are ready on startDate
    const allBeforeEnd = raw
      .filter((b) => b.timestamp.slice(0, 10) <= config.endDate)
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    if (allBeforeEnd.length < 30) continue;

    const closes = allBeforeEnd.map((b) => b.close);
    const ind = computeAllIndicators(allBeforeEnd);
    const rsSeries = marketCtx ? computeRelativeStrengthSeries(allBeforeEnd, marketCtx.bars) : null;
    const byDate = new Map<string, number>();
    allBeforeEnd.forEach((b, idx) => {
      const k = keyOfBar(b);
      const d = b.timestamp.slice(0, 10);
      byDate.set(k, idx);
      if (d >= config.startDate && d <= config.endDate) {
        dateSet.add(k);
        if (!hasWeekendBars) {
          const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
          if (dow === 0 || dow === 6) hasWeekendBars = true;
        }
      }
    });

    symData.set(sym, {
      bars: allBeforeEnd,
      closes,
      ind,
      rsSeries,
      cache: {
        ema: new Map(),
        sma: new Map(),
        donchianHigh: new Map(),
        donchianLow: new Map(),
      },
      byDate,
      isCrypto: isCryptoSymbol(sym),
    });
  }

  const timeline = Array.from(dateSet).sort();
  if (timeline.length < 5) {
    return emptyBacktestResult(config.initialCapital, reproducibilityHash, seed, [
      'Date range contains fewer than 5 trading bars.',
    ]);
  }

  const isCryptoTimeline = allCrypto || hasWeekendBars;
  const annualDays = isCryptoTimeline ? 365 : 252;
  const borrowAnnualPct = spec.costs.borrow_fee_annual_pct ?? 0;

  const computeLegCommission = (sym: string, qty: number, execPrice: number): number => {
    const isCrypto = isCryptoSymbol(sym);
    const configuredBps = config.commissionBps ?? spec.costs.commission_bps;
    const effectiveBps = configuredBps !== undefined ? configuredBps : isCrypto ? 10 : 0;
    if (effectiveBps > 0 || isCrypto) {
      return qty * execPrice * (effectiveBps / 10000);
    }
    return qty * config.commissionPerShare;
  };

  const computeShortBorrowFee = (pos: OpenPosition, exitDate: string, qty: number): number => {
    if (pos.direction !== 'short' || borrowAnnualPct <= 0) return 0;
    const startMs = Date.parse(pos.entryDate.slice(0, 10));
    const endMs = Date.parse(exitDate.slice(0, 10));
    const heldDays = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(1, (endMs - startMs) / 86_400_000) : 1;
    return pos.entryPrice * qty * (borrowAnnualPct / 100) * (heldDays / annualDays);
  };

  let cash = config.initialCapital;
  let realizedPnl = 0;
  let totalCommissions = 0;
  let totalSlippage = 0;
  let tradeSeq = 1;

  const openPositions = new Map<string, OpenPosition>();
  // Pending next-bar-open signals generated strictly at prior bar close (zero lookahead)
  const pendingEntries = new Map<string, { direction: 'long' | 'short'; signalDate: string }>();
  const pendingExits = new Map<string, { reason: string }>();
  const trades: BacktestTrade[] = [];
  const equityCurve: EquityPoint[] = [];

  const useMarketBench = marketCtx !== null && marketCtx.bars.length > 0;
  const benchSym = allCrypto
    ? symData.has('BTC-USD')
      ? 'BTC-USD'
      : activeSymbols[0]
    : symData.has('SPY')
      ? 'SPY'
      : activeSymbols[0];
  let benchStartPrice = 100;
  if (useMarketBench && marketCtx) {
    const firstBenchClose = timeline
      .map((tk) => {
        const idx = findBenchmarkIdxOnOrBefore(marketCtx!, tk.slice(0, 10));
        return idx !== undefined ? marketCtx!.bars[idx].close : undefined;
      })
      .find((v): v is number => v !== undefined);
    benchStartPrice = firstBenchClose ?? marketCtx.bars[0].close ?? 100;
  } else {
    const benchStartIdx = symData.get(benchSym)?.byDate.get(timeline[0]);
    benchStartPrice =
      benchStartIdx !== undefined ? symData.get(benchSym)!.bars[benchStartIdx].close : 100;
  }
  let lastBenchPrice = benchStartPrice;

  let peakEquity = config.initialCapital;
  let exposedDays = 0;
  let prevDayEquity = config.initialCapital;

  for (let tIdx = 0; tIdx < timeline.length; tIdx++) {
    const date = timeline[tIdx];

    // 1. Execute pending EXITS at today's OPEN
    for (const [sym, exitReq] of Array.from(pendingExits.entries())) {
      pendingExits.delete(sym);
      const pos = openPositions.get(sym);
      const sd = symData.get(sym);
      if (!pos || !sd) continue;
      const barIdx = sd.byDate.get(date);
      if (barIdx === undefined) continue;
      const bar = sd.bars[barIdx];

      const slipMult = config.slippageBps / 10000;
      const execPrice =
        pos.direction === 'long' ? bar.open * (1 - slipMult) : bar.open * (1 + slipMult);
      const exitSlip = Math.abs(bar.open - execPrice) * pos.shares;
      const exitComm = computeLegCommission(sym, pos.shares, execPrice) + computeShortBorrowFee(pos, date, pos.shares);

      const grossPnl =
        pos.direction === 'long'
          ? (execPrice - pos.entryPrice) * pos.shares
          : (pos.entryPrice - execPrice) * pos.shares;
      const totalComm = pos.entryCommission + exitComm;
      const totalSlip = pos.entrySlippage + exitSlip;
      const netPnl = grossPnl - totalComm;

      cash += pos.direction === 'long' ? execPrice * pos.shares - exitComm : pos.entryPrice * pos.shares + grossPnl - exitComm;
      realizedPnl += netPnl;
      totalCommissions += exitComm;
      totalSlippage += exitSlip;

      const denomRisk = Math.max(1e-6, pos.initialRiskPerShare * pos.shares);
      trades.push({
        id: tradeSeq++,
        symbol: sym,
        direction: pos.direction,
        signalDate: pos.signalDate,
        entryDate: pos.entryDate,
        exitDate: date,
        entryPrice: roundPrice(pos.entryPrice),
        exitPrice: roundPrice(execPrice),
        shares: pos.shares,
        stopPrice: roundPrice(pos.stopPrice),
        grossPnl: Number(grossPnl.toFixed(2)),
        commission: Number(totalComm.toFixed(2)),
        slippageCost: Number(totalSlip.toFixed(2)),
        netPnl: Number(netPnl.toFixed(2)),
        returnPct: Number(((netPnl / Math.max(1e-6, pos.entryPrice * pos.shares)) * 100).toFixed(2)),
        rMultiple: Number((netPnl / denomRisk).toFixed(2)),
        holdingBars: Math.max(1, barIdx - pos.entryBarIdx),
        exitReason: exitReq.reason,
        volatilityRegime: pos.volatilityRegime,
        marketRegime: pos.marketRegime,
      });
      openPositions.delete(sym);
    }

    // Check daily loss limit before opening new positions
    const dayStartEquity = computePortfolioEquity(cash, openPositions, symData, date);
    const dailyLossPct = prevDayEquity > 0 ? ((prevDayEquity - dayStartEquity) / prevDayEquity) * 100 : 0;
    const dailyLossHalted = dailyLossPct >= spec.risk.daily_loss_limit_pct;

    // 2. Execute pending ENTRIES at today's OPEN
    for (const [sym, entryReq] of Array.from(pendingEntries.entries())) {
      pendingEntries.delete(sym);
      if (dailyLossHalted) continue;
      if (openPositions.has(sym)) continue;
      if (openPositions.size >= spec.risk.max_open_positions) continue;

      const sd = symData.get(sym);
      if (!sd) continue;
      const barIdx = sd.byDate.get(date);
      if (barIdx === undefined) continue;
      const bar = sd.bars[barIdx];

      const slipMult = config.slippageBps / 10000;
      const fillPrice =
        entryReq.direction === 'long' ? bar.open * (1 + slipMult) : bar.open * (1 - slipMult);
      const stopDist = fillPrice * (spec.risk.stop_loss_pct / 100);
      if (stopDist <= 0 || fillPrice <= 0) continue;

      const fractional = config.allowFractional ?? sd.isCrypto;
      const currentEquity = computePortfolioEquity(cash, openPositions, symData, date);
      const maxPositionDollars = Math.min(
        cash * 0.98,
        currentEquity * (spec.risk.max_position_pct_equity / 100)
      );

      let targetShares = 0;
      if (spec.risk.position_sizing === 'fixed_dollar_risk') {
        targetShares = floorQty(spec.risk.risk_per_trade / stopDist, fractional);
      } else if (spec.risk.position_sizing === 'percent_equity_risk') {
        const riskDollars = currentEquity * (spec.risk.risk_per_trade / 100);
        targetShares = floorQty(riskDollars / stopDist, fractional);
      } else if (spec.risk.position_sizing === 'fixed_dollar_notional') {
        targetShares = floorQty(spec.risk.risk_per_trade / fillPrice, fractional);
      } else if (spec.risk.position_sizing === 'fixed_shares') {
        targetShares = floorQty(spec.risk.risk_per_trade, fractional);
      } else if (spec.risk.position_sizing === 'volatility_atr') {
        const atr = sd.ind.atr14[Math.max(0, barIdx - 1)] ?? stopDist;
        targetShares = floorQty(spec.risk.risk_per_trade / Math.max(1e-8, atr * 2), fractional);
      }

      const maxAffordableShares = floorQty(maxPositionDollars / fillPrice, fractional);
      const shares = Math.max(0, Math.min(targetShares, maxAffordableShares));
      if (fractional ? shares <= 0 || shares * fillPrice < 10 : shares < 1) continue;

      const entryComm = computeLegCommission(sym, shares, fillPrice);
      const entrySlip = Math.abs(fillPrice - bar.open) * shares;
      if (shares * fillPrice + entryComm > cash) continue;

      cash -= shares * fillPrice + entryComm;
      totalCommissions += entryComm;
      totalSlippage += entrySlip;

      const stopPrice =
        entryReq.direction === 'long'
          ? fillPrice * (1 - spec.risk.stop_loss_pct / 100)
          : fillPrice * (1 + spec.risk.stop_loss_pct / 100);

      const prevBarIdx = Math.max(0, barIdx - 1);
      openPositions.set(sym, {
        symbol: sym,
        direction: entryReq.direction,
        signalDate: entryReq.signalDate,
        entryDate: date,
        entryBarIdx: barIdx,
        entryPrice: fillPrice,
        lastKnownPrice: fillPrice,
        shares,
        stopPrice,
        initialRiskPerShare: stopDist,
        peakPrice: bar.high,
        troughPrice: bar.low,
        entryCommission: entryComm,
        entrySlippage: entrySlip,
        scaledOut: false,
        movedToBreakeven: false,
        volatilityRegime: classifyVolatilityRegime(
          sd.ind.atr14[prevBarIdx],
          sd.bars[prevBarIdx].close,
          sd.isCrypto
        ),
        marketRegime: classifyMarketRegime(
          sd.bars[prevBarIdx].close,
          sd.ind.sma50[prevBarIdx],
          sd.ind.sma200[prevBarIdx]
        ),
      });
    }

    // 3. Intra-bar STOP LOSS & TAKE PROFIT resolution (configurable stop_first default)
    for (const [sym, pos] of Array.from(openPositions.entries())) {
      const sd = symData.get(sym);
      if (!sd) continue;
      const barIdx = sd.byDate.get(date);
      if (barIdx === undefined) continue;
      const bar = sd.bars[barIdx];
      pos.lastKnownPrice = bar.close;

      pos.peakPrice = Math.max(pos.peakPrice, bar.high);
      pos.troughPrice = Math.min(pos.troughPrice, bar.low);

      const tpPct = spec.risk.take_profit_pct;
      const targetPrice =
        tpPct !== undefined
          ? pos.direction === 'long'
            ? pos.entryPrice * (1 + tpPct / 100)
            : pos.entryPrice * (1 - tpPct / 100)
          : null;

      const stopHit =
        pos.direction === 'long' ? bar.low <= pos.stopPrice : bar.high >= pos.stopPrice;
      const targetHit =
        targetPrice !== null &&
        (pos.direction === 'long' ? bar.high >= targetPrice : bar.low <= targetPrice);

      let triggerReason: string | null = null;
      let rawFillPrice = 0;

      if (stopHit && targetHit) {
        if (config.sameBarResolution === 'target_first' && targetPrice !== null) {
          triggerReason = 'Take Profit (same-bar target_first)';
          rawFillPrice = targetPrice;
        } else {
          triggerReason = 'Stop Loss (same-bar stop_first)';
          rawFillPrice = pos.stopPrice;
        }
      } else if (stopHit) {
        triggerReason = 'Stop Loss';
        // Handle gap-down through stop realistically using bar open if open already breached stop
        rawFillPrice =
          pos.direction === 'long'
            ? Math.min(bar.open, pos.stopPrice)
            : Math.max(bar.open, pos.stopPrice);
      } else if (targetHit && targetPrice !== null) {
        triggerReason = 'Take Profit';
        rawFillPrice = targetPrice;
      }

      if (triggerReason) {
        const slipMult = config.slippageBps / 10000;
        const execPrice =
          pos.direction === 'long' ? rawFillPrice * (1 - slipMult) : rawFillPrice * (1 + slipMult);
        const exitSlip = Math.abs(rawFillPrice - execPrice) * pos.shares;
        const exitComm = computeLegCommission(sym, pos.shares, execPrice) + computeShortBorrowFee(pos, date, pos.shares);
        const grossPnl =
          pos.direction === 'long'
            ? (execPrice - pos.entryPrice) * pos.shares
            : (pos.entryPrice - execPrice) * pos.shares;
        const totalComm = pos.entryCommission + exitComm;
        const totalSlip = pos.entrySlippage + exitSlip;
        const netPnl = grossPnl - totalComm;

        cash +=
          pos.direction === 'long'
            ? execPrice * pos.shares - exitComm
            : pos.entryPrice * pos.shares + grossPnl - exitComm;
        realizedPnl += netPnl;
        totalCommissions += exitComm;
        totalSlippage += exitSlip;

        const denomRisk = Math.max(1e-6, pos.initialRiskPerShare * pos.shares);
        trades.push({
          id: tradeSeq++,
          symbol: sym,
          direction: pos.direction,
          signalDate: pos.signalDate,
          entryDate: pos.entryDate,
          exitDate: date,
          entryPrice: roundPrice(pos.entryPrice),
          exitPrice: roundPrice(execPrice),
          shares: pos.shares,
          stopPrice: roundPrice(pos.stopPrice),
          grossPnl: Number(grossPnl.toFixed(2)),
          commission: Number(totalComm.toFixed(2)),
          slippageCost: Number(totalSlip.toFixed(2)),
          netPnl: Number(netPnl.toFixed(2)),
          returnPct: Number(((netPnl / Math.max(1e-6, pos.entryPrice * pos.shares)) * 100).toFixed(2)),
          rMultiple: Number((netPnl / denomRisk).toFixed(2)),
          holdingBars: Math.max(1, barIdx - pos.entryBarIdx),
          exitReason: triggerReason,
          volatilityRegime: pos.volatilityRegime,
          marketRegime: pos.marketRegime,
        });
        openPositions.delete(sym);
        continue;
      }

      // 3b. Partial Scale-Out & Automatic Breakeven Stop Protection
      const beTriggerR = spec.risk.move_stop_to_breakeven_at_r;
      if (beTriggerR !== undefined && !pos.movedToBreakeven && pos.initialRiskPerShare > 0) {
        const bePrice =
          pos.direction === 'long'
            ? pos.entryPrice + pos.initialRiskPerShare * beTriggerR
            : pos.entryPrice - pos.initialRiskPerShare * beTriggerR;
        const reachedBe = pos.direction === 'long' ? bar.high >= bePrice : bar.low <= bePrice;
        if (reachedBe) {
          pos.stopPrice =
            pos.direction === 'long'
              ? Math.max(pos.stopPrice, pos.entryPrice)
              : Math.min(pos.stopPrice, pos.entryPrice);
          pos.movedToBreakeven = true;
        }
      }

      const scaleOutPct = spec.risk.scale_out_pct;
      const fractionalPos = config.allowFractional ?? sd.isCrypto;
      const canScaleOut = fractionalPos ? pos.shares * bar.close >= 25 : pos.shares >= 2;
      if (scaleOutPct !== undefined && !pos.scaledOut && canScaleOut) {
        const scaleAtR = spec.risk.scale_out_at_r;
        const scaleAfterDays = spec.risk.scale_out_after_days;
        const holdingNow = barIdx - pos.entryBarIdx;

        let partialFillRaw: number | null = null;
        let partialReason = '';

        if (scaleAtR !== undefined && pos.initialRiskPerShare > 0) {
          const rTarget =
            pos.direction === 'long'
              ? pos.entryPrice + pos.initialRiskPerShare * scaleAtR
              : pos.entryPrice - pos.initialRiskPerShare * scaleAtR;
          if (pos.direction === 'long' ? bar.high >= rTarget : bar.low <= rTarget) {
            partialFillRaw = rTarget;
            partialReason = `Partial Scale-Out (+${scaleAtR}R)`;
          }
        }
        if (partialFillRaw === null && scaleAfterDays !== undefined && holdingNow >= scaleAfterDays) {
          const isProfitable = pos.direction === 'long' ? bar.close > pos.entryPrice : bar.close < pos.entryPrice;
          if (isProfitable) {
            partialFillRaw = bar.close;
            partialReason = `Partial Scale-Out (Day ${scaleAfterDays})`;
          }
        }

        if (partialFillRaw !== null) {
          const sellShares = fractionalPos
            ? floorQty(pos.shares * (scaleOutPct / 100), true)
            : Math.max(1, Math.min(pos.shares - 1, Math.floor(pos.shares * (scaleOutPct / 100))));
          if (sellShares <= 0 || sellShares >= pos.shares) continue;
          const slipMult = config.slippageBps / 10000;
          const execPrice =
            pos.direction === 'long' ? partialFillRaw * (1 - slipMult) : partialFillRaw * (1 + slipMult);
          const exitSlip = Math.abs(partialFillRaw - execPrice) * sellShares;
          const exitComm = computeLegCommission(sym, sellShares, execPrice) + computeShortBorrowFee(pos, date, sellShares);
          const propEntryComm = pos.entryCommission * (sellShares / pos.shares);
          const propEntrySlip = pos.entrySlippage * (sellShares / pos.shares);
          const grossPnl =
            pos.direction === 'long'
              ? (execPrice - pos.entryPrice) * sellShares
              : (pos.entryPrice - execPrice) * sellShares;
          const totalComm = propEntryComm + exitComm;
          const totalSlip = propEntrySlip + exitSlip;
          const netPnl = grossPnl - totalComm;

          cash +=
            pos.direction === 'long'
              ? execPrice * sellShares - exitComm
              : pos.entryPrice * sellShares + grossPnl - exitComm;
          realizedPnl += netPnl;
          totalCommissions += exitComm;
          totalSlippage += exitSlip;

          const denomRisk = Math.max(1e-6, pos.initialRiskPerShare * sellShares);
          trades.push({
            id: tradeSeq++,
            symbol: sym,
            direction: pos.direction,
            signalDate: pos.signalDate,
            entryDate: pos.entryDate,
            exitDate: date,
            entryPrice: roundPrice(pos.entryPrice),
            exitPrice: roundPrice(execPrice),
            shares: sellShares,
            stopPrice: roundPrice(pos.stopPrice),
            grossPnl: Number(grossPnl.toFixed(2)),
            commission: Number(totalComm.toFixed(2)),
            slippageCost: Number(totalSlip.toFixed(2)),
            netPnl: Number(netPnl.toFixed(2)),
            returnPct: Number(((netPnl / Math.max(1e-6, pos.entryPrice * sellShares)) * 100).toFixed(2)),
            rMultiple: Number((netPnl / denomRisk).toFixed(2)),
            holdingBars: Math.max(1, barIdx - pos.entryBarIdx),
            exitReason: partialReason,
            volatilityRegime: pos.volatilityRegime,
            marketRegime: pos.marketRegime,
          });

          pos.shares = fractionalPos ? Number((pos.shares - sellShares).toFixed(6)) : pos.shares - sellShares;
          pos.entryCommission = Math.max(0, pos.entryCommission - propEntryComm);
          pos.entrySlippage = Math.max(0, pos.entrySlippage - propEntrySlip);
          pos.scaledOut = true;
          // Protect the remaining runner at breakeven automatically on scale-out
          pos.stopPrice =
            pos.direction === 'long'
              ? Math.max(pos.stopPrice, pos.entryPrice)
              : Math.min(pos.stopPrice, pos.entryPrice);
          pos.movedToBreakeven = true;
        }
      }
    }

    // 4. Evaluate END-OF-DAY signals for next-bar-open execution
    for (const sym of activeSymbols) {
      const sd = symData.get(sym);
      if (!sd) continue;
      const barIdx = sd.byDate.get(date);
      if (barIdx === undefined || barIdx < 2) continue;

      const openPos = openPositions.get(sym);
      if (openPos) {
        const exitAny = spec.exit.any_of ?? [];
        const exitAll = spec.exit.require_all ?? [];
        let shouldExit = false;
        let exitReason = 'Indicator Exit';

        if (exitAny.length > 0) {
          for (const r of exitAny) {
            if (evaluateRule(r, barIdx, sd.bars, sd.closes, sd.ind, sd.cache, openPos, marketCtx, sd.rsSeries)) {
              shouldExit = true;
              exitReason = describeRule(r);
              break;
            }
          }
        }
        if (!shouldExit && exitAll.length > 0) {
          shouldExit = exitAll.every((r) =>
            evaluateRule(r, barIdx, sd.bars, sd.closes, sd.ind, sd.cache, openPos, marketCtx, sd.rsSeries)
          );
          if (shouldExit) exitReason = 'Composite Exit';
        }

        if (!shouldExit && spec.risk.trailing_stop_pct !== undefined) {
          const trailTriggered =
            pos.direction === 'long'
              ? bar.close <= pos.peakPrice * (1 - spec.risk.trailing_stop_pct / 100)
              : bar.close >= pos.troughPrice * (1 + spec.risk.trailing_stop_pct / 100);
          if (trailTriggered) {
            shouldExit = true;
            exitReason = `Trailing Stop (${spec.risk.trailing_stop_pct}%)`;
          }
        }

        if (shouldExit) {
          pendingExits.set(sym, { reason: exitReason });
        }
      } else if (openPositions.size + pendingEntries.size < spec.risk.max_open_positions) {
        const entryAll = spec.entry.require_all ?? [];
        const entryAny = spec.entry.any_of ?? [];

        const allOk =
          entryAll.length === 0 ||
          entryAll.every((r) => evaluateRule(r, barIdx, sd.bars, sd.closes, sd.ind, sd.cache, undefined, marketCtx, sd.rsSeries));
        const anyOk =
          entryAny.length === 0 ||
          entryAny.some((r) => evaluateRule(r, barIdx, sd.bars, sd.closes, sd.ind, sd.cache, undefined, marketCtx, sd.rsSeries));

        if (allOk && anyOk) {
          const direction =
            spec.direction === 'short'
              ? 'short'
              : spec.direction === 'both'
                ? sd.ind.ema9[barIdx] !== null &&
                  sd.ind.ema21[barIdx] !== null &&
                  sd.ind.ema9[barIdx]! < sd.ind.ema21[barIdx]!
                  ? 'short'
                  : 'long'
                : 'long';
          pendingEntries.set(sym, { direction, signalDate: date });
        }
      }
    }

    // 5. Mark-to-market daily portfolio snapshot
    let positionValue = 0;
    let unrealizedPnl = 0;
    let openPositionsEquity = 0;
    for (const [sym, pos] of openPositions.entries()) {
      const sd = symData.get(sym);
      const barIdx = sd?.byDate.get(date);
      const markPrice = barIdx !== undefined ? sd!.bars[barIdx].close : pos.lastKnownPrice;
      if (barIdx !== undefined) {
        pos.lastKnownPrice = markPrice;
      }
      const pnl =
        pos.direction === 'long'
          ? (markPrice - pos.entryPrice) * pos.shares
          : (pos.entryPrice - markPrice) * pos.shares;
      positionValue += Math.abs(markPrice * pos.shares);
      unrealizedPnl += pnl;
      openPositionsEquity +=
        pos.direction === 'long'
          ? markPrice * pos.shares
          : pos.entryPrice * pos.shares + (pos.entryPrice - markPrice) * pos.shares;
    }

    const equity = cash + openPositionsEquity;

    if (equity > peakEquity) peakEquity = equity;
    const drawdownPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    const exposurePct = equity > 0 ? (positionValue / equity) * 100 : 0;
    if (openPositions.size > 0) exposedDays++;

    let benchPrice = lastBenchPrice;
    if (useMarketBench && marketCtx) {
      const mIdx = findBenchmarkIdxOnOrBefore(marketCtx, date.slice(0, 10));
      if (mIdx !== undefined) {
        benchPrice = marketCtx.bars[mIdx].close;
        lastBenchPrice = benchPrice;
      }
    } else {
      const benchIdx = symData.get(benchSym)?.byDate.get(date);
      if (benchIdx !== undefined) {
        benchPrice = symData.get(benchSym)!.bars[benchIdx].close;
        lastBenchPrice = benchPrice;
      }
    }
    const benchmarkEquity = config.initialCapital * (benchPrice / Math.max(1e-8, benchStartPrice));

    equityCurve.push({
      date,
      equity: Number(equity.toFixed(2)),
      benchmarkEquity: Number(benchmarkEquity.toFixed(2)),
      drawdownPct: Number((-drawdownPct).toFixed(2)),
      exposurePct: Number(exposurePct.toFixed(1)),
      unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
      realizedPnl: Number(realizedPnl.toFixed(2)),
    });

    prevDayEquity = equity;
  }

  // Compute bar returns for Sharpe / Sortino / Monthly Returns (accurate 252 vs 365 & intraday scaling)
  const barReturns: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].equity;
    const curr = equityCurve[i].equity;
    if (prev > 0) barReturns.push((curr - prev) / prev);
  }

  const meanBar =
    barReturns.length > 0
      ? barReturns.reduce((a, b) => a + b, 0) / barReturns.length
      : 0;
  const variance =
    barReturns.length > 1
      ? barReturns.reduce((s, r) => s + (r - meanBar) ** 2, 0) / (barReturns.length - 1)
      : 0;
  const stdBar = Math.sqrt(variance);
  const downside = barReturns.filter((r) => r < 0);
  const downVar =
    downside.length > 0
      ? downside.reduce((s, r) => s + r * r, 0) / barReturns.length
      : 0;
  const downStd = Math.sqrt(downVar);

  const annualBars = barsPerYearFor(spec.timeframe, isCryptoTimeline);
  const sharpeRatio = stdBar > 1e-9 ? (meanBar / stdBar) * Math.sqrt(annualBars) : 0;
  const sortinoRatio = downStd > 1e-9 ? (meanBar / downStd) * Math.sqrt(annualBars) : 0;

  const finalPoint = equityCurve[equityCurve.length - 1];
  const finalEquity = finalPoint?.equity ?? config.initialCapital;
  const totalReturnPct = ((finalEquity - config.initialCapital) / config.initialCapital) * 100;
  const firstMs = Date.parse(timeline[0]);
  const lastMs = Date.parse(timeline[timeline.length - 1]);
  const calendarYears =
    Number.isFinite(firstMs) && Number.isFinite(lastMs) && lastMs > firstMs
      ? (lastMs - firstMs) / (365.25 * 86_400_000)
      : timeline.length / annualBars;
  const years = Math.max(0.1, calendarYears);
  const cagrPct =
    finalEquity > 0 ? (Math.pow(finalEquity / config.initialCapital, 1 / years) - 1) * 100 : -100;

  const maxDrawdownPct = equityCurve.reduce(
    (maxDd, pt) => Math.max(maxDd, Math.abs(pt.drawdownPct)),
    0
  );

  const wins = trades.filter((t) => t.netPnl > 0);
  const losses = trades.filter((t) => t.netPnl <= 0);
  const grossWins = wins.reduce((s, t) => s + t.netPnl, 0);
  const grossLosses = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));
  const profitFactor = grossLosses > 0 ? grossWins / grossLosses : grossWins > 0 ? 5.0 : 0;
  const winRatePct = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
  const avgWinDollar = wins.length > 0 ? grossWins / wins.length : 0;
  const avgLossDollar = losses.length > 0 ? -grossLosses / losses.length : 0;
  const expectancyDollar =
    trades.length > 0 ? trades.reduce((s, t) => s + t.netPnl, 0) / trades.length : 0;
  const expectancyR =
    trades.length > 0 ? trades.reduce((s, t) => s + t.rMultiple, 0) / trades.length : 0;

  const longTrades = trades.filter((t) => t.direction === 'long');
  const shortTrades = trades.filter((t) => t.direction === 'short');
  const longWinRatePct =
    longTrades.length > 0
      ? (longTrades.filter((t) => t.netPnl > 0).length / longTrades.length) * 100
      : 0;
  const shortWinRatePct =
    shortTrades.length > 0
      ? (shortTrades.filter((t) => t.netPnl > 0).length / shortTrades.length) * 100
      : 0;

  const grossPnl = trades.reduce((s, t) => s + t.grossPnl, 0) + (finalPoint?.unrealizedPnl ?? 0);
  const netPnl = finalEquity - config.initialCapital;
  const exposurePct = (exposedDays / Math.max(1, timeline.length)) * 100;
  const lowTradeCountWarning = trades.length < 30;

  // Monthly returns matrix
  const monthGroups = new Map<string, { startEq: number; endEq: number; trades: number }>();
  for (let i = 0; i < equityCurve.length; i++) {
    const pt = equityCurve[i];
    const ym = pt.date.slice(0, 7);
    const prevEq = i > 0 ? equityCurve[i - 1].equity : config.initialCapital;
    const entry = monthGroups.get(ym);
    if (!entry) {
      monthGroups.set(ym, { startEq: prevEq, endEq: pt.equity, trades: 0 });
    } else {
      entry.endEq = pt.equity;
    }
  }
  for (const tr of trades) {
    const ym = tr.exitDate.slice(0, 7);
    const entry = monthGroups.get(ym);
    if (entry) entry.trades++;
  }

  const monthlyReturns: MonthlyReturnCell[] = Array.from(monthGroups.entries()).map(([ym, g]) => {
    const [y, m] = ym.split('-').map(Number);
    const ret = g.startEq > 0 ? ((g.endEq - g.startEq) / g.startEq) * 100 : 0;
    return {
      year: y,
      month: m,
      returnPct: Number(ret.toFixed(2)),
      trades: g.trades,
    };
  });

  const warnings: string[] = [];
  if (lowTradeCountWarning) {
    warnings.push(
      `Low sample size: only ${trades.length} closed trades (recommended minimum: 30). Results may lack statistical significance.`
    );
  }
  if (maxDrawdownPct > 25) {
    warnings.push(`High peak-to-trough drawdown (${maxDrawdownPct.toFixed(1)}%) exceeds typical swing risk tolerance.`);
  }
  if (openPositions.size > 0) {
    warnings.push(
      `${openPositions.size} position(s) remained open at end of test window (marked-to-market in unrealized P&L).`
    );
  }

  const metrics: BacktestMetrics = {
    initialCapital: Number(config.initialCapital.toFixed(2)),
    finalEquity: Number(finalEquity.toFixed(2)),
    grossPnl: Number(grossPnl.toFixed(2)),
    netPnl: Number(netPnl.toFixed(2)),
    realizedPnl: Number(realizedPnl.toFixed(2)),
    unrealizedPnl: Number((finalPoint?.unrealizedPnl ?? 0).toFixed(2)),
    totalReturnPct: Number(totalReturnPct.toFixed(2)),
    cagrPct: Number(cagrPct.toFixed(2)),
    sharpeRatio: Number(sharpeRatio.toFixed(2)),
    sortinoRatio: Number(sortinoRatio.toFixed(2)),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    winRatePct: Number(winRatePct.toFixed(1)),
    profitFactor: Number(profitFactor.toFixed(2)),
    expectancyDollar: Number(expectancyDollar.toFixed(2)),
    expectancyR: Number(expectancyR.toFixed(2)),
    avgWinDollar: Number(avgWinDollar.toFixed(2)),
    avgLossDollar: Number(avgLossDollar.toFixed(2)),
    exposurePct: Number(exposurePct.toFixed(1)),
    totalTrades: trades.length,
    longTrades: longTrades.length,
    shortTrades: shortTrades.length,
    longWinRatePct: Number(longWinRatePct.toFixed(1)),
    shortWinRatePct: Number(shortWinRatePct.toFixed(1)),
    totalCommissions: Number(totalCommissions.toFixed(2)),
    totalSlippage: Number(totalSlippage.toFixed(2)),
    lowTradeCountWarning,
  };

  return {
    reproducibilityHash,
    seed,
    metrics,
    equityCurve,
    monthlyReturns,
    trades,
    bySymbol: buildBreakdown(trades, (t) => t.symbol),
    byYear: buildBreakdown(trades, (t) => t.exitDate.slice(0, 4)),
    byVolatilityRegime: buildBreakdown(trades, (t) => t.volatilityRegime),
    byMarketRegime: buildBreakdown(trades, (t) => t.marketRegime),
    warnings,
  };
}

function computePortfolioEquity(
  cash: number,
  openPositions: Map<string, OpenPosition>,
  symData: Map<string, { bars: OHLCVBar[]; byDate: Map<string, number> }>,
  date: string
): number {
  let eq = cash;
  for (const pos of openPositions.values()) {
    const sd = symData.get(pos.symbol);
    const barIdx = sd?.byDate.get(date);
    const mark = barIdx !== undefined ? sd!.bars[barIdx].open : pos.lastKnownPrice;
    eq +=
      pos.direction === 'long'
        ? mark * pos.shares
        : pos.entryPrice * pos.shares + (pos.entryPrice - mark) * pos.shares;
  }
  return eq;
}

function describeRule(rule: ConditionRule): string {
  if (rule.stoch_k_above !== undefined) {
    return rule.require_min_profit_pct !== undefined
      ? `Stoch K > ${rule.stoch_k_above} (Profit >= ${rule.require_min_profit_pct}%)`
      : `Stoch K > ${rule.stoch_k_above}`;
  }
  if (rule.macd_histogram_turns_negative) return 'MACD Histogram Negative';
  if (rule.close_below_ema !== undefined) return `Close < EMA ${rule.close_below_ema} (MA Surf)`;
  if (rule.close_above_sma !== undefined) return `Close > SMA ${rule.close_above_sma}`;
  if (rule.close_below_sma !== undefined) return `Close < SMA ${rule.close_below_sma}`;
  if (rule.price_breaks_donchian_low !== undefined) return `Donchian ${rule.price_breaks_donchian_low}d Low Exit`;
  if (rule.time_stop_days !== undefined) return `Time Stop (${rule.time_stop_days}d)`;
  if (rule.trailing_stop_pct !== undefined) return `Trailing Stop (${rule.trailing_stop_pct}%)`;
  if (rule.take_profit_pct !== undefined) return `Take Profit (${rule.take_profit_pct}%)`;
  if (rule.rsi_above !== undefined) return `RSI(14) > ${rule.rsi_above}`;
  if (rule.rsi2_above !== undefined) return `RSI(2) > ${rule.rsi2_above}`;
  return 'Signal Exit';
}

function emptyBacktestResult(
  initialCapital: number,
  reproducibilityHash: string,
  seed: number,
  warnings: string[]
): BacktestResult {
  return {
    reproducibilityHash,
    seed,
    metrics: {
      initialCapital,
      finalEquity: initialCapital,
      grossPnl: 0,
      netPnl: 0,
      realizedPnl: 0,
      unrealizedPnl: 0,
      totalReturnPct: 0,
      cagrPct: 0,
      sharpeRatio: 0,
      sortinoRatio: 0,
      maxDrawdownPct: 0,
      winRatePct: 0,
      profitFactor: 0,
      expectancyDollar: 0,
      expectancyR: 0,
      avgWinDollar: 0,
      avgLossDollar: 0,
      exposurePct: 0,
      totalTrades: 0,
      longTrades: 0,
      shortTrades: 0,
      longWinRatePct: 0,
      shortWinRatePct: 0,
      totalCommissions: 0,
      totalSlippage: 0,
      lowTradeCountWarning: true,
    },
    equityCurve: [],
    monthlyReturns: [],
    trades: [],
    bySymbol: [],
    byYear: [],
    byVolatilityRegime: [],
    byMarketRegime: [],
    warnings,
  };
}
