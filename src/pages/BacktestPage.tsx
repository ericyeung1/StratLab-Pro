import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  ComposedChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import { Play, Download, FileText, AlertTriangle, GitCompare, X, CandlestickChart } from 'lucide-react';
import {
  apiFetch,
  downloadTextFile,
  fmtCurrency,
  fmtPct,
  fmtPrice,
  fmtQty,
  fmtSignedCurrency,
} from '../lib/api';
import { getDefaultResearchEndDate } from '../lib/researchRouting';
import { MultiSymbolSelector } from '../components/SymbolSelector';
import { hasAnyCryptoSymbol, roundPrice } from '../quant/cryptoUtils';
import type { BacktestResult, BacktestTrade, BreakdownBucket } from '../quant/types';

interface StrategyOption {
  id: number;
  name: string;
  universe: string[];
  timeframe?: string;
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

interface TradeCandleRow {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema9: number | null;
  ema21: number | null;
}

function TradeCandlestickShape(props: any) {
  const { x, y, width, height, payload } = props;
  if (!payload || typeof y !== 'number' || typeof height !== 'number') return null;
  const { open, close, high, low } = payload;
  const range = Math.max(1e-9, high - low);
  const pxPerDollar = height / range;
  const openY = y + (high - open) * pxPerDollar;
  const closeY = y + (high - close) * pxPerDollar;
  const bodyTop = Math.min(openY, closeY);
  const bodyHeight = Math.max(1.5, Math.abs(closeY - openY));
  const isUp = close >= open;
  const color = isUp ? '#10B981' : '#EF4444';
  const cx = x + width / 2;
  const candleWidth = Math.max(3, Math.min(12, width * 0.72));

  return (
    <g>
      <line x1={cx} y1={y} x2={cx} y2={y + height} stroke={color} strokeWidth={1.1} />
      <rect
        x={cx - candleWidth / 2}
        y={bodyTop}
        width={candleWidth}
        height={bodyHeight}
        fill={color}
        stroke={color}
        strokeWidth={0.5}
      />
    </g>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function BacktestPage({
  initialRunId,
  terminalWebUrl: _terminalWebUrl,
  onSelectRun,
}: {
  initialRunId?: number | null;
  terminalWebUrl?: string | null;
  onSelectRun?: (runId: number | null) => void;
}) {
  const qc = useQueryClient();
  const [strategyId, setStrategyId] = useState<number>(1);
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(['SOXL', 'QQQ']);
  const [startDate, setStartDate] = useState('2021-01-04');
  const [endDate, setEndDate] = useState(() => getDefaultResearchEndDate());
  const [initialCapital, setInitialCapital] = useState(25000);
  const [commission, setCommission] = useState(0.005);
  const [commissionBps, setCommissionBps] = useState(10);
  const [slippageBps, setSlippageBps] = useState(5);
  const [sameBarRule, setSameBarRule] = useState<'stop_first' | 'target_first'>('stop_first');
  const [allowDemoData, setAllowDemoData] = useState(false);
  const hasCryptoSelected = useMemo(() => hasAnyCryptoSymbol(selectedSymbols), [selectedSymbols]);
  const [activeRunId, setActiveRunId] = useState<number | null>(initialRunId ?? null);
  const [compareRunId, setCompareRunId] = useState<number | null>(null);
  const [equityMode, setEquityMode] = useState<'dollar' | 'pct' | 'log'>('dollar');
  const [inspectedTrade, setInspectedTrade] = useState<BacktestTrade | null>(null);
  const [breakdownTab, setBreakdownTab] = useState<'symbol' | 'year' | 'vol' | 'market'>('symbol');
  const [tradePage, setTradePage] = useState(0);

  useEffect(() => {
    if (initialRunId != null) {
      setActiveRunId(initialRunId);
      setTradePage(0);
    }
  }, [initialRunId]);

  useEffect(() => {
    if (activeRunId != null) {
      onSelectRun?.(activeRunId);
    }
  }, [activeRunId]);

  useEffect(() => {
    if (!inspectedTrade) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInspectedTrade(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectedTrade]);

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
        provenanceClass?: string;
        isDemoRun?: boolean;
        provenanceWarning?: string;
        result: BacktestResult;
      }>(`/api/backtests/${activeRunId}`),
    enabled: activeRunId !== null,
  });

  const compareRunQuery = useQuery({
    queryKey: ['backtest-detail', compareRunId],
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
      }>(`/api/backtests/${compareRunId}`),
    enabled: compareRunId !== null && compareRunId !== activeRunId,
  });

