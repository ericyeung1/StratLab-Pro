import {
  computeDonchianHighSeries,
  computeEmaSeries,
  computeRsi14Series,
  computeSmaSeries,
  floorQty,
  roundPrice,
} from './utils.ts';
import type { OHLCVBar } from './types.ts';

export interface SmartMoneyHistoryPoint {
  date: string; // YYYY-MM-DD
  fundingAprPct: number | null;
  topTraderLs: number | null;
  crowdLs: number | null;
  takerBuyPct: number | null;
  stablecoinSupplyUsd: number | null;
  stablecoin7dFlowUsd: number | null;
}

export interface WalletHistoricalEvent {
  timestamp: string; // ISO string
  date: string; // YYYY-MM-DD
  coin: string; // e.g. BTC, ETH, SOL
  action: 'OPEN_LONG' | 'CLOSE_LONG' | 'OPEN_SHORT' | 'CLOSE_SHORT';
  whalePrice: number | null; // Actual fill price if known (e.g., Hyperliquid fill)
  notionalUsd: number;
  txHash: string;
  note?: string;
}

export interface CopyTradeBacktestTrade {
  id: number;
  symbol: string;
  direction: 'long' | 'short';
  signalDate: string;
  entryDate: string;
  exitDate: string;
  whaleEntryPrice: number | null;
  copyEntryPrice: number;
  exitPrice: number;
  qty: number;
  notionalUsd: number;
  grossPnl: number;
  feesUsd: number;
  slippageUsd: number;
  fundingDragUsd: number;
  netPnl: number;
  returnPct: number;
  rMultiple: number;
  holdingBars: number;
  exitReason: string;
}

export interface CopyBacktestMetrics {
  initialCapital: number;
  finalEquity: number;
  netPnl: number;
  totalReturnPct: number;
  benchmarkReturnPct: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  winRatePct: number;
  profitFactor: number;
  expectancyR: number;
  totalTrades: number;
  totalFeesUsd: number;
  totalSlippageUsd: number;
  totalFundingDragUsd: number;
  avgHoldingBars: number;
}

export interface CopyBacktestEquityPoint {
  date: string;
  strategyEquity: number;
  baselineEquity?: number;
  benchmarkEquity: number;
  drawdownPct: number;
}

export interface SmartMoneySignalBacktestConfig {
  symbol: string;
  baseTrigger: 'ema_trend' | 'donchian_breakout' | 'rsi_pullback' | 'smart_money_only';
  startDate: string;
  endDate: string;
  initialCapital: number;
  positionPctEquity: number; // e.g. 25% per position
  stopLossPct: number; // e.g. 7%
  takeProfitPct: number; // e.g. 18%
  trailingStopPct: number; // e.g. 8%
  maxHoldBars: number; // e.g. 21
  commissionBps: number; // e.g. 10 bps per side
  slippageBps: number; // e.g. 15 bps per side
  executionDelayBars: number; // 1 = next bar open (strict zero-lookahead), 2 = delayed copy
  // Smart Money Filters
  maxFundingAprPct: number | null; // e.g. 30 (skip crowded longs)
  minFundingSqueezeBonus: boolean; // allow entry when funding < -5% APR
  minTopTraderLs: number | null; // e.g. 1.05
  requireTopAboveCrowd: boolean;
  minTakerBuyPct: number | null; // e.g. 51
  requireStablecoinInflow: boolean; // 7d stablecoin net mint > 0
}

export interface SmartMoneySignalBacktestResult {
  mode: 'signal_strategy';
  symbol: string;
  dateRange: { start: string; end: string };
  historyCoverage: {
    totalBars: number;
    barsWithFunding: number;
    barsWithTopTrader: number;
    barsWithStablecoins: number;
  };
  metrics: CopyBacktestMetrics;
  baselineMetrics: CopyBacktestMetrics; // Price-only without Smart Money filters (A/B proof)
  filterImpact: {
    tradesFilteredOut: number;
    returnDeltaPct: number;
    sharpeDelta: number;
    drawdownReductionPct: number;
    expectancyRDelta: number;
  };
  equityCurve: CopyBacktestEquityPoint[];
  trades: CopyTradeBacktestTrade[];
  warnings: string[];
}

export interface WalletCopyReplayConfig {
  walletLabel: string;
  chain: string;
  symbol: string;
  initialCapital: number;
  positionPctEquity: number;
  stopLossPct: number;
  takeProfitPct: number;
  trailingStopPct: number;
  maxHoldBars: number;
  executionDelayBars: number; // 0 = same bar close + extra slippage, 1 = next bar open (realistic), 2 = late copy
  copySlippageBps: number; // e.g. 20 bps (front-run / copy impact)
  commissionBps: number; // e.g. 10 bps
  minEventUsd: number;
  followShorts: boolean;
  mirrorWalletExits: boolean;
}

