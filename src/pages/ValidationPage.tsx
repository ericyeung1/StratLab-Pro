import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts';
import { ShieldCheck, Lock, Unlock, CheckCircle2, XCircle, AlertTriangle } from 'lucide-react';
import { apiFetch, fmtCurrency, fmtPct, fmtSignedCurrency } from '../lib/api';
import { getDefaultResearchEndDate } from '../lib/researchRouting';
import { MultiSymbolSelector } from '../components/SymbolSelector';
import { hasAnyCryptoSymbol } from '../quant/cryptoUtils';
import type { ValidationResult } from '../quant/types';

export function ValidationPage() {
  const qc = useQueryClient();
  const [strategyId, setStrategyId] = useState(1);
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(['SOXL', 'QQQ']);
  const [mode, setMode] = useState<'rolling' | 'anchored'>('rolling');
  const [trainDays, setTrainDays] = useState(540);
  const [testDays, setTestDays] = useState(180);
  const [stepDays, setStepDays] = useState(120);
  const [purgeBars, setPurgeBars] = useState(3);
  const [embargoBars, setEmbargoBars] = useState(2);
  const [holdoutPct, setHoldoutPct] = useState(20);
  const [confirmHoldoutUnlock, setConfirmHoldoutUnlock] = useState(false);
  const [valResult, setValResult] = useState<ValidationResult | null>(null);
  const [gateNotice, setGateNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [startDate, setStartDate] = useState('2020-01-02');
  const [endDate, setEndDate] = useState(() => getDefaultResearchEndDate());
  const [commission, setCommission] = useState(0.005);
  const [commissionBps, setCommissionBps] = useState(10);
  const [slippageBps, setSlippageBps] = useState(5);

  const strategiesQuery = useQuery({
    queryKey: ['strategies'],
    queryFn: () =>
      apiFetch<{ strategies: Array<{ id: number; name: string; universe: string[]; timeframe?: string; status: string }> }>(
        '/api/strategies'
      ),
  });

  const activeStrategy =
    strategiesQuery.data?.strategies.find((s) => s.id === strategyId) ??
    strategiesQuery.data?.strategies[0];

  useEffect(() => {
    if (activeStrategy?.universe?.length) {
      setSelectedSymbols(activeStrategy.universe);
      const isCrypto = hasAnyCryptoSymbol(activeStrategy.universe);
      setSlippageBps(isCrypto ? 10 : 5);
      if (activeStrategy.timeframe === '4h') {
        setStartDate('2025-10-01');
        setEndDate(getDefaultResearchEndDate());
        setTrainDays(180);
        setTestDays(60);
        setStepDays(45);
      } else {
        setStartDate('2020-01-02');
        setEndDate(getDefaultResearchEndDate());
        setTrainDays(540);
        setTestDays(180);
        setStepDays(120);
      }
    }
  }, [activeStrategy?.id]);

  const hasCrypto = hasAnyCryptoSymbol(selectedSymbols);

  const runValidationMutation = useMutation({
    mutationFn: (unlockHoldout: boolean) => {
      const syms = selectedSymbols.length > 0 ? selectedSymbols : activeStrategy?.universe ?? ['SOXL', 'QQQ'];
      const cryptoRun = hasAnyCryptoSymbol(syms);
      return apiFetch<{ id: number; result: ValidationResult }>('/api/validations', {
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
          mode,
          trainDays,
          testDays,
          stepDays,
          purgeBars,
          embargoBars,
          holdoutPct,
          unlockFinalHoldout: unlockHoldout,
        }),
      });
    },
    onSuccess: (res) => {
      setValResult(res.result);
      setGateNotice(null);
      qc.invalidateQueries({ queryKey: ['validations'] });
    },
  });

  const approveMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/strategies/${activeStrategy?.id ?? strategyId}/approve-validation`, {
        method: 'POST',
      }),
    onSuccess: () => {
      setGateNotice({ ok: true, text: 'Approval Gate passed. Strategy status updated to Validated.' });
      qc.invalidateQueries({ queryKey: ['strategies'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => {
      setGateNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Approval gate rejected validation status.',
      });
    },
  });

  const verdictStyle = (v: ValidationResult['verdict']) =>
    v === 'Promising'
      ? 'text-emerald-400 border-emerald-700/60 bg-emerald-950/30'
      : v === 'Needs Work'
      ? 'text-amber-300 border-amber-700/60 bg-amber-950/30'
      : 'text-red-400 border-red-800/60 bg-red-950/30';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
          Walk-Forward Validation & Holdout Gate
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Prevent lookahead leakage with purging/embargo windows, reserve untouched holdout data, run cost & Monte Carlo stress tests, and enforce approval thresholds.
        </p>
      </div>

      {/* Config Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runValidationMutation.mutate(false);
        }}
        className="p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="val-strategy" className="block text-xs font-medium text-slate-400 mb-1.5">
              Strategy
            </label>
            <select
              id="val-strategy"
              value={activeStrategy?.id ?? strategyId}
              onChange={(e) => setStrategyId(Number(e.target.value))}
              className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
            >
              {(strategiesQuery.data?.strategies ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.status})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="val-mode" className="block text-xs font-medium text-slate-400 mb-1.5">
              Window Mode
            </label>
            <select
              id="val-mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as 'rolling' | 'anchored')}
              className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
            >
              <option value="rolling">Rolling Walk-Forward</option>
              <option value="anchored">Anchored Expanding Window</option>
            </select>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label htmlFor="val-train" className="block text-[11px] text-slate-400 mb-1.5">Train (d)</label>
              <input
                id="val-train"
                type="number"
                min={60}
                max={1500}
                value={trainDays}
                onChange={(e) => setTrainDays(Number(e.target.value) || 540)}
                className="w-full h-10 px-2 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="val-test" className="block text-[11px] text-slate-400 mb-1.5">Test (d)</label>
              <input
                id="val-test"
                type="number"
                min={30}
                max={730}
                value={testDays}
                onChange={(e) => setTestDays(Number(e.target.value) || 180)}
                className="w-full h-10 px-2 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="val-step" className="block text-[11px] text-slate-400 mb-1.5">Step (d)</label>
              <input
                id="val-step"
                type="number"
                min={15}
                max={365}
                value={stepDays}
                onChange={(e) => setStepDays(Number(e.target.value) || 120)}
                className="w-full h-10 px-2 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label htmlFor="val-purge" className="block text-[11px] text-slate-400 mb-1.5">Purge</label>
              <input
                id="val-purge"
                type="number"
                min={0}
                max={20}
                value={purgeBars}
                onChange={(e) => setPurgeBars(Number(e.target.value) || 0)}
                className="w-full h-10 px-2 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="val-embargo" className="block text-[11px] text-slate-400 mb-1.5">Embargo</label>
              <input
                id="val-embargo"
                type="number"
                min={0}
                max={20}
                value={embargoBars}
                onChange={(e) => setEmbargoBars(Number(e.target.value) || 0)}
                className="w-full h-10 px-2 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="val-holdout" className="block text-[11px] text-slate-400 mb-1.5">Holdout%</label>
              <input
                id="val-holdout"
                type="number"
                min={10}
                max={35}
                value={holdoutPct}
                onChange={(e) => setHoldoutPct(Number(e.target.value) || 20)}
                className="w-full h-10 px-2 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div>
            <label htmlFor="val-start" className="block text-slate-400 mb-1">Start Date</label>
            <input
              id="val-start"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="val-end" className="block text-slate-400 mb-1">End Date</label>
            <input
              id="val-end"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="val-fee" className="block text-slate-400 mb-1">
              {hasCrypto ? 'Exchange Fee (bps)' : 'Comm ($/sh)'}
            </label>
            {hasCrypto ? (
              <input
                id="val-fee"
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
                id="val-fee"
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
            <label htmlFor="val-slip" className="block text-slate-400 mb-1">Slippage (bps)</label>
            <input
              id="val-slip"
              type="number"
              min={0}
              max={100}
              value={slippageBps}
              onChange={(e) => setSlippageBps(Number(e.target.value) || 0)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
        </div>

        <div className="pt-3 border-t border-slate-800/80 space-y-3">
          <MultiSymbolSelector
            selectedSymbols={selectedSymbols}
            onChange={setSelectedSymbols}
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-400">
              Last {holdoutPct}% of history stays strictly locked until you explicitly unlock Final Holdout.
            </p>
            <button
              type="submit"
              disabled={runValidationMutation.isPending}
              className="h-10 px-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{runValidationMutation.isPending ? 'Validating...' : 'Run Walk-Forward Analysis'}</span>
            </button>
          </div>
        </div>
      </form>

      {gateNotice && (
        <div
          role="status"
          className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
            gateNotice.ok
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
              : 'bg-red-950/40 border-red-800/60 text-red-200'
          }`}
        >
          {gateNotice.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertTriangle className="w-4 h-4 text-red-400" />}
          <span>{gateNotice.text}</span>
        </div>
      )}

      {valResult && (
        <>
          {/* Verdict & Approval Gate Banner */}
          <div className={`p-5 rounded-xl border flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${verdictStyle(valResult.verdict)}`}>
            <div>
              <p className="text-xs font-mono uppercase tracking-wider opacity-80">Validation Verdict</p>
              <h2 className="text-2xl font-semibold mt-0.5">{valResult.verdict}</h2>
              <p className="text-xs text-slate-300 mt-1 font-mono tabular-nums">
                IS Avg Sharpe {valResult.inSampleAggregate.avgSharpe.toFixed(2)} vs OOS Avg Sharpe{' '}
                {valResult.outOfSampleAggregate.avgSharpe.toFixed(2)} · OOS Efficiency{' '}
                {(valResult.outOfSampleAggregate.efficiencyRatio * 100).toFixed(0)}% · OOS Trades{' '}
                {valResult.outOfSampleAggregate.totalTrades}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={!valResult.canMarkValidated || approveMutation.isPending}
                onClick={() => approveMutation.mutate()}
                className="h-10 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                {valResult.canMarkValidated
                  ? 'Mark Strategy Validated'
                  : 'Validation Gate Locked (Criteria Unmet)'}
              </button>
            </div>
          </div>

          {/* IS vs OOS Chart + Approval Checklist */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-7 p-5 rounded-xl bg-[#111827] border border-slate-800">
              <h3 className="text-sm font-semibold text-slate-100">In-Sample vs Out-of-Sample Return by Window</h3>
              <div className="mt-4 h-[250px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={valResult.windows.map((w) => ({
                      window: `W${w.windowIndex}`,
                      inSample: w.inSampleReturnPct,
                      outOfSample: w.outOfSampleReturnPct,
                    }))}
                  >
                    <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="window" tick={{ fill: '#94A3B8', fontSize: 11 }} />
                    <YAxis tick={{ fill: '#94A3B8', fontSize: 11 }} tickFormatter={(v) => `${v}%`} />
                    <Tooltip contentStyle={{ backgroundColor: '#0E1422', border: '1px solid #334155', fontSize: '12px' }} />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar dataKey="inSample" name="In-Sample (%)" fill="#475569" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                    <Bar dataKey="outOfSample" name="Out-of-Sample (%)" fill="#3B82F6" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="xl:col-span-5 p-5 rounded-xl bg-[#111827] border border-slate-800">
              <h3 className="text-sm font-semibold text-slate-100 mb-3">Approval Gate Thresholds</h3>
              <div className="divide-y divide-slate-800/70">
                {valResult.approvalChecks.map((chk) => (
                  <div key={chk.criterion} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      {chk.passed ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-400 shrink-0" />
                      )}
                      <div>
                        <p className="text-slate-200 font-medium">{chk.criterion}</p>
                        <p className="text-[11px] text-slate-500">Required: {chk.required}</p>
                      </div>
                    </div>
                    <span className={`font-mono tabular-nums font-medium ${chk.passed ? 'text-emerald-400' : 'text-red-400'}`}>
                      {chk.actual}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Final Holdout Reserve Panel */}
          <section className="p-5 rounded-xl bg-[#111827] border border-slate-800">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                {valResult.holdoutLocked ? (
                  <Lock className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                ) : (
                  <Unlock className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                )}
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    Final Out-of-Sample Holdout ({valResult.holdoutPct}% Reserved: {valResult.holdoutDateRange.start} to{' '}
                    {valResult.holdoutDateRange.end})
                  </h3>
                  <p className="text-xs text-slate-400 mt-1">
                    {valResult.holdoutLocked
                      ? 'Holdout data is locked to prevent repeated holdout tuning. Unlock only once parameters are frozen.'
                      : 'Holdout evaluated. Do not retune parameters against these results.'}
                  </p>
                </div>
              </div>

              {valResult.holdoutLocked && (
                <div className="flex items-center gap-3 shrink-0">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmHoldoutUnlock}
                      onChange={(e) => setConfirmHoldoutUnlock(e.target.checked)}
                      className="accent-amber-500"
                    />
                    <span>Parameters frozen</span>
                  </label>
                  <button
                    type="button"
                    disabled={!confirmHoldoutUnlock || runValidationMutation.isPending}
                    onClick={() => runValidationMutation.mutate(true)}
                    className="h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                  >
                    Unlock & Run Final Holdout
                  </button>
                </div>
              )}
            </div>

            {valResult.holdoutResult && (
              <div className="mt-4 pt-4 border-t border-slate-800 grid grid-cols-2 sm:grid-cols-5 gap-4 font-mono tabular-nums text-xs">
                <div>
                  <p className="text-slate-400 font-sans">Holdout Net P&L</p>
                  <p className={`text-base font-semibold mt-1 ${valResult.holdoutResult.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {fmtSignedCurrency(valResult.holdoutResult.netPnl)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-400 font-sans">Holdout Return</p>
                  <p className="text-base font-semibold text-slate-100 mt-1">
                    {fmtPct(valResult.holdoutResult.totalReturnPct, 2, true)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-400 font-sans">Holdout Sharpe</p>
                  <p className="text-base font-semibold text-slate-100 mt-1">
                    {valResult.holdoutResult.sharpeRatio.toFixed(2)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-400 font-sans">Max Drawdown</p>
                  <p className="text-base font-semibold text-red-400 mt-1">
                    -{valResult.holdoutResult.maxDrawdownPct.toFixed(2)}%
                  </p>
                </div>
                <div>
                  <p className="text-slate-400 font-sans">Trades / Win%</p>
                  <p className="text-base font-semibold text-slate-100 mt-1">
                    {valResult.holdoutResult.totalTrades} / {valResult.holdoutResult.winRatePct.toFixed(0)}%
                  </p>
                </div>
              </div>
            )}
          </section>

          {/* Per-Window Table + Cost Stress + Monte Carlo */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-7 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100">Walk-Forward Window Breakdown</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 font-sans">
                      <th className="py-2.5 px-4 font-medium">Win</th>
                      <th className="py-2.5 px-2 font-medium">OOS Window</th>
                      <th className="py-2.5 px-2 text-right font-medium">IS Ret</th>
                      <th className="py-2.5 px-2 text-right font-medium">OOS Ret</th>
                      <th className="py-2.5 px-2 text-right font-medium">OOS Sharpe</th>
                      <th className="py-2.5 px-4 text-right font-medium">OOS Trades</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {valResult.windows.map((w) => (
                      <tr key={w.windowIndex}>
                        <td className="py-2.5 px-4 text-slate-300">W{w.windowIndex}</td>
                        <td className="py-2.5 px-2 text-slate-400 whitespace-nowrap">
                          {w.testStart} – {w.testEnd}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-300">
                          {fmtPct(w.inSampleReturnPct, 1, true)}
                        </td>
                        <td
                          className={`py-2.5 px-2 text-right font-semibold ${
                            w.outOfSampleReturnPct >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {fmtPct(w.outOfSampleReturnPct, 1, true)}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-200">{w.outOfSampleSharpe.toFixed(2)}</td>
                        <td className="py-2.5 px-4 text-right text-slate-300">{w.outOfSampleTrades}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="xl:col-span-5 space-y-4">
              {/* Cost Stress Tests */}
              <div className="p-5 rounded-xl bg-[#111827] border border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100 mb-3">Cost & Slippage Stress Tests</h3>
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 font-sans">
                      <th className="py-2 font-medium">Scenario</th>
                      <th className="py-2 text-right font-medium">Net P&L</th>
                      <th className="py-2 text-right font-medium">PF</th>
                      <th className="py-2 text-right font-medium">Sharpe</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {valResult.stressTests.map((st) => (
                      <tr key={st.scenario}>
                        <td className="py-2 font-sans text-slate-200">{st.scenario}</td>
                        <td className={`py-2 text-right ${st.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {fmtSignedCurrency(st.netPnl, 0)}
                        </td>
                        <td className="py-2 text-right text-slate-200">{st.profitFactor.toFixed(2)}</td>
                        <td className="py-2 text-right text-slate-200">{st.sharpe.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Monte Carlo & Outlier Trade Removal */}
              <div className="p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-3 text-xs">
                <h3 className="text-sm font-semibold text-slate-100">
                  Robustness: Monte Carlo ({valResult.monteCarlo.iterations} Reshuffles) & Outliers
                </h3>
                <dl className="grid grid-cols-2 gap-y-2 font-mono tabular-nums">
                  <dt className="text-slate-400 font-sans">MC 5th / Median / 95th Equity</dt>
                  <dd className="text-right text-slate-100">
                    {fmtCurrency(valResult.monteCarlo.p5FinalEquity, 0)} / {fmtCurrency(valResult.monteCarlo.medianFinalEquity, 0)} /{' '}
                    {fmtCurrency(valResult.monteCarlo.p95FinalEquity, 0)}
                  </dd>
                  <dt className="text-slate-400 font-sans">MC 95th Percentile Drawdown</dt>
                  <dd className="text-right text-red-400">-{valResult.monteCarlo.p95MaxDrawdownPct.toFixed(1)}%</dd>
                  <dt className="text-slate-400 font-sans">Probability of Profit</dt>
                  <dd className="text-right text-emerald-400">{valResult.monteCarlo.probOfProfitPct.toFixed(1)}%</dd>
                  <dt className="text-slate-400 font-sans">Remove Best {valResult.removeBestTradesImpact.removedCount} Trades</dt>
                  <dd className="text-right text-slate-200">
                    {fmtSignedCurrency(valResult.removeBestTradesImpact.remainingNetPnl, 0)} (PF {valResult.removeBestTradesImpact.remainingProfitFactor})
                  </dd>
                  <dt className="text-slate-400 font-sans">Remove Worst {valResult.removeWorstTradesImpact.removedCount} Trades</dt>
                  <dd className="text-right text-slate-200">
                    {fmtSignedCurrency(valResult.removeWorstTradesImpact.remainingNetPnl, 0)} (PF {valResult.removeWorstTradesImpact.remainingProfitFactor})
                  </dd>
                </dl>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
