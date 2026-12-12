import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
  Cell,
} from 'recharts';
import {
  Plus,
  Trash2,
  RefreshCw,
  Download,
  Upload,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
} from 'lucide-react';
import {
  apiFetch,
  classifyDataSource,
  downloadTextFile,
  fmtCompactVol,
  fmtPrice,
} from '../lib/api';
import { buildTerminalWorkspaceUrl, getConfiguredTerminalWebUrl } from '../lib/researchRouting';
import { SingleSymbolPicker } from '../components/SymbolSelector';
import { POPULAR_SYMBOL_CATALOG } from '../lib/symbolCatalog';
import { isCryptoSymbol, roundPrice } from '../quant/cryptoUtils';
import type { AdjustmentType, DataQualityReport, Timeframe } from '../quant/types';

interface SymbolRow {
  symbol: string;
  name: string;
  asset_class: string;
  leverage_factor: number;
  start_date: string | null;
  end_date: string | null;
  bar_count: number | null;
  missing_bars: number | null;
  duplicate_bars: number | null;
  warnings: string[];
  last_updated: string | null;
  provider: string | null;
  provenance_class?: string | null;
  is_quarantined?: number | boolean | null;
  retrieved_at?: string | null;
  content_digest?: string | null;
  rs_rating?: number | null;
  rel_63d_pct?: number | null;
  earnings_date?: string | null;
  earnings_timing?: string | null;
  days_to_earnings?: number | null;
}

interface CandleRow {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema9: number | null;
  ema21: number | null;
  sma50: number | null;
  sma200: number | null;
  bbUpper: number | null;
  bbLower: number | null;
  vwap: number | null;
  macdLine: number | null;
  macdSignal: number | null;
  macdHist: number | null;
  stochK: number | null;
  stochD: number | null;
}

// Custom Candlestick shape rendered inside Recharts Bar using [low, high] range
function CandlestickShape(props: any) {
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
  const candleWidth = Math.max(2, Math.min(10, width * 0.72));

  return (
    <g>
      <line x1={cx} y1={y} x2={cx} y2={y + height} stroke={color} strokeWidth={1} />
      <rect
        x={cx - candleWidth / 2}
        y={bodyTop}
        width={candleWidth}
        height={bodyHeight}
        fill={isUp ? '#10B981' : '#EF4444'}
        stroke={color}
        strokeWidth={0.5}
      />
    </g>
  );
}

const TIMEFRAMES: Timeframe[] = ['1d', '4h', '1h', '15m', '5m', '1m'];
const ADJUSTMENTS: Array<{ id: AdjustmentType; label: string }> = [
  { id: 'forward', label: 'Forward Adjusted' },
  { id: 'backward', label: 'Backward Adjusted' },
  { id: 'unadjusted', label: 'Unadjusted Raw' },
];