export interface WalletCopyReplayResult {
  mode: 'wallet_copy_replay';
  walletLabel: string;
  chain: string;
  symbol: string;
  eventsAnalyzed: number;
  eventsExecuted: number;
  metrics: CopyBacktestMetrics;
  rawWhaleMetrics: CopyBacktestMetrics; // Idealized zero-delay zero-copy-slippage benchmark
  latencyFrictionDragUsd: number;
  equityCurve: CopyBacktestEquityPoint[];
  trades: CopyTradeBacktestTrade[];
  warnings: string[];
}

function computeSharpe(equitySeries: number[], periodsPerYear = 365): number {
  if (equitySeries.length < 3) return 0;
  const rets: number[] = [];
  for (let i = 1; i < equitySeries.length; i++) {
    const prev = equitySeries[i - 1];
    if (prev > 0) rets.push((equitySeries[i] - prev) / prev);
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / rets.length;
  const sd = Math.sqrt(variance);
  if (sd <= 1e-9) return 0;
  return Number(((mean / sd) * Math.sqrt(periodsPerYear)).toFixed(2));
}

function summarizeMetrics(
  initialCapital: number,
  finalEquity: number,
  benchmarkReturnPct: number,
  equitySeries: number[],
  maxDrawdownPct: number,
  trades: CopyTradeBacktestTrade[]
): CopyBacktestMetrics {
  const wins = trades.filter((t) => t.netPnl > 0);
  const losses = trades.filter((t) => t.netPnl <= 0);
  const grossWin = wins.reduce((s, t) => s + t.netPnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));
  const profitFactor = grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? 9.99 : 0;
  const expectancyR =
    trades.length > 0 ? Number((trades.reduce((s, t) => s + t.rMultiple, 0) / trades.length).toFixed(2)) : 0;
  const avgHold =
    trades.length > 0 ? Number((trades.reduce((s, t) => s + t.holdingBars, 0) / trades.length).toFixed(1)) : 0;

  return {
    initialCapital,
    finalEquity: Number(finalEquity.toFixed(2)),
    netPnl: Number((finalEquity - initialCapital).toFixed(2)),
    totalReturnPct: Number((((finalEquity - initialCapital) / initialCapital) * 100).toFixed(2)),
    benchmarkReturnPct: Number(benchmarkReturnPct.toFixed(2)),
    sharpeRatio: computeSharpe(equitySeries, 365),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    winRatePct: trades.length > 0 ? Number(((wins.length / trades.length) * 100).toFixed(1)) : 0,
    profitFactor,
    expectancyR,
    totalTrades: trades.length,
    totalFeesUsd: Number(trades.reduce((s, t) => s + t.feesUsd, 0).toFixed(2)),
    totalSlippageUsd: Number(trades.reduce((s, t) => s + t.slippageUsd, 0).toFixed(2)),
    totalFundingDragUsd: Number(trades.reduce((s, t) => s + t.fundingDragUsd, 0).toFixed(2)),
    avgHoldingBars: avgHold,
  };
}

