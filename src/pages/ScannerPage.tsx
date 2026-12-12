import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Radar,
  Plus,
  CheckCircle2,
  AlertTriangle,
  ArrowUpRight,
  Trash2,
  BookCheck,
  Network,
  Send,
  Copy,
  ShieldCheck,
  Calendar,
  RefreshCw,
  X,
  ExternalLink,
} from 'lucide-react';
import { apiFetch, fmtCurrency, fmtPct, fmtPrice, fmtQty, fmtSignedCurrency } from '../lib/api';
import { buildTerminalWorkspaceUrl, getConfiguredTerminalWebUrl } from '../lib/researchRouting';
import { SingleSymbolPicker, type TrackedSymbolItem } from '../components/SymbolSelector';
import { floorQty, isCryptoSymbol, roundPrice } from '../quant/cryptoUtils';

interface SpyRegime {
  symbol: string;
  close: number | null;
  sma50: number | null;
  sma200: number | null;
  aboveSma50: boolean;
  aboveSma200: boolean;
  emaUptrend: boolean;
  label: string;
}

interface ScannerSignal {
  symbol: string;
  symbolName: string;
  assetClass: string;
  leverageFactor: number;
  strategyId: number;
  strategyName: string;
  strategyStatus: string;
  direction: 'long' | 'short';
  signalType: 'ENTRY' | 'WATCH' | 'EXIT' | 'NEUTRAL';
  matchedRules: string[];
  totalEntryRules: number;
  scorePct: number;
  lastDate: string;
  lastClose: number;
  change1dPct: number;
  rsi14: number | null;
  stochK: number | null;
  macdHist: number | null;
  atr14: number | null;
  rsRating: number | null;
  earningsDate: string | null;
  daysToEarnings: number | null;
  earningsRisk: boolean;
  suggestedStop: number;
  suggestedTarget: number;
  suggestedShares: number;
  riskDollar: number;
}

interface PaperOrder {
  id: number;
  symbol: string;
  direction: 'long' | 'short';
  strategy_name: string;
  entry_date: string;
  entry_price: number;
  current_price: number;
  shares: number;
  stop_price: number;
  target_price: number | null;
  leverage_factor: number;
  status: 'OPEN' | 'CLOSED';
  unrealized_pnl: number;
  stop_risk_dollar: number;
  mark_source?: string;
  mark_updated_at?: string;
}

interface CorrelationResponse {
  symbols: string[];
  lookback: number;
  matrix: Record<string, Record<string, number>>;
  highPairs: Array<{ a: string; b: string; r: number }>;
}

interface ScannerPageProps {
  initialTab?: 'scanner' | 'blotter' | 'correlation';
  terminalWebUrl?: string | null;
  onChangeTab?: (tab: 'scanner' | 'blotter' | 'correlation') => void;
  onOpenSymbolChart?: (symbol: string) => void;
  onNavigateJournal?: () => void;
}

