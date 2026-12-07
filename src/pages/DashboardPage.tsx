import React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  FileCode2,
  Play,
  Upload,
  MessageSquare,
  ArrowUpRight,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch, fmtCurrency, fmtPct, fmtSignedCurrency } from '../lib/api';
import type { PageId } from '../components/AppShell';

interface DashboardData {
  moomoo: {
    authMode: string;
    connected: boolean;
    accountLabel: string;
    opendReachable: boolean;
    quotaUsed: number;
    quotaLimit: number;
  };
  aiProviders: Array<{ id: string; name: string; configured: boolean }>;
  symbols: Array<{
    symbol: string;
    name: string;
    asset_class: string;
    leverage_factor: number;
    bar_count: number | null;
    start_date: string | null;
    end_date: string | null;
    missing_bars: number | null;
    last_updated: string | null;
  }>;
  recentBacktests: Array<{
    id: number;
    strategy_name: string;
    symbols: string[];
    start_date: string;
    end_date: string;
    reproducibility_hash: string;
    metrics: {
      totalReturnPct: number;
      sharpeRatio: number;
      maxDrawdownPct: number;
      profitFactor: number;
      totalTrades: number;
      winRatePct: number;
    };
  }>;
  strategies: Array<{
    id: number;
    name: string;
    status: string;
    universe: string[];
    timeframe: string;
    current_version: number;
  }>;
  paperOrders: Array<{
    id: number;
    symbol: string;
    direction: string;
    strategy_name: string;
    entry_date: string;
    entry_price: number;
    current_price: number;
    shares: number;
    stop_price: number;
    target_price: number | null;
  }>;
  portfolioRisk: {
    accountEquity: number;
    openPositionsCount: number;
    openNotional: number;
    exposurePct: number;
    portfolioHeatDollar: number;
    portfolioHeatPct: number;
    unrealizedPnl: number;
    liveTradingEnabled: boolean;
  };
}

function statusTextColor(status: string): string {
  switch (status) {
    case 'Validated':
    case 'Paper Trading':
      return 'text-emerald-400';
    case 'Backtested':
      return 'text-blue-400';
    case 'Rejected':
      return 'text-red-400';
    default:
      return 'text-amber-400';
  }
}

