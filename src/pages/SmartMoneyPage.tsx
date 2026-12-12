import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Database,
  ExternalLink,
  History,
  Play,
  RefreshCw,
  ShieldCheck,
  Waves,
} from 'lucide-react';
import { apiFetch, fmtCurrency, fmtPct } from '../lib/api';
import {
  buildTerminalWorkspaceUrl,
  dateStringToEpochSeconds,
  getConfiguredTerminalWebUrl,
} from '../lib/researchRouting';

interface SnapshotMeta {
  id: number;
  snapshot_key: string;
  source_system: string;
  source_digest: string;
  algorithm_version: string;
  wallet_count: number;
  signal_count: number;
  history_count: number;
  missing_availability_count: number;
  has_unknown_availability: boolean;
  date_start: string | null;
  date_end: string | null;
  coverage_meta_json?: string;
  imported_at: string;
}

interface SnapshotBacktestResult {
  snapshotId: number;
  snapshotKey: string;
  sourceDigest: string;
  algorithmVersion: string;
  symbol: string;
  networkCallsAttempted: number;
  unbiasedValidationEligible: boolean;
  coverageStatus: 'COMPLETE' | 'INCOMPLETE_GAPS' | 'UNKNOWN_AVAILABILITY';
  availabilityWarning: string | null;
  provenanceClass: string;
  isDemoRun: boolean;
  reproducibilityHash: string;
  coverage: {
    dateStart: string | null;
    dateEnd: string | null;
    dateGapCount: number;
    maxRevision: number;
  };
  pointInTimeAudit: {
    barsEvaluated: number;
    excludedFutureObservations: number;
    excludedUnknownAvailability: number;
  };
  metrics: {
    initialCapital: number;
    finalEquity: number;
    totalReturnPct: number;
    maxDrawdownPct: number;
    totalTrades: number;
    winRatePct: number;
  };
  trades: Array<{
    entryDate: string;
    exitDate: string;
    entryPrice: number;
    exitPrice: number;
    returnPct: number;
    netPnl: number;
    entryScore: number;
    exitReason: string;
  }>;
}

interface SmartMoneyPageProps {
  initialSnapshotId?: number | null;
  terminalWebUrl?: string | null;
  onSelectSnapshot?: (snapshotId: number | null) => void;
  onOpenSymbolChart: (symbol: string) => void;
  onOpenBlotter?: () => void;
}

