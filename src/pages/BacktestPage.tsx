import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { Play, Download, FileText, AlertTriangle } from 'lucide-react';
import {
  apiFetch,
  downloadTextFile,
  fmtCurrency,
  fmtPct,
  fmtSignedCurrency,
} from '../lib/api';
import { MultiSymbolSelector } from '../components/SymbolSelector';
import type { BacktestResult, BreakdownBucket } from '../quant/types';

interface StrategyOption {
  id: number;
  name: string;
  universe: string[];
  current_version: number;
}

interface BacktestSummaryRow {
  id: number;
  strategy_id: number;
  strategy_name: string;
  version_number: number;
  symbols: string[];
  start_date: string;
  end_date: string;
  reproducibility_hash: string;
  metrics: { totalReturnPct: number; sharpeRatio: number; totalTrades: number };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function BacktestPage() {
  const qc = useQueryClient();
  const [strategyId, setStrategyId] = useState<number>(1);
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(['SOXL', 'QQQ']);
  const [startDate, setStartDate] = useState('2021-01-04');
  const [endDate, setEndDate] = useState('2026-11-30');
  const [initialCapital, setInitialCapital] = useState(25000);
  const [commission, setCommission] = useState(0.005);
  const [slippageBps, setSlippageBps] = useState(5);
  const [sameBarRule, setSameBarRule] = useState<'stop_first' | 'target_first'>('stop_first');
  const [activeRunId, setActiveRunId] = useState<number | null>(null);
  const [breakdownTab, setBreakdownTab] = useState<'symbol' | 'year' | 'vol' | 'market'>('symbol');
  const [tradePage, setTradePage] = useState(0);

  const strategiesQuery = useQuery({
    queryKey: ['strategies'],
    queryFn: () => apiFetch<{ strategies: StrategyOption[] }>('/api/strategies'),
  });

  const runsQuery = useQuery({
    queryKey: ['backtests'],
    queryFn: () => apiFetch<{ backtests: BacktestSummaryRow[] }>('/api/backtests'),
  });

  const runDetailQuery = useQuery({
    queryKey: ['backtest-detail', activeRunId],
    queryFn: () =>
      apiFetch<{
        id: number;
        strategyName: string;
        versionNumber: number;
        symbols: string[];
        startDate: string;
        endDate: string;
        sameBarResolution: string;
        reproducibilityHash: string;
        result: BacktestResult;
      }>(`/api/backtests/${activeRunId}`),
    enabled: activeRunId !== null,
  });

  useEffect(() => {
    if (activeRunId === null && runsQuery.data?.backtests?.[0]) {
      setActiveRunId(runsQuery.data.backtests[0].id);
    }
  }, [runsQuery.data, activeRunId]);

  useEffect(() => {
    const first = strategiesQuery.data?.strategies?.[0];
    if (first && !strategiesQuery.data?.strategies.some((s) => s.id === strategyId)) {
      setStrategyId(first.id);
      setSelectedSymbols(first.universe);
    }
  }, [strategiesQuery.data, strategyId]);

  const runMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ id: number; result: BacktestResult }>('/api/backtests', {
        method: 'POST',
        body: JSON.stringify({
          strategyId,
          symbols: selectedSymbols,
          startDate,
          endDate,
          initialCapital,
          commissionPerShare: commission,
          slippageBps,
          sameBarResolution: sameBarRule,
          seed: 42,
        }),
      }),
    onSuccess: (res) => {
      setActiveRunId(res.id);
      setTradePage(0);
      qc.invalidateQueries({ queryKey: ['backtests'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['strategies'] });
    },
  });

  const detail = runDetailQuery.data;
  const result = detail?.result;
  const m = result?.metrics;

  const exportTradesCsv = () => {
    if (!result) return;
    const header =
      'id,symbol,direction,signalDate,entryDate,exitDate,entryPrice,exitPrice,shares,stopPrice,grossPnl,commission,slippageCost,netPnl,returnPct,rMultiple,holdingBars,exitReason,volatilityRegime,marketRegime';
    const rows = result.trades.map((t) =>
      [
        t.id,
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
        `"${t.exitReason.replace(/"/g, '""')}"`,
        t.volatilityRegime,
        t.marketRegime,
      ].join(',')
    );
    downloadTextFile(`backtest_${detail.id}_trades.csv`, [header, ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  const exportHtmlReport = () => {
    if (!detail || !m) return;
    const esc = (s: unknown) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Backtest Report - ${esc(detail.strategyName)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:960px;margin:32px auto;color:#111827;line-height:1.5}
h1{margin-bottom:4px}table{width:100%;border-collapse:collapse;margin-top:16px}
th,td{border:1px solid #d1d5db;padding:8px;text-align:left;font-size:13px}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:20px 0}
.box{border:1px solid #d1d5db;padding:12px;border-radius:6px}</style></head><body>
<h1>${esc(detail.strategyName)} (v${detail.versionNumber})</h1>
<p>Symbols: ${esc(detail.symbols.join(', '))} | Window: ${esc(detail.startDate)} to ${esc(detail.endDate)} | Reproducibility Hash: #${esc(detail.reproducibilityHash)} | Same-Bar Rule: ${esc(detail.sameBarResolution)}</p>
<div class="grid">
<div class="box"><strong>Net P&L</strong><br/>${esc(fmtSignedCurrency(m.netPnl))} (${esc(fmtPct(m.totalReturnPct, 2, true))})</div>
<div class="box"><strong>CAGR / Sharpe</strong><br/>${esc(fmtPct(m.cagrPct, 2))} / ${m.sharpeRatio.toFixed(2)}</div>
<div class="box"><strong>Max Drawdown</strong><br/>-${m.maxDrawdownPct.toFixed(2)}%</div>
<div class="box"><strong>Win Rate / PF</strong><br/>${m.winRatePct.toFixed(1)}% / ${m.profitFactor.toFixed(2)}</div>
</div>
<h2>Trade Ledger (${result.trades.length} trades)</h2>
<table><thead><tr><th>#</th><th>Symbol</th><th>Entry</th><th>Exit</th><th>Shares</th><th>Net P&L</th><th>R</th><th>Reason</th></tr></thead><tbody>
${result.trades
  .map(
    (t) =>
      `<tr><td>${t.id}</td><td>${esc(t.symbol)}</td><td>${esc(t.entryDate)} ($${t.entryPrice})</td><td>${esc(t.exitDate)} ($${t.exitPrice})</td><td>${t.shares}</td><td>$${t.netPnl}</td><td>${t.rMultiple}R</td><td>${esc(t.exitReason)}</td></tr>`
  )
  .join('')}
</tbody></table></body></html>`;
    downloadTextFile(`backtest_${detail.id}_report.html`, html, 'text/html;charset=utf-8');
  };

  // Monthly returns lookup
  const years = Array.from(new Set((result?.monthlyReturns ?? []).map((c) => c.year))).sort();
  const monthMap = new Map<string, number>();
  (result?.monthlyReturns ?? []).forEach((c) => monthMap.set(`${c.year}-${c.month}`, c.returnPct));

  const activeBreakdown: BreakdownBucket[] = !result
    ? []
    : breakdownTab === 'symbol'
    ? result.bySymbol
    : breakdownTab === 'year'
    ? result.byYear
    : breakdownTab === 'vol'
    ? result.byVolatilityRegime
    : result.byMarketRegime;

  const pageSize = 15;
  const pagedTrades = (result?.trades ?? []).slice(tradePage * pageSize, (tradePage + 1) * pageSize);
  const totalPages = Math.max(1, Math.ceil((result?.trades?.length ?? 0) / pageSize));

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
            Backtest Engine
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Event-driven next-bar-open simulation with configurable slippage, commissions, and conservative intra-bar stop resolution.
          </p>
        </div>

        {detail && result && (
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={exportTradesCsv}
              className="h-9 px-3.5 inline-flex items-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Trades CSV</span>
            </button>
            <button
              type="button"
              onClick={exportHtmlReport}
              className="h-9 px-3.5 inline-flex items-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Export HTML Report</span>
            </button>
          </div>
        )}
      </div>

      {/* Backtest Configuration Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runMutation.mutate();
        }}
        className="p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="bt-strategy" className="block text-xs font-medium text-slate-400 mb-1.5">
              Strategy Version
            </label>
            <select
              id="bt-strategy"
              value={strategyId}
              onChange={(e) => {
                const id = Number(e.target.value);
                setStrategyId(id);
                const st = strategiesQuery.data?.strategies.find((s) => s.id === id);
                if (st) setSelectedSymbols(st.universe);
              }}
              className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
            >
              {(strategiesQuery.data?.strategies ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} (v{s.current_version})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="bt-start" className="block text-xs font-medium text-slate-400 mb-1.5">
                Start Date
              </label>
              <input
                id="bt-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full h-10 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="bt-end" className="block text-xs font-medium text-slate-400 mb-1.5">
                End Date
              </label>
              <input
                id="bt-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full h-10 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="bt-capital" className="block text-xs font-medium text-slate-400 mb-1.5">
                Initial Capital ($)
              </label>
              <input
                id="bt-capital"
                type="number"
                min={1000}
                step={1000}
                value={initialCapital}
                onChange={(e) => setInitialCapital(Number(e.target.value) || 25000)}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="bt-samebar" className="block text-xs font-medium text-slate-400 mb-1.5">
                Same-Bar Rule
              </label>
              <select
                id="bt-samebar"
                value={sameBarRule}
                onChange={(e) => setSameBarRule(e.target.value as any)}
                className="w-full h-10 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100"
              >
                <option value="stop_first">Stop First (Conservative)</option>
                <option value="target_first">Target First</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="bt-comm" className="block text-xs font-medium text-slate-400 mb-1.5">
                Comm ($/sh)
              </label>
              <input
                id="bt-comm"
                type="number"
                min={0}
                step={0.001}
                value={commission}
                onChange={(e) => setCommission(Number(e.target.value))}
                className="w-full h-10 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="bt-slip" className="block text-xs font-medium text-slate-400 mb-1.5">
                Slippage (bps)
              </label>
              <input
                id="bt-slip"
                type="number"
                min={0}
                step={1}
                value={slippageBps}
                onChange={(e) => setSlippageBps(Number(e.target.value))}
                className="w-full h-10 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-800/80">
          <MultiSymbolSelector
            selectedSymbols={selectedSymbols}
            onChange={setSelectedSymbols}
          />

          <button
            type="submit"
            disabled={runMutation.isPending}
            className="h-10 px-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{runMutation.isPending ? 'Running Simulation...' : 'Run Deterministic Backtest'}</span>
          </button>
        </div>
      </form>

      {/* Saved Runs Switcher */}
      {(runsQuery.data?.backtests ?? []).length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <span className="text-xs text-slate-500 whitespace-nowrap">Recent Runs:</span>
          {(runsQuery.data?.backtests ?? []).slice(0, 6).map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => {
                setActiveRunId(r.id);
                setTradePage(0);
              }}
              className={`h-8 px-3 rounded-md text-xs font-mono whitespace-nowrap cursor-pointer ${
                activeRunId === r.id
                  ? 'bg-slate-800 text-blue-300 border border-blue-500/40'
                  : 'bg-[#111827] border border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              #{r.id} {r.strategy_name.slice(0, 20)} ({fmtPct(r.metrics.totalReturnPct, 1, true)})
            </button>
          ))}
        </div>
      )}

      {result && m && (
        <>
          {/* Warnings */}
          {result.warnings.length > 0 && (
            <div className="p-4 rounded-xl bg-amber-950/30 border border-amber-800/50 space-y-1 text-xs text-amber-200">
              {result.warnings.map((w, idx) => (
                <p key={idx} className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </p>
              ))}
            </div>
          )}

          {/* Core Performance Metrics Grid */}
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              {
                label: 'Net P&L',
                val: fmtSignedCurrency(m.netPnl),
                sub: fmtPct(m.totalReturnPct, 2, true),
                tone: m.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400',
              },
              {
                label: 'CAGR / Sharpe',
                val: fmtPct(m.cagrPct, 2),
                sub: `Sharpe ${m.sharpeRatio.toFixed(2)} · Sortino ${m.sortinoRatio.toFixed(2)}`,
                tone: 'text-slate-100',
              },
              {
                label: 'Max Drawdown',
                val: `-${m.maxDrawdownPct.toFixed(2)}%`,
                sub: `Exposure ${m.exposurePct.toFixed(1)}%`,
                tone: 'text-red-400',
              },
              {
                label: 'Win Rate / PF',
                val: `${m.winRatePct.toFixed(1)}%`,
                sub: `Profit Factor ${m.profitFactor.toFixed(2)}`,
                tone: m.profitFactor >= 1.2 ? 'text-emerald-400' : 'text-slate-100',
              },
              {
                label: 'Expectancy',
                val: fmtSignedCurrency(m.expectancyDollar),
                sub: `${m.expectancyR.toFixed(2)}R · ${m.totalTrades} trades`,
                tone: m.expectancyDollar >= 0 ? 'text-emerald-400' : 'text-red-400',
              },
              {
                label: 'Gross vs Friction',
                val: fmtSignedCurrency(m.grossPnl),
                sub: `Fees $${m.totalCommissions.toFixed(0)} · Slip $${m.totalSlippage.toFixed(0)}`,
                tone: 'text-slate-200',
              },
            ].map((k) => (
              <div key={k.label} className="p-4 rounded-xl bg-[#111827] border border-slate-800">
                <p className="text-[11px] text-slate-400">{k.label}</p>
                <p className={`mt-1.5 text-lg font-semibold font-mono tabular-nums ${k.tone}`}>{k.val}</p>
                <p className="mt-1 text-[11px] font-mono tabular-nums text-slate-500">{k.sub}</p>
              </div>
            ))}
          </section>

          {/* P&L Accounting & Long/Short Breakdown */}
          <div className="px-5 py-3.5 rounded-xl bg-[#111827] border border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs font-mono tabular-nums text-slate-300">
            <span>Realized P&L: {fmtSignedCurrency(m.realizedPnl)}</span>
            <span>Unrealized P&L: {fmtSignedCurrency(m.unrealizedPnl)}</span>
            <span>Avg Win: {fmtSignedCurrency(m.avgWinDollar)}</span>
            <span>Avg Loss: {fmtSignedCurrency(m.avgLossDollar)}</span>
            <span>Longs: {m.longTrades} ({m.longWinRatePct.toFixed(0)}% win)</span>
            <span>Shorts: {m.shortTrades} ({m.shortWinRatePct.toFixed(0)}% win)</span>
            <span className="text-slate-500">Seed {result.seed} · #{result.reproducibilityHash}</span>
          </div>

          {/* Equity Curve & Drawdown */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-8 p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-5">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">Portfolio Equity Curve vs Benchmark</h2>
                <div className="mt-3 h-[260px] w-full" data-testid="equity-curve-chart">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={result.equityCurve} margin={{ top: 5, right: 12, left: 0, bottom: 0 }}>
                      <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="date" tick={{ fill: '#64748B', fontSize: 11 }} minTickGap={40} />
                      <YAxis
                        orientation="right"
                        tick={{ fill: '#94A3B8', fontSize: 11 }}
                        tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`}
                        width={54}
                      />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '12px' }}
                        formatter={(v: any, name?: any) => [fmtCurrency(Number(v)), String(name ?? '')]}
                      />
                      <Line type="monotone" dataKey="equity" name="Strategy Equity" stroke="#10B981" strokeWidth={2} dot={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="benchmarkEquity" name="Buy & Hold Benchmark" stroke="#64748B" strokeWidth={1.3} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100">Underwater Drawdown (%)</h3>
                <div className="mt-2 h-[140px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={result.equityCurve} margin={{ top: 5, right: 12, left: 0, bottom: 0 }}>
                      <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="date" tick={{ fill: '#64748B', fontSize: 10 }} minTickGap={40} />
                      <YAxis
                        orientation="right"
                        tick={{ fill: '#94A3B8', fontSize: 10 }}
                        tickFormatter={(v) => `${v}%`}
                        width={54}
                      />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '12px' }}
                        formatter={(v: any) => [`${Number(v).toFixed(2)}%`, 'Drawdown']}
                      />
                      <Area type="monotone" dataKey="drawdownPct" stroke="#EF4444" fill="rgba(239,68,68,0.22)" strokeWidth={1.5} isAnimationActive={false} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* Regime / Symbol / Year Breakdown */}
            <div className="xl:col-span-4 p-5 rounded-xl bg-[#111827] border border-slate-800 flex flex-col">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-semibold text-slate-100">Performance Breakdown</h2>
              </div>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0B0F17] border border-slate-800 mb-4">
                {(
                  [
                    ['symbol', 'Symbol'],
                    ['year', 'Year'],
                    ['vol', 'Volatility'],
                    ['market', 'Regime'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setBreakdownTab(id)}
                    className={`flex-1 py-1.5 rounded text-xs font-medium cursor-pointer ${
                      breakdownTab === id ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="overflow-x-auto flex-1">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 font-medium">Bucket</th>
                      <th className="py-2 text-right font-medium">Trades</th>
                      <th className="py-2 text-right font-medium">Win%</th>
                      <th className="py-2 text-right font-medium">PF</th>
                      <th className="py-2 text-right font-medium">Net P&L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                    {activeBreakdown.map((b) => (
                      <tr key={b.label}>
                        <td className="py-2.5 font-sans font-medium text-slate-200">{b.label}</td>
                        <td className="py-2.5 text-right text-slate-300">{b.trades}</td>
                        <td className="py-2.5 text-right text-slate-300">{b.winRatePct.toFixed(0)}%</td>
                        <td className="py-2.5 text-right text-slate-300">{b.profitFactor.toFixed(2)}</td>
                        <td className={`py-2.5 text-right ${b.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {fmtSignedCurrency(b.netPnl, 0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Monthly Returns Matrix */}
          {years.length > 0 && (
            <section className="p-5 rounded-xl bg-[#111827] border border-slate-800 overflow-x-auto">
              <h2 className="text-sm font-semibold text-slate-100 mb-3">Monthly Returns (%)</h2>
              <table className="w-full text-center border-collapse font-mono tabular-nums text-xs">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-2 px-2 text-left font-medium">Year</th>
                    {MONTHS.map((mo) => (
                      <th key={mo} className="py-2 px-1.5 font-medium">{mo}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {years.map((yr) => (
                    <tr key={yr}>
                      <td className="py-2 px-2 text-left text-slate-200 font-semibold">{yr}</td>
                      {MONTHS.map((_, idx) => {
                        const val = monthMap.get(`${yr}-${idx + 1}`);
                        if (val === undefined) {
                          return <td key={idx} className="py-2 px-1.5 text-slate-600">—</td>;
                        }
                        const bg =
                          val > 4
                            ? 'bg-emerald-500/25 text-emerald-300'
                            : val > 0
                            ? 'bg-emerald-500/10 text-emerald-300'
                            : val < -4
                            ? 'bg-red-500/25 text-red-300'
                            : val < 0
                            ? 'bg-red-500/10 text-red-300'
                            : 'text-slate-400';
                        return (
                          <td key={idx} className={`py-2 px-1.5 ${bg}`}>
                            {val > 0 ? '+' : ''}
                            {val.toFixed(1)}%
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {/* Individual Trade Ledger */}
          <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Individual Trade Ledger ({result.trades.length} trades)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Signals generated at bar close and executed at next bar open
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs font-mono">
                <button
                  type="button"
                  disabled={tradePage === 0}
                  onClick={() => setTradePage((p) => Math.max(0, p - 1))}
                  className="h-8 px-2.5 rounded border border-slate-700 disabled:opacity-40 text-slate-300 cursor-pointer"
                >
                  Prev
                </button>
                <span className="text-slate-400">
                  {tradePage + 1}/{totalPages}
                </span>
                <button
                  type="button"
                  disabled={tradePage + 1 >= totalPages}
                  onClick={() => setTradePage((p) => Math.min(totalPages - 1, p + 1))}
                  className="h-8 px-2.5 rounded border border-slate-700 disabled:opacity-40 text-slate-300 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-3 px-4 font-medium">#</th>
                    <th className="py-3 px-3 font-medium">Symbol</th>
                    <th className="py-3 px-3 font-medium">Entry</th>
                    <th className="py-3 px-3 font-medium">Exit</th>
                    <th className="py-3 px-3 text-right font-medium">Shares</th>
                    <th className="py-3 px-3 text-right font-medium">Net P&L</th>
                    <th className="py-3 px-3 text-right font-medium">Ret%</th>
                    <th className="py-3 px-3 text-right font-medium">R-Mult</th>
                    <th className="py-3 px-4 font-medium">Exit Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                  {pagedTrades.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-800/30">
                      <td className="py-2.5 px-4 text-slate-500">{t.id}</td>
                      <td className="py-2.5 px-3 font-semibold text-slate-100">{t.symbol}</td>
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                        {t.entryDate} · ${t.entryPrice.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                        {t.exitDate} · ${t.exitPrice.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-300">{t.shares}</td>
                      <td
                        className={`py-2.5 px-3 text-right font-semibold ${
                          t.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {fmtSignedCurrency(t.netPnl)}
                      </td>
                      <td className={`py-2.5 px-3 text-right ${t.returnPct >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {fmtPct(t.returnPct, 2, true)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-200">{t.rMultiple.toFixed(2)}R</td>
                      <td className="py-2.5 px-4 font-sans text-slate-400">{t.exitReason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
