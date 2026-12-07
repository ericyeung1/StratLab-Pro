import {
  computeAllIndicators,
  computeDonchian,
  computeEMA,
  computeSMA,
} from './indicators';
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
} from './types';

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

interface OpenPosition {
  symbol: string;
  direction: 'long' | 'short';
  signalDate: string;
  entryDate: string;
  entryBarIdx: number;
  entryPrice: number;
  shares: number;
  stopPrice: number;
  initialRiskPerShare: number;
  peakPrice: number;
  troughPrice: number;
  entryCommission: number;
  entrySlippage: number;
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
  pos?: OpenPosition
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

  if (rule.time_stop_days !== undefined && pos) {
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

function classifyVolatilityRegime(atr: number | null, close: number): 'Low' | 'Normal' | 'High' {
  if (!atr || close <= 0) return 'Normal';
  const atrPct = (atr / close) * 100;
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

  const hashInput = JSON.stringify({
    spec,
    symbols: activeSymbols,
    startDate: config.startDate,
    endDate: config.endDate,
    initialCapital: config.initialCapital,
    commissionPerShare: config.commissionPerShare,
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

  // Filter bars to date range and precompute indicators per symbol
  const symData = new Map<
    string,
    {
      bars: OHLCVBar[];
      closes: number[];
      ind: IndicatorSeries;
      cache: DynamicIndicatorCache;
      byDate: Map<string, number>;
    }
  >();

  const dateSet = new Set<string>();
  for (const sym of activeSymbols) {
    const raw = barsBySymbol[sym] ?? [];
    // Include warmup bars prior to startDate so indicators are ready on startDate
    const allBeforeEnd = raw
      .filter((b) => b.timestamp.slice(0, 10) <= config.endDate)
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    if (allBeforeEnd.length < 30) continue;

    const closes = allBeforeEnd.map((b) => b.close);
    const ind = computeAllIndicators(allBeforeEnd);
    const byDate = new Map<string, number>();
    allBeforeEnd.forEach((b, idx) => {
      const d = b.timestamp.slice(0, 10);
      byDate.set(d, idx);
      if (d >= config.startDate && d <= config.endDate) {
        dateSet.add(d);
      }
    });

    symData.set(sym, {
      bars: allBeforeEnd,
      closes,
      ind,
      cache: {
        ema: new Map(),
        sma: new Map(),
        donchianHigh: new Map(),
        donchianLow: new Map(),
      },
      byDate,
    });
  }

  const timeline = Array.from(dateSet).sort();
  if (timeline.length < 5) {
    return emptyBacktestResult(config.initialCapital, reproducibilityHash, seed, [
      'Date range contains fewer than 5 trading bars.',
    ]);
  }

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

  const benchSym = symData.has('SPY') ? 'SPY' : activeSymbols[0];
  const benchStartIdx = symData.get(benchSym)?.byDate.get(timeline[0]);
  const benchStartPrice =
    benchStartIdx !== undefined ? symData.get(benchSym)!.bars[benchStartIdx].close : 100;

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
      const exitComm = pos.shares * config.commissionPerShare;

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

      const denomRisk = Math.max(1, pos.initialRiskPerShare * pos.shares);
      trades.push({
        id: tradeSeq++,
        symbol: sym,
        direction: pos.direction,
        signalDate: pos.signalDate,
        entryDate: pos.entryDate,
        exitDate: date,
        entryPrice: Number(pos.entryPrice.toFixed(2)),
        exitPrice: Number(execPrice.toFixed(2)),
        shares: pos.shares,
        stopPrice: Number(pos.stopPrice.toFixed(2)),
        grossPnl: Number(grossPnl.toFixed(2)),
        commission: Number(totalComm.toFixed(2)),
        slippageCost: Number(totalSlip.toFixed(2)),
        netPnl: Number(netPnl.toFixed(2)),
        returnPct: Number(((netPnl / Math.max(1, pos.entryPrice * pos.shares)) * 100).toFixed(2)),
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

      const currentEquity = computePortfolioEquity(cash, openPositions, symData, date);
      const maxPositionDollars = Math.min(
        cash * 0.98,
        currentEquity * (spec.risk.max_position_pct_equity / 100)
      );

      let targetShares = 0;
      if (spec.risk.position_sizing === 'fixed_dollar_risk') {
        targetShares = Math.floor(spec.risk.risk_per_trade / stopDist);
      } else if (spec.risk.position_sizing === 'percent_equity_risk') {
        const riskDollars = currentEquity * (spec.risk.risk_per_trade / 100);
        targetShares = Math.floor(riskDollars / stopDist);
      } else if (spec.risk.position_sizing === 'fixed_dollar_notional') {
        targetShares = Math.floor(spec.risk.risk_per_trade / fillPrice);
      } else if (spec.risk.position_sizing === 'fixed_shares') {
        targetShares = Math.floor(spec.risk.risk_per_trade);
      } else if (spec.risk.position_sizing === 'volatility_atr') {
        const atr = sd.ind.atr14[Math.max(0, barIdx - 1)] ?? stopDist;
        targetShares = Math.floor(spec.risk.risk_per_trade / Math.max(0.01, atr * 2));
      }

      const maxAffordableShares = Math.floor(maxPositionDollars / fillPrice);
      const shares = Math.max(0, Math.min(targetShares, maxAffordableShares));
      if (shares < 1) continue;

      const entryComm = shares * config.commissionPerShare;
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
        shares,
        stopPrice,
        initialRiskPerShare: stopDist,
        peakPrice: bar.high,
        troughPrice: bar.low,
        entryCommission: entryComm,
        entrySlippage: entrySlip,
        volatilityRegime: classifyVolatilityRegime(sd.ind.atr14[prevBarIdx], sd.bars[prevBarIdx].close),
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
        const exitComm = pos.shares * config.commissionPerShare;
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

        const denomRisk = Math.max(1, pos.initialRiskPerShare * pos.shares);
        trades.push({
          id: tradeSeq++,
          symbol: sym,
          direction: pos.direction,
          signalDate: pos.signalDate,
          entryDate: pos.entryDate,
          exitDate: date,
          entryPrice: Number(pos.entryPrice.toFixed(2)),
          exitPrice: Number(execPrice.toFixed(2)),
          shares: pos.shares,
          stopPrice: Number(pos.stopPrice.toFixed(2)),
          grossPnl: Number(grossPnl.toFixed(2)),
          commission: Number(totalComm.toFixed(2)),
          slippageCost: Number(totalSlip.toFixed(2)),
          netPnl: Number(netPnl.toFixed(2)),
          returnPct: Number(((netPnl / Math.max(1, pos.entryPrice * pos.shares)) * 100).toFixed(2)),
          rMultiple: Number((netPnl / denomRisk).toFixed(2)),
          holdingBars: Math.max(1, barIdx - pos.entryBarIdx),
          exitReason: triggerReason,
          volatilityRegime: pos.volatilityRegime,
          marketRegime: pos.marketRegime,
        });
        openPositions.delete(sym);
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
            if (evaluateRule(r, barIdx, sd.bars, sd.closes, sd.ind, sd.cache, openPos)) {
              shouldExit = true;
              exitReason = describeRule(r);
              break;
            }
          }
        }
        if (!shouldExit && exitAll.length > 0) {
          shouldExit = exitAll.every((r) =>
            evaluateRule(r, barIdx, sd.bars, sd.closes, sd.ind, sd.cache, openPos)
          );
          if (shouldExit) exitReason = 'Composite Exit';
        }

        if (shouldExit) {
          pendingExits.set(sym, { reason: exitReason });
        }
      } else if (openPositions.size + pendingEntries.size < spec.risk.max_open_positions) {
        const entryAll = spec.entry.require_all ?? [];
        const entryAny = spec.entry.any_of ?? [];

        const allOk =
          entryAll.length === 0 ||
          entryAll.every((r) => evaluateRule(r, barIdx, sd.bars, sd.closes, sd.ind, sd.cache));
        const anyOk =
          entryAny.length === 0 ||
          entryAny.some((r) => evaluateRule(r, barIdx, sd.bars, sd.closes, sd.ind, sd.cache));

        if (allOk && anyOk) {
          const direction = spec.direction === 'short' ? 'short' : 'long';
          pendingEntries.set(sym, { direction, signalDate: date });
        }
      }
    }

    // 5. Mark-to-market daily portfolio snapshot
    let positionValue = 0;
    let unrealizedPnl = 0;
    for (const [sym, pos] of openPositions.entries()) {
      const sd = symData.get(sym);
      if (!sd) continue;
      const barIdx = sd.byDate.get(date);
      const markPrice = barIdx !== undefined ? sd.bars[barIdx].close : pos.entryPrice;
      const pnl =
        pos.direction === 'long'
          ? (markPrice - pos.entryPrice) * pos.shares
          : (pos.entryPrice - markPrice) * pos.shares;
      positionValue += Math.abs(markPrice * pos.shares);
      unrealizedPnl += pnl;
    }

    const equity = cash + Array.from(openPositions.values()).reduce((sum, pos) => {
      const sd = symData.get(pos.symbol);
      const barIdx = sd?.byDate.get(date);
      const mark = barIdx !== undefined ? sd!.bars[barIdx].close : pos.entryPrice;
      return (
        sum +
        (pos.direction === 'long'
          ? mark * pos.shares
          : pos.entryPrice * pos.shares + (pos.entryPrice - mark) * pos.shares)
      );
    }, 0);

    if (equity > peakEquity) peakEquity = equity;
    const drawdownPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    const exposurePct = equity > 0 ? (positionValue / equity) * 100 : 0;
    if (openPositions.size > 0) exposedDays++;

    const benchIdx = symData.get(benchSym)?.byDate.get(date);
    const benchPrice = benchIdx !== undefined ? symData.get(benchSym)!.bars[benchIdx].close : benchStartPrice;
    const benchmarkEquity = config.initialCapital * (benchPrice / Math.max(0.01, benchStartPrice));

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

  // Compute daily returns for Sharpe / Sortino / Monthly Returns
  const dailyReturns: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].equity;
    const curr = equityCurve[i].equity;
    if (prev > 0) dailyReturns.push((curr - prev) / prev);
  }