  const replayTimeframe = inspectedTrade?.entryDate.includes('T') ? '4h' : '1d';
  const tradeCandlesQuery = useQuery({
    queryKey: ['trade-candles', inspectedTrade?.symbol, replayTimeframe],
    queryFn: () =>
      apiFetch<{ candles: TradeCandleRow[] }>(
        `/api/data/candles?symbol=${encodeURIComponent(inspectedTrade!.symbol)}&timeframe=${replayTimeframe}&adjustment=forward&limit=2500`
      ),
    enabled: inspectedTrade !== null,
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
          commissionPerShare: hasCryptoSelected ? 0 : commission,
          commissionBps: hasCryptoSelected ? commissionBps : undefined,
          slippageBps,
          sameBarResolution: sameBarRule,
          seed: 42,
          allowDemoData,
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
    const provenanceLine = `# provenance_class=${detail?.provenanceClass || 'UNKNOWN'} is_demo_run=${detail?.isDemoRun ? 1 : 0} reproducibility_hash=${detail?.reproducibilityHash || ''}`;
    downloadTextFile(`backtest_${detail.id}_trades.csv`, [provenanceLine, header, ...rows].join('\n'), 'text/csv;charset=utf-8');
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
<p>Symbols: ${esc(detail.symbols.join(', '))} | Window: ${esc(detail.startDate)} to ${esc(detail.endDate)} | Provenance: ${esc(detail.provenanceClass || 'UNKNOWN')}${detail.isDemoRun ? ' (DEMO RUN)' : ''} | Reproducibility Hash: #${esc(detail.reproducibilityHash)} | Same-Bar Rule: ${esc(detail.sameBarResolution)}</p>
<div class="grid">
<div class="box"><strong>Net P&L</strong><br/>${esc(fmtSignedCurrency(m.netPnl))} (${esc(fmtPct(m.totalReturnPct, 2, true))})</div>
<div class="box"><strong>CAGR / Sharpe</strong><br/>${esc(fmtPct(m.cagrPct, 2))} / ${m.sharpeRatio.toFixed(2)}</div>
<div class="box"><strong>Max Drawdown</strong><br/>-${m.maxDrawdownPct.toFixed(2)}%</div>
<div class="box"><strong>Win Rate / PF</strong><br/>${m.winRatePct.toFixed(1)}% / ${m.profitFactor.toFixed(2)}</div>
</div>
<h2>Trade Ledger (${result.trades.length} trades)</h2>
<table><thead><tr><th>#</th><th>Symbol</th><th>Entry</th><th>Exit</th><th>Qty</th><th>Net P&L</th><th>R</th><th>Reason</th></tr></thead><tbody>
${result.trades
  .map(
    (t) =>
      `<tr><td>${t.id}</td><td>${esc(t.symbol)}</td><td>${esc(t.entryDate)} (${esc(fmtPrice(t.entryPrice))})</td><td>${esc(t.exitDate)} (${esc(fmtPrice(t.exitPrice))})</td><td>${esc(fmtQty(t.shares, t.symbol))}</td><td>${esc(fmtSignedCurrency(t.netPnl))}</td><td>${t.rMultiple}R</td><td>${esc(t.exitReason)}</td></tr>`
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

  const equityChartData = useMemo(() => {
    const curve = result?.equityCurve ?? [];
    if (curve.length === 0) return [];
    const baseEq = Math.max(1, curve[0].equity);
    const baseBench = Math.max(1, curve[0].benchmarkEquity);
    return curve.map((pt) => ({
      ...pt,
      equitySafe: Math.max(1, pt.equity),
      benchmarkSafe: Math.max(1, pt.benchmarkEquity),
      equityPct: Number((((pt.equity - baseEq) / baseEq) * 100).toFixed(2)),
      benchmarkPct: Number((((pt.benchmarkEquity - baseBench) / baseBench) * 100).toFixed(2)),
    }));
  }, [result?.equityCurve]);

  const compareDetail = compareRunQuery.data;
  const compareResult = compareDetail?.result;
  const compareOverlayData = useMemo(() => {
    if (!result?.equityCurve?.length || !compareResult?.equityCurve?.length) return [];
    const baseA = Math.max(1, result.equityCurve[0].equity);
    const baseB = Math.max(1, compareResult.equityCurve[0].equity);
    const mapB = new Map<string, number>();
    for (const pt of compareResult.equityCurve) {
      mapB.set(pt.date, Number((((pt.equity - baseB) / baseB) * 100).toFixed(2)));
    }
    return result.equityCurve.map((pt) => ({
      date: pt.date,
      runA: Number((((pt.equity - baseA) / baseA) * 100).toFixed(2)),
      runB: mapB.get(pt.date) ?? null,
    }));
  }, [result?.equityCurve, compareResult?.equityCurve]);

  const tradeReplay = useMemo(() => {
    if (!inspectedTrade) return { data: [], domain: [0, 100] as [number, number], entryLabel: '', exitLabel: '' };
    const all = tradeCandlesQuery.data?.candles ?? [];
    if (all.length === 0) return { data: [], domain: [0, 100] as [number, number], entryLabel: '', exitLabel: '' };
    const isIntraday = inspectedTrade.entryDate.includes('T');
    const matchKey = (ts: string) => (isIntraday ? ts.slice(0, 16) : ts.slice(0, 10));
    const entryPrefix = matchKey(inspectedTrade.entryDate);
    const exitPrefix = matchKey(inspectedTrade.exitDate);
    let entryIdx = all.findIndex((c) => matchKey(c.timestamp) >= entryPrefix);
    if (entryIdx < 0) entryIdx = Math.max(0, all.length - 40);
    let exitIdx = all.findIndex((c) => matchKey(c.timestamp) >= exitPrefix);
    if (exitIdx < 0) exitIdx = Math.min(all.length - 1, entryIdx + 12);

    const startIdx = Math.max(0, entryIdx - 14);
    const endIdx = Math.min(all.length - 1, exitIdx + 12);
    const slice = all.slice(startIdx, endIdx + 1).map((c) => ({
      ...c,
      shortDate: isIntraday ? c.timestamp.slice(5, 16) : c.timestamp.slice(2, 10),
      candleRange: [c.low, c.high] as [number, number],
    }));

    let min = Math.min(inspectedTrade.stopPrice, inspectedTrade.entryPrice, inspectedTrade.exitPrice);
    let max = Math.max(inspectedTrade.stopPrice, inspectedTrade.entryPrice, inspectedTrade.exitPrice);
    for (const c of slice) {
      if (c.low < min) min = c.low;
      if (c.high > max) max = c.high;
    }
    const pad = (max - min) * 0.08 || Math.max(min * 0.02, 1e-6);
    const entryLabel = slice.find((c) => matchKey(c.timestamp) >= entryPrefix)?.shortDate || '';
    const exitLabel = slice.find((c) => matchKey(c.timestamp) >= exitPrefix)?.shortDate || '';

    return {
      data: slice,
      domain: [Math.max(0, roundPrice(min - pad)), roundPrice(max + pad)] as [number, number],
      entryLabel,
      exitLabel,
    };
  }, [inspectedTrade, tradeCandlesQuery.data?.candles]);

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
                if (st) {
                  setSelectedSymbols(st.universe);
                  if (st.timeframe && st.timeframe !== '1d') {
                    setStartDate('2025-10-01');
                  } else {
                    setStartDate('2021-01-04');
                  }
                  if (hasAnyCryptoSymbol(st.universe)) {
                    setSlippageBps(10);
                  } else {
                    setSlippageBps(5);
                  }
                }
              }}
              className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
            >
              {(strategiesQuery.data?.strategies ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.timeframe || '1d'} · v{s.current_version})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
            {hasCryptoSelected ? (
              <div>
                <label htmlFor="bt-comm-bps" className="block text-xs font-medium text-emerald-300 mb-1.5">
                  Exchange Fee (bps)
                </label>
                <input
                  id="bt-comm-bps"
                  type="number"
                  min={0}
                  max={200}
                  step={1}
                  value={commissionBps}
                  onChange={(e) => setCommissionBps(Number(e.target.value))}
                  className="w-full h-10 px-2.5 rounded-lg bg-[#0B0F17] border border-emerald-700/60 font-mono text-xs text-slate-100"
                />
              </div>
            ) : (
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
            )}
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

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allowDemoData}
                onChange={(e) => setAllowDemoData(e.target.checked)}
                className="rounded border-slate-600 bg-[#0B0F17] text-amber-500"
              />
              <span>Demo mode (allow synthetic/quarantined data)</span>
            </label>
            <button
              type="submit"
              disabled={runMutation.isPending}
              className="h-10 px-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{runMutation.isPending ? 'Running Simulation...' : 'Run Deterministic Backtest'}</span>
            </button>
          </div>
        </div>
        {runMutation.isError && (
          <div className="flex items-start gap-2 p-3 rounded-lg bg-red-950/40 border border-red-800/60 text-xs text-red-200">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{runMutation.error instanceof Error ? runMutation.error.message : 'Backtest failed.'}</span>
          </div>
        )}
      </form>

      {detail && (detail.isDemoRun || (detail.provenanceClass && detail.provenanceClass !== 'REAL')) && (
        <div
          role="alert"
          className="flex items-center gap-2.5 p-3.5 rounded-xl bg-amber-950/40 border border-amber-700/60 text-xs text-amber-200"
        >
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>
            <strong>Data Provenance: {detail.provenanceClass || 'UNKNOWN'}</strong>
            {detail.provenanceWarning
              ? ` — ${detail.provenanceWarning}`
              : ' — This run used non-REAL or quarantined data. Import CSV or sync live market data for verified backtests.'}
          </span>
        </div>
      )}

      {/* Saved Runs Switcher & Side-by-Side Comparison Selector */}
      {(runsQuery.data?.backtests ?? []).length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <span className="text-xs text-slate-500 whitespace-nowrap">Recent Runs:</span>
            {(runsQuery.data?.backtests ?? []).slice(0, 6).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setActiveRunId(r.id);
                  if (compareRunId === r.id) setCompareRunId(null);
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

          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
            <GitCompare className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
            <label htmlFor="bt-compare" className="text-xs text-slate-400 whitespace-nowrap">
              Compare with:
            </label>
            <select
              id="bt-compare"
              value={compareRunId ?? ''}
              onChange={(e) => setCompareRunId(e.target.value ? Number(e.target.value) : null)}
              className="flex-1 sm:flex-none h-10 sm:h-8 px-2.5 rounded-md bg-[#111827] border border-slate-700 text-xs font-mono text-slate-200 min-w-0"
            >
              <option value="">None</option>
              {(runsQuery.data?.backtests ?? [])
                .filter((r) => r.id !== activeRunId)
                .slice(0, 10)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    #{r.id} {r.strategy_name.slice(0, 22)} ({fmtPct(r.metrics.totalReturnPct, 1, true)})
                  </option>
                ))}
            </select>
          </div>
        </div>
      )}

      {/* Side-by-Side Comparison Overlay & Delta Table */}
      {detail && result && m && compareDetail && compareResult && (
        <section className="p-5 rounded-xl bg-[#111827] border border-blue-800/50 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Side-by-Side Comparison: Run #{detail.id} ({detail.strategyName}) vs Run #{compareDetail.id} ({compareDetail.strategyName})
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Normalized cumulative return (%) overlay and metric deltas (Run #{detail.id} minus Run #{compareDetail.id})
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCompareRunId(null)}
              className="h-8 px-2.5 rounded-md border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Clear Compare
            </button>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <div className="xl:col-span-7 h-[220px]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={compareOverlayData} margin={{ top: 5, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" tick={{ fill: '#64748B', fontSize: 10 }} minTickGap={40} />
                  <YAxis
                    orientation="right"
                    tick={{ fill: '#94A3B8', fontSize: 10 }}
                    tickFormatter={(v) => `${v}%`}
                    width={52}
                  />
                  <ReferenceLine y={0} stroke="#334155" />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '12px' }}
                    formatter={(v: any, name?: any) => [
                      v != null ? `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%` : '—',
                      String(name ?? ''),
                    ]}
                  />
                  <Line type="monotone" dataKey="runA" name={`Run #${detail.id}`} stroke="#10B981" strokeWidth={2} dot={false} isAnimationActive={false} />
                  <Line type="monotone" dataKey="runB" name={`Run #${compareDetail.id}`} stroke="#38BDF8" strokeWidth={1.8} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>

            <div className="xl:col-span-5 overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-1.5 font-sans font-medium">Metric</th>
                    <th className="py-1.5 text-right text-emerald-400">#{detail.id}</th>
                    <th className="py-1.5 text-right text-sky-400">#{compareDetail.id}</th>
                    <th className="py-1.5 text-right">Delta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {[
                    { label: 'Total Return', a: m.totalReturnPct, b: compareResult.metrics.totalReturnPct, fmt: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`, higherBetter: true },
                    { label: 'CAGR', a: m.cagrPct, b: compareResult.metrics.cagrPct, fmt: (v: number) => `${v.toFixed(1)}%`, higherBetter: true },
                    { label: 'Sharpe Ratio', a: m.sharpeRatio, b: compareResult.metrics.sharpeRatio, fmt: (v: number) => v.toFixed(2), higherBetter: true },
                    { label: 'Max Drawdown', a: m.maxDrawdownPct, b: compareResult.metrics.maxDrawdownPct, fmt: (v: number) => `-${v.toFixed(1)}%`, higherBetter: false },
                    { label: 'Win Rate', a: m.winRatePct, b: compareResult.metrics.winRatePct, fmt: (v: number) => `${v.toFixed(1)}%`, higherBetter: true },
                    { label: 'Profit Factor', a: m.profitFactor, b: compareResult.metrics.profitFactor, fmt: (v: number) => v.toFixed(2), higherBetter: true },
                    { label: 'Trades', a: m.totalTrades, b: compareResult.metrics.totalTrades, fmt: (v: number) => `${Math.round(v)}`, higherBetter: true },
                  ].map((row) => {
                    const diff = row.a - row.b;
                    const good = row.higherBetter ? diff >= 0 : diff <= 0;
                    return (
                      <tr key={row.label}>
                        <td className="py-1.5 font-sans text-slate-300">{row.label}</td>
                        <td className="py-1.5 text-right text-slate-100">{row.fmt(row.a)}</td>
                        <td className="py-1.5 text-right text-slate-300">{row.fmt(row.b)}</td>
                        <td className={`py-1.5 text-right ${diff === 0 ? 'text-slate-500' : good ? 'text-emerald-400' : 'text-red-400'}`}>
                          {diff > 0 ? '+' : ''}
                          {row.label === 'Trades' ? Math.round(diff) : diff.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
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
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-100">Portfolio Equity Curve vs Benchmark</h2>
                  <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-[11px]">
                    {(
                      [
                        ['dollar', 'Dollar ($)'],
                        ['pct', 'Cumulative %'],
                        ['log', 'Log Scale'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setEquityMode(mode)}
                        className={`px-2.5 py-1 rounded font-medium cursor-pointer transition-colors ${
                          equityMode === mode ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mt-3 h-[260px] w-full" data-testid="equity-curve-chart">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={equityChartData} margin={{ top: 5, right: 12, left: 0, bottom: 0 }}>
                      <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="date" tick={{ fill: '#64748B', fontSize: 11 }} minTickGap={40} />
                      <YAxis
                        orientation="right"
                        scale={equityMode === 'log' ? 'log' : 'auto'}
                        domain={equityMode === 'log' ? ['auto', 'auto'] : ['auto', 'auto']}
                        tick={{ fill: '#94A3B8', fontSize: 11 }}
                        tickFormatter={(v) =>
                          equityMode === 'pct'
                            ? `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(0)}%`
                            : `$${(Number(v) / 1000).toFixed(0)}k`
                        }
                        width={58}
                      />
                      {equityMode === 'pct' && <ReferenceLine y={0} stroke="#334155" />}
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '12px' }}
                        formatter={(v: any, name?: any) => [
                          equityMode === 'pct'
                            ? `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`
                            : fmtCurrency(Number(v)),
                          String(name ?? ''),
                        ]}
                      />
                      <Line
                        type="monotone"
                        dataKey={equityMode === 'pct' ? 'equityPct' : 'equitySafe'}
                        name="Strategy Equity"
                        stroke="#10B981"
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                      />
                      <Line
                        type="monotone"
                        dataKey={equityMode === 'pct' ? 'benchmarkPct' : 'benchmarkSafe'}
                        name="Buy & Hold Benchmark"
                        stroke="#64748B"
                        strokeWidth={1.3}
                        strokeDasharray="4 4"
                        dot={false}
                        isAnimationActive={false}
                      />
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
                  Signals generated at bar close and executed at next bar open · Click any trade row to inspect entry, stop, and exit on candlestick chart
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

            {/* Mobile Trade Ledger Cards (tap to inspect candlestick replay) */}
            <div className="md:hidden divide-y divide-slate-800/70">
              {pagedTrades.map((t) => (
                <button
                  key={`m-tr-${t.id}`}
                  type="button"
                  onClick={() => setInspectedTrade(t)}
                  className="w-full text-left px-4 py-3.5 hover:bg-blue-950/30 transition-colors cursor-pointer space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-blue-300">
                      <CandlestickChart className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      <span>#{t.id} {t.symbol}</span>
                      <span className="text-[11px] text-slate-400 font-normal">· {fmtQty(t.shares, t.symbol)}</span>
                    </span>
                    <span
                      className={`font-mono tabular-nums font-semibold ${
                        t.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {fmtSignedCurrency(t.netPnl)} ({fmtPct(t.returnPct, 1, true)})
                    </span>
                  </div>
                  <p className="font-mono tabular-nums text-[11px] text-slate-300">
                    {t.entryDate} ({fmtPrice(t.entryPrice)}) → {t.exitDate} ({fmtPrice(t.exitPrice)})
                  </p>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span className="truncate">{t.exitReason}</span>
                    <span className="font-mono tabular-nums text-slate-200 shrink-0">{t.rMultiple.toFixed(2)}R</span>
                  </div>
                </button>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-3 px-4 font-medium">#</th>
                    <th className="py-3 px-3 font-medium">Symbol</th>
                    <th className="py-3 px-3 font-medium">Entry</th>
                    <th className="py-3 px-3 font-medium">Exit</th>
                    <th className="py-3 px-3 text-right font-medium">Qty</th>
                    <th className="py-3 px-3 text-right font-medium">Net P&L</th>
                    <th className="py-3 px-3 text-right font-medium">Ret%</th>
                    <th className="py-3 px-3 text-right font-medium">R-Mult</th>
                    <th className="py-3 px-4 font-medium">Exit Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                  {pagedTrades.map((t) => (
                    <tr
                      key={t.id}
                      onClick={() => setInspectedTrade(t)}
                      className="hover:bg-blue-950/30 cursor-pointer transition-colors"
                      title="Click to inspect trade on candlestick chart"
                    >
                      <td className="py-2.5 px-4 text-slate-500">{t.id}</td>
                      <td className="py-2.5 px-3 font-semibold text-blue-300">
                        <span className="inline-flex items-center gap-1.5">
                          <CandlestickChart className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                          <span>{t.symbol}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                        {t.entryDate} · {fmtPrice(t.entryPrice)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                        {t.exitDate} · {fmtPrice(t.exitPrice)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-300">{fmtQty(t.shares, t.symbol)}</td>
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

      {/* Click-a-Trade Candlestick Replay Modal */}
      {inspectedTrade && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={() => setInspectedTrade(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Trade #${inspectedTrade.id} ${inspectedTrade.symbol} chart replay`}
            className="relative w-full max-w-4xl rounded-xl bg-[#0E1422] border border-slate-700 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Trade #{inspectedTrade.id} · {inspectedTrade.symbol}{' '}
                  <span className="text-xs font-mono uppercase text-slate-400">
                    ({inspectedTrade.direction} · {fmtQty(inspectedTrade.shares, inspectedTrade.symbol)})
                  </span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5 font-mono">
                  Signal {inspectedTrade.signalDate} → Entry {inspectedTrade.entryDate} ({fmtPrice(inspectedTrade.entryPrice)}) → Exit {inspectedTrade.exitDate} ({fmtPrice(inspectedTrade.exitPrice)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedTrade(null)}
                aria-label="Close trade replay modal"
                className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs font-mono tabular-nums">
                <div className="p-3 rounded-lg bg-[#111827] border border-slate-800">
                  <p className="text-[11px] font-sans text-slate-400">Net P&L</p>
                  <p className={`mt-1 text-sm font-semibold ${inspectedTrade.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {fmtSignedCurrency(inspectedTrade.netPnl)} ({fmtPct(inspectedTrade.returnPct, 2, true)})
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#111827] border border-slate-800">
                  <p className="text-[11px] font-sans text-slate-400">R-Multiple</p>
                  <p className="mt-1 text-sm font-semibold text-slate-100">{inspectedTrade.rMultiple.toFixed(2)}R</p>
                </div>
                <div className="p-3 rounded-lg bg-[#111827] border border-slate-800">
                  <p className="text-[11px] font-sans text-slate-400">Initial Stop</p>
                  <p className="mt-1 text-sm font-semibold text-red-400">{fmtPrice(inspectedTrade.stopPrice)}</p>
                </div>
                <div className="p-3 rounded-lg bg-[#111827] border border-slate-800">
                  <p className="text-[11px] font-sans text-slate-400">Holding Period</p>
                  <p className="mt-1 text-sm font-semibold text-slate-100">{inspectedTrade.holdingBars} bars</p>
                </div>
                <div className="p-3 rounded-lg bg-[#111827] border border-slate-800">
                  <p className="text-[11px] font-sans text-slate-400">Exit Reason</p>
                  <p className="mt-1 text-xs font-sans text-slate-200 truncate" title={inspectedTrade.exitReason}>
                    {inspectedTrade.exitReason}
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-xs">
                  <span className="font-medium text-slate-200">
                    Candlestick Execution Window ({replayTimeframe.toUpperCase()})
                  </span>
                  <div className="flex items-center gap-4 text-[11px] font-mono">
                    <span className="text-emerald-400">--- Entry {fmtPrice(inspectedTrade.entryPrice)}</span>
                    <span className="text-red-400">--- Stop {fmtPrice(inspectedTrade.stopPrice)}</span>
                    <span className="text-sky-400">--- Exit {fmtPrice(inspectedTrade.exitPrice)}</span>
                  </div>
                </div>

                {tradeCandlesQuery.isLoading ? (
                  <div className="h-[290px] flex items-center justify-center text-xs text-slate-400">
                    Loading {inspectedTrade.symbol} candlesticks...
                  </div>
                ) : tradeReplay.data.length === 0 ? (
                  <div className="h-[290px] flex items-center justify-center text-xs text-slate-400">
                    No cached bars found for {inspectedTrade.symbol} in this date range.
                  </div>
                ) : (
                  <div className="h-[290px] w-full" data-testid="trade-replay-chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={tradeReplay.data} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                        <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                        <XAxis dataKey="shortDate" tick={{ fill: '#64748B', fontSize: 10 }} minTickGap={22} />
                        <YAxis
                          domain={tradeReplay.domain}
                          orientation="right"
                          tick={{ fill: '#94A3B8', fontSize: 10 }}
                          tickFormatter={(v) => fmtPrice(Number(v))}
                          width={72}
                        />
                        <Tooltip
                          contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '11px', color: '#E2E8F0' }}
                          itemStyle={{ color: '#E2E8F0' }}
                          labelStyle={{ color: '#94A3B8', marginBottom: '4px' }}
                          formatter={(value: any, name?: any) => {
                            const labelName = String(name ?? '');
                            if (labelName === 'candleRange' && Array.isArray(value)) {
                              return [`L ${fmtPrice(Number(value[0]))} – H ${fmtPrice(Number(value[1]))}`, 'Range'];
                            }
                            return [typeof value === 'number' ? fmtPrice(value) : value, labelName];
                          }}
                          labelFormatter={(label, items) => {
                            const p = items?.[0]?.payload;
                            return p
                              ? `${p.timestamp} · O ${fmtPrice(p.open)} H ${fmtPrice(p.high)} L ${fmtPrice(p.low)} C ${fmtPrice(p.close)}`
                              : String(label);
                          }}
                        />
                        <Bar dataKey="candleRange" shape={<TradeCandlestickShape />} isAnimationActive={false} />
                        <Line type="monotone" dataKey="ema9" name="EMA 9" stroke="#38BDF8" strokeOpacity={0.75} dot={false} strokeWidth={1.2} isAnimationActive={false} />
                        <Line type="monotone" dataKey="ema21" name="EMA 21" stroke="#F59E0B" strokeOpacity={0.75} dot={false} strokeWidth={1.2} isAnimationActive={false} />
                        <ReferenceLine y={inspectedTrade.entryPrice} stroke="#10B981" strokeDasharray="4 4" strokeWidth={1.4} />
                        <ReferenceLine y={inspectedTrade.stopPrice} stroke="#EF4444" strokeDasharray="3 3" strokeWidth={1.4} />
                        <ReferenceLine y={inspectedTrade.exitPrice} stroke="#38BDF8" strokeDasharray="4 4" strokeWidth={1.4} />
                        {tradeReplay.entryLabel && (
                          <ReferenceLine x={tradeReplay.entryLabel} stroke="#10B981" strokeOpacity={0.45} strokeWidth={2} />
                        )}
                        {tradeReplay.exitLabel && (
                          <ReferenceLine x={tradeReplay.exitLabel} stroke="#38BDF8" strokeOpacity={0.45} strokeWidth={2} />
                        )}
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 font-mono">
                <span>
                  Regimes: {inspectedTrade.marketRegime} · {inspectedTrade.volatilityRegime} Vol
                </span>
                <span>
                  Gross {fmtSignedCurrency(inspectedTrade.grossPnl)} · Fees ${inspectedTrade.commission.toFixed(2)} · Slip ${inspectedTrade.slippageCost.toFixed(2)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