export function SmartMoneyPage({
  initialSnapshotId,
  terminalWebUrl,
  onSelectSnapshot,
  onOpenSymbolChart,
  onOpenBlotter,
}: SmartMoneyPageProps) {
  const qc = useQueryClient();
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<number | null>(initialSnapshotId ?? null);
  const [importKey, setImportKey] = useState(`term_snap_${new Date().toISOString().slice(0, 10)}`);
  const [symbol, setSymbol] = useState('BTC-USD');
  const [initialCapital, setInitialCapital] = useState(25000);
  const [minScoreToEnter, setMinScoreToEnter] = useState(20);
  const [exitScoreThreshold, setExitScoreThreshold] = useState(0);
  const [allowIncompleteAvailability, setAllowIncompleteAvailability] = useState(false);
  const [allowIncompleteCoverage, setAllowIncompleteCoverage] = useState(false);
  const [allowDemoData, setAllowDemoData] = useState(false);
  const [backtestResult, setBacktestResult] = useState<SnapshotBacktestResult | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const resolvedTerminalUrl = getConfiguredTerminalWebUrl(terminalWebUrl);
  const terminalSmartMoneyLink = buildTerminalWorkspaceUrl(resolvedTerminalUrl, {
    view: 'smart-money',
    instrumentId: symbol,
    returnTo: selectedSnapshotId
      ? `/research/smart-money/snapshots/${selectedSnapshotId}`
      : '/research/smart-money',
  });

  useEffect(() => {
    if (initialSnapshotId != null && initialSnapshotId !== selectedSnapshotId) {
      setSelectedSnapshotId(initialSnapshotId);
    }
  }, [initialSnapshotId]);

  const { data: snapshotsData, isLoading: loadingSnaps, refetch } = useQuery({
    queryKey: ['smart-money-snapshots'],
    queryFn: () => apiFetch<{ snapshots: SnapshotMeta[] }>('/api/smart-money/snapshots'),
  });

  const snapshots = snapshotsData?.snapshots ?? [];
  const activeSnapshot = useMemo(
    () => snapshots.find((s) => s.id === selectedSnapshotId) ?? snapshots[0] ?? null,
    [snapshots, selectedSnapshotId]
  );

  useEffect(() => {
    if (!selectedSnapshotId && snapshots.length > 0) {
      setSelectedSnapshotId(snapshots[0].id);
    }
  }, [snapshots, selectedSnapshotId]);

  const selectSnapshot = (id: number) => {
    setSelectedSnapshotId(id);
    setBacktestResult(null);
    setStatusError(null);
    onSelectSnapshot?.(id);
  };

  const importFromTerminalMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ snapshot: SnapshotMeta }>('/api/smart-money/snapshots/import-from-terminal', {
        method: 'POST',
        body: JSON.stringify({ snapshotKey: importKey.trim() }),
      }),
    onSuccess: (res) => {
      setStatusError(null);
      qc.invalidateQueries({ queryKey: ['smart-money-snapshots'] });
      if (res.snapshot?.id) {
        selectSnapshot(res.snapshot.id);
      }
    },
    onError: (err: Error) => {
      setStatusError(err.message);
    },
  });

  const runBacktestMutation = useMutation({
    mutationFn: (snapId: number) =>
      apiFetch<SnapshotBacktestResult>(`/api/smart-money/snapshots/${snapId}/backtest`, {
        method: 'POST',
        body: JSON.stringify({
          symbol: symbol.trim().toUpperCase(),
          initialCapital,
          minScoreToEnter,
          exitScoreThreshold,
          allowIncompleteAvailability,
          allowIncompleteCoverage,
          allowDemoData,
        }),
      }),
    onSuccess: (res) => {
      setStatusError(null);
      setBacktestResult(res);
    },
    onError: (err: Error) => {
      setStatusError(err.message);
    },
  });

  return (
    <div className="space-y-6">
      {/* Header & Live Terminal Handoff */}
      <div className="rounded-xl bg-[#111827] border border-slate-800 p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-blue-400 text-xs font-medium uppercase tracking-wider">
            <Waves className="w-4 h-4" />
            <span>Historical Smart Money Research Adapter</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
            Smart Money Point-in-Time Lab
          </h1>
          <p className="text-sm text-slate-400 max-w-2xl">
            Live wallet collectors, whale tape, and real-time alerts now live in <strong className="text-slate-200">Terminal</strong>.
            StratLab Pro runs reproducible, zero-lookahead historical backtests exclusively on frozen immutable snapshots filtered by{' '}
            <code className="text-xs text-blue-300">available_at &lt;= decisionTime</code> — completely independent of Terminal uptime.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {terminalSmartMoneyLink ? (
            <a
              href={terminalSmartMoneyLink}
              target="_blank"
              rel="noopener noreferrer"
              className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium transition-colors"
            >
              <span>Open Live Smart Money in Terminal</span>
              <ExternalLink className="w-4 h-4" />
            </a>
          ) : (
            <div className="px-3.5 py-2 rounded-lg bg-slate-900/90 border border-slate-700/80 text-xs text-slate-400">
              Set <code className="text-slate-200">TERMINAL_WEB_URL</code> to enable direct Terminal handoff links.
            </div>
          )}
          {onOpenBlotter && (
            <button
              type="button"
              onClick={onOpenBlotter}
              className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition-colors cursor-pointer"
            >
              <span>Paper Blotter</span>
              <ArrowUpRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {statusError && (
        <div className="rounded-lg bg-amber-950/50 border border-amber-700/70 px-4 py-3 text-sm text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <span>{statusError}</span>
        </div>
      )}

      {/* Snapshot Library + Authenticated Terminal Import */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-5 rounded-xl bg-[#111827] border border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-blue-400" />
              <h2 className="text-base font-semibold text-slate-100">Immutable Signal Snapshots</h2>
            </div>
            <button
              type="button"
              onClick={() => refetch()}
              className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>

          <div className="p-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 space-y-2.5">
            <label className="block text-xs font-medium text-slate-300">
              Capture Snapshot from Terminal Export
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={importKey}
                onChange={(e) => setImportKey(e.target.value)}
                placeholder="snapshot_key_v1"
                className="flex-1 h-9 px-3 rounded-lg bg-[#111827] border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                disabled={importFromTerminalMutation.isPending || !importKey.trim()}
                onClick={() => importFromTerminalMutation.mutate()}
                className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                {importFromTerminalMutation.isPending ? 'Importing…' : 'Import'}
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              Uses server-side <code className="text-slate-400">TERMINAL_BASE_URL</code> &amp;{' '}
              <code className="text-slate-400">TERMINAL_EXPORT_TOKEN</code>. Existing snapshots stay runnable offline even if Terminal is down.
            </p>
          </div>

          {loadingSnaps ? (
            <p className="text-sm text-slate-400">Loading snapshots…</p>
          ) : snapshots.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-700 p-5 text-center space-y-1.5">
              <History className="w-6 h-6 text-slate-500 mx-auto" />
              <p className="text-sm font-medium text-slate-300">No immutable snapshots captured yet</p>
              <p className="text-xs text-slate-500">
                Import a verified Terminal export above or POST a signed bundle to{' '}
                <code className="text-slate-400">/api/smart-money/snapshots/import</code>.
              </p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
              {snapshots.map((snap) => {
                const selected = activeSnapshot?.id === snap.id;
                let dateGapCount = 0;
                try {
                  const meta = snap.coverage_meta_json ? JSON.parse(snap.coverage_meta_json) : null;
                  dateGapCount = Number(meta?.dateGapCount ?? 0);
                } catch {
                  dateGapCount = 0;
                }
                return (
                  <button
                    key={snap.id}
                    type="button"
                    onClick={() => selectSnapshot(snap.id)}
                    className={`w-full text-left p-3.5 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                      selected
                        ? 'bg-blue-600/15 border-blue-500/60'
                        : 'bg-[#0B0F17] border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-100 truncate">{snap.snapshot_key}</span>
                      <span className="text-[11px] font-mono text-slate-400">#{snap.id}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                      <span>{snap.wallet_count} wallets</span>
                      <span>{snap.signal_count} signals</span>
                      <span>{snap.history_count} daily rows</span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono">
                      <span>
                        {snap.date_start || 'n/a'} → {snap.date_end || 'n/a'}
                      </span>
                      <span>{snap.source_digest.slice(0, 10)}…</span>
                    </div>
                    {(snap.has_unknown_availability || dateGapCount > 0) && (
                      <p className="text-[11px] text-amber-400">
                        {snap.has_unknown_availability
                          ? `${snap.missing_availability_count} rows missing available_at`
                          : `${dateGapCount} date coverage gap(s) detected`}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Point-in-Time Historical Backtest Runner */}
        <section className="lg:col-span-7 rounded-xl bg-[#111827] border border-slate-800 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <h2 className="text-base font-semibold text-slate-100">
                Offline Point-in-Time Snapshot Backtest
              </h2>
            </div>
            {activeSnapshot && (
              <span className="text-xs font-mono text-slate-400">
                algo {activeSnapshot.algorithm_version} • digest {activeSnapshot.source_digest.slice(0, 12)}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Symbol</label>
              <input
                type="text"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                className="w-full h-9 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Capital ($)</label>
              <input
                type="number"
                value={initialCapital}
                onChange={(e) => setInitialCapital(Number(e.target.value) || 25000)}
                className="w-full h-9 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Min Entry Score</label>
              <input
                type="number"
                value={minScoreToEnter}
                onChange={(e) => setMinScoreToEnter(Number(e.target.value))}
                className="w-full h-9 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Exit Score</label>
              <input
                type="number"
                value={exitScoreThreshold}
                onChange={(e) => setExitScoreThreshold(Number(e.target.value))}
                className="w-full h-9 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={allowIncompleteAvailability}
                onChange={(e) => setAllowIncompleteAvailability(e.target.checked)}
              />
              <span>Opt-in unknown availability (warn)</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={allowIncompleteCoverage}
                onChange={(e) => setAllowIncompleteCoverage(e.target.checked)}
              />
              <span>Opt-in date gaps (warn)</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={allowDemoData}
                onChange={(e) => setAllowDemoData(e.target.checked)}
              />
              <span>Allow demo price bars</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={!activeSnapshot || runBacktestMutation.isPending}
              onClick={() => activeSnapshot && runBacktestMutation.mutate(activeSnapshot.id)}
              className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-medium cursor-pointer"
            >
              <Play className="w-4 h-4" />
              <span>{runBacktestMutation.isPending ? 'Evaluating Snapshot…' : 'Run Point-in-Time Backtest'}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenSymbolChart(symbol)}
              className="h-10 px-3.5 inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm cursor-pointer"
            >
              <span>Inspect {symbol} Dataset</span>
              <ArrowUpRight className="w-4 h-4" />
            </button>
          </div>

          {backtestResult && (
            <div className="space-y-4 pt-3 border-t border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  {backtestResult.unbiasedValidationEligible ? (
                    <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                      <CheckCircle2 className="w-4 h-4" />
                      Unbiased Validation Eligible
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
                      <AlertTriangle className="w-4 h-4" />
                      Not Eligible for Unbiased Claims ({backtestResult.coverageStatus})
                    </span>
                  )}
                </div>
                <span className="font-mono text-slate-400">
                  hash {backtestResult.reproducibilityHash.slice(0, 14)} • network calls: {backtestResult.networkCallsAttempted}
                </span>
              </div>

              {backtestResult.availabilityWarning && (
                <p className="text-xs text-amber-300 bg-amber-950/40 border border-amber-800/60 rounded-lg px-3 py-2">
                  {backtestResult.availabilityWarning}
                </p>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-lg bg-[#0B0F17] border border-slate-800">
                  <div className="text-[11px] text-slate-400">Final Equity</div>
                  <div className="text-base font-semibold text-slate-100 mt-0.5">
                    {fmtCurrency(backtestResult.metrics.finalEquity)}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#0B0F17] border border-slate-800">
                  <div className="text-[11px] text-slate-400">Total Return</div>
                  <div className="text-base font-semibold text-slate-100 mt-0.5">
                    {fmtPct(backtestResult.metrics.totalReturnPct)}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#0B0F17] border border-slate-800">
                  <div className="text-[11px] text-slate-400">Max Drawdown</div>
                  <div className="text-base font-semibold text-slate-100 mt-0.5">
                    {fmtPct(backtestResult.metrics.maxDrawdownPct)}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#0B0F17] border border-slate-800">
                  <div className="text-[11px] text-slate-400">Trades / Win Rate</div>
                  <div className="text-base font-semibold text-slate-100 mt-0.5">
                    {backtestResult.metrics.totalTrades} ({backtestResult.metrics.winRatePct}%)
                  </div>
                </div>
              </div>

              <div className="text-xs text-slate-400 flex flex-wrap gap-x-4 gap-y-1">
                <span>Bars evaluated: {backtestResult.pointInTimeAudit.barsEvaluated}</span>
                <span>Excluded future obs: {backtestResult.pointInTimeAudit.excludedFutureObservations}</span>
                <span>Excluded unknown avail: {backtestResult.pointInTimeAudit.excludedUnknownAvailability}</span>
              </div>

              {backtestResult.trades.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-800">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[#0B0F17] text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Entry</th>
                        <th className="px-3 py-2">Exit</th>
                        <th className="px-3 py-2 text-right">Return</th>
                        <th className="px-3 py-2 text-right">Net P&amp;L</th>
                        <th className="px-3 py-2 text-right">Replay</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {backtestResult.trades.map((tr, idx) => {
                        const replayUrl = buildTerminalWorkspaceUrl(resolvedTerminalUrl, {
                          instrumentId: backtestResult.symbol,
                          tf: '1d',
                          atEpochSec: dateStringToEpochSeconds(tr.entryDate),
                          view: 'replay',
                          returnTo: `/research/smart-money/snapshots/${backtestResult.snapshotId}`,
                        });
                        return (
                          <tr key={`${tr.entryDate}-${idx}`} className="text-slate-200">
                            <td className="px-3 py-2 font-mono">{tr.entryDate}</td>
                            <td className="px-3 py-2 font-mono">{tr.exitDate}</td>
                            <td className="px-3 py-2 text-right font-mono">{fmtPct(tr.returnPct)}</td>
                            <td className="px-3 py-2 text-right font-mono">{fmtCurrency(tr.netPnl)}</td>
                            <td className="px-3 py-2 text-right">
                              {replayUrl ? (
                                <a
                                  href={replayUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                                >
                                  <span>Terminal</span>
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onOpenSymbolChart(backtestResult.symbol)}
                                  className="text-slate-400 hover:text-slate-200 cursor-pointer"
                                >
                                  Dataset
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