// ============================================================================
// MODE A: HISTORICAL SMART-MONEY SIGNAL STRATEGY BACKTEST (WITH A/B BASELINE)
// ============================================================================
function simulateSignalPass(
  bars: OHLCVBar[],
  historyByDate: Map<string, SmartMoneyHistoryPoint>,
  config: SmartMoneySignalBacktestConfig,
  applySmartFilters: boolean
): {
  metrics: CopyBacktestMetrics;
  equitySeries: Array<{ date: string; equity: number; benchmark: number; drawdownPct: number }>;
  trades: CopyTradeBacktestTrade[];
} {
  const closes = bars.map((b) => b.close);
  const ind = {
    ema9: computeEmaSeries(closes, 9),
    ema21: computeEmaSeries(closes, 21),
    sma50: computeSmaSeries(closes, 50),
    rsi14: computeRsi14Series(closes, 14),
  };
  const donchian20 = { high: computeDonchianHighSeries(bars, 20) };
  const delayBars = Math.max(1, Math.min(3, Math.round(config.executionDelayBars || 1)));

  let cash = config.initialCapital;
  let peakEquity = config.initialCapital;
  let maxDd = 0;

  interface ActivePos {
    signalDate: string;
    entryDate: string;
    entryIdx: number;
    entryPrice: number;
    qty: number;
    stopPrice: number;
    targetPrice: number;
    peakPrice: number;
    entryFee: number;
    entrySlip: number;
    accumulatedFunding: number;
  }

  let pos: ActivePos | null = null;
  let pendingEntryBar: { executeAtIdx: number; signalDate: string } | null = null;
  let tradeId = 0;
  const trades: CopyTradeBacktestTrade[] = [];
  const equitySeries: Array<{ date: string; equity: number; benchmark: number; drawdownPct: number }> = [];

  const firstClose = bars[0]?.close || 1;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const dateKey = bar.timestamp.slice(0, 10);
    const sm = historyByDate.get(dateKey);

    // 1) Execute pending entry at bar open (strict zero-lookahead + configurable copy delay)
    if (!pos && pendingEntryBar && i >= pendingEntryBar.executeAtIdx) {
      const rawOpen = bar.open;
      const slipMult = 1 + config.slippageBps / 10_000;
      const fillPrice = roundPrice(rawOpen * slipMult);
      const allocUsd = cash * (Math.min(100, Math.max(5, config.positionPctEquity)) / 100);
      const qty = floorQty(allocUsd / fillPrice, true);
      if (qty > 0 && fillPrice > 0) {
        const notional = qty * fillPrice;
        const entryFee = notional * (config.commissionBps / 10_000);
        const entrySlip = qty * (fillPrice - rawOpen);
        cash -= notional + entryFee;
        pos = {
          signalDate: pendingEntryBar.signalDate,
          entryDate: bar.timestamp,
          entryIdx: i,
          entryPrice: fillPrice,
          qty,
          stopPrice: roundPrice(fillPrice * (1 - config.stopLossPct / 100)),
          targetPrice: roundPrice(fillPrice * (1 + config.takeProfitPct / 100)),
          peakPrice: Math.max(fillPrice, bar.high),
          entryFee,
          entrySlip,
          accumulatedFunding: 0,
        };
      }
      pendingEntryBar = null;
    }

    // 2) Manage open position (intrabar stop-first, trailing stop, target, funding carry, max hold)
    if (pos) {
      if (sm?.fundingAprPct !== null && sm?.fundingAprPct !== undefined) {
        // Daily perp funding carry cost (positive funding = longs pay, negative = longs receive)
        const dailyRate = sm.fundingAprPct / 100 / 365;
        pos.accumulatedFunding += pos.qty * bar.close * dailyRate;
      }

      if (i > pos.entryIdx) {
        pos.peakPrice = Math.max(pos.peakPrice, bar.high);
      }

      const trailStop =
        config.trailingStopPct > 0 ? roundPrice(pos.peakPrice * (1 - config.trailingStopPct / 100)) : 0;
      const effectiveStop = Math.max(pos.stopPrice, trailStop);

      let exitRaw: number | null = null;
      let exitReason = '';

      if (bar.open <= effectiveStop) {
        exitRaw = bar.open;
        exitReason = effectiveStop > pos.stopPrice ? 'Trailing Stop (Gap)' : 'Stop Loss (Gap)';
      } else if (bar.low <= effectiveStop) {
        exitRaw = effectiveStop;
        exitReason = effectiveStop > pos.stopPrice ? 'Trailing Stop' : 'Stop Loss';
      } else if (config.takeProfitPct > 0 && bar.high >= pos.targetPrice) {
        exitRaw = bar.open >= pos.targetPrice ? bar.open : pos.targetPrice;
        exitReason = 'Take Profit';
      } else if (i - pos.entryIdx >= config.maxHoldBars) {
        exitRaw = bar.close;
        exitReason = 'Max Hold Time Stop';
      } else if (
        applySmartFilters &&
        sm?.fundingAprPct !== null &&
        sm?.fundingAprPct !== undefined &&
        config.maxFundingAprPct !== null &&
        sm.fundingAprPct > config.maxFundingAprPct * 1.6 &&
        bar.close > pos.entryPrice * 1.03
      ) {
        exitRaw = bar.close;
        exitReason = 'Crowded Funding Exit';
      }

      if (exitRaw !== null) {
        const slipMult = 1 - config.slippageBps / 10_000;
        const exitFill = roundPrice(exitRaw * slipMult);
        const exitNotional = pos.qty * exitFill;
        const exitFee = exitNotional * (config.commissionBps / 10_000);
        const exitSlip = pos.qty * (exitRaw - exitFill);
        const grossPnl = (exitFill - pos.entryPrice) * pos.qty;
        const totalFees = pos.entryFee + exitFee;
        const totalSlip = pos.entrySlip + exitSlip;
        const netPnl = grossPnl - totalFees - pos.accumulatedFunding;
        const initRisk = Math.max(1e-6, (pos.entryPrice - pos.stopPrice) * pos.qty);

        cash += exitNotional - exitFee - pos.accumulatedFunding;
        tradeId += 1;
        trades.push({
          id: tradeId,
          symbol: config.symbol,
          direction: 'long',
          signalDate: pos.signalDate,
          entryDate: pos.entryDate,
          exitDate: bar.timestamp,
          whaleEntryPrice: null,
          copyEntryPrice: pos.entryPrice,
          exitPrice: exitFill,
          qty: pos.qty,
          notionalUsd: Math.round(pos.qty * pos.entryPrice),
          grossPnl: Number(grossPnl.toFixed(2)),
          feesUsd: Number(totalFees.toFixed(2)),
          slippageUsd: Number(totalSlip.toFixed(2)),
          fundingDragUsd: Number(pos.accumulatedFunding.toFixed(2)),
          netPnl: Number(netPnl.toFixed(2)),
          returnPct: Number((((exitFill - pos.entryPrice) / pos.entryPrice) * 100).toFixed(2)),
          rMultiple: Number((netPnl / initRisk).toFixed(2)),
          holdingBars: Math.max(1, i - pos.entryIdx),
          exitReason,
        });
        pos = null;
      }
    }

    // 3) Evaluate entry signal on bar i close (schedules entry at bar i + delayBars open)
    if (!pos && !pendingEntryBar && i >= 22 && i + delayBars < bars.length) {
      let baseTriggered = false;
      const ema9 = ind.ema9[i];
      const ema21 = ind.ema21[i];
      const rsi14 = ind.rsi14[i];
      const dHigh = donchian20.high[i];

      if (config.baseTrigger === 'ema_trend') {
        baseTriggered = ema9 !== null && ema21 !== null && ema9 > ema21 && bar.close > ema21;
      } else if (config.baseTrigger === 'donchian_breakout') {
        baseTriggered = dHigh !== null && bar.close > dHigh;
      } else if (config.baseTrigger === 'rsi_pullback') {
        baseTriggered = rsi14 !== null && rsi14 < 42 && ind.sma50[i] !== null && bar.close > ind.sma50[i]! * 0.94;
      } else if (config.baseTrigger === 'smart_money_only') {
        // Pure smart money mode triggers when price is not in vertical freefall and smart money filters confirm
        baseTriggered = ema9 !== null && bar.close >= ema9 * 0.98;
      }

      let passesSmart = true;
      if (applySmartFilters && sm) {
        const isSqueeze =
          config.minFundingSqueezeBonus && sm.fundingAprPct !== null && sm.fundingAprPct <= -5;

        if (config.maxFundingAprPct !== null && sm.fundingAprPct !== null) {
          if (sm.fundingAprPct > config.maxFundingAprPct) passesSmart = false;
        }
        if (config.minTopTraderLs !== null && sm.topTraderLs !== null) {
          if (sm.topTraderLs < config.minTopTraderLs && !isSqueeze) passesSmart = false;
        }
        if (config.requireTopAboveCrowd && sm.topTraderLs !== null && sm.crowdLs !== null) {
          if (sm.topTraderLs <= sm.crowdLs && !isSqueeze) passesSmart = false;
        }
        if (config.minTakerBuyPct !== null && sm.takerBuyPct !== null) {
          if (sm.takerBuyPct < config.minTakerBuyPct && !isSqueeze) passesSmart = false;
        }
        if (config.requireStablecoinInflow && sm.stablecoin7dFlowUsd !== null) {
          if (sm.stablecoin7dFlowUsd <= 0) passesSmart = false;
        }
      } else if (applySmartFilters && config.baseTrigger === 'smart_money_only') {
        passesSmart = false;
      }

      if (baseTriggered && passesSmart) {
        pendingEntryBar = { executeAtIdx: i + delayBars, signalDate: bar.timestamp };
      }
    }

    const markEquity = pos ? cash + pos.qty * bar.close - pos.accumulatedFunding : cash;
    peakEquity = Math.max(peakEquity, markEquity);
    const dd = peakEquity > 0 ? ((peakEquity - markEquity) / peakEquity) * 100 : 0;
    maxDd = Math.max(maxDd, dd);
    const benchEq = config.initialCapital * (bar.close / firstClose);

    equitySeries.push({
      date: dateKey,
      equity: Number(markEquity.toFixed(2)),
      benchmark: Number(benchEq.toFixed(2)),
      drawdownPct: Number(dd.toFixed(2)),
    });
  }

  // Mark-to-market close any remaining open position at final bar close
  const lastBar = bars[bars.length - 1];
  const finalEquity =
    pos && lastBar ? cash + pos.qty * lastBar.close - pos.accumulatedFunding : cash;
  const benchRet = lastBar ? ((lastBar.close - firstClose) / firstClose) * 100 : 0;

  const metrics = summarizeMetrics(
    config.initialCapital,
    finalEquity,
    benchRet,
    equitySeries.map((e) => e.equity),
    maxDd,
    trades
  );

  return { metrics, equitySeries, trades };
}

