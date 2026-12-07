import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Upload, Trash2, CheckCircle2, AlertCircle } from 'lucide-react';
import { apiFetch, fmtCurrency, fmtPct, fmtSignedCurrency } from '../lib/api';

interface JournalTrade {
  id: number;
  symbol: string;
  direction: 'long' | 'short';
  entry_time: string;
  exit_time: string | null;
  planned_entry: number;
  actual_entry: number;
  planned_exit: number | null;
  actual_exit: number | null;
  planned_qty: number;
  actual_qty: number;
  stop_price: number;
  target_price: number | null;
  strategy_name: string;
  setup_tag: string;
  notes: string;
  emotions: string;
  mistakes: string[];
  realized_pnl: number;
  r_multiple: number;
}

interface JournalSummary {
  totalTrades: number;
  closedTrades: number;
  realizedPnl: number;
  winRatePct: number;
  expectancyR: number;
  maxDrawdownDollar: number;
  avgEntrySlippagePct: number;
  sizeDeviationCount: number;
  recurringMistakes: Array<{ tag: string; count: number }>;
  weeklySummary: string;
}

const MISTAKE_PRESETS = [
  'Chased open slightly',
  'Oversized position',
  'Entered above limit',
  'Moved stop wider',
  'Exited before target',
  'Ignored regime filter',
];

