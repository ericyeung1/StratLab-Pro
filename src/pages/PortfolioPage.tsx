import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { Layers, Play, CheckCircle2, AlertTriangle, ShieldCheck } from 'lucide-react';
import { apiFetch, fmtCurrency, fmtPct } from '../lib/api';
import { getDefaultResearchEndDate } from '../lib/researchRouting';
import { hasAnyCryptoSymbol, isCryptoUniverse } from '../quant/cryptoUtils';
import type { PortfolioBlendResult } from '../quant/types';

interface StrategyOption {
  id: number;
  strategy_key: string;
  name: string;
  status: string;
  universe: string[];
}

const COMP_COLORS = ['#38BDF8', '#F59E0B', '#A78BFA', '#FB7185', '#2DD4BF', '#F97316'];

export function PortfolioPage() {
  const [selectedAllocations, setSelectedAllocations] = useState<Array<{ strategyId: number; weightPct: number }>>([]);
  const [startDate, setStartDate] = useState('2021-01-04');
  const [endDate, setEndDate] = useState(() => getDefaultResearchEndDate());
  const [initialCapital, setInitialCapital] = useState(50000);
  const [commission, setCommission] = useState(0.005);
  const [commissionBps, setCommissionBps] = useState(10);
  const [slippageBps, setSlippageBps] = useState(5);
  const [applyMarketRegimeGate, setApplyMarketRegimeGate] = useState(true);
  const [marketRegimeSma, setMarketRegimeSma] = useState(200);
  const [applyScaleOutRunner, setApplyScaleOutRunner] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);

  const strategiesQuery = useQuery({
    queryKey: ['strategies'],
    queryFn: () => apiFetch<{ strategies: StrategyOption[] }>('/api/strategies'),
  });

  const combineMutation = useMutation({
    mutationFn: (payload: {
      allocations: Array<{ strategyId: number; weightPct: number }>;
      startDate: string;
      endDate: string;
      initialCapital: number;
      commissionPerShare: number;
      commissionBps?: number;
      slippageBps: number;
      applyMarketRegimeGate: boolean;
      marketRegimeSma: number;
      applyScaleOutRunner: boolean;
    }) =>
      apiFetch<{ result: PortfolioBlendResult }>('/api/portfolio/combine', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onError: (err) => {
      setErrorText(err instanceof Error ? err.message : 'Unable to run portfolio blend.');
    },
    onSuccess: () => setErrorText(null),
  });

  const strategies = strategiesQuery.data?.strategies ?? [];

  // Auto-select a classic uncorrelated 3-strategy preset on first load and run once
  useEffect(() => {
    if (strategies.length >= 2 && selectedAllocations.length === 0) {
      const qulla = strategies.find((s) => s.strategy_key === 'qullamaggie_breakout_v1');
      const minervini = strategies.find((s) => s.strategy_key === 'minervini_vcp_v1');
      const connors = strategies.find((s) => s.strategy_key === 'connors_rsi2_v1');
      const picked = [qulla, minervini, connors].filter(Boolean) as StrategyOption[];
      const defaults =
        picked.length >= 2
          ? picked.map((s, idx) => ({ strategyId: s.id, weightPct: idx === 0 ? 40 : 30 }))
          : strategies.slice(0, Math.min(3, strategies.length)).map((s) => ({
              strategyId: s.id,
              weightPct: Math.round(100 / Math.min(3, strategies.length)),
            }));
      setSelectedAllocations(defaults);
      combineMutation.mutate({
        allocations: defaults,
        startDate,
        endDate,
        initialCapital,
        commissionPerShare: commission,
        slippageBps,
        applyMarketRegimeGate,
        marketRegimeSma,
        applyScaleOutRunner,
      });
    }
  }, [strategies.length]);

  const toggleStrategy = (id: number) => {
    setSelectedAllocations((prev) => {
      const exists = prev.some((a) => a.strategyId === id);
      if (exists) {
        return prev.filter((a) => a.strategyId !== id);
      }
      if (prev.length >= 6) return prev;
      return [...prev, { strategyId: id, weightPct: 25 }];
    });
  };

  const updateWeight = (id: number, weightPct: number) => {
    setSelectedAllocations((prev) =>
      prev.map((a) => (a.strategyId === id ? { ...a, weightPct: Math.max(1, Math.min(100, weightPct)) } : a))
    );
  };

  const applyEqualWeights = () => {
    if (selectedAllocations.length === 0) return;
    const each = Math.round(100 / selectedAllocations.length);
    setSelectedAllocations((prev) => prev.map((a) => ({ ...a, weightPct: each })));
  };

  const applyUncorrelatedPreset = () => {
    const keys = ['qullamaggie_breakout_v1', 'minervini_vcp_v1', 'weinstein_stage2_v1', 'connors_rsi2_v1'];
    const found = keys
      .map((k) => strategies.find((s) => s.strategy_key === k))
      .filter(Boolean) as StrategyOption[];
    if (found.length < 2) return;
    const weights = found.length === 4 ? [35, 25, 20, 20] : found.map(() => Math.round(100 / found.length));
    const next = found.map((s, idx) => ({ strategyId: s.id, weightPct: weights[idx] }));
    setSelectedAllocations(next);
    setSlippageBps(5);
  };

  const applyCryptoBlendPreset = () => {
    const keys = ['crypto_btc_donchian_trend_v1', 'crypto_alt_rs_leader_v1', 'crypto_oversold_flush_reversion_v1'];
    const found = keys
      .map((k) => strategies.find((s) => s.strategy_key === k))
      .filter(Boolean) as StrategyOption[];
    if (found.length < 2) return;
    const weights = found.length === 3 ? [40, 35, 25] : found.map(() => Math.round(100 / found.length));
    const next = found.map((s, idx) => ({ strategyId: s.id, weightPct: weights[idx] }));
    setSelectedAllocations(next);
    setSlippageBps(10);
  };

  const selectedUniverse = useMemo(() => {
    const syms: string[] = [];
    for (const a of selectedAllocations) {
      const st = strategies.find((s) => s.id === a.strategyId);
      if (st?.universe) syms.push(...st.universe);
    }
    return syms;
  }, [selectedAllocations, strategies]);

  const hasCrypto = hasAnyCryptoSymbol(selectedUniverse);
  const allCrypto = isCryptoUniverse(selectedUniverse);
  const benchLabel = allCrypto ? 'BTC-USD' : 'SPY';

  const totalRawWeight = selectedAllocations.reduce((s, a) => s + a.weightPct, 0);
  const result = combineMutation.data?.result;

  const chartData = useMemo(() => {
    if (!result) return [];
    // Downsample cleanly for fast rendering if > 320 bars
    const pts = result.equityCurve;
    const step = pts.length > 320 ? Math.ceil(pts.length / 320) : 1;
    return pts
      .filter((_, idx) => idx % step === 0 || idx === pts.length - 1)
      .map((pt) => ({
        date: pt.date.slice(2),
        blendedEquity: pt.blendedEquity,
        benchmarkEquity: pt.benchmarkEquity,
        drawdownPct: pt.drawdownPct,
        ...pt.components,
      }));
  }, [result]);

  const corrColor = (r: number) => {
    if (r >= 0.75) return 'bg-red-500/30 text-red-100 border-red-700/60';
    if (r >= 0.45) return 'bg-amber-500/20 text-amber-100 border-amber-700/50';
    if (r <= 0.2) return 'bg-emerald-500/25 text-emerald-100 border-emerald-700/50';
    return 'bg-slate-800/70 text-slate-200 border-slate-700/60';
  };

  const handleRun = () => {
    if (selectedAllocations.length < 2) {
      setErrorText('Select at least 2 strategies to evaluate a combined portfolio.');
      return;
    }
    combineMutation.mutate({
      allocations: selectedAllocations,
      startDate,
      endDate,
      initialCapital,
      commissionPerShare: hasCrypto ? 0 : commission,
      commissionBps: hasCrypto ? commissionBps : undefined,
      slippageBps,
      applyMarketRegimeGate,
      marketRegimeSma,
      applyScaleOutRunner,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
            Multi-Strategy Portfolio Combiner
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Blend uncorrelated breakout, trend, and mean-reversion strategies across equities or 24/7 crypto with optional regime filtering and scale-out runner management.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={applyUncorrelatedPreset}
            className="h-9 px-3.5 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
          >
            Equity 4-Strategy Blend
          </button>
          <button
            type="button"
            onClick={applyCryptoBlendPreset}
            className="h-9 px-3.5 rounded-lg bg-[#111827] hover:bg-slate-800 border border-amber-700/60 text-xs font-medium text-amber-200 cursor-pointer whitespace-nowrap"
          >
            Crypto 3-Strategy Blend
          </button>
          <button
            type="button"
            disabled={combineMutation.isPending || selectedAllocations.length < 2}
            onClick={handleRun}
            className="h-9 px-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{combineMutation.isPending ? 'Combining...' : 'Run Portfolio Blend'}</span>
          </button>
        </div>
      </div>

      {errorText && (
        <div className="p-3.5 rounded-xl bg-red-950/40 border border-red-800/60 text-xs text-red-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{errorText}</span>
        </div>
      )}

      {/* Configuration Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left: Strategy Allocation Picker */}
        <section className="xl:col-span-7 p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">Strategy Allocations (Select 2–6)</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Weights auto-normalize to 100% · Raw total:{' '}
                <span className="font-mono text-slate-200">{totalRawWeight}%</span>
              </p>
            </div>
            <button
              type="button"
              onClick={applyEqualWeights}
              className="h-8 px-3 rounded-md bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-xs text-slate-300 cursor-pointer"
            >
              Equal Weight
            </button>
          </div>

          <div className="divide-y divide-slate-800/70 max-h-[340px] overflow-y-auto">
            {strategies.map((st) => {
              const alloc = selectedAllocations.find((a) => a.strategyId === st.id);
              const checked = Boolean(alloc);
              return (
                <div key={st.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
                  <label className="flex items-start sm:items-center gap-3 min-w-0 cursor-pointer flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleStrategy(st.id)}
                      className="accent-blue-500 shrink-0 mt-0.5 sm:mt-0 w-4 h-4"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-100 leading-snug sm:truncate">{st.name}</p>
                      <p className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                        {st.universe.join(', ')} · {st.status}
                      </p>
                    </div>
                  </label>
                  {checked && alloc && (
                    <div className="flex items-center gap-2.5 pl-7 sm:pl-0 shrink-0">
                      <input
                        type="range"
                        min={5}
                        max={80}
                        step={5}
                        value={alloc.weightPct}
                        onChange={(e) => updateWeight(st.id, Number(e.target.value))}
                        aria-label={`Weight for ${st.name}`}
                        className="flex-1 sm:flex-none sm:w-20 accent-blue-500 h-7"
                      />
                      <span className="w-11 text-right font-mono text-xs tabular-nums text-blue-300">
                        {totalRawWeight > 0 ? Math.round((alloc.weightPct / totalRawWeight) * 100) : 0}%
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Right: Portfolio Controls & Global Overlays */}
        <section className="xl:col-span-5 p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">Capital, Dates & Global Portfolio Overlays</h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label htmlFor="pf-start" className="block text-slate-400 mb-1">Start Date</label>
              <input
                id="pf-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="pf-end" className="block text-slate-400 mb-1">End Date</label>
              <input
                id="pf-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="pf-cap" className="block text-slate-400 mb-1">Portfolio Capital ($)</label>
              <input
                id="pf-cap"
                type="number"
                value={initialCapital}
                onChange={(e) => setInitialCapital(Number(e.target.value) || 25000)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="pf-fee" className="block text-slate-400 mb-1">
                {hasCrypto ? 'Exchange Fee (bps)' : 'Comm ($/sh)'}
              </label>
              {hasCrypto ? (
                <input
                  id="pf-fee"
                  type="number"
                  step={1}
                  min={0}
                  max={100}
                  value={commissionBps}
                  onChange={(e) => setCommissionBps(Number(e.target.value) || 0)}
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                />
              ) : (
                <input
                  id="pf-fee"
                  type="number"
                  step={0.001}
                  min={0}
                  value={commission}
                  onChange={(e) => setCommission(Number(e.target.value) || 0)}
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                />
              )}
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="pf-slip" className="block text-slate-400 mb-1">Slippage (bps)</label>
              <input
                id="pf-slip"
                type="number"
                value={slippageBps}
                onChange={(e) => setSlippageBps(Number(e.target.value) || 0)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-800 space-y-3 text-xs">
            <div className="flex items-start justify-between gap-3">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyMarketRegimeGate}
                  onChange={(e) => setApplyMarketRegimeGate(e.target.checked)}
                  className="mt-0.5 accent-blue-500"
                />
                <span>
                  <span className="font-medium text-slate-100 block">
                    Broad-Market Regime Filter ({benchLabel} Gate)
                  </span>
                  <span className="text-slate-400">
                    Block new long entries whenever {benchLabel} closes below its SMA
                  </span>
                </span>
              </label>
              <select
                aria-label="SPY regime SMA period"
                value={marketRegimeSma}
                onChange={(e) => setMarketRegimeSma(Number(e.target.value))}
                disabled={!applyMarketRegimeGate}
                className="h-8 px-2 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-200 disabled:opacity-40"
              >
                <option value={50}>50 SMA</option>
                <option value={150}>150 SMA</option>
                <option value={200}>200 SMA</option>
              </select>
            </div>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={applyScaleOutRunner}
                onChange={(e) => setApplyScaleOutRunner(e.target.checked)}
                className="mt-0.5 accent-blue-500"
              />
              <span>
                <span className="font-medium text-slate-100 block">Scale-Out & Breakeven Runner Management</span>
                <span className="text-slate-400">
                  Trim 50% at +2.0R and automatically raise remaining stop to breakeven at +1.5R
                </span>
              </span>
            </label>
          </div>
        </section>
      </div>

      {/* Results View */}
      {result && (
        <div className="space-y-6">
          {/* 4 Headline Blended KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Blended Total Return</p>
              <p
                className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${
                  result.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {fmtPct(result.totalReturnPct, 2, true)}
              </p>
              <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                {fmtCurrency(result.finalEquity)} · CAGR {fmtPct(result.cagrPct, 1, true)}
              </p>
            </div>

            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Blended Sharpe / Sortino</p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-blue-300">
                {result.sharpeRatio.toFixed(2)}
              </p>
              <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                Sortino {result.sortinoRatio.toFixed(2)} · {result.totalTrades} total trades
              </p>
            </div>

            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Blended Max Drawdown</p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-amber-300">
                -{result.maxDrawdownPct.toFixed(2)}%
              </p>
              <p className="text-[11px] font-mono tabular-nums text-emerald-400 mt-0.5">
                {result.drawdownReductionPct > 0
                  ? `Saved ${result.drawdownReductionPct.toFixed(2)}% vs weighted avg`
                  : `Weighted avg -${result.avgComponentMaxDrawdownPct.toFixed(1)}%`}
              </p>
            </div>

            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Avg Strategy Correlation</p>
              <p
                className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${
                  result.avgPairwiseCorrelation <= 0.35 ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {result.avgPairwiseCorrelation.toFixed(2)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {result.avgPairwiseCorrelation <= 0.35 ? 'Strong diversification benefit' : 'Moderate return overlap'}
              </p>
            </div>
          </div>

          {/* Blended Equity Curve */}
          <div className="p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-blue-400" />
                <h2 className="text-sm font-semibold text-slate-100">
                  Blended Portfolio Equity vs. Component Strategies & {benchLabel}
                </h2>
              </div>
              <span className="text-xs text-slate-400">
                Components normalized to {fmtCurrency(result.initialCapital, 0)} for apples-to-apples comparison
              </span>
            </div>

            <div className="h-[310px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                  <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" tick={{ fill: '#64748B', fontSize: 11 }} minTickGap={34} />
                  <YAxis
                    orientation="right"
                    tick={{ fill: '#94A3B8', fontSize: 11 }}
                    tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`}
                    width={58}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E1422',
                      border: '1px solid #334155',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#E2E8F0',
                    }}
                    itemStyle={{ color: '#E2E8F0' }}
                    labelStyle={{ color: '#94A3B8', marginBottom: '4px' }}
                    formatter={(v: any, name?: any) => [fmtCurrency(Number(v)), String(name ?? '')]}
                  />
                  <Line
                    type="monotone"
                    dataKey="blendedEquity"
                    name="Blended Portfolio"
                    stroke="#10B981"
                    strokeWidth={2.5}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="benchmarkEquity"
                    name={`${benchLabel} Buy & Hold`}
                    stroke="#64748B"
                    strokeDasharray="4 4"
                    strokeWidth={1.5}
                    dot={false}
                    isAnimationActive={false}
                  />
                  {result.components.map((comp, idx) => (
                    <Line
                      key={comp.strategyId}
                      type="monotone"
                      dataKey={comp.strategyName}
                      name={comp.strategyName}
                      stroke={COMP_COLORS[idx % COMP_COLORS.length]}
                      strokeWidth={1.25}
                      strokeOpacity={0.75}
                      dot={false}
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>

            {/* Blended Underwater Drawdown */}
            <div className="pt-3 border-t border-slate-800/80">
              <p className="text-[11px] font-medium text-slate-400 mb-1">Blended Portfolio Underwater Drawdown (%)</p>
              <div className="h-[110px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 2, right: 12, left: 4, bottom: 0 }}>
                    <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="date" tick={{ fill: '#64748B', fontSize: 10 }} minTickGap={34} />
                    <YAxis
                      orientation="right"
                      tick={{ fill: '#94A3B8', fontSize: 10 }}
                      tickFormatter={(v) => `${v}%`}
                      width={58}
                    />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '11px' }}
                      formatter={(v: any) => [`${Number(v).toFixed(2)}%`, 'Drawdown']}
                    />
                    <Area
                      type="monotone"
                      dataKey="drawdownPct"
                      stroke="#EF4444"
                      fill="rgba(239,68,68,0.22)"
                      strokeWidth={1.4}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Component Comparison Table + Strategy Correlation Matrix */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-7 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-100">Component Strategy Breakdown</h2>
                <span className="text-xs text-slate-400 inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{applyMarketRegimeGate ? `${benchLabel} > ${marketRegimeSma} SMA active` : 'Unfiltered regime'}</span>
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-3 px-5 font-medium">Strategy</th>
                      <th className="py-3 px-3 font-medium text-right">Weight</th>
                      <th className="py-3 px-3 font-medium text-right">Return</th>
                      <th className="py-3 px-3 font-medium text-right">Sharpe</th>
                      <th className="py-3 px-3 font-medium text-right">Max DD</th>
                      <th className="py-3 px-3 font-medium text-right">PF</th>
                      <th className="py-3 px-5 font-medium text-right">Trades</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                    {result.components.map((c, idx) => (
                      <tr key={c.strategyId} className="hover:bg-slate-800/30">
                        <td className="py-3 px-5 font-sans">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-2.5 h-2.5 rounded-sm shrink-0"
                              style={{ backgroundColor: COMP_COLORS[idx % COMP_COLORS.length] }}
                            />
                            <span className="font-medium text-slate-100">{c.strategyName}</span>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right text-blue-300">{c.weightPct.toFixed(1)}%</td>
                        <td className={`py-3 px-3 text-right ${c.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {fmtPct(c.totalReturnPct, 1, true)}
                        </td>
                        <td className="py-3 px-3 text-right text-slate-200">{c.sharpeRatio.toFixed(2)}</td>
                        <td className="py-3 px-3 text-right text-amber-300">-{c.maxDrawdownPct.toFixed(1)}%</td>
                        <td className="py-3 px-3 text-right text-slate-200">{c.profitFactor.toFixed(2)}</td>
                        <td className="py-3 px-5 text-right text-slate-300">{c.totalTrades}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="xl:col-span-5 p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">Strategy Return Correlation Matrix</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Daily equity-curve correlation (green ≤ 0.20 = strong uncorrelated diversification)
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-center font-mono text-[11px]">
                  <thead>
                    <tr>
                      <th className="py-2 px-2 text-left text-slate-400 font-sans">Strategy</th>
                      {result.components.map((c, idx) => (
                        <th key={c.strategyId} className="py-2 px-1.5 text-slate-300" title={c.strategyName}>
                          S{idx + 1}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.components.map((rowC, rIdx) => (
                      <tr key={rowC.strategyId}>
                        <td className="py-1.5 px-2 text-left text-slate-200 font-sans truncate max-w-[140px]">
                          <span className="font-mono text-slate-500 mr-1.5">S{rIdx + 1}</span>
                          {rowC.strategyName.split(' ').slice(0, 2).join(' ')}
                        </td>
                        {result.components.map((colC) => {
                          const r = result.correlationMatrix[rowC.strategyName]?.[colC.strategyName] ?? 0;
                          const same = rowC.strategyId === colC.strategyId;
                          return (
                            <td key={colC.strategyId} className="p-1">
                              <div
                                className={`py-1.5 px-1 rounded border tabular-nums ${
                                  same ? 'bg-slate-800/50 text-slate-500 border-slate-800' : corrColor(r)
                                }`}
                              >
                                {same ? '1.00' : r.toFixed(2)}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="pt-2 border-t border-slate-800 flex items-center gap-2 text-xs text-slate-400">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>
                  Combining momentum breakouts with mean reversion reduces peak-to-trough equity shocks.
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