export function runSmartMoneySignalBacktest(
  bars: OHLCVBar[],
  historyPoints: SmartMoneyHistoryPoint[],
  config: SmartMoneySignalBacktestConfig
): SmartMoneySignalBacktestResult {
  const filteredBars = bars
    .filter((b) => {
      const d = b.timestamp.slice(0, 10);
      return d >= config.startDate && d <= config.endDate;
    })
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const warnings: string[] = [];
  if (filteredBars.length < 30) {
    warnings.push(`Only ${filteredBars.length} bars in selected date range — consider expanding the start date.`);
  }

  const historyByDate = new Map<string, SmartMoneyHistoryPoint>();
  for (const h of historyPoints) {
    historyByDate.set(h.date.slice(0, 10), h);
  }

  let barsWithFunding = 0;
  let barsWithTopTrader = 0;
  let barsWithStablecoins = 0;
  for (const b of filteredBars) {
    const h = historyByDate.get(b.timestamp.slice(0, 10));
    if (!h) continue;
    if (h.fundingAprPct !== null) barsWithFunding += 1;
    if (h.topTraderLs !== null) barsWithTopTrader += 1;
    if (h.stablecoin7dFlowUsd !== null) barsWithStablecoins += 1;
  }

  if (barsWithFunding === 0 && barsWithStablecoins === 0) {
    warnings.push('No historical Smart Money records found for this date range yet. Click Sync History to fetch live archives.');
  } else if (barsWithTopTrader > 0 && barsWithTopTrader < filteredBars.length * 0.5) {
    warnings.push(
      `OKX public Top Trader L/S & Taker history covers the most recent ${barsWithTopTrader} days; earlier dates use DeFiLlama stablecoin inflows & funding history.`
    );
  }

  const filteredRun = simulateSignalPass(filteredBars, historyByDate, config, true);
  const baselineRun = simulateSignalPass(filteredBars, historyByDate, config, false);

  const equityCurve: CopyBacktestEquityPoint[] = filteredRun.equitySeries.map((pt, idx) => ({
    date: pt.date,
    strategyEquity: pt.equity,
    baselineEquity: baselineRun.equitySeries[idx]?.equity ?? pt.equity,
    benchmarkEquity: pt.benchmark,
    drawdownPct: pt.drawdownPct,
  }));

  return {
    mode: 'signal_strategy',
    symbol: config.symbol,
    dateRange: {
      start: filteredBars[0]?.timestamp.slice(0, 10) || config.startDate,
      end: filteredBars[filteredBars.length - 1]?.timestamp.slice(0, 10) || config.endDate,
    },
    historyCoverage: {
      totalBars: filteredBars.length,
      barsWithFunding,
      barsWithTopTrader,
      barsWithStablecoins,
    },
    metrics: filteredRun.metrics,
    baselineMetrics: baselineRun.metrics,
    filterImpact: {
      tradesFilteredOut: Math.max(0, baselineRun.metrics.totalTrades - filteredRun.metrics.totalTrades),
      returnDeltaPct: Number((filteredRun.metrics.totalReturnPct - baselineRun.metrics.totalReturnPct).toFixed(2)),
      sharpeDelta: Number((filteredRun.metrics.sharpeRatio - baselineRun.metrics.sharpeRatio).toFixed(2)),
      drawdownReductionPct: Number(
        (baselineRun.metrics.maxDrawdownPct - filteredRun.metrics.maxDrawdownPct).toFixed(2)
      ),
      expectancyRDelta: Number((filteredRun.metrics.expectancyR - baselineRun.metrics.expectancyR).toFixed(2)),
    },
    equityCurve,
    trades: filteredRun.trades,
    warnings,
  };
}