export function ScannerPage({
  initialTab,
  terminalWebUrl,
  onChangeTab,
  onOpenSymbolChart,
  onNavigateJournal,
}: ScannerPageProps) {
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<'scanner' | 'blotter' | 'correlation'>(initialTab || 'blotter');
  const terminalScreenerUrl = buildTerminalWorkspaceUrl(getConfiguredTerminalWebUrl(terminalWebUrl), {
    view: 'screener',
    returnTo: '/research/blotter',
  });
  const [signalFilter, setSignalFilter] = useState<'ALL' | 'ACTIONABLE' | 'ENTRY' | 'EXIT'>('ACTIONABLE');
  const [strategyFilter, setStrategyFilter] = useState<number | 'ALL'>('ALL');
  const [hideEarningsBlackout, setHideEarningsBlackout] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [lookback, setLookback] = useState(90);
  const [eodBriefing, setEodBriefing] = useState<{ delivered: boolean; text: string; message: string } | null>(null);
  const [briefingCopied, setBriefingCopied] = useState(false);

  // Pre-Trade Discipline Checklist modal state
  const [checklistSignal, setChecklistSignal] = useState<ScannerSignal | null>(null);
  const [checklistChecks, setChecklistChecks] = useState({
    regime: true,
    stopDefined: true,
    riskWithinLimit: true,
    earningsCleared: true,
    rrAcceptable: true,
  });
  const [checklistPlanNote, setChecklistPlanNote] = useState('Scale 50% at +1.5R and move stop to breakeven');

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    onChangeTab?.(activeTab);
  }, [activeTab]);

  // Manual paper position staging form
  const [showStageForm, setShowStageForm] = useState(false);
  const [stageSymbol, setStageSymbol] = useState('NVDA');
  const [stageStrategy, setStageStrategy] = useState('Manual Swing Setup');
  const [stageEntry, setStageEntry] = useState(140);
  const [stageStop, setStageStop] = useState(131);
  const [stageTarget, setStageTarget] = useState(158);
  const [stageShares, setStageShares] = useState(25);
  const [stageLev, setStageLev] = useState(1);

  // Close-to-Journal modal state
  const [closingOrder, setClosingOrder] = useState<PaperOrder | null>(null);
  const [closeExitPrice, setCloseExitPrice] = useState(0);
  const [closeNotes, setCloseNotes] = useState('');
  const [closeEmotion, setCloseEmotion] = useState('Disciplined');

  // Inline stop edit state
  const [editingStopId, setEditingStopId] = useState<number | null>(null);
  const [editingStopVal, setEditingStopVal] = useState(0);

  const strategiesQuery = useQuery({
    queryKey: ['strategies'],
    queryFn: () =>
      apiFetch<{ strategies: Array<{ id: number; name: string; status: string }> }>('/api/strategies'),
  });

  const scanMutation = useMutation({
    mutationFn: () =>
      apiFetch<{
        scannedAt: string;
        accountEquity: number;
        defaultRiskPct: number;
        spyRegime?: SpyRegime;
        btcRegime?: SpyRegime;
        earningsBlackoutDays?: number;
        signals: ScannerSignal[];
      }>('/api/scanner/run', {
        method: 'POST',
        body: JSON.stringify({
          strategyIds: strategyFilter === 'ALL' ? undefined : [strategyFilter],
        }),
      }),
  });

  const sendAlertMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ ok: boolean; delivered: boolean; briefing: string; message: string }>('/api/alerts/webhook/send-scan', {
        method: 'POST',
        body: JSON.stringify({
          spyRegimeLabel: scanMutation.data?.spyRegime?.label,
          signals: (scanMutation.data?.signals ?? []).slice(0, 200).map((s) => ({
            symbol: s.symbol,
            strategyName: s.strategyName,
            signalType: s.signalType,
            lastClose: s.lastClose,
            suggestedStop: s.suggestedStop,
            rsRating: s.rsRating,
            earningsRisk: s.earningsRisk,
          })),
        }),
      }),
    onSuccess: (res) => {
      setEodBriefing({ delivered: res.delivered, text: res.briefing, message: res.message });
      setBriefingCopied(false);
      setNotice({ ok: true, text: res.message });
    },
    onError: (err) => setNotice({ ok: false, text: err instanceof Error ? err.message : 'Unable to prepare EOD alert.' }),
  });

  useEffect(() => {
    if (!scanMutation.data && !scanMutation.isPending) {
      scanMutation.mutate();
    }
  }, []);

  const paperOrdersQuery = useQuery({
    queryKey: ['paper-orders'],
    queryFn: () =>
      apiFetch<{ orders: PaperOrder[]; liveTradingEnabled: false; marksSyncedAt?: string }>('/api/paper-orders'),
    refetchInterval: activeTab === 'blotter' ? 30_000 : false,
    staleTime: 15_000,
  });

  const syncMarksMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ orders: PaperOrder[]; syncedCount: number; syncedAt: string }>('/api/paper-orders/sync-marks', {
        method: 'POST',
      }),
    onSuccess: (res) => {
      setNotice({
        ok: true,
        text: `Synced live mark prices for ${res.syncedCount} open paper position${res.syncedCount === 1 ? '' : 's'}.`,
      });
      qc.invalidateQueries({ queryKey: ['paper-orders'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['risk-portfolio'] });
    },
    onError: (err) =>
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to sync live mark prices.',
      }),
  });

  const correlationQuery = useQuery({
    queryKey: ['correlation', lookback],
    queryFn: () => apiFetch<CorrelationResponse>(`/api/analytics/correlation?lookback=${lookback}`),
    enabled: activeTab === 'correlation',
  });

  const stagePaperMutation = useMutation({
    mutationFn: (payload: {
      symbol: string;
      direction: 'long' | 'short';
      strategy_name: string;
      entry_price: number;
      shares: number;
      stop_price: number;
      target_price: number | null;
      leverage_factor: number;
    }) =>
      apiFetch('/api/paper-orders', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: (_res, vars) => {
      setShowStageForm(false);
      setNotice({
        ok: true,
        text: `Staged paper position: ${vars.symbol} (${fmtQty(vars.shares)} ${isCryptoSymbol(vars.symbol) ? 'units' : 'sh'} @ ${fmtPrice(vars.entry_price)}). Live trading remains locked off.`,
      });
      qc.invalidateQueries({ queryKey: ['paper-orders'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['risk-portfolio'] });
    },
    onError: (err) => setNotice({ ok: false, text: err instanceof Error ? err.message : 'Unable to stage paper trade.' }),
  });

  const updateStopMutation = useMutation({
    mutationFn: ({ id, stop_price }: { id: number; stop_price: number }) =>
      apiFetch(`/api/paper-orders/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ stop_price }),
      }),
    onSuccess: () => {
      setEditingStopId(null);
      setNotice({ ok: true, text: 'Updated paper position trailing stop.' });
      qc.invalidateQueries({ queryKey: ['paper-orders'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['risk-portfolio'] });
    },
  });

  const closeToJournalMutation = useMutation({
    mutationFn: () => {
      if (!closingOrder) throw new Error('No order selected');
      return apiFetch<{ realizedPnl: number; rMultiple: number }>(
        `/api/paper-orders/${closingOrder.id}/close-to-journal`,
        {
          method: 'POST',
          body: JSON.stringify({
            exit_price: closeExitPrice,
            notes: closeNotes || 'Closed from Paper Blotter',
            emotions: closeEmotion,
          }),
        }
      );
    },
    onSuccess: (res) => {
      const sym = closingOrder?.symbol ?? '';
      setClosingOrder(null);
      setCloseNotes('');
      setNotice({
        ok: true,
        text: `Closed ${sym} paper position (${fmtSignedCurrency(res.realizedPnl)}, ${res.rMultiple >= 0 ? '+' : ''}${res.rMultiple}R) and logged it into Trade Journal.`,
      });
      qc.invalidateQueries({ queryKey: ['paper-orders'] });
      qc.invalidateQueries({ queryKey: ['journal-trades'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['risk-portfolio'] });
    },
    onError: (err) => setNotice({ ok: false, text: err instanceof Error ? err.message : 'Close failed.' }),
  });

  const deleteOrderMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/paper-orders/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['paper-orders'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['risk-portfolio'] });
    },
  });

  const handlePickStageSymbol = async (item: TrackedSymbolItem) => {
    setStageSymbol(item.symbol);
    const isCrypto = isCryptoSymbol(item.symbol) || item.asset_class === 'Crypto';
    const isLev = item.leverage_factor > 1 || item.asset_class === 'Leveraged ETF';
    setStageLev(isLev ? Math.max(2, item.leverage_factor) : 1);
    try {
      const res = await apiFetch<{ candles: Array<{ close: number }> }>(
        `/api/data/candles?symbol=${encodeURIComponent(item.symbol)}&timeframe=1d&adjustment=forward&limit=5`
      );
      const last = res.candles?.[res.candles.length - 1]?.close;
      if (last && last > 0) {
        const stopPct = isCrypto ? 0.08 : isLev ? 0.08 : 0.05;
        const stop = roundPrice(last * (1 - stopPct));
        const target = roundPrice(last * (1 + stopPct * 1.8));
        setStageEntry(roundPrice(last));
        setStageStop(stop);
        setStageTarget(target);
        setStageShares(
          isCrypto
            ? Math.max(0.0001, floorQty(250 / Math.max(1e-6, last - stop), true))
            : Math.max(1, Math.floor(250 / Math.max(0.01, last - stop)))
        );
      }
    } catch {
      // keep existing values
    }
  };

  const signals = scanMutation.data?.signals ?? [];
  const spyRegime = scanMutation.data?.spyRegime;
  const btcRegime = scanMutation.data?.btcRegime;
  const earningsBlackoutDays = scanMutation.data?.earningsBlackoutDays ?? 5;

  const filteredSignals = signals.filter((s) => {
    if (hideEarningsBlackout && s.earningsRisk) return false;
    if (signalFilter === 'ACTIONABLE') return s.signalType === 'ENTRY' || s.signalType === 'WATCH' || s.signalType === 'EXIT';
    if (signalFilter === 'ENTRY') return s.signalType === 'ENTRY' || s.signalType === 'WATCH';
    if (signalFilter === 'EXIT') return s.signalType === 'EXIT';
    return true;
  });

  const openPreTradeChecklist = (sig: ScannerSignal) => {
    const isCrypto = isCryptoSymbol(sig.symbol);
    const activeRegime = isCrypto && btcRegime ? btcRegime : spyRegime;
    const riskPerShare = Math.max(1e-6, Math.abs(sig.lastClose - sig.suggestedStop));
    const rewardPerShare = Math.abs(sig.suggestedTarget - sig.lastClose);
    const rrRatio = rewardPerShare / riskPerShare;
    setChecklistChecks({
      regime: activeRegime ? activeRegime.aboveSma200 : true,
      stopDefined: sig.suggestedStop > 0 && sig.suggestedStop < sig.lastClose,
      riskWithinLimit: sig.riskDollar > 0,
      earningsCleared: isCrypto ? true : !sig.earningsRisk,
      rrAcceptable: rrRatio >= 1.5,
    });
    setChecklistPlanNote('Scale 50% at +1.5R and raise stop to breakeven');
    setChecklistSignal(sig);
  };

  const handleConfirmChecklistStage = () => {
    if (!checklistSignal) return;
    const sig = checklistSignal;
    stagePaperMutation.mutate(
      {
        symbol: sig.symbol,
        direction: sig.direction,
        strategy_name: sig.strategyName,
        entry_price: sig.lastClose,
        shares: sig.suggestedShares,
        stop_price: sig.suggestedStop,
        target_price: sig.suggestedTarget,
        leverage_factor: sig.leverageFactor,
      },
      {
        onSuccess: () => {
          setChecklistSignal(null);
        },
      }
    );
  };

  const entryCount = signals.filter((s) => s.signalType === 'ENTRY').length;
  const watchCount = signals.filter((s) => s.signalType === 'WATCH').length;
  const exitCount = signals.filter((s) => s.signalType === 'EXIT').length;
  const blackoutCount = signals.filter((s) => s.earningsRisk).length;

  const orders = paperOrdersQuery.data?.orders ?? [];
  const openOrders = orders.filter((o) => o.status === 'OPEN');
  const closedOrders = orders.filter((o) => o.status === 'CLOSED');
  const totalOpenPnl = openOrders.reduce((s, o) => s + o.unrealized_pnl, 0);
  const totalOpenRisk = openOrders.reduce((s, o) => s + o.stop_risk_dollar, 0);

  const corrColor = (r: number) => {
    if (r >= 0.85) return 'bg-red-500/35 text-red-100 border-red-700/60';
    if (r >= 0.65) return 'bg-amber-500/25 text-amber-100 border-amber-700/50';
    if (r >= 0.3) return 'bg-slate-800/80 text-slate-200 border-slate-700/70';
    if (r <= -0.65) return 'bg-blue-500/30 text-blue-100 border-blue-700/60';
    return 'bg-[#0B0F17] text-slate-400 border-slate-800';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
            Paper Research Blotter &amp; Screening
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Live market screening now lives in Terminal. Manage forward paper simulations, correlation risk, and saved strategy checks here.
          </p>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
          {terminalScreenerUrl && (
            <a
              href={terminalScreenerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-medium whitespace-nowrap"
            >
              <span>Live Screener in Terminal</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
          <button
            type="button"
            disabled={scanMutation.isPending}
            onClick={() => scanMutation.mutate()}
            className="h-9 px-3.5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
          >
            <Radar className="w-3.5 h-3.5" />
            <span>{scanMutation.isPending ? 'Scanning...' : 'Run End-of-Day Scan'}</span>
          </button>
          <button
            type="button"
            disabled={sendAlertMutation.isPending || signals.length === 0}
            onClick={() => sendAlertMutation.mutate()}
            className="h-9 px-3.5 inline-flex items-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5 text-sky-400" />
            <span>{sendAlertMutation.isPending ? 'Preparing...' : 'EOD Briefing'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('blotter');
              setShowStageForm((v) => !v);
            }}
            className="h-9 px-3.5 inline-flex items-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Stage Paper Trade</span>
          </button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800 w-full sm:w-fit">
        <button
          type="button"
          onClick={() => setActiveTab('scanner')}
          className={`min-h-[40px] sm:min-h-0 px-2 sm:px-3.5 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors whitespace-nowrap text-center ${
            activeTab === 'scanner' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <span className="sm:hidden">Scanner ({entryCount + watchCount})</span>
          <span className="hidden sm:inline">Daily Signal Scanner ({entryCount + watchCount})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('blotter')}
          className={`min-h-[40px] sm:min-h-0 px-2 sm:px-3.5 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors whitespace-nowrap text-center ${
            activeTab === 'blotter' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <span className="sm:hidden">Blotter ({openOrders.length})</span>
          <span className="hidden sm:inline">Paper Trading Blotter ({openOrders.length} open)</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('correlation')}
          className={`min-h-[40px] sm:min-h-0 px-2 sm:px-3.5 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors whitespace-nowrap text-center ${
            activeTab === 'correlation' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <span className="sm:hidden">Matrix</span>
          <span className="hidden sm:inline">Correlation Matrix</span>
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            notice.ok
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
              : 'bg-red-950/40 border-red-800/60 text-red-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.ok ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
          {notice.ok && onNavigateJournal && notice.text.includes('Trade Journal') && (
            <button
              type="button"
              onClick={onNavigateJournal}
              className="text-emerald-300 hover:text-emerald-200 font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Open Journal</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* TAB 1: DAILY SIGNAL SCANNER */}
      {activeTab === 'scanner' && (
        <div className="space-y-4">
          {/* Broad-Market Regime Strip */}
          {(spyRegime || btcRegime) && (
            <div className="px-5 py-3.5 rounded-xl bg-[#111827] border border-slate-800 space-y-2.5 text-xs">
              {spyRegime && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-slate-400">US Equity Regime</span>
                    <span className="text-slate-600">·</span>
                    <span
                      className={`font-semibold ${
                        spyRegime.aboveSma200 && spyRegime.aboveSma50
                          ? 'text-emerald-400'
                          : spyRegime.aboveSma200
                            ? 'text-amber-300'
                            : 'text-red-400'
                      }`}
                    >
                      {spyRegime.label}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums text-[11px] text-slate-300">
                    <span>SPY {spyRegime.close !== null ? fmtPrice(spyRegime.close) : '—'}</span>
                    <span className={spyRegime.aboveSma50 ? 'text-emerald-400' : 'text-amber-300'}>
                      {spyRegime.aboveSma50 ? 'Above' : 'Below'} 50-SMA
                      {spyRegime.sma50 !== null ? ` (${fmtPrice(spyRegime.sma50)})` : ''}
                    </span>
                    <span className={spyRegime.aboveSma200 ? 'text-emerald-400' : 'text-red-400'}>
                      {spyRegime.aboveSma200 ? 'Above' : 'Below'} 200-SMA
                    </span>
                    <span className={spyRegime.emaUptrend ? 'text-emerald-400' : 'text-slate-400'}>
                      EMA 9/21 {spyRegime.emaUptrend ? 'Bullish' : 'Bearish'}
                    </span>
                  </div>
                </div>
              )}
              {btcRegime && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2.5 border-t border-slate-800/80">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-slate-400">Crypto 24/7 Regime</span>
                    <span className="text-slate-600">·</span>
                    <span
                      className={`font-semibold ${
                        btcRegime.aboveSma200 && btcRegime.aboveSma50
                          ? 'text-emerald-400'
                          : btcRegime.aboveSma200
                            ? 'text-amber-300'
                            : 'text-red-400'
                      }`}
                    >
                      {btcRegime.label}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums text-[11px] text-slate-300">
                    <span>BTC {btcRegime.close !== null ? fmtPrice(btcRegime.close) : '—'}</span>
                    <span className={btcRegime.aboveSma50 ? 'text-emerald-400' : 'text-amber-300'}>
                      {btcRegime.aboveSma50 ? 'Above' : 'Below'} 50-SMA
                      {btcRegime.sma50 !== null ? ` (${fmtPrice(btcRegime.sma50)})` : ''}
                    </span>
                    <span className={btcRegime.aboveSma200 ? 'text-emerald-400' : 'text-red-400'}>
                      {btcRegime.aboveSma200 ? 'Above' : 'Below'} 200-SMA
                    </span>
                    <span className={btcRegime.emaUptrend ? 'text-emerald-400' : 'text-slate-400'}>
                      EMA 9/21 {btcRegime.emaUptrend ? 'Bullish' : 'Bearish'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* EOD Markdown Briefing Drawer */}
          {eodBriefing && (
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-700 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-slate-100">
                  EOD Scanner Briefing {eodBriefing.delivered ? '· Delivered to Webhook' : '· Ready to Copy'}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(eodBriefing.text).then(() => setBriefingCopied(true));
                    }}
                    className="h-7 px-2.5 inline-flex items-center gap-1.5 rounded bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 cursor-pointer whitespace-nowrap"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{briefingCopied ? 'Copied' : 'Copy Markdown'}</span>
                  </button>
                  <button
                    type="button"
                    aria-label="Close EOD briefing"
                    onClick={() => setEodBriefing(null)}
                    className="p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <pre className="p-3 rounded-lg bg-[#0B0F17] border border-slate-800 font-mono text-[11px] text-slate-300 whitespace-pre-wrap overflow-x-auto max-h-48">
                {eodBriefing.text}
              </pre>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Fresh Entry Signals</p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-emerald-400">{entryCount}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">100% entry criteria aligned</p>
            </div>
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Near-Setup Watchlist</p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-blue-300">{watchCount}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">50%+ rules triggering</p>
            </div>
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Momentum Exit Alerts</p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-amber-300">{exitCount}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {blackoutCount > 0 ? `${blackoutCount} row(s) in earnings blackout` : 'Overbought or MACD roll-over'}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Sizing Reference</p>
              <p className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-slate-100">
                {fmtCurrency(scanMutation.data?.accountEquity ?? 25000, 0)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {scanMutation.data?.defaultRiskPct ?? 1}% risk per trade · Paper only
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
                {(['ACTIONABLE', 'ENTRY', 'EXIT', 'ALL'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setSignalFilter(f)}
                    className={`min-h-[38px] sm:min-h-0 sm:h-8 px-3 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                      signalFilter === f
                        ? 'bg-blue-600 text-white'
                        : 'bg-[#0B0F17] border border-slate-700 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {f === 'ACTIONABLE' ? 'Actionable' : f === 'ENTRY' ? 'Entry / Watch' : f === 'EXIT' ? 'Exit Alerts' : 'All Scanned'}
                  </button>
                ))}
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3 w-full sm:w-auto">
                <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={hideEarningsBlackout}
                    onChange={(e) => setHideEarningsBlackout(e.target.checked)}
                    className="accent-amber-500 w-4 h-4"
                  />
                  <span>Hide Earnings Blackout (≤{earningsBlackoutDays}d)</span>
                </label>

                <select
                  aria-label="Filter scanner by strategy"
                  value={strategyFilter}
                  onChange={(e) => {
                    const val = e.target.value === 'ALL' ? 'ALL' : Number(e.target.value);
                    setStrategyFilter(val);
                    setTimeout(() => scanMutation.mutate(), 0);
                  }}
                  className="w-full sm:w-auto h-10 sm:h-8 px-3 rounded-md bg-[#0B0F17] border border-slate-700 text-xs text-slate-200"
                >
                  <option value="ALL">All Active Strategies</option>
                  {(strategiesQuery.data?.strategies ?? []).map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Mobile Card List (avoids 9-column horizontal swipe on phones) */}
            <div className="md:hidden divide-y divide-slate-800/80">
              {filteredSignals.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  No signals match the current filter. Switch to "All Scanned" to inspect indicator readings across every symbol.
                </div>
              ) : (
                filteredSignals.map((sig, idx) => (
                  <div key={`m-${sig.symbol}-${sig.strategyId}-${idx}`} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenSymbolChart?.(sig.symbol)}
                        className="text-left min-w-0 cursor-pointer"
                      >
                        <span className="font-mono text-sm font-semibold text-blue-300">{sig.symbol}</span>
                        <span className="text-slate-500 mx-1.5">·</span>
                        <span
                          className={`font-mono font-semibold ${
                            sig.signalType === 'ENTRY'
                              ? 'text-emerald-400'
                              : sig.signalType === 'WATCH'
                                ? 'text-blue-400'
                                : sig.signalType === 'EXIT'
                                  ? 'text-amber-400'
                                  : 'text-slate-500'
                          }`}
                        >
                          {sig.signalType} {sig.scorePct}%
                        </span>
                        <p className="text-slate-200 font-medium mt-0.5 truncate">{sig.strategyName}</p>
                      </button>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <p className="text-sm font-semibold text-slate-100">{fmtPrice(sig.lastClose)}</p>
                        <p className={sig.change1dPct >= 0 ? 'text-emerald-400 text-[11px]' : 'text-red-400 text-[11px]'}>
                          {fmtPct(sig.change1dPct, 2, true)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-slate-400">
                      <span>RS {sig.rsRating ?? '—'}</span>
                      <span>
                        Stoch/RSI {sig.stochK !== null ? sig.stochK.toFixed(0) : '—'}/
                        {sig.rsi14 !== null ? sig.rsi14.toFixed(0) : '—'}
                      </span>
                      <span>
                        Stop {fmtPrice(sig.suggestedStop)} · {fmtQty(sig.suggestedShares)}{isCryptoSymbol(sig.symbol) ? '' : ' sh'} ({fmtCurrency(sig.riskDollar, 0)})
                      </span>
                    </div>

                    {!isCryptoSymbol(sig.symbol) && sig.earningsDate && (
                      <p
                        className={`text-[11px] font-mono tabular-nums ${
                          sig.earningsRisk ? 'text-amber-400 font-medium' : 'text-slate-500'
                        }`}
                      >
                        {sig.earningsRisk
                          ? `Earnings in ${sig.daysToEarnings}d · Blackout`
                          : `Earnings ${sig.earningsDate}`}
                      </p>
                    )}

                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      {sig.matchedRules.length > 0 ? sig.matchedRules.join(' · ') : 'Waiting for setup'}
                    </p>

                    <button
                      type="button"
                      disabled={stagePaperMutation.isPending}
                      onClick={() => openPreTradeChecklist(sig)}
                      className="w-full min-h-[42px] px-3 rounded-lg bg-[#0B0F17] hover:bg-blue-600 border border-slate-700 hover:border-blue-500 text-slate-200 hover:text-white text-xs font-medium cursor-pointer transition-colors"
                    >
                      Stage Paper Trade
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-xs text-slate-400">
                    <th className="py-3 px-5 font-medium">Symbol</th>
                    <th className="py-3 px-3 font-medium">Strategy</th>
                    <th className="py-3 px-3 font-medium">Signal</th>
                    <th className="py-3 px-3 font-medium text-right">Last Close</th>
                    <th className="py-3 px-3 font-medium text-right">RS (Bench)</th>
                    <th className="py-3 px-3 font-medium text-right">Stoch / RSI</th>
                    <th className="py-3 px-3 font-medium">Matched Conditions</th>
                    <th className="py-3 px-3 font-medium text-right">Plan (Stop / Size)</th>
                    <th className="py-3 px-5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-xs">
                  {filteredSignals.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-8 text-center text-slate-400">
                        No signals match the current filter. Switch to "All Scanned" to inspect indicator readings across every symbol.
                      </td>
                    </tr>
                  ) : (
                    filteredSignals.map((sig, idx) => (
                      <tr key={`${sig.symbol}-${sig.strategyId}-${idx}`} className="hover:bg-slate-800/30">
                        <td className="py-3 px-5">
                          <button
                            type="button"
                            onClick={() => onOpenSymbolChart?.(sig.symbol)}
                            className="text-left group cursor-pointer"
                          >
                            <span className="font-mono font-semibold text-slate-100 group-hover:text-blue-300">
                              {sig.symbol}
                            </span>
                            <span className="block text-[11px] text-slate-500">
                              {sig.lastDate} · {sig.assetClass}
                            </span>
                          </button>
                          {!isCryptoSymbol(sig.symbol) && sig.earningsDate && (
                            <p
                              className={`mt-0.5 text-[11px] font-mono tabular-nums ${
                                sig.earningsRisk ? 'text-amber-400 font-medium' : 'text-slate-500'
                              }`}
                            >
                              {sig.earningsRisk
                                ? `Earnings in ${sig.daysToEarnings}d · Blackout`
                                : `Earn ${sig.earningsDate}`}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <p className="text-slate-200 font-medium">{sig.strategyName}</p>
                          <p className="text-[11px] text-slate-500">{sig.strategyStatus}</p>
                        </td>
                        <td className="py-3 px-3 font-mono font-semibold">
                          <span
                            className={
                              sig.signalType === 'ENTRY'
                                ? 'text-emerald-400'
                                : sig.signalType === 'WATCH'
                                  ? 'text-blue-400'
                                  : sig.signalType === 'EXIT'
                                    ? 'text-amber-400'
                                    : 'text-slate-500'
                            }
                          >
                            {sig.signalType} · {sig.scorePct}%
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          <p className="text-slate-100">{fmtPrice(sig.lastClose)}</p>
                          <p className={sig.change1dPct >= 0 ? 'text-emerald-400 text-[11px]' : 'text-red-400 text-[11px]'}>
                            {fmtPct(sig.change1dPct, 2, true)}
                          </p>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {sig.rsRating !== null ? (
                            <span
                              className={
                                sig.rsRating >= 80
                                  ? 'text-emerald-400 font-semibold'
                                  : sig.rsRating >= 60
                                    ? 'text-blue-300'
                                    : 'text-slate-400'
                              }
                            >
                              {sig.rsRating}
                            </span>
                          ) : (
                            <span className="text-slate-500">—</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">
                          {sig.stochK !== null ? sig.stochK.toFixed(1) : '—'} / {sig.rsi14 !== null ? sig.rsi14.toFixed(1) : '—'}
                        </td>
                        <td className="py-3 px-3 text-slate-300 max-w-[230px]">
                          {sig.matchedRules.length > 0 ? sig.matchedRules.join(' · ') : <span className="text-slate-500">Waiting for setup</span>}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          <p className="text-slate-200">
                            Stop {fmtPrice(sig.suggestedStop)} · {fmtQty(sig.suggestedShares)}{isCryptoSymbol(sig.symbol) ? '' : ' sh'}
                          </p>
                          <p className="text-[11px] text-slate-500">Risk {fmtCurrency(sig.riskDollar, 0)}</p>
                        </td>
                        <td className="py-3 px-5 text-right">
                          <button
                            type="button"
                            disabled={stagePaperMutation.isPending}
                            onClick={() => openPreTradeChecklist(sig)}
                            className="h-8 px-2.5 rounded-md bg-[#0B0F17] hover:bg-blue-600 border border-slate-700 hover:border-blue-500 text-slate-200 hover:text-white text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors"
                          >
                            Stage Paper
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Pre-Trade Discipline Checklist Modal */}
          {checklistSignal && (() => {
            const isCrypto = isCryptoSymbol(checklistSignal.symbol);
            const activeRegime = isCrypto && btcRegime ? btcRegime : spyRegime;
            const riskPerSh = Math.max(1e-6, Math.abs(checklistSignal.lastClose - checklistSignal.suggestedStop));
            const rewardPerSh = Math.abs(checklistSignal.suggestedTarget - checklistSignal.lastClose);
            const rr = rewardPerSh / riskPerSh;
            const checkedCount = Object.values(checklistChecks).filter(Boolean).length;
            return (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
                <div className="w-full max-w-lg rounded-xl bg-[#111827] border border-slate-700 p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <ShieldCheck className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
                      <div>
                        <h3 className="text-base font-semibold text-slate-100">
                          Pre-Trade Discipline Checklist · {checklistSignal.symbol}
                        </h3>
                        <p className="text-xs text-slate-400 mt-0.5">
                          {checklistSignal.strategyName} · RS {checklistSignal.rsRating ?? '—'} · Paper Blotter Only
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label="Close checklist"
                      onClick={() => setChecklistSignal(null)}
                      className="p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Trade Sizing Summary */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 rounded-lg bg-[#0B0F17] border border-slate-800 text-xs font-mono tabular-nums">
                    <div>
                      <span className="block font-sans text-[11px] text-slate-500">Entry / Stop</span>
                      <span className="text-slate-100">
                        {fmtPrice(checklistSignal.lastClose)} / {fmtPrice(checklistSignal.suggestedStop)}
                      </span>
                    </div>
                    <div>
                      <span className="block font-sans text-[11px] text-slate-500">Target / R:R</span>
                      <span className="text-emerald-400">
                        {fmtPrice(checklistSignal.suggestedTarget)} ({rr.toFixed(1)}R)
                      </span>
                    </div>
                    <div>
                      <span className="block font-sans text-[11px] text-slate-500">Position Size</span>
                      <span className="text-slate-100">
                        {fmtQty(checklistSignal.suggestedShares)} {isCrypto ? 'units' : 'sh'}
                      </span>
                    </div>
                    <div>
                      <span className="block font-sans text-[11px] text-slate-500">Defined Risk</span>
                      <span className="text-amber-300">{fmtCurrency(checklistSignal.riskDollar, 0)}</span>
                    </div>
                  </div>

                  {/* Earnings Gap Guard Alert */}
                  {!isCrypto && checklistSignal.earningsRisk && (
                    <div className="p-3 rounded-lg bg-amber-950/40 border border-amber-800/70 text-xs text-amber-200 flex items-start gap-2">
                      <Calendar className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">Earnings Gap Guard Warning</p>
                        <p className="text-amber-200/80 mt-0.5">
                          {checklistSignal.symbol} reports earnings on {checklistSignal.earningsDate} ({checklistSignal.daysToEarnings}d away), inside your {earningsBlackoutDays}-day blackout window. Overnight gaps can jump past stop losses.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* 5-Point Checklist */}
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between text-slate-400">
                      <span className="font-medium text-slate-200">Verification Checks</span>
                      <span className="font-mono tabular-nums">{checkedCount} / 5 confirmed</span>
                    </div>
                    {[
                      {
                        key: 'regime' as const,
                        label: `Broad-market regime aligned (${activeRegime?.label ?? (isCrypto ? 'BTC-USD checked' : 'SPY checked')})`,
                      },
                      {
                        key: 'stopDefined' as const,
                        label: `Hard stop loss defined at ${fmtPrice(checklistSignal.suggestedStop)}`,
                      },
                      {
                        key: 'riskWithinLimit' as const,
                        label: `Position risk (${fmtCurrency(checklistSignal.riskDollar, 0)}) within account risk cap`,
                      },
                      {
                        key: 'earningsCleared' as const,
                        label: isCrypto
                          ? '24/7 crypto pair — no corporate earnings blackout'
                          : checklistSignal.earningsDate
                            ? `Earnings date (${checklistSignal.earningsDate}) reviewed and acceptable`
                            : 'No imminent earnings announcement on calendar',
                      },
                      {
                        key: 'rrAcceptable' as const,
                        label: `Asymmetric reward-to-risk verified (${rr.toFixed(1)}R to target)`,
                      },
                    ].map((item) => (
                      <label
                        key={item.key}
                        className="flex items-center gap-2.5 p-2.5 rounded-lg bg-[#0B0F17]/80 border border-slate-800 text-slate-200 cursor-pointer hover:border-slate-700"
                      >
                        <input
                          type="checkbox"
                          checked={checklistChecks[item.key]}
                          onChange={(e) =>
                            setChecklistChecks((prev) => ({ ...prev, [item.key]: e.target.checked }))
                          }
                          className="accent-blue-500"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>

                  <div>
                    <label htmlFor="checklist-plan" className="block text-xs text-slate-400 mb-1">
                      Scale-Out & Breakeven Plan Note
                    </label>
                    <input
                      id="checklist-plan"
                      type="text"
                      value={checklistPlanNote}
                      onChange={(e) => setChecklistPlanNote(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setChecklistSignal(null)}
                      className="h-9 px-3.5 rounded-lg border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={stagePaperMutation.isPending}
                      onClick={handleConfirmChecklistStage}
                      className={`h-9 px-4 rounded-lg text-white text-xs font-medium cursor-pointer whitespace-nowrap ${
                        checklistSignal.earningsRisk && !checklistChecks.earningsCleared
                          ? 'bg-amber-600 hover:bg-amber-500'
                          : 'bg-blue-600 hover:bg-blue-500'
                      }`}
                    >
                      {stagePaperMutation.isPending
                        ? 'Staging...'
                        : checklistSignal.earningsRisk && !checklistChecks.earningsCleared
                          ? 'Stage Paper (Override Earnings)'
                          : `Confirm & Stage Paper (${checkedCount}/5)`}
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* TAB 2: PAPER TRADING BLOTTER */}
      {activeTab === 'blotter' && (
        <div className="space-y-4">
          {showStageForm && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                stagePaperMutation.mutate({
                  symbol: stageSymbol,
                  direction: 'long',
                  strategy_name: stageStrategy,
                  entry_price: stageEntry,
                  shares: stageShares,
                  stop_price: stageStop,
                  target_price: stageTarget || null,
                  leverage_factor: stageLev,
                });
              }}
              className="p-5 rounded-xl bg-[#111827] border border-slate-700 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-100">Stage New Paper Position (Research Only)</h2>
                <button
                  type="button"
                  onClick={() => setShowStageForm(false)}
                  className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                <div className="lg:col-span-2">
                  <span className="block text-xs text-slate-400 mb-1">Symbol</span>
                  <SingleSymbolPicker value={stageSymbol} buttonLabel={stageSymbol} onSelect={handlePickStageSymbol} />
                </div>
                <div>
                  <label htmlFor="stage-entry" className="block text-xs text-slate-400 mb-1">Entry ($)</label>
                  <input
                    id="stage-entry"
                    type="number"
                    step="any"
                    required
                    value={stageEntry}
                    onChange={(e) => setStageEntry(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="stage-stop" className="block text-xs text-slate-400 mb-1">Stop ($)</label>
                  <input
                    id="stage-stop"
                    type="number"
                    step="any"
                    required
                    value={stageStop}
                    onChange={(e) => setStageStop(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="stage-target" className="block text-xs text-slate-400 mb-1">Target ($)</label>
                  <input
                    id="stage-target"
                    type="number"
                    step="any"
                    value={stageTarget}
                    onChange={(e) => setStageTarget(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="stage-shares" className="block text-xs text-slate-400 mb-1">
                    {isCryptoSymbol(stageSymbol) ? 'Units (Coins)' : 'Shares'}
                  </label>
                  <input
                    id="stage-shares"
                    type="number"
                    step="any"
                    min={0.000001}
                    required
                    value={stageShares}
                    onChange={(e) => setStageShares(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  type="text"
                  value={stageStrategy}
                  onChange={(e) => setStageStrategy(e.target.value)}
                  aria-label="Paper trade strategy label"
                  placeholder="Strategy or setup name"
                  className="flex-1 min-w-[220px] h-9 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100"
                />
                <button
                  type="submit"
                  disabled={stagePaperMutation.isPending}
                  className="h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                >
                  Save Paper Position
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Open Paper Positions</p>
              <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-100">{openOrders.length}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">{closedOrders.length} closed historically</p>
            </div>
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Open Unrealized P&L</p>
              <p className={`mt-1 text-2xl font-semibold font-mono tabular-nums ${totalOpenPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                {fmtSignedCurrency(totalOpenPnl)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Auto-synced live every 30s</p>
            </div>
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Total Capital at Stop</p>
              <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-amber-300">
                {fmtCurrency(totalOpenRisk)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Live broker routing disabled</p>
            </div>
          </div>

          <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-4 sm:px-5 py-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">Active Paper Positions</h2>
                <span className="text-xs text-slate-400">
                  Live auto-synced marks · adjust trailing stops or close directly into Trade Journal
                </span>
              </div>
              <button
                type="button"
                disabled={syncMarksMutation.isPending || paperOrdersQuery.isFetching}
                onClick={() => syncMarksMutation.mutate()}
                className="h-8 px-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50 whitespace-nowrap self-start sm:self-auto"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-emerald-400 ${
                    syncMarksMutation.isPending || paperOrdersQuery.isFetching ? 'animate-spin' : ''
                  }`}
                />
                <span>{syncMarksMutation.isPending ? 'Syncing...' : 'Sync Live Marks'}</span>
              </button>
            </div>

            {/* Mobile Blotter Card View */}
            <div className="md:hidden divide-y divide-slate-800/80">
              {openOrders.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  No open paper positions. Stage one from the Daily Signal Scanner or click "Stage Paper Trade".
                </div>
              ) : (
                openOrders.map((po) => (
                  <div key={`m-po-${po.id}`} className="p-4 space-y-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenSymbolChart?.(po.symbol)}
                        className="text-left min-w-0 cursor-pointer"
                      >
                        <span className="font-mono text-sm font-semibold text-blue-300">{po.symbol}</span>
                        <span className="text-slate-500 mx-1.5">·</span>
                        <span className="text-slate-400 uppercase">
                          {po.direction} {fmtQty(po.shares)} {isCryptoSymbol(po.symbol) ? 'units' : 'sh'}
                        </span>
                        <p className="text-slate-300 mt-0.5 truncate">{po.strategy_name}</p>
                      </button>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <p className={`text-sm font-semibold ${po.unrealized_pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {fmtSignedCurrency(po.unrealized_pnl)}
                        </p>
                        <p className="text-[11px] text-slate-500">{po.entry_date}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 p-2.5 rounded-lg bg-[#0B0F17] border border-slate-800 font-mono tabular-nums text-[11px]">
                      <div>
                        <span className="text-slate-500 block font-sans">Entry</span>
                        <span className="text-slate-200">{fmtPrice(po.entry_price)}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block font-sans">Mark</span>
                        <span className="text-slate-100 block">{fmtPrice(po.current_price)}</span>
                        {po.mark_source && (
                          <span className="text-[10px] font-sans text-slate-500 block truncate">{po.mark_source}</span>
                        )}
                      </div>
                      <div>
                        <span className="text-slate-500 block font-sans">Stop</span>
                        {editingStopId === po.id ? (
                          <div className="flex items-center gap-1 mt-0.5">
                            <input
                              type="number"
                              step="any"
                              value={editingStopVal}
                              onChange={(e) => setEditingStopVal(Number(e.target.value))}
                              className="w-16 h-7 px-1.5 rounded bg-[#111827] border border-blue-500 text-slate-100"
                            />
                            <button
                              type="button"
                              onClick={() => updateStopMutation.mutate({ id: po.id, stop_price: editingStopVal })}
                              className="h-7 px-1.5 rounded bg-blue-600 text-white cursor-pointer"
                            >
                              OK
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingStopId(po.id);
                              setEditingStopVal(po.stop_price);
                            }}
                            className="text-blue-300 underline decoration-dotted cursor-pointer"
                          >
                            {fmtPrice(po.stop_price)}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setClosingOrder(po);
                          setCloseExitPrice(po.current_price);
                          setCloseNotes(`Closed ${po.symbol} paper position from blotter.`);
                        }}
                        className="flex-1 min-h-[42px] px-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-700/60 text-emerald-200 text-xs font-medium cursor-pointer"
                      >
                        <BookCheck className="w-4 h-4" />
                        <span>Close → Journal</span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete paper position ${po.symbol}`}
                        onClick={() => deleteOrderMutation.mutate(po.id)}
                        className="min-w-[42px] min-h-[42px] inline-flex items-center justify-center rounded-lg border border-slate-700 text-slate-400 hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-xs text-slate-400">
                    <th className="py-3 px-5 font-medium">Symbol</th>
                    <th className="py-3 px-3 font-medium">Strategy</th>
                    <th className="py-3 px-3 font-medium text-right">Qty</th>
                    <th className="py-3 px-3 font-medium text-right">Entry</th>
                    <th className="py-3 px-3 font-medium text-right">Mark</th>
                    <th className="py-3 px-3 font-medium text-right">Stop Loss</th>
                    <th className="py-3 px-3 font-medium text-right">Unrealized P&L</th>
                    <th className="py-3 px-5 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-xs">
                  {openOrders.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-8 text-center text-slate-400">
                        No open paper positions. Stage one from the Daily Signal Scanner or click "Stage Paper Trade".
                      </td>
                    </tr>
                  ) : (
                    openOrders.map((po) => (
                      <tr key={po.id} className="hover:bg-slate-800/30">
                        <td className="py-3 px-5">
                          <button
                            type="button"
                            onClick={() => onOpenSymbolChart?.(po.symbol)}
                            className="font-mono font-semibold text-slate-100 hover:text-blue-300 cursor-pointer"
                          >
                            {po.symbol}
                          </button>
                          <span className="block text-[11px] text-slate-500">
                            {po.direction.toUpperCase()} · {po.entry_date}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-slate-300">{po.strategy_name}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-200">{fmtQty(po.shares)}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">
                          {fmtPrice(po.entry_price)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-100">
                          <div>{fmtPrice(po.current_price)}</div>
                          {po.mark_source && (
                            <div className="text-[10px] font-sans text-slate-500 truncate max-w-[140px] ml-auto">
                              {po.mark_source}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {editingStopId === po.id ? (
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="number"
                                step="any"
                                value={editingStopVal}
                                onChange={(e) => setEditingStopVal(Number(e.target.value))}
                                className="w-24 h-7 px-2 rounded bg-[#0B0F17] border border-blue-500 text-xs text-slate-100"
                              />
                              <button
                                type="button"
                                onClick={() => updateStopMutation.mutate({ id: po.id, stop_price: editingStopVal })}
                                className="h-7 px-2 rounded bg-blue-600 text-white text-[11px] cursor-pointer"
                              >
                                Save
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingStopId(po.id);
                                setEditingStopVal(po.stop_price);
                              }}
                              title="Click to trail stop loss"
                              className="text-slate-300 hover:text-blue-300 underline decoration-dotted cursor-pointer"
                            >
                              {fmtPrice(po.stop_price)}
                            </button>
                          )}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono tabular-nums font-semibold ${
                            po.unrealized_pnl >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {fmtSignedCurrency(po.unrealized_pnl)}
                        </td>
                        <td className="py-3 px-5 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setClosingOrder(po);
                                setCloseExitPrice(po.current_price);
                                setCloseNotes(`Closed ${po.symbol} paper position from blotter.`);
                              }}
                              className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-700/60 text-emerald-200 text-[11px] font-medium cursor-pointer whitespace-nowrap"
                            >
                              <BookCheck className="w-3.5 h-3.5" />
                              <span>Close → Journal</span>
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete paper position ${po.symbol}`}
                              onClick={() => deleteOrderMutation.mutate(po.id)}
                              className="p-1.5 text-slate-500 hover:text-red-400 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {closingOrder && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
              <div className="w-full max-w-md rounded-xl bg-[#111827] border border-slate-700 p-5 space-y-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-100">
                    Close {closingOrder.symbol} & Log to Trade Journal
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Entry {fmtPrice(closingOrder.entry_price)} · {fmtQty(closingOrder.shares)}{' '}
                    {isCryptoSymbol(closingOrder.symbol) ? 'units' : 'sh'} · Stop {fmtPrice(closingOrder.stop_price)}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="close-exit" className="block text-xs text-slate-400 mb-1">Exit Price ($)</label>
                    <input
                      id="close-exit"
                      type="number"
                      step="any"
                      value={closeExitPrice}
                      onChange={(e) => setCloseExitPrice(Number(e.target.value))}
                      className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-sm text-slate-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="close-emo" className="block text-xs text-slate-400 mb-1">Execution State</label>
                    <select
                      id="close-emo"
                      value={closeEmotion}
                      onChange={(e) => setCloseEmotion(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100"
                    >
                      <option value="Disciplined">Disciplined</option>
                      <option value="Calm">Calm</option>
                      <option value="Cautious">Cautious</option>
                      <option value="Impatient">Impatient</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label htmlFor="close-notes" className="block text-xs text-slate-400 mb-1">Review Notes</label>
                  <textarea
                    id="close-notes"
                    rows={3}
                    value={closeNotes}
                    onChange={(e) => setCloseNotes(e.target.value)}
                    className="w-full p-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setClosingOrder(null)}
                    className="h-9 px-3.5 rounded-lg border border-slate-700 text-xs text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={closeToJournalMutation.isPending}
                    onClick={() => closeToJournalMutation.mutate()}
                    className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                  >
                    {closeToJournalMutation.isPending ? 'Logging...' : 'Confirm Close & Log'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CORRELATION MATRIX */}
      {activeTab === 'correlation' && (
        <div className="space-y-4">
          <div className="p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Network className="w-4 h-4 text-blue-400" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    Portfolio Return Correlation Matrix ({lookback}-Day Window)
                  </h2>
                  <p className="text-xs text-slate-400">
                    Identify overlapping risk clusters before sizing simultaneous positions across correlated ETFs and stocks.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0B0F17] border border-slate-800">
                {[30, 90, 180].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setLookback(d)}
                    className={`px-2.5 py-1 rounded text-xs font-mono cursor-pointer ${
                      lookback === d ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {d}d
                  </button>
                ))}
              </div>
            </div>

            {correlationQuery.data?.highPairs && correlationQuery.data.highPairs.length > 0 && (
              <div className="p-3.5 rounded-lg bg-amber-950/30 border border-amber-800/60 text-xs text-amber-200 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Concentration Overlap Detected</p>
                  <p className="text-amber-200/80 mt-0.5">
                    High correlation pairs (|r| ≥ 0.75):{' '}
                    {correlationQuery.data.highPairs.slice(0, 6).map((p, idx) => (
                      <span key={`${p.a}-${p.b}`} className="font-mono">
                        {idx > 0 ? ', ' : ''}
                        {p.a}/{p.b} ({p.r > 0 ? '+' : ''}{p.r.toFixed(2)})
                      </span>
                    ))}
                    . Avoid counting correlated trades as independent risk slots.
                  </p>
                </div>
              </div>
            )}

            {correlationQuery.data && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-center font-mono text-xs">
                  <thead>
                    <tr>
                      <th className="py-2 px-3 text-left text-slate-400 font-sans">Symbol</th>
                      {correlationQuery.data.symbols.map((s) => (
                        <th key={s} className="py-2 px-2 text-slate-300 font-semibold">
                          {s}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {correlationQuery.data.symbols.map((rowSym) => (
                      <tr key={rowSym}>
                        <td className="py-2 px-3 text-left font-semibold text-slate-200">{rowSym}</td>
                        {correlationQuery.data!.symbols.map((colSym) => {
                          const r = correlationQuery.data!.matrix[rowSym]?.[colSym] ?? 0;
                          return (
                            <td key={colSym} className="p-1">
                              <div
                                className={`py-2 px-1.5 rounded border tabular-nums ${
                                  rowSym === colSym
                                    ? 'bg-slate-800/50 text-slate-500 border-slate-800'
                                    : corrColor(r)
                                }`}
                              >
                                {rowSym === colSym ? '1.00' : `${r > 0 ? '+' : ''}${r.toFixed(2)}`}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