  const meanDaily =
    dailyReturns.length > 0
      ? dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length
      : 0;
  const variance =
    dailyReturns.length > 1
      ? dailyReturns.reduce((s, r) => s + (r - meanDaily) ** 2, 0) / (dailyReturns.length - 1)
      : 0;
  const stdDaily = Math.sqrt(variance);
  const downside = dailyReturns.filter((r) => r < 0);
  const downVar =
    downside.length > 0
      ? downside.reduce((s, r) => s + r * r, 0) / dailyReturns.length
      : 0;
  const downStd = Math.sqrt(downVar);

  const sharpeRatio = stdDaily > 1e-9 ? (meanDaily / stdDaily) * Math.sqrt(252) : 0;
  const sortinoRatio = downStd > 1e-9 ? (meanDaily / downStd) * Math.sqrt(252) : 0;

  const finalPoint = equityCurve[equityCurve.length - 1];
  const finalEquity = finalPoint?.equity ?? config.initialCapital;
  const totalReturnPct = ((finalEquity - config.initialCapital) / config.initialCapital) * 100;
  const years = Math.max(0.1, timeline.length / 252);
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
    const mark = barIdx !== undefined ? sd!.bars[barIdx].open : pos.entryPrice;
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
  if (rule.time_stop_days !== undefined) return `Time Stop (${rule.time_stop_days}d)`;
  if (rule.trailing_stop_pct !== undefined) return `Trailing Stop (${rule.trailing_stop_pct}%)`;
  if (rule.take_profit_pct !== undefined) return `Take Profit (${rule.take_profit_pct}%)`;
  if (rule.rsi_above !== undefined) return `RSI > ${rule.rsi_above}`;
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
