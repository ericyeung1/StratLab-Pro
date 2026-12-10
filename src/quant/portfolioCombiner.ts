import { runBacktest } from './backtester.ts';
import { isCryptoUniverse } from './cryptoUtils.ts';
import type {
  OHLCVBar,
  PortfolioBlendComponent,
  PortfolioBlendPoint,
  PortfolioBlendResult,
  StrategySpec,
} from './types.ts';

export interface PortfolioBlendInputItem {
  strategyId: number;
  strategyName: string;
  spec: StrategySpec;
  symbols: string[];
  weightPct: number;
}

export interface PortfolioBlendConfig {
  items: PortfolioBlendInputItem[];
  startDate: string;
  endDate: string;
  initialCapital: number;
  commissionPerShare: number;
  commissionBps?: number;
  slippageBps: number;
  sameBarResolution?: 'stop_first' | 'target_first';
  applyMarketRegimeGate?: boolean;
  marketRegimeSma?: number;
  applyScaleOutRunner?: boolean;
}

function pearsonCorrelation(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 5) return 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const denom = Math.sqrt(dx * dy);
  return denom > 1e-12 ? num / denom : 0;
}

export function runPortfolioBlend(
  config: PortfolioBlendConfig,
  barsBySymbol: Record<string, OHLCVBar[]>,
  benchmarkBars?: OHLCVBar[]
): PortfolioBlendResult {
  const validItems = config.items.filter((it) => it.weightPct > 0 && it.symbols.length > 0);
  const totalWeight = validItems.reduce((s, it) => s + it.weightPct, 0) || 1;
  const normalized = validItems.map((it) => ({
    ...it,
    normWeight: it.weightPct / totalWeight,
  }));

  const allBlendSyms = normalized.flatMap((it) => it.symbols);
  const allCrypto = isCryptoUniverse(allBlendSyms);
  const spyBars = benchmarkBars ?? (allCrypto ? barsBySymbol['BTC-USD'] : barsBySymbol['SPY']);
  const componentRuns = normalized.map((item) => {
    const specCopy: StrategySpec = JSON.parse(JSON.stringify(item.spec));
    if (config.applyMarketRegimeGate) {
      const smaPeriod = config.marketRegimeSma ?? 200;
      specCopy.entry.require_all = specCopy.entry.require_all ?? [];
      const alreadyHas = specCopy.entry.require_all.some((r) => r.market_above_sma !== undefined);
      if (!alreadyHas) {
        specCopy.entry.require_all.push({ market_above_sma: smaPeriod });
      }
    }
    if (config.applyScaleOutRunner) {
      if (specCopy.risk.scale_out_pct === undefined) specCopy.risk.scale_out_pct = 50;
      if (specCopy.risk.scale_out_at_r === undefined) specCopy.risk.scale_out_at_r = 2;
      if (specCopy.risk.move_stop_to_breakeven_at_r === undefined) specCopy.risk.move_stop_to_breakeven_at_r = 1.5;
    }

    const allocatedCapital = Math.max(1, config.initialCapital * item.normWeight);
    const bt = runBacktest(
      {
        strategySpec: specCopy,
        symbols: item.symbols,
        startDate: config.startDate,
        endDate: config.endDate,
        initialCapital: allocatedCapital,
        commissionPerShare: config.commissionPerShare,
        commissionBps: config.commissionBps,
        slippageBps: config.slippageBps,
        sameBarResolution: config.sameBarResolution ?? 'stop_first',
        seed: 42,
        benchmarkBars: spyBars,
      },
      barsBySymbol
    );

    const eqByDate = new Map<string, number>();
    const benchByDate = new Map<string, number>();
    for (const pt of bt.equityCurve) {
      eqByDate.set(pt.date, pt.equity);
      benchByDate.set(pt.date, pt.benchmarkEquity);
    }

    return {
      item,
      allocatedCapital,
      bt,
      eqByDate,
      benchByDate,
    };
  });

  // Build unified date timeline across all components
  const dateSet = new Set<string>();
  for (const run of componentRuns) {
    for (const pt of run.bt.equityCurve) {
      dateSet.add(pt.date);
    }
  }
  const dates = Array.from(dateSet).sort();

  const lastEq = componentRuns.map((r) => r.allocatedCapital);
  let peakEquity = config.initialCapital;
  const equityCurve: PortfolioBlendPoint[] = [];

  // Benchmark series aligned to initialCapital
  const spyByDate = new Map<string, number>();
  if (spyBars) {
    for (const b of spyBars) spyByDate.set(b.timestamp.slice(0, 10), b.close);
  }
  const firstSpy = dates.map((d) => spyByDate.get(d)).find((v) => v !== undefined) ?? 100;
  let lastSpy = firstSpy;

  // Track daily returns per component for strategy-to-strategy correlation matrix
  const componentDailyReturns: number[][] = componentRuns.map(() => []);
  const blendedDailyReturns: number[] = [];

  for (let dIdx = 0; dIdx < dates.length; dIdx++) {
    const date = dates[dIdx];
    const compSnapshot: Record<string, number> = {};
    let totalEq = 0;

    for (let cIdx = 0; cIdx < componentRuns.length; cIdx++) {
      const run = componentRuns[cIdx];
      const prev = lastEq[cIdx];
      const curr = run.eqByDate.get(date) ?? prev;
      if (dIdx > 0) {
        componentDailyReturns[cIdx].push(prev > 0 ? (curr - prev) / prev : 0);
      }
      lastEq[cIdx] = curr;
      totalEq += curr;
      // Normalize component equity to full initialCapital so chart curves are directly comparable
      compSnapshot[run.item.strategyName] = Number(
        ((curr / Math.max(1, run.allocatedCapital)) * config.initialCapital).toFixed(2)
      );
    }

    if (dIdx > 0) {
      const prevBlend = equityCurve[dIdx - 1].blendedEquity;
      blendedDailyReturns.push(prevBlend > 0 ? (totalEq - prevBlend) / prevBlend : 0);
    }

    if (totalEq > peakEquity) peakEquity = totalEq;
    const ddPct = peakEquity > 0 ? ((peakEquity - totalEq) / peakEquity) * 100 : 0;

    const spyClose = spyByDate.get(date) ?? lastSpy;
    lastSpy = spyClose;
    const benchmarkEquity = config.initialCapital * (spyClose / Math.max(0.01, firstSpy));

    equityCurve.push({
      date,
      blendedEquity: Number(totalEq.toFixed(2)),
      benchmarkEquity: Number(benchmarkEquity.toFixed(2)),
      drawdownPct: Number((-ddPct).toFixed(2)),
      components: compSnapshot,
    });
  }

  const finalEquity = equityCurve[equityCurve.length - 1]?.blendedEquity ?? config.initialCapital;
  const totalReturnPct = ((finalEquity - config.initialCapital) / Math.max(1, config.initialCapital)) * 100;
  const hasWeekends = dates.some((d) => {
    const dow = new Date(`${d.slice(0, 10)}T12:00:00Z`).getUTCDay();
    return dow === 0 || dow === 6;
  });
  const annualDays = allCrypto || hasWeekends ? 365 : 252;
  const firstMs = dates.length > 0 ? Date.parse(dates[0].slice(0, 10)) : NaN;
  const lastMs = dates.length > 1 ? Date.parse(dates[dates.length - 1].slice(0, 10)) : NaN;
  const years = Math.max(
    0.1,
    Number.isFinite(firstMs) && Number.isFinite(lastMs) && lastMs > firstMs
      ? (lastMs - firstMs) / (365.25 * 86_400_000)
      : dates.length / annualDays
  );
  const cagrPct =
    finalEquity > 0 ? (Math.pow(finalEquity / Math.max(1, config.initialCapital), 1 / years) - 1) * 100 : -100;

  const meanDaily =
    blendedDailyReturns.length > 0
      ? blendedDailyReturns.reduce((a, b) => a + b, 0) / blendedDailyReturns.length
      : 0;
  const variance =
    blendedDailyReturns.length > 1
      ? blendedDailyReturns.reduce((s, r) => s + (r - meanDaily) ** 2, 0) / (blendedDailyReturns.length - 1)
      : 0;
  const stdDaily = Math.sqrt(variance);
  const downside = blendedDailyReturns.filter((r) => r < 0);
  const downVar =
    downside.length > 0 ? downside.reduce((s, r) => s + r * r, 0) / blendedDailyReturns.length : 0;
  const downStd = Math.sqrt(downVar);

  const sharpeRatio = stdDaily > 1e-9 ? (meanDaily / stdDaily) * Math.sqrt(annualDays) : 0;
  const sortinoRatio = downStd > 1e-9 ? (meanDaily / downStd) * Math.sqrt(annualDays) : 0;
  const maxDrawdownPct = equityCurve.reduce((m, pt) => Math.max(m, Math.abs(pt.drawdownPct)), 0);

  const components: PortfolioBlendComponent[] = componentRuns.map((r) => ({
    strategyId: r.item.strategyId,
    strategyName: r.item.strategyName,
    weightPct: Number((r.item.normWeight * 100).toFixed(1)),
    symbols: r.item.symbols,
    totalReturnPct: r.bt.metrics.totalReturnPct,
    cagrPct: r.bt.metrics.cagrPct,
    sharpeRatio: r.bt.metrics.sharpeRatio,
    maxDrawdownPct: r.bt.metrics.maxDrawdownPct,
    winRatePct: r.bt.metrics.winRatePct,
    profitFactor: r.bt.metrics.profitFactor,
    totalTrades: r.bt.metrics.totalTrades,
  }));

  const correlationMatrix: Record<string, Record<string, number>> = {};
  let corrSum = 0;
  let corrCount = 0;
  for (let i = 0; i < componentRuns.length; i++) {
    const nameI = componentRuns[i].item.strategyName;
    correlationMatrix[nameI] = {};
    for (let j = 0; j < componentRuns.length; j++) {
      const nameJ = componentRuns[j].item.strategyName;
      const r = i === j ? 1 : Number(pearsonCorrelation(componentDailyReturns[i], componentDailyReturns[j]).toFixed(2));
      correlationMatrix[nameI][nameJ] = r;
      if (j > i) {
        corrSum += r;
        corrCount++;
      }
    }
  }

  const avgCompDD =
    components.length > 0
      ? components.reduce((s, c) => s + c.maxDrawdownPct * (c.weightPct / 100), 0)
      : 0;
  const bestSingleDD =
    components.length > 0 ? Math.min(...components.map((c) => c.maxDrawdownPct)) : 0;

  return {
    initialCapital: Number(config.initialCapital.toFixed(2)),
    finalEquity: Number(finalEquity.toFixed(2)),
    totalReturnPct: Number(totalReturnPct.toFixed(2)),
    cagrPct: Number(cagrPct.toFixed(2)),
    sharpeRatio: Number(sharpeRatio.toFixed(2)),
    sortinoRatio: Number(sortinoRatio.toFixed(2)),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    bestSingleMaxDrawdownPct: Number(bestSingleDD.toFixed(2)),
    avgComponentMaxDrawdownPct: Number(avgCompDD.toFixed(2)),
    drawdownReductionPct: Number(Math.max(0, avgCompDD - maxDrawdownPct).toFixed(2)),
    totalTrades: components.reduce((s, c) => s + c.totalTrades, 0),
    avgPairwiseCorrelation: corrCount > 0 ? Number((corrSum / corrCount).toFixed(2)) : 1,
    components,
    correlationMatrix,
    equityCurve,
  };
}
