import React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  FileCode2,
  Play,
  Upload,
  MessageSquare,
  ArrowUpRight,
  AlertTriangle,
  Radar,
  Layers,
  RotateCcw,
  ShieldCheck,
  CalendarClock,
} from 'lucide-react';
import { apiFetch, classifyDataSource, fmtCurrency, fmtPct, fmtSignedCurrency } from '../lib/api';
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
    provider: string | null;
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
  spyRegime?: {
    symbol: string;
    close: number | null;
    sma50: number | null;
    sma200: number | null;
    aboveSma50: boolean | null;
    aboveSma200: boolean | null;
    emaUptrend: boolean | null;
    lastDate: string | null;
    label: string;
  };
  upcomingEarningsCount?: number;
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
  onOpenSymbol,
  onOpenStrategy,
  onOpenBacktest,
  onOpenBlotter,
}: {
  onNavigate: (page: PageId) => void;
  onOpenAiDrawer: () => void;
  onOpenSymbol?: (symbol: string) => void;
  onOpenStrategy?: (strategyId: number) => void;
  onOpenBacktest?: (runId: number) => void;
  onOpenBlotter?: () => void;
}) {
  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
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
      <div className="p-6 rounded-xl bg-red-950/40 border border-red-800/60 text-sm text-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-red-400 shrink-0" />
          <span>{error instanceof Error ? error.message : 'Unable to load dashboard data.'}</span>
        </div>
        <button
          type="button"
          disabled={isFetching}
          onClick={() => refetch()}
          className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-lg bg-red-900/50 hover:bg-red-800/60 border border-red-700/70 text-xs font-medium text-red-100 cursor-pointer whitespace-nowrap self-start sm:self-auto"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{isFetching ? 'Retrying...' : 'Retry'}</span>
        </button>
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

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('scanner')}
            className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 inline-flex items-center justify-center sm:justify-start gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <Radar className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Scan Signals</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('strategies')}
            className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 inline-flex items-center justify-center sm:justify-start gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>New Strategy</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('backtest')}
            className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 inline-flex items-center justify-center sm:justify-start gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Run Backtest</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('portfolio')}
            className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 inline-flex items-center justify-center sm:justify-start gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <Layers className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Portfolio Lab</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('journal')}
            className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 inline-flex items-center justify-center sm:justify-start gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Import Trades</span>
          </button>
          <button
            type="button"
            onClick={onOpenAiDrawer}
            className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 inline-flex items-center justify-center sm:justify-start gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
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

      {/* Broad-Market SPY Regime & Earnings Guard Strip */}
      {data.spyRegime && (
        <section
          aria-label="Broad-Market SPY Regime and Earnings Guard"
          className="px-5 py-4 rounded-xl bg-[#111827] border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
        >
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="flex items-center gap-2">
              <ShieldCheck
                className={`w-4 h-4 shrink-0 ${
                  data.spyRegime.aboveSma200 && data.spyRegime.aboveSma50
                    ? 'text-emerald-400'
                    : data.spyRegime.aboveSma200
                      ? 'text-amber-400'
                      : 'text-red-400'
                }`}
                aria-hidden="true"
              />
              <span className="text-xs font-medium text-slate-400">Market Regime (SPY):</span>
              <span
                className={`text-sm font-semibold ${
                  data.spyRegime.aboveSma200 && data.spyRegime.aboveSma50
                    ? 'text-emerald-400'
                    : data.spyRegime.aboveSma200
                      ? 'text-amber-300'
                      : 'text-red-400'
                }`}
              >
                {data.spyRegime.label}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-400">
              <span>Close {fmtCurrency(data.spyRegime.close)}</span>
              <span>
                50 SMA{' '}
                <span className={data.spyRegime.aboveSma50 ? 'text-emerald-400' : 'text-red-400'}>
                  {fmtCurrency(data.spyRegime.sma50)}
                </span>
              </span>
              <span>
                200 SMA{' '}
                <span className={data.spyRegime.aboveSma200 ? 'text-emerald-400' : 'text-red-400'}>
                  {fmtCurrency(data.spyRegime.sma200)}
                </span>
              </span>
              {typeof data.upcomingEarningsCount === 'number' && (
                <span className="inline-flex items-center gap-1 font-sans">
                  <CalendarClock className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span className={data.upcomingEarningsCount > 0 ? 'text-amber-300' : 'text-slate-400'}>
                    {data.upcomingEarningsCount} earnings within 10d
                  </span>
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('scanner')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Daily Scanner</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('portfolio')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Combine Strategies</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </section>
      )}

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

          {/* Mobile Card List */}
          <div className="md:hidden divide-y divide-slate-800/70">
            {data.symbols.map((s) => {
              const src = classifyDataSource(s.provider);
              return (
                <button
                  key={`m-sym-${s.symbol}`}
                  type="button"
                  onClick={() => (onOpenSymbol ? onOpenSymbol(s.symbol) : onNavigate('market-data'))}
                  className="w-full text-left px-4 py-3.5 hover:bg-blue-950/30 transition-colors cursor-pointer flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-100">
                      <span className="font-mono font-semibold text-blue-300">{s.symbol}</span>
                      <span className="text-slate-500 mx-1.5">·</span>
                      <span className={`text-xs font-medium ${src.toneClass}`}>{src.label}</span>
                    </p>
                    <p className="text-xs text-slate-400 truncate mt-0.5">{s.name}</p>
                    <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                      {s.start_date ? s.start_date.slice(0, 7) : '—'} – {s.end_date ? s.end_date.slice(0, 7) : '—'}
                    </p>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0 text-xs">
                    <p className="text-slate-200 font-medium">{(s.bar_count ?? 0).toLocaleString()} bars</p>
                    <p className={(s.missing_bars ?? 0) > 0 ? 'text-amber-400' : 'text-emerald-400'}>
                      {s.missing_bars ?? 0} gaps
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800/90 text-xs text-slate-400">
                  <th className="py-3 pl-5 pr-2 font-medium">Symbol</th>
                  <th className="py-3 px-2.5 font-medium">Type</th>
                  <th className="py-3 px-2.5 font-medium">Source</th>
                  <th className="py-3 px-2.5 font-medium">Coverage</th>
                  <th className="py-3 px-2.5 font-medium text-right">Bars</th>
                  <th className="py-3 pl-2.5 pr-5 font-medium text-right">Gaps</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-sm">
                {data.symbols.map((s) => {
                  const src = classifyDataSource(s.provider);
                  return (
                    <tr
                      key={s.symbol}
                      onClick={() => (onOpenSymbol ? onOpenSymbol(s.symbol) : onNavigate('market-data'))}
                      className="hover:bg-blue-950/30 transition-colors cursor-pointer"
                      title={`Open ${s.symbol} candlestick chart (${src.label})`}
                    >
                      <td className="py-3 pl-5 pr-2">
                        <span className="font-mono font-semibold text-blue-300">{s.symbol}</span>
                        <span className="block text-xs text-slate-500 truncate max-w-[140px]">{s.name}</span>
                      </td>
                      <td className="py-3 px-2.5 text-xs text-slate-300 whitespace-nowrap">
                        {s.asset_class}
                        {s.leverage_factor > 1 ? ` · ${s.leverage_factor}x` : ''}
                      </td>
                      <td className={`py-3 px-2.5 text-xs font-medium whitespace-nowrap ${src.toneClass}`}>
                        {src.label}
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
                  );
                })}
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
              <button
                key={st.id}
                type="button"
                onClick={() => (onOpenStrategy ? onOpenStrategy(st.id) : onNavigate('strategies'))}
                className="w-full text-left p-5 hover:bg-blue-950/30 transition-colors cursor-pointer"
              >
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
              </button>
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
            <>
              {/* Mobile Recent Backtests Cards */}
              <div className="md:hidden divide-y divide-slate-800/70">
                {data.recentBacktests.map((bt) => (
                  <button
                    key={`m-bt-${bt.id}`}
                    type="button"
                    onClick={() => (onOpenBacktest ? onOpenBacktest(bt.id) : onNavigate('backtest'))}
                    className="w-full text-left px-4 py-3.5 hover:bg-blue-950/30 transition-colors cursor-pointer space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm font-medium text-blue-300 leading-snug">{bt.strategy_name}</p>
                      <span
                        className={`text-sm font-mono tabular-nums font-semibold shrink-0 ${
                          bt.metrics.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {fmtPct(bt.metrics.totalReturnPct, 2, true)}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-slate-400 truncate">{bt.symbols.join(', ')}</p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-400">
                      <span>Sharpe {bt.metrics.sharpeRatio.toFixed(2)}</span>
                      <span className="text-red-400">DD -{bt.metrics.maxDrawdownPct.toFixed(1)}%</span>
                      <span>{bt.metrics.totalTrades} trades</span>
                    </div>
                  </button>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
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
                    <tr
                      key={bt.id}
                      onClick={() => (onOpenBacktest ? onOpenBacktest(bt.id) : onNavigate('backtest'))}
                      className="hover:bg-blue-950/30 transition-colors cursor-pointer"
                      title={`Inspect backtest #${bt.id}`}
                    >
                      <td className="py-3 px-5">
                        <p className="font-medium text-blue-300">{bt.strategy_name}</p>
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
            </>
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
              onClick={() => (onOpenBlotter ? onOpenBlotter() : onNavigate('scanner'))}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Manage Blotter</span>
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
                  <button
                    key={po.id}
                    type="button"
                    onClick={() => (onOpenBlotter ? onOpenBlotter() : onNavigate('scanner'))}
                    className="w-full text-left p-5 flex items-center justify-between gap-4 hover:bg-blue-950/30 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        <span className="font-mono font-semibold text-blue-300">{po.symbol}</span>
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
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
