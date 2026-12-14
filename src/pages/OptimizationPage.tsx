import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Grid3x3, AlertTriangle, Save, CheckCircle2 } from 'lucide-react';
import { apiFetch, fmtSignedCurrency } from '../lib/api';
import { getDefaultResearchEndDate } from '../lib/researchRouting';
import { MultiSymbolSelector } from '../components/SymbolSelector';
import { hasAnyCryptoSymbol } from '../quant/cryptoUtils';
import type { OptimizationCell, OptimizationResult } from '../quant/types';

const PARAM_OPTIONS = [
  { id: 'stop_loss_pct', label: 'Stop Loss %', defaultRange: '6, 8, 10, 12, 15' },
  { id: 'time_stop_days', label: 'Time Stop (Days)', defaultRange: '8, 12, 15, 20, 25' },
  { id: 'stoch_entry_level', label: 'Stoch RSI Entry Cross', defaultRange: '15, 20, 25, 30, 35' },
  { id: 'ema_period', label: 'EMA Confirmation Period', defaultRange: '5, 9, 13, 18, 21' },
  { id: 'rsi_below', label: 'RSI Entry Threshold', defaultRange: '30, 35, 38, 42, 46' },
];

function parseNumberList(raw: string): number[] {
  return raw
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => !Number.isNaN(n) && n > 0)
    .slice(0, 7);
}