// ============================================================================
// MODE B: REALISTIC WALLET / HYPERLIQUID WHALE COPY-TRADE REPLAY BACKTEST
// ============================================================================
function simulateWalletCopyPass(
  bars: OHLCVBar[],
  events: WalletHistoricalEvent[],
  config: WalletCopyReplayConfig,
  idealizedRaw: boolean
): {
  metrics: CopyBacktestMetrics;
  equitySeries: Array<{ date: string; equity: number; benchmark: number; drawdownPct: number }>;
  trades: CopyTradeBacktestTrade[];
  eventsExecuted: number;
} {
  const delayBars = idealizedRaw ? 0 : Math.max(0, Math.min(3, Math.round(config.executionDelayBars)));
  const slipBps = idealizedRaw ? 0 : Math.max(0, config.copySlippageBps);
  const feeBps = idealizedRaw ? 0 : Math.max(0, config.commissionBps);

  // Map events to bar dates (earliest bar on or after event date)
  const eventsByDate = new Map<string, WalletHistoricalEvent[]>();
  for (const ev of events) {
    if (ev.notionalUsd < config.minEventUsd) continue;
    const list = eventsByDate.get(ev.date) ?? [];
    list.push(ev);
    eventsByDate.set(ev.date, list);
  }

  let cash = config.initialCapital;
  let peakEquity = config.initialCapital;
  let maxDd = 0;

  interface CopyPos {
    direction: 'long' | 'short';
    signalDate: string;
    entryDate: string;
    entryIdx: number;
    whaleEntryPrice: number | null;
    entryPrice: number;
    qty: number;
    stopPrice: number;
    targetPrice: number;
    peakPrice: number;
    troughPrice: number;
    entryFee: number;
    entrySlip: number;
  }

  let pos: CopyPos | null = null;
  let pendingOpen: {
    executeAtIdx: number;
    direction: 'long' | 'short';
    signalDate: string;
    whalePrice: number | null;
  } | null = null;
  let pendingCloseIdx: number | null = null;

  let tradeId = 0;
  let eventsExecuted = 0;
  const trades: CopyTradeBacktestTrade[] = [];
  const equitySeries: Array<{ date: string; equity: number; benchmark: number; drawdownPct: number }> = [];
  const firstClose = bars[0]?.close || 1;

  const closePos = (exitIdx: number, rawExitPrice: number, reason: string) => {
    if (!pos) return;
    const slipFactor = pos.direction === 'long' ? 1 - slipBps / 10_000 : 1 + slipBps / 10_000;
    const exitFill = roundPrice(rawExitPrice * slipFactor);
    const exitNotional = pos.qty * exitFill;
    const exitFee = exitNotional * (feeBps / 10_000);
    const exitSlip = pos.qty * Math.abs(rawExitPrice - exitFill);

    const grossPnl =
      pos.direction === 'long'
        ? (exitFill - pos.entryPrice) * pos.qty
        : (pos.entryPrice - exitFill) * pos.qty;
    const totalFees = pos.entryFee + exitFee;
    const totalSlip = pos.entrySlip + exitSlip;
    const netPnl = grossPnl - totalFees;
    const initRisk = Math.max(1e-6, Math.abs(pos.entryPrice - pos.stopPrice) * pos.qty);

    if (pos.direction === 'long') {
      cash += exitNotional - exitFee;
    } else {
      const entryNotional = pos.qty * pos.entryPrice;
      cash += entryNotional + grossPnl - exitFee;
    }

    tradeId += 1;
    trades.push({
      id: tradeId,
      symbol: config.symbol,
      direction: pos.direction,
      signalDate: pos.signalDate,
      entryDate: pos.entryDate,
      exitDate: bars[exitIdx].timestamp,
      whaleEntryPrice: pos.whaleEntryPrice,
      copyEntryPrice: pos.entryPrice,
      exitPrice: exitFill,
      qty: pos.qty,
      notionalUsd: Math.round(pos.qty * pos.entryPrice),
      grossPnl: Number(grossPnl.toFixed(2)),
      feesUsd: Number(totalFees.toFixed(2)),
      slippageUsd: Number(totalSlip.toFixed(2)),
      fundingDragUsd: 0,
      netPnl: Number(netPnl.toFixed(2)),
      returnPct: Number(
        (
          ((pos.direction === 'long' ? exitFill - pos.entryPrice : pos.entryPrice - exitFill) /
            pos.entryPrice) *
          100
        ).toFixed(2)
      ),
      rMultiple: Number((netPnl / initRisk).toFixed(2)),
      holdingBars: Math.max(1, exitIdx - pos.entryIdx),
      exitReason: reason,
    });
    pos = null;
    pendingCloseIdx = null;
  };

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const dateKey = bar.timestamp.slice(0, 10);

    // 1) Delayed mirrored exit at open
    if (pos && pendingCloseIdx !== null && i >= pendingCloseIdx) {
      closePos(i, bar.open, 'Mirrored Whale Exit (Delayed)');
    }

    // 2) Delayed mirrored entry at open
    if (!pos && pendingOpen && i >= pendingOpen.executeAtIdx) {
      const refPrice = idealizedRaw && pendingOpen.whalePrice ? pendingOpen.whalePrice : bar.open;
      const slipFactor = pendingOpen.direction === 'long' ? 1 + slipBps / 10_000 : 1 - slipBps / 10_000;
      const fillPrice = roundPrice(refPrice * slipFactor);
      const allocUsd = cash * (Math.min(100, Math.max(5, config.positionPctEquity)) / 100);
      const qty = floorQty(allocUsd / fillPrice, true);
      if (qty > 0 && fillPrice > 0) {
        const notional = qty * fillPrice;
        const entryFee = notional * (feeBps / 10_000);
        const entrySlip = qty * Math.abs(fillPrice - refPrice);
        cash -= notional + entryFee;
        const isLong = pendingOpen.direction === 'long';
        pos = {
          direction: pendingOpen.direction,
          signalDate: pendingOpen.signalDate,
          entryDate: bar.timestamp,
          entryIdx: i,
          whaleEntryPrice: pendingOpen.whalePrice,
          entryPrice: fillPrice,
          qty,
          stopPrice: roundPrice(fillPrice * (isLong ? 1 - config.stopLossPct / 100 : 1 + config.stopLossPct / 100)),
          targetPrice: roundPrice(
            fillPrice * (isLong ? 1 + config.takeProfitPct / 100 : 1 - config.takeProfitPct / 100)
          ),
          peakPrice: Math.max(fillPrice, bar.high),
          troughPrice: Math.min(fillPrice, bar.low),
          entryFee,
          entrySlip,
        };
        eventsExecuted += 1;
      }
      pendingOpen = null;
    }

    // 3) Intrabar risk guardrails (stops, trailing stops, take profit, max hold)
    if (pos) {
      if (i > pos.entryIdx) {
        pos.peakPrice = Math.max(pos.peakPrice, bar.high);
        pos.troughPrice = Math.min(pos.troughPrice, bar.low);
      }

      if (pos.direction === 'long') {
        const trail = config.trailingStopPct > 0 ? roundPrice(pos.peakPrice * (1 - config.trailingStopPct / 100)) : 0;
        const effStop = Math.max(pos.stopPrice, trail);
        if (bar.open <= effStop) {
          closePos(i, bar.open, effStop > pos.stopPrice ? 'Trailing Stop (Gap)' : 'Stop Loss (Gap)');
        } else if (bar.low <= effStop) {
          closePos(i, effStop, effStop > pos.stopPrice ? 'Trailing Stop' : 'Stop Loss');
        } else if (config.takeProfitPct > 0 && bar.high >= pos.targetPrice) {
          closePos(i, bar.open >= pos.targetPrice ? bar.open : pos.targetPrice, 'Take Profit');
        } else if (i - pos.entryIdx >= config.maxHoldBars) {
          closePos(i, bar.close, 'Max Hold Time Stop');
        }
      } else {
        const trail =
          config.trailingStopPct > 0 ? roundPrice(pos.troughPrice * (1 + config.trailingStopPct / 100)) : Infinity;
        const effStop = Math.min(pos.stopPrice, trail);
        if (bar.open >= effStop) {
          closePos(i, bar.open, effStop < pos.stopPrice ? 'Trailing Stop (Gap)' : 'Stop Loss (Gap)');
        } else if (bar.high >= effStop) {
          closePos(i, effStop, effStop < pos.stopPrice ? 'Trailing Stop' : 'Stop Loss');
        } else if (config.takeProfitPct > 0 && bar.low <= pos.targetPrice) {
          closePos(i, bar.open <= pos.targetPrice ? bar.open : pos.targetPrice, 'Take Profit');
        } else if (i - pos.entryIdx >= config.maxHoldBars) {
          closePos(i, bar.close, 'Max Hold Time Stop');
        }
      }
    }

    // 4) Process whale events occurring on this bar
    const dayEvents = eventsByDate.get(dateKey);
    if (dayEvents && dayEvents.length > 0) {
      for (const ev of dayEvents) {
        if (ev.action === 'OPEN_LONG' && !pos && !pendingOpen) {
          if (delayBars === 0) {
            // Same-bar close fill (or idealized whale fill)
            const ref = idealizedRaw && ev.whalePrice ? ev.whalePrice : bar.close;
            const fillPrice = roundPrice(ref * (1 + slipBps / 10_000));
            const allocUsd = cash * (Math.min(100, Math.max(5, config.positionPctEquity)) / 100);
            const qty = floorQty(allocUsd / fillPrice, true);
            if (qty > 0 && fillPrice > 0) {
              const notional = qty * fillPrice;
              const entryFee = notional * (feeBps / 10_000);
              cash -= notional + entryFee;
              pos = {
                direction: 'long',
                signalDate: bar.timestamp,
                entryDate: bar.timestamp,
                entryIdx: i,
                whaleEntryPrice: ev.whalePrice,
                entryPrice: fillPrice,
                qty,
                stopPrice: roundPrice(fillPrice * (1 - config.stopLossPct / 100)),
                targetPrice: roundPrice(fillPrice * (1 + config.takeProfitPct / 100)),
                peakPrice: fillPrice,
                troughPrice: fillPrice,
                entryFee,
                entrySlip: qty * Math.abs(fillPrice - ref),
              };
              eventsExecuted += 1;
            }
          } else if (i + delayBars < bars.length) {
            pendingOpen = {
              executeAtIdx: i + delayBars,
              direction: 'long',
              signalDate: bar.timestamp,
              whalePrice: ev.whalePrice,
            };
          }
        } else if (ev.action === 'OPEN_SHORT' && config.followShorts && !pos && !pendingOpen) {
          if (delayBars === 0) {
            const ref = idealizedRaw && ev.whalePrice ? ev.whalePrice : bar.close;
            const fillPrice = roundPrice(ref * (1 - slipBps / 10_000));
            const allocUsd = cash * (Math.min(100, Math.max(5, config.positionPctEquity)) / 100);
            const qty = floorQty(allocUsd / fillPrice, true);
            if (qty > 0 && fillPrice > 0) {
              const notional = qty * fillPrice;
              const entryFee = notional * (feeBps / 10_000);
              cash -= notional + entryFee;
              pos = {
                direction: 'short',
                signalDate: bar.timestamp,
                entryDate: bar.timestamp,
                entryIdx: i,
                whaleEntryPrice: ev.whalePrice,
                entryPrice: fillPrice,
                qty,
                stopPrice: roundPrice(fillPrice * (1 + config.stopLossPct / 100)),
                targetPrice: roundPrice(fillPrice * (1 - config.takeProfitPct / 100)),
                peakPrice: fillPrice,
                troughPrice: fillPrice,
                entryFee,
                entrySlip: qty * Math.abs(fillPrice - ref),
              };
              eventsExecuted += 1;
            }
          } else if (i + delayBars < bars.length) {
            pendingOpen = {
              executeAtIdx: i + delayBars,
              direction: 'short',
              signalDate: bar.timestamp,
              whalePrice: ev.whalePrice,
            };
          }
        } else if (
          config.mirrorWalletExits &&
          pos &&
          ((ev.action === 'CLOSE_LONG' && pos.direction === 'long') ||
            (ev.action === 'CLOSE_SHORT' && pos.direction === 'short'))
        ) {
          if (delayBars === 0) {
            closePos(i, idealizedRaw && ev.whalePrice ? ev.whalePrice : bar.close, 'Mirrored Whale Exit');
          } else if (i + delayBars < bars.length) {
            pendingCloseIdx = i + delayBars;
          }
        }
      }
    }

    const markEquity = pos
      ? pos.direction === 'long'
        ? cash + pos.qty * bar.close
        : cash + pos.qty * pos.entryPrice + (pos.entryPrice - bar.close) * pos.qty
      : cash;

    peakEquity = Math.max(peakEquity, markEquity);
    const dd = peakEquity > 0 ? ((peakEquity - markEquity) / peakEquity) * 100 : 0;
    maxDd = Math.max(maxDd, dd);

    equitySeries.push({
      date: dateKey,
      equity: Number(markEquity.toFixed(2)),
      benchmark: Number((config.initialCapital * (bar.close / firstClose)).toFixed(2)),
      drawdownPct: Number(dd.toFixed(2)),
    });
  }

  const lastBar = bars[bars.length - 1];
  const finalEquity =
    pos && lastBar
      ? pos.direction === 'long'
        ? cash + pos.qty * lastBar.close
        : cash + pos.qty * pos.entryPrice + (pos.entryPrice - lastBar.close) * pos.qty
      : cash;
  const benchRet = lastBar ? ((lastBar.close - firstClose) / firstClose) * 100 : 0;

  return {
    metrics: summarizeMetrics(
      config.initialCapital,
      finalEquity,
      benchRet,
      equitySeries.map((e) => e.equity),
      maxDd,
      trades
    ),
    equitySeries,
    trades,
    eventsExecuted,
  };
}