export function TradeJournalPage() {
  const qc = useQueryClient();
  const [showAddForm, setShowAddForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // New trade form state
  const [symbol, setSymbol] = useState('SOXL');
  const [direction, setDirection] = useState<'long' | 'short'>('long');
  const [entryTime, setEntryTime] = useState('2026-12-01 09:35');
  const [exitTime, setExitTime] = useState('2026-12-04 15:45');
  const [plannedEntry, setPlannedEntry] = useState(37.5);
  const [actualEntry, setActualEntry] = useState(37.75);
  const [plannedExit, setPlannedExit] = useState(41.5);
  const [actualExit, setActualExit] = useState(41.2);
  const [plannedQty, setPlannedQty] = useState(60);
  const [actualQty, setActualQty] = useState(60);
  const [stopPrice, setStopPrice] = useState(34.0);
  const [targetPrice, setTargetPrice] = useState(42.0);
  const [strategyName, setStrategyName] = useState('SOXL Stoch RSI + MACD Swing');
  const [setupTag, setSetupTag] = useState('Stoch RSI Reversal');
  const [emotions, setEmotions] = useState('Disciplined');
  const [selectedMistakes, setSelectedMistakes] = useState<string[]>([]);
  const [notes, setNotes] = useState('');

  const [csvText, setCsvText] = useState(
    'symbol,direction,entry_time,exit_time,planned_entry,actual_entry,actual_exit,actual_qty,stop_price,strategy_name,setup_tag,emotions,notes\nQQQ,long,2026-11-20 09:32,2026-11-26 15:20,492.0,492.4,504.8,12,475.0,QQQ Bollinger Oversold Reversion,RSI Dip,Calm,Executed cleanly'
  );

  const journalQuery = useQuery({
    queryKey: ['journal-trades'],
    queryFn: () => apiFetch<{ trades: JournalTrade[]; summary: JournalSummary }>('/api/journal/trades'),
  });

  const addMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/journal/trades', {
        method: 'POST',
        body: JSON.stringify({
          symbol: symbol.trim().toUpperCase(),
          direction,
          entry_time: entryTime,
          exit_time: exitTime || null,
          planned_entry: plannedEntry,
          actual_entry: actualEntry,
          planned_exit: plannedExit || null,
          actual_exit: actualExit || null,
          planned_qty: plannedQty,
          actual_qty: actualQty,
          stop_price: stopPrice,
          target_price: targetPrice || null,
          strategy_name: strategyName,
          setup_tag: setupTag,
          emotions,
          mistakes: selectedMistakes,
          notes,
        }),
      }),
    onSuccess: () => {
      setShowAddForm(false);
      setNotes('');
      setSelectedMistakes([]);
      setFeedback({ ok: true, text: 'Logged trade and recalculated realized R-multiple & weekly summary.' });
      qc.invalidateQueries({ queryKey: ['journal-trades'] });
    },
    onError: (err) => setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to save trade.' }),
  });

  const importMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ imported: number }>('/api/journal/import', {
        method: 'POST',
        body: JSON.stringify({ csvText }),
      }),
    onSuccess: (res) => {
      setShowImport(false);
      setFeedback({ ok: true, text: `Imported ${res.imported} trade(s) from CSV.` });
      qc.invalidateQueries({ queryKey: ['journal-trades'] });
    },
    onError: (err) => setFeedback({ ok: false, text: err instanceof Error ? err.message : 'CSV import failed.' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/journal/trades/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['journal-trades'] });
    },
  });

  const trades = journalQuery.data?.trades ?? [];
  const summary = journalQuery.data?.summary;

  const toggleMistake = (tag: string) => {
    setSelectedMistakes((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
            Trade Journal & Execution Review
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Compare planned versus actual entries, exits, and sizing; audit execution drift and recurring mistakes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setShowAddForm((v) => !v);
              setShowImport(false);
            }}
            className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Log Trade</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowImport((v) => !v);
              setShowAddForm(false);
            }}
            className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import CSV</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex items-center gap-2 p-3.5 rounded-xl border text-xs ${
            feedback.ok
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
              : 'bg-red-950/40 border-red-800/60 text-red-200'
          }`}
        >
          {feedback.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertCircle className="w-4 h-4 text-red-400" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Summary KPIs + Weekly Review */}
      {summary && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Realized P&L</p>
              <p
                className={`mt-1.5 text-xl font-semibold font-mono tabular-nums ${
                  summary.realizedPnl >= 0 ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {fmtSignedCurrency(summary.realizedPnl)}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Win Rate / Expectancy</p>
              <p className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-slate-100">
                {fmtPct(summary.winRatePct, 1)} <span className="text-sm text-slate-400">/ {summary.expectancyR.toFixed(2)}R</span>
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Journal Max Drawdown</p>
              <p className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-red-400">
                -{fmtCurrency(summary.maxDrawdownDollar)}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Planned vs Actual Entry Drift</p>
              <p className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-amber-300">
                {fmtPct(summary.avgEntrySlippagePct, 2)}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Sizing Deviations</p>
              <p className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-slate-100">
                {summary.sizeDeviationCount} <span className="text-xs font-sans text-slate-400">of {summary.totalTrades}</span>
              </p>
            </div>
          </div>

          <div className="p-5 rounded-xl bg-[#111827] border border-slate-800 grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8">
              <h2 className="text-sm font-semibold text-slate-100">Weekly Review Summary</h2>
              <p className="mt-2 text-sm text-slate-300 leading-relaxed">{summary.weeklySummary}</p>
            </div>
            <div className="lg:col-span-4 lg:border-l lg:border-slate-800 lg:pl-6">
              <h3 className="text-sm font-semibold text-slate-100">Recurring Mistake Frequency</h3>
              {summary.recurringMistakes.length === 0 ? (
                <p className="mt-2 text-xs text-emerald-400">No execution mistakes tagged.</p>
              ) : (
                <ul className="mt-2 space-y-1.5 text-xs">
                  {summary.recurringMistakes.slice(0, 5).map((m) => (
                    <li key={m.tag} className="flex items-center justify-between text-slate-300">
                      <span>{m.tag}</span>
                      <span className="font-mono tabular-nums text-amber-300">{m.count}×</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}

      {/* Add Trade Form */}
      {showAddForm && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addMutation.mutate();
          }}
          className="p-5 rounded-xl bg-[#111827] border border-blue-800/60 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Log Planned vs Actual Trade</h2>
            <button type="button" onClick={() => setShowAddForm(false)} className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer">
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label htmlFor="jt-sym" className="block text-slate-400 mb-1">Symbol</label>
              <input id="jt-sym" required value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-dir" className="block text-slate-400 mb-1">Direction</label>
              <select id="jt-dir" value={direction} onChange={(e) => setDirection(e.target.value as any)} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 text-slate-100">
                <option value="long">Long</option>
                <option value="short">Short</option>
              </select>
            </div>
            <div>
              <label htmlFor="jt-entry-time" className="block text-slate-400 mb-1">Entry Time</label>
              <input id="jt-entry-time" required value={entryTime} onChange={(e) => setEntryTime(e.target.value)} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-exit-time" className="block text-slate-400 mb-1">Exit Time</label>
              <input id="jt-exit-time" value={exitTime} onChange={(e) => setExitTime(e.target.value)} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-pe" className="block text-slate-400 mb-1">Planned Entry ($)</label>
              <input id="jt-pe" type="number" step={0.01} required value={plannedEntry} onChange={(e) => setPlannedEntry(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-ae" className="block text-slate-400 mb-1">Actual Entry ($)</label>
              <input id="jt-ae" type="number" step={0.01} required value={actualEntry} onChange={(e) => setActualEntry(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-px" className="block text-slate-400 mb-1">Planned Exit ($)</label>
              <input id="jt-px" type="number" step={0.01} value={plannedExit} onChange={(e) => setPlannedExit(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-ax" className="block text-slate-400 mb-1">Actual Exit ($)</label>
              <input id="jt-ax" type="number" step={0.01} value={actualExit} onChange={(e) => setActualExit(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-pq" className="block text-slate-400 mb-1">Planned Shares</label>
              <input id="jt-pq" type="number" required value={plannedQty} onChange={(e) => setPlannedQty(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-aq" className="block text-slate-400 mb-1">Actual Shares</label>
              <input id="jt-aq" type="number" required value={actualQty} onChange={(e) => setActualQty(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-stop" className="block text-slate-400 mb-1">Stop Loss ($)</label>
              <input id="jt-stop" type="number" step={0.01} required value={stopPrice} onChange={(e) => setStopPrice(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-target" className="block text-slate-400 mb-1">Target ($)</label>
              <input id="jt-target" type="number" step={0.01} value={targetPrice} onChange={(e) => setTargetPrice(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label htmlFor="jt-strat" className="block text-slate-400 mb-1">Strategy</label>
              <input id="jt-strat" value={strategyName} onChange={(e) => setStrategyName(e.target.value)} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-setup" className="block text-slate-400 mb-1">Setup Tag</label>
              <input id="jt-setup" value={setupTag} onChange={(e) => setSetupTag(e.target.value)} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 text-slate-100" />
            </div>
            <div>
              <label htmlFor="jt-emo" className="block text-slate-400 mb-1">Emotional State</label>
              <select id="jt-emo" value={emotions} onChange={(e) => setEmotions(e.target.value)} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 text-slate-100">
                <option value="Disciplined">Disciplined</option>
                <option value="Calm">Calm</option>
                <option value="Hesitant">Hesitant</option>
                <option value="FOMO">FOMO</option>
                <option value="Impatient">Impatient</option>
              </select>
            </div>
          </div>

          <div className="text-xs">
            <p className="text-slate-400 mb-1.5">Tag Execution Mistakes (optional)</p>
            <div className="flex flex-wrap gap-2">
              {MISTAKE_PRESETS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => toggleMistake(m)}
                  className={`h-8 px-2.5 rounded border text-xs cursor-pointer ${
                    selectedMistakes.includes(m)
                      ? 'bg-amber-600/25 border-amber-500 text-amber-200'
                      : 'bg-[#0B0F17] border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="jt-notes" className="block text-xs text-slate-400 mb-1">Execution Notes</label>
            <textarea id="jt-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What matched the plan? What slipped?" className="w-full p-2.5 rounded bg-[#0B0F17] border border-slate-700 text-xs text-slate-100" />
          </div>

          <button type="submit" disabled={addMutation.isPending} className="h-10 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer">
            Save Trade Entry
          </button>
        </form>
      )}

      {/* CSV Import Box */}
      {showImport && (
        <div className="p-5 rounded-xl bg-[#111827] border border-slate-700 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Import Journal Trades from CSV</h2>
            <button type="button" onClick={() => setShowImport(false)} className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer">
              Close
            </button>
          </div>
          <textarea
            rows={4}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            aria-label="Trade journal CSV input"
            className="w-full p-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-200"
          />
          <button
            type="button"
            disabled={importMutation.isPending}
            onClick={() => importMutation.mutate()}
            className="h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
          >
            Import Rows
          </button>
        </div>
      )}

      {/* Trade Journal Ledger */}
      <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800">
          <h2 className="text-sm font-semibold text-slate-100">Recorded Trades ({trades.length})</h2>
        </div>

        {trades.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            No journal entries yet. Log your first trade or import a broker CSV above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-3 px-4 font-medium">Trade</th>
                  <th className="py-3 px-3 font-medium">Planned vs Actual Entry</th>
                  <th className="py-3 px-3 font-medium">Planned vs Actual Exit</th>
                  <th className="py-3 px-3 text-right font-medium">Qty (P/A)</th>
                  <th className="py-3 px-3 text-right font-medium">Realized P&L</th>
                  <th className="py-3 px-3 text-right font-medium">R-Mult</th>
                  <th className="py-3 px-3 font-medium">Psychology & Mistakes</th>
                  <th className="py-3 px-4 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {trades.map((t) => {
                  const entrySlip = ((t.actual_entry - t.planned_entry) / Math.max(0.01, t.planned_entry)) * 100;
                  return (
                    <tr key={t.id} className="hover:bg-slate-800/25 align-top">
                      <td className="py-3 px-4">
                        <p className="font-mono font-semibold text-slate-100">
                          {t.symbol} <span className="font-sans font-normal text-slate-400">· {t.direction}</span>
                        </p>
                        <p className="text-[11px] text-slate-400 mt-0.5">{t.strategy_name}</p>
                        <p className="text-[11px] font-mono text-slate-500 mt-0.5">{t.entry_time}</p>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                        <p className="text-slate-200">
                          {fmtCurrency(t.planned_entry)} → {fmtCurrency(t.actual_entry)}
                        </p>
                        <p className={`text-[11px] ${Math.abs(entrySlip) > 0.5 ? 'text-amber-400' : 'text-slate-500'}`}>
                          Drift {fmtPct(entrySlip, 2, true)} · Stop {fmtCurrency(t.stop_price)}
                        </p>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap text-slate-300">
                        {t.actual_exit != null ? (
                          <>
                            <p>
                              {t.planned_exit != null ? fmtCurrency(t.planned_exit) : '—'} → {fmtCurrency(t.actual_exit)}
                            </p>
                            <p className="text-[11px] text-slate-500">{t.exit_time || 'Closed'}</p>
                          </>
                        ) : (
                          <span className="text-blue-400">Open</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                        {t.planned_qty} /{' '}
                        <span className={t.actual_qty !== t.planned_qty ? 'text-amber-400 font-semibold' : ''}>
                          {t.actual_qty}
                        </span>
                      </td>
                      <td
                        className={`py-3 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                          t.realized_pnl >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {fmtSignedCurrency(t.realized_pnl)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-200">
                        {t.r_multiple.toFixed(2)}R
                      </td>
                      <td className="py-3 px-3 max-w-[240px]">
                        <p className="text-slate-200">
                          {t.emotions}
                          {t.mistakes.length > 0 && (
                            <span className="text-amber-300"> · {t.mistakes.join(', ')}</span>
                          )}
                        </p>
                        {t.notes && <p className="text-[11px] text-slate-400 mt-1 line-clamp-2">{t.notes}</p>}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => deleteMutation.mutate(t.id)}
                          aria-label={`Delete journal trade ${t.symbol}`}
                          className="p-1.5 text-slate-500 hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