export function MarketDataPage({
  initialSymbol,
  terminalWebUrl,
  onSelectSymbol,
}: {
  initialSymbol?: string;
  terminalWebUrl?: string | null;
  onSelectSymbol?: (symbol: string) => void;
}) {
  const qc = useQueryClient();
  const [selectedSymbol, setSelectedSymbol] = useState(initialSymbol || 'SOXL');
  const [timeframe, setTimeframe] = useState<Timeframe>('1d');
  const [adjustment, setAdjustment] = useState<AdjustmentType>('forward');
  const [barLimit, setBarLimit] = useState(140);

  const terminalReplayUrl = buildTerminalWorkspaceUrl(getConfiguredTerminalWebUrl(terminalWebUrl), {
    instrumentId: selectedSymbol,
    tf: timeframe,
    view: 'replay',
    returnTo: `/research/datasets/${encodeURIComponent(selectedSymbol)}`,
  });

  useEffect(() => {
    if (initialSymbol) {
      setSelectedSymbol(initialSymbol.toUpperCase());
    }
  }, [initialSymbol]);

  useEffect(() => {
    onSelectSymbol?.(selectedSymbol);
  }, [selectedSymbol]);

  // Overlays
  const [showEma9, setShowEma9] = useState(true);
  const [showEma21, setShowEma21] = useState(true);
  const [showSma50, setShowSma50] = useState(false);
  const [showBB, setShowBB] = useState(false);
  const [showVwap, setShowVwap] = useState(false);

  // Add symbol form
  const [newTicker, setNewTicker] = useState('');
  const [newName, setNewName] = useState('');
  const [newClass, setNewClass] = useState<'Equity' | 'Index ETF' | 'Leveraged ETF' | 'Sector ETF' | 'Crypto'>('Equity');
  const [newLeverage, setNewLeverage] = useState(1);

  // CSV Import modal
  const [showCsvImport, setShowCsvImport] = useState(false);
  const [csvText, setCsvText] = useState(
    'timestamp,open,high,low,close,volume\n2026-11-24,38.10,39.40,37.80,39.15,45200000\n2026-11-25,39.20,40.10,38.75,39.90,48100000'
  );
  const [statusMessage, setStatusMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [earnDate, setEarnDate] = useState('');
  const [earnTiming, setEarnTiming] = useState<'BMO' | 'AMC' | 'TBD'>('AMC');

  const symbolsQuery = useQuery({
    queryKey: ['symbols'],
    queryFn: () => apiFetch<{ symbols: SymbolRow[] }>('/api/symbols'),
  });

  const candlesQuery = useQuery({
    queryKey: ['candles', selectedSymbol, timeframe, adjustment, barLimit],
    queryFn: () =>
      apiFetch<{
        symbol: string;
        dataset?: {
          provider?: string | null;
          provenance_class?: string | null;
          is_quarantined?: number | boolean | null;
          retrieved_at?: string | null;
          content_digest?: string | null;
        } | null;
        quality: DataQualityReport;
        corporateActions: Array<{ id: number; action_date: string; action_type: string; ratio: number; notes: string }>;
        candles: CandleRow[];
      }>(`/api/data/candles?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${timeframe}&adjustment=${adjustment}&limit=${barLimit}`),
  });

  const addSymbolMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/symbols', {
        method: 'POST',
        body: JSON.stringify({
          symbol: newTicker.trim().toUpperCase(),
          name: newName.trim() || undefined,
          asset_class: newClass,
          leverage_factor: newLeverage,
        }),
      }),
    onSuccess: () => {
      const added = newTicker.trim().toUpperCase();
      setNewTicker('');
      setNewName('');
      setSelectedSymbol(added);
      setStatusMessage({ ok: true, text: `Added ${added} and populated local daily OHLCV cache.` });
      qc.invalidateQueries({ queryKey: ['symbols'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => setStatusMessage({ ok: false, text: err instanceof Error ? err.message : 'Failed to add symbol.' }),
  });

  const deleteSymbolMutation = useMutation({
    mutationFn: (sym: string) => apiFetch(`/api/symbols/${encodeURIComponent(sym)}`, { method: 'DELETE' }),
    onSuccess: (_d, sym) => {
      setStatusMessage({ ok: true, text: `Removed ${sym} from watchlist.` });
      if (selectedSymbol === sym) setSelectedSymbol('SOXL');
      qc.invalidateQueries({ queryKey: ['symbols'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const syncMutation = useMutation({
    mutationFn: (provider: 'moomoo' | 'yahoo' | 'crypto') =>
      apiFetch<{
        quality: DataQualityReport;
        providerLabel?: string;
        liveSource?: boolean;
        fallbackNote?: string | null;
      }>('/api/data/download', {
        method: 'POST',
        body: JSON.stringify({
          symbol: selectedSymbol,
          timeframe,
          adjustment,
          provider,
        }),
      }),
    onSuccess: (res, provider) => {
      const sourceText =
        res.providerLabel ||
        (provider === 'crypto' ? 'Crypto Spot' : provider === 'moomoo' ? 'MoomooProvider' : 'Yahoo Finance');
      const note = res.fallbackNote ? ` (${res.fallbackNote})` : '';
      setStatusMessage({
        ok: true,
        text: `Synced ${res.quality.barCount.toLocaleString()} bars (${timeframe}, ${adjustment}) via ${sourceText}${note}.`,
      });
      qc.invalidateQueries({ queryKey: ['candles', selectedSymbol] });
      qc.invalidateQueries({ queryKey: ['symbols'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => setStatusMessage({ ok: false, text: err instanceof Error ? err.message : 'Sync failed.' }),
  });

  const csvImportMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ importedCount: number }>('/api/data/import-csv', {
        method: 'POST',
        body: JSON.stringify({ symbol: selectedSymbol, timeframe, adjustment, csvText }),
      }),
    onSuccess: (res) => {
      setShowCsvImport(false);
      setStatusMessage({ ok: true, text: `Imported ${res.importedCount} validated OHLCV bar(s) into ${selectedSymbol}.` });
      qc.invalidateQueries({ queryKey: ['candles', selectedSymbol] });
      qc.invalidateQueries({ queryKey: ['symbols'] });
    },
    onError: (err) => setStatusMessage({ ok: false, text: err instanceof Error ? err.message : 'CSV import failed.' }),
  });

  const saveEarningsMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/earnings', {
        method: 'POST',
        body: JSON.stringify({
          symbol: selectedSymbol,
          earnings_date: earnDate,
          timing: earnTiming,
        }),
      }),
    onSuccess: () => {
      setStatusMessage({ ok: true, text: `Updated earnings date for ${selectedSymbol} (${earnDate} ${earnTiming}).` });
      qc.invalidateQueries({ queryKey: ['symbols'] });
    },
    onError: (err) => setStatusMessage({ ok: false, text: err instanceof Error ? err.message : 'Failed to save earnings date.' }),
  });

  const clearEarningsMutation = useMutation({
    mutationFn: () => apiFetch(`/api/earnings/${encodeURIComponent(selectedSymbol)}`, { method: 'DELETE' }),
    onSuccess: () => {
      setEarnDate('');
      setStatusMessage({ ok: true, text: `Cleared earnings calendar date for ${selectedSymbol}.` });
      qc.invalidateQueries({ queryKey: ['symbols'] });
    },
    onError: (err) => setStatusMessage({ ok: false, text: err instanceof Error ? err.message : 'Failed to clear earnings date.' }),
  });

  const chartData = useMemo(() => {
    const raw = candlesQuery.data?.candles ?? [];
    return raw.map((c) => ({
      ...c,
      shortDate: timeframe === '1d' ? c.timestamp.slice(2, 10) : c.timestamp.slice(5, 16),
      candleRange: [c.low, c.high] as [number, number],
      isUp: c.close >= c.open,
    }));
  }, [candlesQuery.data?.candles, timeframe]);

  const priceDomain = useMemo(() => {
    if (chartData.length === 0) return [0, 100];
    let min = Infinity;
    let max = -Infinity;
    for (const c of chartData) {
      if (c.low < min) min = c.low;
      if (c.high > max) max = c.high;
    }
    const pad = (max - min) * 0.08 || Math.max(min * 0.02, 1e-6);
    return [Math.max(0, roundPrice(min - pad)), roundPrice(max + pad)];
  }, [chartData]);

  const handleExportCsv = async () => {
    try {
      const csv = await apiFetch<string>(
        `/api/data/export-csv?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${timeframe}&adjustment=${adjustment}`
      );
      downloadTextFile(`${selectedSymbol}_${timeframe}_${adjustment}.csv`, csv, 'text/csv;charset=utf-8');
    } catch (err) {
      setStatusMessage({ ok: false, text: err instanceof Error ? err.message : 'CSV export failed.' });
    }
  };

  const symbols = symbolsQuery.data?.symbols ?? [];
  const selectedMeta = symbols.find((s) => s.symbol === selectedSymbol) ?? null;
  const selectedIsCrypto = selectedMeta?.asset_class === 'Crypto' || isCryptoSymbol(selectedSymbol);
  const activeSource = classifyDataSource(
    candlesQuery.data?.dataset?.provider ?? selectedMeta?.provider,
    candlesQuery.data?.dataset?.provenance_class ?? selectedMeta?.provenance_class,
    candlesQuery.data?.dataset?.is_quarantined ?? selectedMeta?.is_quarantined
  );
  const quality = candlesQuery.data?.quality;
  const latestBar = chartData[chartData.length - 1];

  useEffect(() => {
    setEarnDate(selectedMeta?.earnings_date ?? '');
    const t = selectedMeta?.earnings_timing;
    setEarnTiming(t === 'BMO' || t === 'AMC' || t === 'TBD' ? t : 'AMC');
  }, [selectedSymbol, selectedMeta?.earnings_date, selectedMeta?.earnings_timing]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
            Research Datasets &amp; Coverage
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Inspect frozen OHLCV provenance, coverage gaps, and research indicators. Interactive live replay opens in Terminal.
          </p>
        </div>

        <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">
          {terminalReplayUrl && (
            <a
              href={terminalReplayUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-medium whitespace-nowrap"
            >
              <span>Open in Terminal Replay</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
          {selectedIsCrypto ? (
            <button
              type="button"
              disabled={syncMutation.isPending}
              onClick={() => syncMutation.mutate('crypto')}
              className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
              <span>Crypto Live Sync (24/7)</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={syncMutation.isPending}
              onClick={() => syncMutation.mutate('moomoo')}
              className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
              <span>Refresh from Moomoo</span>
            </button>
          )}
          <button
            type="button"
            disabled={syncMutation.isPending}
            onClick={() => syncMutation.mutate('yahoo')}
            className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
            <span>Yahoo Live Sync</span>
          </button>
          <button
            type="button"
            onClick={() => setShowCsvImport((s) => !s)}
            className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {statusMessage && (
        <div
          role="status"
          className={`flex items-center gap-2.5 p-3.5 rounded-lg text-xs border ${
            statusMessage.ok
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
              : 'bg-red-950/40 border-red-800/60 text-red-200'
          }`}
        >
          {statusMessage.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> : <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />}
          <span>{statusMessage.text}</span>
        </div>
      )}

      {showCsvImport && (
        <div className="p-5 rounded-xl bg-[#111827] border border-slate-700 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">
              Import OHLCV CSV into {selectedSymbol} ({timeframe}, {adjustment})
            </h2>
            <button
              type="button"
              onClick={() => setShowCsvImport(false)}
              className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              Close
            </button>
          </div>
          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            aria-label="OHLCV CSV text"
            className="w-full p-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-200"
          />
          <button
            type="button"
            onClick={() => csvImportMutation.mutate()}
            disabled={csvImportMutation.isPending}
            className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
          >
            Validate & Store Bars
          </button>
        </div>
      )}

      {/* Main Split: Watchlist + Charts (Chart-first on mobile) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left on Desktop / Second on Mobile: Watchlist & Add Symbol */}
        <aside className="order-2 xl:order-1 xl:col-span-3 space-y-4">
          <div className="p-3.5 rounded-xl bg-[#111827] border border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Choose / Add Symbol
              </h2>
              <span className="text-[11px] font-mono text-slate-500">{symbols.length} tracked</span>
            </div>
            <SingleSymbolPicker
              value={selectedSymbol}
              buttonLabel={selectedSymbol}
              placeholder="Search 35+ tickers or enter any symbol..."
              onSelect={(item) => {
                setSelectedSymbol(item.symbol);
                setStatusMessage({
                  ok: true,
                  text: `Loaded ${item.symbol} (${item.name}).`,
                });
              }}
            />
            <div className="flex flex-wrap gap-1.5">
              {['BTC-USD', 'ETH-USD', 'SOL-USD', 'DOGE-USD', 'NVDA', 'TQQQ', 'AAPL', 'AMD', 'MSFT', 'IWM', 'SMH', 'PLTR']
                .filter((t) => !symbols.some((s) => s.symbol === t))
                .slice(0, 6)
                .map((ticker) => {
                  const meta = POPULAR_SYMBOL_CATALOG.find((c) => c.symbol === ticker);
                  return (
                    <button
                      key={ticker}
                      type="button"
                      disabled={addSymbolMutation.isPending}
                      onClick={() => {
                        apiFetch('/api/symbols', {
                          method: 'POST',
                          body: JSON.stringify({
                            symbol: ticker,
                            name: meta?.name,
                            asset_class: meta?.asset_class ?? 'Equity',
                            leverage_factor: meta?.leverage_factor ?? 1,
                          }),
                        })
                          .then(() => {
                            setSelectedSymbol(ticker);
                            setStatusMessage({
                              ok: true,
                              text: `Added ${ticker} (${meta?.name ?? ticker}) and cached daily OHLCV bars.`,
                            });
                            qc.invalidateQueries({ queryKey: ['symbols'] });
                            qc.invalidateQueries({ queryKey: ['dashboard'] });
                          })
                          .catch((err) =>
                            setStatusMessage({
                              ok: false,
                              text: err instanceof Error ? err.message : 'Unable to add symbol.',
                            })
                          );
                      }}
                      className="h-7 px-2 rounded bg-[#0B0F17] hover:bg-slate-800 border border-slate-700/80 font-mono text-[11px] text-slate-300 hover:text-blue-300 cursor-pointer transition-colors"
                    >
                      + {ticker}
                    </button>
                  );
                })}
            </div>
          </div>

          <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-800">
              <h2 className="text-sm font-semibold text-slate-100">Tracked Symbols</h2>
            </div>
            <div className="divide-y divide-slate-800/70 max-h-[380px] overflow-y-auto">
              {symbols.map((s) => {
                const active = s.symbol === selectedSymbol;
                return (
                  <div
                    key={s.symbol}
                    className={`flex items-center justify-between px-4 py-3 transition-colors ${
                      active ? 'bg-blue-600/15' : 'hover:bg-slate-800/35'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedSymbol(s.symbol)}
                      className="flex-1 text-left min-w-0 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className={`font-mono text-sm font-semibold ${active ? 'text-blue-300' : 'text-slate-100'}`}>
                          {s.symbol}
                        </p>
                        {typeof s.rs_rating === 'number' && (
                          <span
                            className={`text-[11px] font-mono tabular-nums ${
                              s.rs_rating >= 80
                                ? 'text-emerald-400 font-semibold'
                                : s.rs_rating >= 60
                                  ? 'text-blue-300'
                                  : 'text-slate-500'
                            }`}
                          >
                            RS {s.rs_rating}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-400 truncate">{s.name}</p>
                      <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5 truncate">
                        {(s.bar_count ?? 0).toLocaleString()} bars · {s.asset_class}
                        {s.provenance_class ? (
                          <span
                            className={
                              s.provenance_class === 'REAL' && !s.is_quarantined
                                ? ' text-emerald-400'
                                : s.provenance_class === 'UNKNOWN'
                                  ? ' text-rose-400'
                                  : ' text-amber-400'
                            }
                          >
                            {' '}· {s.provenance_class}
                          </span>
                        ) : null}
                        {s.earnings_date ? (
                          <span
                            className={
                              s.days_to_earnings !== null &&
                              s.days_to_earnings !== undefined &&
                              s.days_to_earnings >= 0 &&
                              s.days_to_earnings <= 5
                                ? ' text-amber-400'
                                : ' text-slate-400'
                            }
                          >
                            {' '}· Earn {s.earnings_date.slice(5)}
                          </span>
                        ) : null}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteSymbolMutation.mutate(s.symbol)}
                      aria-label={`Remove symbol ${s.symbol}`}
                      className="p-2 text-slate-500 hover:text-red-400 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Add New Symbol Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newTicker.trim()) return;
              addSymbolMutation.mutate();
            }}
            className="p-4 rounded-xl bg-[#111827] border border-slate-800 space-y-3"
          >
            <h3 className="text-sm font-semibold text-slate-100">Add Symbol</h3>
            <div>
              <label htmlFor="add-ticker" className="block text-xs text-slate-400 mb-1">
                Ticker Symbol
              </label>
              <input
                id="add-ticker"
                type="text"
                required
                value={newTicker}
                onChange={(e) => {
                  const val = e.target.value.toUpperCase();
                  setNewTicker(val);
                  if (isCryptoSymbol(val)) {
                    setNewClass('Crypto');
                  }
                }}
                placeholder="e.g. BTC-USD, PEPE-USD, NVDA"
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label htmlFor="add-name" className="block text-xs text-slate-400 mb-1">
                Description (optional)
              </label>
              <input
                id="add-name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Bitcoin Spot or NVIDIA Corp"
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="add-class" className="block text-xs text-slate-400 mb-1">
                  Asset Class
                </label>
                <select
                  id="add-class"
                  value={newClass}
                  onChange={(e) => setNewClass(e.target.value as any)}
                  className="w-full h-10 px-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100"
                >
                  <option value="Equity">Equity</option>
                  <option value="Crypto">Crypto (24/7 Spot)</option>
                  <option value="Index ETF">Index ETF</option>
                  <option value="Leveraged ETF">Leveraged ETF</option>
                  <option value="Sector ETF">Sector ETF</option>
                </select>
              </div>
              <div>
                <label htmlFor="add-lev" className="block text-xs text-slate-400 mb-1">
                  Leverage
                </label>
                <input
                  id="add-lev"
                  type="number"
                  min={1}
                  max={5}
                  value={newLeverage}
                  onChange={(e) => setNewLeverage(Number(e.target.value) || 1)}
                  className="w-full h-10 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={addSymbolMutation.isPending}
              className="w-full h-10 inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add & Cache Symbol</span>
            </button>
          </form>
        </aside>

        {/* Right on Desktop / First on Mobile: Candlestick Chart, Overlays, Sub-Panels & Data Quality */}
        <div className="order-1 xl:order-2 xl:col-span-9 space-y-4">
          {/* Mobile Quick Symbol Strip (instant switching without scrolling down to watchlist) */}
          <div className="xl:hidden flex items-center gap-1.5 overflow-x-auto pb-1 -mx-0.5 px-0.5">
            {symbols.map((s) => {
              const active = s.symbol === selectedSymbol;
              return (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => setSelectedSymbol(s.symbol)}
                  className={`min-h-[38px] px-3 rounded-lg font-mono text-xs font-semibold shrink-0 cursor-pointer transition-colors border ${
                    active
                      ? 'bg-blue-600 border-blue-500 text-white'
                      : 'bg-[#111827] border-slate-800 text-slate-300 hover:text-slate-100'
                  }`}
                >
                  {s.symbol}
                </button>
              );
            })}
          </div>

          {/* Controls Strip */}
          <div className="p-3.5 sm:p-4 rounded-xl bg-[#111827] border border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-lg font-semibold text-slate-50 mr-1">{selectedSymbol}</span>
              {latestBar && (
                <span className="font-mono tabular-nums text-sm text-slate-300 mr-1">
                  {fmtPrice(latestBar.close)}
                </span>
              )}
              {typeof selectedMeta?.rs_rating === 'number' && (
                <span
                  className={`font-mono tabular-nums text-xs ${
                    selectedMeta.rs_rating >= 80
                      ? 'text-emerald-400 font-semibold'
                      : selectedMeta.rs_rating >= 60
                        ? 'text-blue-300'
                        : 'text-slate-400'
                  }`}
                >
                  · RS {selectedMeta.rs_rating} vs {selectedIsCrypto ? 'BTC' : 'SPY'}
                </span>
              )}
              <span className={`text-xs font-medium mr-2 ${activeSource.toneClass}`}>
                · {activeSource.label}
              </span>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0B0F17] border border-slate-800 overflow-x-auto max-w-full">
                {TIMEFRAMES.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTimeframe(tf)}
                    className={`min-h-[36px] sm:min-h-0 px-2.5 py-1 rounded text-xs font-mono cursor-pointer transition-colors shrink-0 ${
                      timeframe === tf
                        ? 'bg-blue-600 text-white font-medium'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Price adjustment type"
                value={adjustment}
                onChange={(e) => setAdjustment(e.target.value as AdjustmentType)}
                className="h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-200"
              >
                {ADJUSTMENTS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Visible bar count"
                value={barLimit}
                onChange={(e) => setBarLimit(Number(e.target.value))}
                className="h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs font-mono text-slate-200"
              >
                <option value={90}>90 bars</option>
                <option value={140}>140 bars</option>
                <option value={260}>260 bars</option>
                <option value={500}>500 bars</option>
              </select>
            </div>
          </div>

          {!activeSource.isLive && (
            <div className="px-4 py-2.5 rounded-lg bg-amber-950/30 border border-amber-800/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-200">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                <span>
                  <strong className="font-semibold text-amber-100">{selectedSymbol}</strong> is currently using seeded demo bars ({timeframe}). Sync live market data before making research conclusions.
                </span>
              </div>
              <button
                type="button"
                disabled={syncMutation.isPending}
                onClick={() => syncMutation.mutate(selectedIsCrypto ? 'crypto' : 'yahoo')}
                className="text-xs font-medium text-emerald-300 hover:text-emerald-200 underline underline-offset-2 cursor-pointer whitespace-nowrap self-start sm:self-auto"
              >
                {syncMutation.isPending
                  ? 'Syncing...'
                  : selectedIsCrypto
                    ? 'Sync Live 24/7 Crypto Now'
                    : 'Sync Live Yahoo Now'}
              </button>
            </div>
          )}

          {/* Overlay Selector Bar */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1 text-xs text-slate-300">
            <span className="text-slate-500">Overlays:</span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={showEma9} onChange={(e) => setShowEma9(e.target.checked)} className="accent-sky-400" />
              <span className="text-sky-400">EMA 9</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={showEma21} onChange={(e) => setShowEma21(e.target.checked)} className="accent-amber-400" />
              <span className="text-amber-400">EMA 21</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={showSma50} onChange={(e) => setShowSma50(e.target.checked)} className="accent-violet-400" />
              <span className="text-violet-400">SMA 50</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={showBB} onChange={(e) => setShowBB(e.target.checked)} className="accent-slate-400" />
              <span className="text-slate-300">Bollinger (20,2)</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={showVwap} onChange={(e) => setShowVwap(e.target.checked)} className="accent-pink-400" />
              <span className="text-pink-400">Rolling VWAP</span>
            </label>
          </div>

          {/* Price Candlestick + Overlays Chart */}
          <div className="p-3.5 sm:p-4 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
            <div className="h-[240px] sm:h-[310px] w-full" data-testid="candlestick-chart">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="shortDate" tick={{ fill: '#64748B', fontSize: 11 }} minTickGap={28} />
                  <YAxis
                    domain={priceDomain}
                    orientation="right"
                    tick={{ fill: '#94A3B8', fontSize: 11 }}
                    tickFormatter={(v) => fmtPrice(Number(v))}
                    width={72}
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
                  <Bar dataKey="candleRange" shape={<CandlestickShape />} isAnimationActive={false} />
                  {showEma9 && <Line type="monotone" dataKey="ema9" name="EMA 9" stroke="#38BDF8" dot={false} strokeWidth={1.5} isAnimationActive={false} />}
                  {showEma21 && <Line type="monotone" dataKey="ema21" name="EMA 21" stroke="#F59E0B" dot={false} strokeWidth={1.5} isAnimationActive={false} />}
                  {showSma50 && <Line type="monotone" dataKey="sma50" name="SMA 50" stroke="#A78BFA" dot={false} strokeWidth={1.5} isAnimationActive={false} />}
                  {showBB && <Line type="monotone" dataKey="bbUpper" name="BB Upper" stroke="#64748B" strokeDasharray="4 4" dot={false} strokeWidth={1} isAnimationActive={false} />}
                  {showBB && <Line type="monotone" dataKey="bbLower" name="BB Lower" stroke="#64748B" strokeDasharray="4 4" dot={false} strokeWidth={1} isAnimationActive={false} />}
                  {showVwap && <Line type="monotone" dataKey="vwap" name="VWAP" stroke="#F472B6" dot={false} strokeWidth={1.2} isAnimationActive={false} />}
                </ComposedChart>
              </ResponsiveContainer>
            </div>

            {/* Volume Sub-panel */}
            <div className="pt-2 border-t border-slate-800/80">
              <p className="text-[11px] font-medium text-slate-400 mb-1">Volume</p>
              <div className="h-[88px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartData} margin={{ top: 2, right: 12, left: 0, bottom: 0 }}>
                    <XAxis dataKey="shortDate" hide />
                    <YAxis
                      orientation="right"
                      tick={{ fill: '#64748B', fontSize: 10 }}
                      tickFormatter={(v) => fmtCompactVol(Number(v))}
                      width={72}
                    />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '11px' }}
                      formatter={(v: any) => [Number(v).toLocaleString(), 'Volume']}
                    />
                    <Bar dataKey="volume" isAnimationActive={false}>
                      {chartData.map((entry, idx) => (
                        <Cell key={idx} fill={entry.isUp ? 'rgba(16,185,129,0.45)' : 'rgba(239,68,68,0.45)'} />
                      ))}
                    </Bar>
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* MACD Sub-panel */}
            <div className="pt-2 border-t border-slate-800/80">
              <p className="text-[11px] font-medium text-slate-400 mb-1">MACD (12, 26, 9)</p>
              <div className="h-[108px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartData} margin={{ top: 2, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="shortDate" hide />
                    <YAxis orientation="right" tick={{ fill: '#64748B', fontSize: 10 }} width={58} />
                    <ReferenceLine y={0} stroke="#334155" />
                    <Tooltip contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '11px' }} />
                    <Bar dataKey="macdHist" name="Histogram" isAnimationActive={false}>
                      {chartData.map((entry, idx) => (
                        <Cell key={idx} fill={(entry.macdHist ?? 0) >= 0 ? '#10B981' : '#EF4444'} />
                      ))}
                    </Bar>
                    <Line type="monotone" dataKey="macdLine" name="MACD" stroke="#38BDF8" dot={false} strokeWidth={1.3} isAnimationActive={false} />
                    <Line type="monotone" dataKey="macdSignal" name="Signal" stroke="#F59E0B" dot={false} strokeWidth={1.3} isAnimationActive={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Stoch RSI Sub-panel */}
            <div className="pt-2 border-t border-slate-800/80">
              <p className="text-[11px] font-medium text-slate-400 mb-1">Stoch RSI (14, 14, 3, 3)</p>
              <div className="h-[108px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartData} margin={{ top: 2, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="shortDate" tick={{ fill: '#64748B', fontSize: 10 }} minTickGap={28} />
                    <YAxis orientation="right" domain={[0, 100]} ticks={[20, 50, 80]} tick={{ fill: '#64748B', fontSize: 10 }} width={58} />
                    <ReferenceLine y={20} stroke="#10B981" strokeDasharray="3 3" />
                    <ReferenceLine y={80} stroke="#EF4444" strokeDasharray="3 3" />
                    <Tooltip contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '11px' }} />
                    <Line type="monotone" dataKey="stochK" name="%K" stroke="#38BDF8" dot={false} strokeWidth={1.4} isAnimationActive={false} />
                    <Line type="monotone" dataKey="stochD" name="%D" stroke="#F59E0B" dot={false} strokeWidth={1.2} isAnimationActive={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Data Quality, Corporate Actions & Earnings Gap Guard Footer */}
          {quality && (
            <div className="p-5 rounded-xl bg-[#111827] border border-slate-800 grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Dataset Integrity Diagnostics</h3>
                <dl className="mt-3 grid grid-cols-2 gap-y-2 text-xs">
                  <dt className="text-slate-400">Date Range</dt>
                  <dd className="font-mono tabular-nums text-slate-200 text-right">
                    {quality.startDate?.slice(0, 10)} – {quality.endDate?.slice(0, 10)}
                  </dd>
                  <dt className="text-slate-400">Cached Bars</dt>
                  <dd className="font-mono tabular-nums text-slate-200 text-right">{quality.barCount.toLocaleString()}</dd>
                  <dt className="text-slate-400">Missing Calendar Bars</dt>
                  <dd className="font-mono tabular-nums text-slate-200 text-right">{quality.missingBars}</dd>
                  <dt className="text-slate-400">Duplicate / Invalid OHLC</dt>
                  <dd className="font-mono tabular-nums text-emerald-400 text-right">
                    {quality.duplicateBars} / {quality.invalidOhlcBars}
                  </dd>
                </dl>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Warnings & Corporate Actions</h3>
                <div className="mt-3 space-y-1.5 text-xs">
                  {quality.warnings.length === 0 ? (
                    <p className="text-emerald-400">All OHLCV integrity checks passed (high ≥ max(O,C), low ≤ min(O,C), volume ≥ 0).</p>
                  ) : (
                    quality.warnings.map((w, i) => (
                      <p key={i} className="text-amber-300">• {w}</p>
                    ))
                  )}
                  {(candlesQuery.data?.corporateActions ?? []).map((ca) => (
                    <p key={ca.id} className="text-slate-400 font-mono">
                      {ca.action_date} · {ca.action_type.toUpperCase()} ({ca.ratio}:1) — {ca.notes}
                    </p>
                  ))}
                </div>
              </div>
              {selectedIsCrypto ? (
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">24/7 Crypto Market Profile ({selectedSymbol})</h3>
                  <p className="mt-1 text-xs text-slate-400">
                    Trades continuously 365 days/year with UTC daily & 4H candle closes. Corporate earnings gap guards do not apply.
                  </p>
                  <dl className="mt-3 grid grid-cols-2 gap-y-1.5 text-xs">
                    <dt className="text-slate-400">Calendar</dt>
                    <dd className="font-mono text-emerald-400 text-right">24/7 · 365d/yr</dd>
                    <dt className="text-slate-400">Benchmark / RS</dt>
                    <dd className="font-mono text-slate-200 text-right">BTC-USD</dd>
                    <dt className="text-slate-400">Sizing & Fees</dt>
                    <dd className="font-mono text-slate-200 text-right">Fractional · bps notional</dd>
                  </dl>
                </div>
              ) : (
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">Earnings Gap Guard ({selectedSymbol})</h3>
                  <p className="mt-1 text-xs text-slate-400">
                    Track upcoming earnings dates to flag overnight gap risk in the Daily Scanner.
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                    <input
                      type="date"
                      aria-label={`Earnings date for ${selectedSymbol}`}
                      value={earnDate}
                      onChange={(e) => setEarnDate(e.target.value)}
                      className="h-8 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                    />
                    <select
                      aria-label={`Earnings timing for ${selectedSymbol}`}
                      value={earnTiming}
                      onChange={(e) => setEarnTiming(e.target.value as 'BMO' | 'AMC' | 'TBD')}
                      className="h-8 px-2 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                    >
                      <option value="AMC">AMC</option>
                      <option value="BMO">BMO</option>
                      <option value="TBD">TBD</option>
                    </select>
                    <button
                      type="button"
                      disabled={!earnDate || saveEarningsMutation.isPending}
                      onClick={() => saveEarningsMutation.mutate()}
                      className="h-8 px-3 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium cursor-pointer whitespace-nowrap"
                    >
                      Save
                    </button>
                    {selectedMeta?.earnings_date && (
                      <button
                        type="button"
                        disabled={clearEarningsMutation.isPending}
                        onClick={() => clearEarningsMutation.mutate()}
                        className="h-8 px-2.5 rounded border border-slate-700 hover:bg-slate-800 text-slate-300 cursor-pointer whitespace-nowrap"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