export function DashboardPage({
  onNavigate,
  onOpenAiDrawer,
}: {
  onNavigate: (page: PageId) => void;
  onOpenAiDrawer: () => void;
}) {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => apiFetch<DashboardData>('/api/dashboard'),
  });

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 w-64 bg-slate-800/70 rounded" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-[#111827] border border-slate-800 rounded-xl" />
          ))}
        </div>
        <div className="h-64 bg-[#111827] border border-slate-800 rounded-xl" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="p-6 rounded-xl bg-red-950/40 border border-red-800/60 text-sm text-red-200 flex items-center gap-3">
        <AlertTriangle className="w-5 h-5 text-red-400 shrink-0" />
        <span>{error instanceof Error ? error.message : 'Unable to load dashboard data.'}</span>
      </div>
    );
  }

  const readyAiCount = data.aiProviders.filter((p) => p.configured).length;

  return (
    <div className="space-y-8">
      {/* Header + Quick Actions */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
            Research Overview
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Local SQLite & Parquet cache · Paper research mode · Live order execution locked off
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('strategies')}
            className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>New Strategy</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('backtest')}
            className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Run Backtest</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('journal')}
            className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Import Trades</span>
          </button>
          <button
            type="button"
            onClick={onOpenAiDrawer}
            className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Ask AI</span>
          </button>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <section aria-label="Portfolio Risk and Connection Summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-xl bg-[#111827] border border-slate-800">
          <p className="text-xs text-slate-400">Account Equity (Paper Base)</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-50">
            {fmtCurrency(data.portfolioRisk.accountEquity, 0)}
          </p>
          <p className="mt-1.5 text-xs text-slate-400 font-mono tabular-nums">
            Unrealized:{' '}
            <span className={data.portfolioRisk.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}>
              {fmtSignedCurrency(data.portfolioRisk.unrealizedPnl)}
            </span>
          </p>
        </div>

        <div className="p-5 rounded-xl bg-[#111827] border border-slate-800">
          <p className="text-xs text-slate-400">Portfolio Heat & Exposure</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-50">
            {fmtPct(data.portfolioRisk.portfolioHeatPct, 2)}
          </p>
          <p className="mt-1.5 text-xs text-slate-400 font-mono tabular-nums">
            {fmtCurrency(data.portfolioRisk.portfolioHeatDollar)} at stop · {fmtPct(data.portfolioRisk.exposurePct, 1)} exposed
          </p>
        </div>

        <div className="p-5 rounded-xl bg-[#111827] border border-slate-800">
          <p className="text-xs text-slate-400">Moomoo Market Data Link</p>
          <p className="mt-2 text-lg font-semibold text-slate-100">
            {data.moomoo.connected ? 'Connected' : 'Local Cache Mode'}
          </p>
          <p className="mt-1.5 text-xs text-slate-400 font-mono tabular-nums">
            {data.moomoo.authMode === 'oauth_pkce' ? 'OAuth 2.1 PKCE' : 'OpenD Local'} · Quota {data.moomoo.quotaUsed}/{data.moomoo.quotaLimit}
          </p>
        </div>

        <div className="p-5 rounded-xl bg-[#111827] border border-slate-800">
          <p className="text-xs text-slate-400">Research Assets & AI</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-50">
            {data.strategies.length} <span className="text-sm font-sans font-normal text-slate-400">strategies</span>
          </p>
          <p className="mt-1.5 text-xs text-slate-400">
            {data.symbols.length} symbols cached · {readyAiCount}/3 AI providers ready
          </p>
        </div>
      </section>

      {/* Main Two-Column Grid: Data Coverage + Active Strategies */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Symbol Data Coverage */}
        <section className="xl:col-span-7 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Market Data Coverage</h2>
              <p className="text-xs text-slate-400 mt-0.5">Daily forward-adjusted bars stored locally</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('market-data')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Manage Data</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800/90 text-xs text-slate-400">
                  <th className="py-3 pl-5 pr-2 font-medium">Symbol</th>
                  <th className="py-3 px-2.5 font-medium">Type</th>
                  <th className="py-3 px-2.5 font-medium">Coverage</th>
                  <th className="py-3 px-2.5 font-medium text-right">Bars</th>
                  <th className="py-3 pl-2.5 pr-5 font-medium text-right">Gaps</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-sm">
                {data.symbols.map((s) => (
                  <tr key={s.symbol} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 pl-5 pr-2">
                      <span className="font-mono font-semibold text-slate-100">{s.symbol}</span>
                      <span className="block text-xs text-slate-500 truncate max-w-[140px]">{s.name}</span>
                    </td>
                    <td className="py-3 px-2.5 text-xs text-slate-300 whitespace-nowrap">
                      {s.asset_class}
                      {s.leverage_factor > 1 ? ` · ${s.leverage_factor}x` : ''}
                    </td>
                    <td className="py-3 px-2.5 text-xs font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {s.start_date ? s.start_date.slice(0, 7) : '—'} – {s.end_date ? s.end_date.slice(0, 7) : '—'}
                    </td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-200">
                      {(s.bar_count ?? 0).toLocaleString()}
                    </td>
                    <td className="py-3 pl-2.5 pr-5 text-right font-mono tabular-nums text-xs">
                      <span className={(s.missing_bars ?? 0) > 0 ? 'text-amber-400' : 'text-emerald-400'}>
                        {s.missing_bars ?? 0}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Active Strategies */}
        <section className="xl:col-span-5 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Active Strategies</h2>
              <p className="text-xs text-slate-400 mt-0.5">Versioned YAML specifications</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('strategies')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Open Library</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="divide-y divide-slate-800/70 flex-1">
            {data.strategies.map((st) => (
              <div key={st.id} className="p-5 hover:bg-slate-800/25 transition-colors">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm font-medium text-slate-100">{st.name}</p>
                  <span className={`text-xs font-medium whitespace-nowrap ${statusTextColor(st.status)}`}>
                    {st.status}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-400 font-mono">
                  <span>{st.universe.join(', ')}</span>
                  <span aria-hidden="true">·</span>
                  <span>{st.timeframe}</span>
                  <span aria-hidden="true">·</span>
                  <span>v{st.current_version}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Bottom Two-Column Grid: Recent Backtests + Open Paper Positions */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Recent Backtests */}
        <section className="xl:col-span-7 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Recent Backtests</h2>
              <p className="text-xs text-slate-400 mt-0.5">Deterministic next-bar-open runs with reproducibility hashes</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('backtest')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Backtest Engine</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          {data.recentBacktests.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              No backtests recorded yet. Launch your first deterministic run in the Backtest Engine.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800/90 text-xs text-slate-400">
                    <th className="py-3 px-5 font-medium">Strategy</th>
                    <th className="py-3 px-3 font-medium">Symbols</th>
                    <th className="py-3 px-3 font-medium text-right">Return</th>
                    <th className="py-3 px-3 font-medium text-right">Sharpe</th>
                    <th className="py-3 px-3 font-medium text-right">Max DD</th>
                    <th className="py-3 px-5 font-medium text-right">Trades</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-sm">
                  {data.recentBacktests.map((bt) => (
                    <tr key={bt.id} className="hover:bg-slate-800/30 transition-colors">
                      <td className="py-3 px-5">
                        <p className="font-medium text-slate-100">{bt.strategy_name}</p>
                        <p className="text-xs font-mono text-slate-500">
                          {bt.start_date} – {bt.end_date} · #{bt.reproducibility_hash}
                        </p>
                      </td>
                      <td className="py-3 px-3 font-mono text-xs text-slate-300">
                        {bt.symbols.join(', ')}
                      </td>
                      <td
                        className={`py-3 px-3 text-right font-mono tabular-nums font-medium ${
                          bt.metrics.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {fmtPct(bt.metrics.totalReturnPct, 2, true)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-200">
                        {bt.metrics.sharpeRatio.toFixed(2)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-red-400">
                        -{bt.metrics.maxDrawdownPct.toFixed(1)}%
                      </td>
                      <td className="py-3 px-5 text-right font-mono tabular-nums text-slate-300">
                        {bt.metrics.totalTrades}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Open Paper Positions */}
        <section className="xl:col-span-5 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Open Paper Positions</h2>
              <p className="text-xs text-slate-400 mt-0.5">Tracked manually for forward paper testing</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('risk')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Risk Simulator</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          {data.paperOrders.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              No open paper positions. Portfolio heat is 0.00%.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {data.paperOrders.map((po) => {
                const pnl =
                  po.direction === 'long'
                    ? (po.current_price - po.entry_price) * po.shares
                    : (po.entry_price - po.current_price) * po.shares;
                const stopRisk = Math.abs(po.current_price - po.stop_price) * po.shares;
                return (
                  <div key={po.id} className="p-5 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        <span className="font-mono font-semibold">{po.symbol}</span>
                        <span className="text-slate-500 mx-1.5">·</span>
                        <span className="text-xs text-slate-400 uppercase">{po.direction} {po.shares} sh</span>
                      </p>
                      <p className="text-xs text-slate-400 mt-0.5 truncate">{po.strategy_name}</p>
                      <p className="text-xs font-mono tabular-nums text-slate-500 mt-1">
                        Entry {fmtCurrency(po.entry_price)} · Stop {fmtCurrency(po.stop_price)}
                      </p>
                    </div>
                    <div className="text-right shrink-0 font-mono tabular-nums">
                      <p className={`text-sm font-semibold ${pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {fmtSignedCurrency(pnl)}
                      </p>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Risk {fmtCurrency(stopRisk, 0)}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