export function OptimizationPage() {
  const qc = useQueryClient();
  const [strategyId, setStrategyId] = useState(1);
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(['SOXL', 'QQQ']);
  const [method, setMethod] = useState<'grid' | 'random'>('grid');
  const [objective, setObjective] = useState<'sharpe' | 'profitFactor' | 'netPnl'>('sharpe');
  const [paramX, setParamX] = useState('stop_loss_pct');
  const [xRangeText, setXRangeText] = useState('6, 8, 10, 12, 15');
  const [paramY, setParamY] = useState('time_stop_days');
  const [yRangeText, setYRangeText] = useState('8, 12, 15, 20, 25');
  const [optResult, setOptResult] = useState<OptimizationResult | null>(null);
  const [selectedCell, setSelectedCell] = useState<OptimizationCell | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [startDate, setStartDate] = useState('2021-01-04');
  const [endDate, setEndDate] = useState(() => getDefaultResearchEndDate());
  const [commission, setCommission] = useState(0.005);
  const [commissionBps, setCommissionBps] = useState(10);
  const [slippageBps, setSlippageBps] = useState(5);

  const strategiesQuery = useQuery({
    queryKey: ['strategies'],
    queryFn: () =>
      apiFetch<{ strategies: Array<{ id: number; name: string; universe: string[]; timeframe?: string; latest_yaml: string }> }>(
        '/api/strategies'
      ),
  });

  const activeStrategy = strategiesQuery.data?.strategies.find((s) => s.id === strategyId) ?? strategiesQuery.data?.strategies[0];

  useEffect(() => {
    if (activeStrategy?.universe?.length) {
      setSelectedSymbols(activeStrategy.universe);
      const isCrypto = hasAnyCryptoSymbol(activeStrategy.universe);
      setSlippageBps(isCrypto ? 10 : 5);
      if (activeStrategy.timeframe === '4h') {
        setStartDate('2025-10-01');
        setEndDate(getDefaultResearchEndDate());
      } else {
        setStartDate('2021-01-04');
        setEndDate(getDefaultResearchEndDate());
      }
    }
  }, [activeStrategy?.id]);

  const hasCrypto = hasAnyCryptoSymbol(selectedSymbols);

  const runOptMutation = useMutation({
    mutationFn: () => {
      const xVals = parseNumberList(xRangeText);
      const yVals = parseNumberList(yRangeText);
      if (xVals.length < 2 || yVals.length < 2) {
        throw new Error('Provide at least 2 numeric values for both X and Y parameter ranges.');
      }
      const syms = selectedSymbols.length > 0 ? selectedSymbols : activeStrategy?.universe ?? ['SOXL', 'QQQ'];
      const cryptoRun = hasAnyCryptoSymbol(syms);
      return apiFetch<{ id: number; result: OptimizationResult }>('/api/optimizations', {
        method: 'POST',
        body: JSON.stringify({
          strategyId: activeStrategy?.id ?? strategyId,
          symbols: syms,
          startDate,
          endDate,
          initialCapital: 25000,
          commissionPerShare: cryptoRun ? 0 : commission,
          commissionBps: cryptoRun ? commissionBps : undefined,
          slippageBps,
          paramXName: paramX,
          xValues: xVals,
          paramYName: paramY,
          yValues: yVals,
          method,
          objective,
          maxSamples: method === 'random' ? 12 : undefined,
        }),
      });
    },
    onSuccess: (res) => {
      setOptResult(res.result);
      setSelectedCell(res.result.stableCandidate);
      setSaveMessage(null);
    },
  });

  const saveCandidateMutation = useMutation({
    mutationFn: (cell: OptimizationCell) => {
      const baseYaml = activeStrategy?.latest_yaml || '';
      const xKey = cell.paramXName.split('.').pop() || cell.paramXName;
      const yKey = cell.paramYName.split('.').pop() || cell.paramYName;
      const updatedYaml = baseYaml
        .replace(new RegExp(`(\\b${xKey}:\\s*)([0-9.]+)`), `$1${cell.paramXValue}`)
        .replace(new RegExp(`(\\b${yKey}:\\s*)([0-9.]+)`), `$1${cell.paramYValue}`);
      return apiFetch<{ versionNumber: number }>(`/api/strategies/${activeStrategy?.id ?? strategyId}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          specYaml: updatedYaml,
          changeNotes: `Optimization candidate (${cell.paramXName}=${cell.paramXValue}, ${cell.paramYName}=${cell.paramYValue}; neighborhood score ${cell.neighborhoodScore})`,
        }),
      });
    },
    onSuccess: (res) => {
      setSaveMessage(`Saved selected candidate parameters as Strategy Version v${res.versionNumber}.`);
      qc.invalidateQueries({ queryKey: ['strategies'] });
    },
  });

  const metricValue = (c: OptimizationCell) =>
    objective === 'sharpe'
      ? c.sharpe.toFixed(2)
      : objective === 'profitFactor'
      ? c.profitFactor.toFixed(2)
      : `$${Math.round(c.netPnl)}`;

  const cellColor = (c: OptimizationCell | undefined) => {
    if (!c) return 'bg-[#0B0F17] text-slate-600 border-slate-800';
    const score = objective === 'sharpe' ? c.sharpe : objective === 'profitFactor' ? c.profitFactor - 1 : c.netPnl / 4000;
    if (score >= 0.9) return 'bg-emerald-500/30 text-emerald-100 border-emerald-500/40';
    if (score >= 0.4) return 'bg-emerald-500/15 text-emerald-200 border-emerald-700/40';
    if (score >= 0) return 'bg-slate-800/80 text-slate-200 border-slate-700';
    return 'bg-red-500/20 text-red-200 border-red-800/50';
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
          Parameter Optimization & Stability Heatmap
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Sweep parameter neighborhoods on development history (excluding final holdout) to identify broad, resilient plateaus.
        </p>
      </div>

      {/* Config Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runOptMutation.mutate();
        }}
        className="p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="opt-strategy" className="block text-xs font-medium text-slate-400 mb-1.5">
              Strategy
            </label>
            <select
              id="opt-strategy"
              value={activeStrategy?.id ?? strategyId}
              onChange={(e) => setStrategyId(Number(e.target.value))}
              className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
            >
              {(strategiesQuery.data?.strategies ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="opt-method" className="block text-xs font-medium text-slate-400 mb-1.5">
              Search Method
            </label>
            <select
              id="opt-method"
              value={method}
              onChange={(e) => setMethod(e.target.value as 'grid' | 'random')}
              className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
            >
              <option value="grid">Full Grid Search</option>
              <option value="random">Randomized Search (12 samples)</option>
            </select>
          </div>

          <div>
            <label htmlFor="opt-objective" className="block text-xs font-medium text-slate-400 mb-1.5">
              Heatmap Objective
            </label>
            <select
              id="opt-objective"
              value={objective}
              onChange={(e) => setObjective(e.target.value as any)}
              className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
            >
              <option value="sharpe">Sharpe Ratio</option>
              <option value="profitFactor">Profit Factor</option>
              <option value="netPnl">Net P&L ($)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="opt-px" className="block text-xs font-medium text-slate-400 mb-1.5">
                X-Axis Parameter
              </label>
              <select
                id="opt-px"
                value={paramX}
                onChange={(e) => {
                  setParamX(e.target.value);
                  const found = PARAM_OPTIONS.find((p) => p.id === e.target.value);
                  if (found) setXRangeText(found.defaultRange);
                }}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100"
              >
                {PARAM_OPTIONS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="opt-xr" className="block text-xs font-medium text-slate-400 mb-1.5">
                X Values (comma-separated)
              </label>
              <input
                id="opt-xr"
                type="text"
                value={xRangeText}
                onChange={(e) => setXRangeText(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="opt-py" className="block text-xs font-medium text-slate-400 mb-1.5">
                Y-Axis Parameter
              </label>
              <select
                id="opt-py"
                value={paramY}
                onChange={(e) => {
                  setParamY(e.target.value);
                  const found = PARAM_OPTIONS.find((p) => p.id === e.target.value);
                  if (found) setYRangeText(found.defaultRange);
                }}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100"
              >
                {PARAM_OPTIONS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="opt-yr" className="block text-xs font-medium text-slate-400 mb-1.5">
                Y Values (comma-separated)
              </label>
              <input
                id="opt-yr"
                type="text"
                value={yRangeText}
                onChange={(e) => setYRangeText(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div>
            <label htmlFor="opt-start" className="block text-slate-400 mb-1">Dev Start Date</label>
            <input
              id="opt-start"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="opt-end" className="block text-slate-400 mb-1">Dev End Date</label>
            <input
              id="opt-end"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="opt-fee" className="block text-slate-400 mb-1">
              {hasCrypto ? 'Exchange Fee (bps)' : 'Comm ($/sh)'}
            </label>
            {hasCrypto ? (
              <input
                id="opt-fee"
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
                id="opt-fee"
                type="number"
                step={0.001}
                min={0}
                value={commission}
                onChange={(e) => setCommission(Number(e.target.value) || 0)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            )}
          </div>
          <div>
            <label htmlFor="opt-slip" className="block text-slate-400 mb-1">Slippage (bps)</label>
            <input
              id="opt-slip"
              type="number"
              min={0}
              max={100}
              value={slippageBps}
              onChange={(e) => setSlippageBps(Number(e.target.value) || 0)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-slate-800/80">
          <MultiSymbolSelector
            selectedSymbols={selectedSymbols}
            onChange={setSelectedSymbols}
          />
          <button
            type="submit"
            disabled={runOptMutation.isPending}
            className="h-10 px-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <Grid3x3 className="w-4 h-4" />
            <span>{runOptMutation.isPending ? 'Running Sweep...' : 'Run Parameter Sweep'}</span>
          </button>
        </div>
      </form>

      {runOptMutation.isError && (
        <div role="alert" className="p-4 rounded-xl bg-red-950/40 border border-red-800/60 text-xs text-red-200">
          {runOptMutation.error instanceof Error ? runOptMutation.error.message : 'Optimization failed.'}
        </div>
      )}

      {saveMessage && (
        <div role="status" className="p-3.5 rounded-xl bg-emerald-950/40 border border-emerald-800/60 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{saveMessage}</span>
        </div>
      )}

      {optResult && (
        <>
          {/* Mandatory Overfitting Warning */}
          <div className="p-4 rounded-xl bg-amber-950/35 border border-amber-700/50 flex items-start gap-3 text-xs text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-amber-100">Anti-Overfitting Guidance</p>
              <p className="mt-0.5 leading-relaxed">{optResult.overfittingWarning}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            {/* 2D Parameter Heatmap */}
            <div className="xl:col-span-7 p-5 rounded-xl bg-[#111827] border border-slate-800 overflow-x-auto">
              <div className="flex items-center justify-between gap-2 mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    Parameter Stability Heatmap ({optResult.paramYName} × {optResult.paramXName})
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Click any cell to inspect neighborhood stability · Border highlights stable plateau cells
                  </p>
                </div>
              </div>

              <table className="w-full border-separate border-spacing-1.5 text-center font-mono tabular-nums text-xs">
                <thead>
                  <tr>
                    <th className="p-2 text-left text-slate-400 font-sans font-normal">
                      {optResult.paramYName} \ {optResult.paramXName}
                    </th>
                    {optResult.xValues.map((xv) => (
                      <th key={xv} className="p-2 text-slate-300 font-semibold">
                        {xv}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {optResult.yValues.map((yv) => (
                    <tr key={yv}>
                      <td className="p-2 text-left text-slate-300 font-semibold">{yv}</td>
                      {optResult.xValues.map((xv) => {
                        const cell = optResult.cells.find(
                          (c) => c.paramXValue === xv && c.paramYValue === yv
                        );
                        const isSelected =
                          selectedCell?.paramXValue === xv && selectedCell?.paramYValue === yv;
                        return (
                          <td key={`${xv}-${yv}`}>
                            <button
                              type="button"
                              disabled={!cell}
                              onClick={() => cell && setSelectedCell(cell)}
                              className={`w-full min-h-[54px] px-2 py-1.5 rounded-lg border transition-all cursor-pointer ${cellColor(
                                cell
                              )} ${isSelected ? 'ring-2 ring-blue-400' : ''} ${
                                cell?.isStableRegion ? 'outline outline-1 outline-emerald-400/70' : ''
                              }`}
                            >
                              {cell ? (
                                <>
                                  <div className="font-semibold">{metricValue(cell)}</div>
                                  <div className="text-[10px] opacity-80">
                                    {cell.trades}t · {cell.isStableRegion ? 'Stable' : cell.isIsolatedPeak ? 'Spike' : '—'}
                                  </div>
                                </>
                              ) : (
                                '—'
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Selected Cell Inspector + Top Results */}
            <div className="xl:col-span-5 space-y-4">
              {selectedCell && (
                <div className="p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-100">Selected Parameter Candidate</h3>
                      <p className="text-xs font-mono text-blue-300 mt-0.5">
                        {selectedCell.paramXName}={selectedCell.paramXValue} · {selectedCell.paramYName}={selectedCell.paramYValue}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-medium ${
                        selectedCell.isStableRegion
                          ? 'text-emerald-400'
                          : selectedCell.isIsolatedPeak
                          ? 'text-amber-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {selectedCell.isStableRegion
                        ? 'Stable Plateau'
                        : selectedCell.isIsolatedPeak
                        ? 'Isolated Peak Risk'
                        : 'Moderate Stability'}
                    </span>
                  </div>

                  <dl className="grid grid-cols-2 gap-y-2 text-xs font-mono tabular-nums">
                    <dt className="text-slate-400 font-sans">Sharpe Ratio</dt>
                    <dd className="text-right text-slate-100">{selectedCell.sharpe.toFixed(2)}</dd>
                    <dt className="text-slate-400 font-sans">3×3 Neighborhood Mean</dt>
                    <dd className="text-right text-emerald-300">{selectedCell.neighborhoodScore.toFixed(2)}</dd>
                    <dt className="text-slate-400 font-sans">Profit Factor / Win%</dt>
                    <dd className="text-right text-slate-100">
                      {selectedCell.profitFactor.toFixed(2)} / {selectedCell.winRatePct.toFixed(1)}%
                    </dd>
                    <dt className="text-slate-400 font-sans">Net P&L / Max DD</dt>
                    <dd className="text-right text-slate-100">
                      {fmtSignedCurrency(selectedCell.netPnl, 0)} / -{selectedCell.maxDrawdownPct.toFixed(1)}%
                    </dd>
                    <dt className="text-slate-400 font-sans">Closed Trades</dt>
                    <dd className="text-right text-slate-100">{selectedCell.trades}</dd>
                  </dl>

                  <button
                    type="button"
                    disabled={saveCandidateMutation.isPending}
                    onClick={() => saveCandidateMutation.mutate(selectedCell)}
                    className="w-full h-10 inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                  >
                    <Save className="w-4 h-4" />
                    <span>Save Selected Parameters as New Candidate Version</span>
                  </button>
                </div>
              )}

              <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-100">Top Ranked Combinations</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 font-sans">
                        <th className="py-2.5 px-4 font-medium">Params</th>
                        <th className="py-2.5 px-2 text-right font-medium">Sharpe</th>
                        <th className="py-2.5 px-2 text-right font-medium">Plateau</th>
                        <th className="py-2.5 px-4 text-right font-medium">Trades</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {optResult.topResults.map((c, idx) => (
                        <tr
                          key={idx}
                          onClick={() => setSelectedCell(c)}
                          className="hover:bg-slate-800/40 cursor-pointer"
                        >
                          <td className="py-2 px-4 text-slate-200">
                            {c.paramXValue} / {c.paramYValue}
                          </td>
                          <td className="py-2 px-2 text-right text-slate-100">{c.sharpe.toFixed(2)}</td>
                          <td className="py-2 px-2 text-right text-emerald-300">{c.neighborhoodScore.toFixed(2)}</td>
                          <td className="py-2 px-4 text-right text-slate-400">{c.trades}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