export function runWalletCopyReplayBacktest(
  bars: OHLCVBar[],
  events: WalletHistoricalEvent[],
  config: WalletCopyReplayConfig
): WalletCopyReplayResult {
  const warnings: string[] = [];
  const sortedBars = [...bars].sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  // Scope bars around the whale's event date window (with a 10-bar lead-in)
  const qualifyingEvents = events
    .filter((e) => e.notionalUsd >= config.minEventUsd)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  if (qualifyingEvents.length === 0) {
    warnings.push(
      `No qualifying whale events >= $${config.minEventUsd.toLocaleString()} were found for ${config.walletLabel} on ${config.symbol}. Lower the Min Event USD threshold or pick an active Hyperliquid/BTC/ETH wallet.`
    );
  }

  const firstEventDate = qualifyingEvents[0]?.date;
  let replayBars = sortedBars;
  if (firstEventDate) {
    const startIdx = Math.max(
      0,
      sortedBars.findIndex((b) => b.timestamp.slice(0, 10) >= firstEventDate) - 5
    );
    if (startIdx >= 0 && startIdx < sortedBars.length - 2) {
      replayBars = sortedBars.slice(startIdx);
    }
  } else {
    replayBars = sortedBars.slice(-120);
  }

  const realistic = simulateWalletCopyPass(replayBars, qualifyingEvents, config, false);
  const idealized = simulateWalletCopyPass(replayBars, qualifyingEvents, config, true);

  const equityCurve: CopyBacktestEquityPoint[] = realistic.equitySeries.map((pt, idx) => ({
    date: pt.date,
    strategyEquity: pt.equity,
    baselineEquity: idealized.equitySeries[idx]?.equity ?? pt.equity,
    benchmarkEquity: pt.benchmark,
    drawdownPct: pt.drawdownPct,
  }));

  return {
    mode: 'wallet_copy_replay',
    walletLabel: config.walletLabel,
    chain: config.chain,
    symbol: config.symbol,
    eventsAnalyzed: qualifyingEvents.length,
    eventsExecuted: realistic.eventsExecuted,
    metrics: realistic.metrics,
    rawWhaleMetrics: idealized.metrics,
    latencyFrictionDragUsd: Number((idealized.metrics.netPnl - realistic.metrics.netPnl).toFixed(2)),
    equityCurve,
    trades: realistic.trades,
    warnings,
  };
}
