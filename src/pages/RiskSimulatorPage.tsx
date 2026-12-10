import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Plus, Trash2, Send, CheckCircle2, ArrowUpRight } from 'lucide-react';
import { apiFetch, fmtCurrency, fmtPct, fmtPrice, fmtQty } from '../lib/api';
import { SingleSymbolPicker, type TrackedSymbolItem } from '../components/SymbolSelector';
import { isCryptoSymbol, roundPrice } from '../quant/cryptoUtils';
import { simulatePortfolioRisk } from '../quant/optimizationAndValidation';

interface PositionItem {
  symbol: string;
  shares: number;
  entryPrice: number;
  currentPrice: number;
  stopPrice: number;
  leverageFactor: number;
}

export function RiskSimulatorPage({ onOpenBlotter }: { onOpenBlotter?: () => void } = {}) {
  const qc = useQueryClient();
  const [plannedSymbol, setPlannedSymbol] = useState('SOXL');
  const [accountEquity, setAccountEquity] = useState(25000);
  const [riskPerTradePct, setRiskPerTradePct] = useState(1.0);
  const [entryPrice, setEntryPrice] = useState(55.5);
  const [stopPrice, setStopPrice] = useState(51.05);
  const [instrumentType, setInstrumentType] = useState<'cash_equity' | 'leveraged_etf' | 'crypto_spot' | 'crypto_perp'>('leveraged_etf');
  const [leverageFactor, setLeverageFactor] = useState(3);
  const [maxPositionPctEquity, setMaxPositionPctEquity] = useState(20);
  const [positions, setPositions] = useState<PositionItem[]>([]);
  const [loadedFromPaper, setLoadedFromPaper] = useState(false);
  const [stageNotice, setStageNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const isCryptoMode = instrumentType === 'crypto_spot' || instrumentType === 'crypto_perp';

  const handleSelectSymbol = async (item: TrackedSymbolItem) => {
    setPlannedSymbol(item.symbol);
    const isCrypto = item.asset_class === 'Crypto' || isCryptoSymbol(item.symbol);
    const isLev = !isCrypto && (item.leverage_factor > 1 || item.asset_class === 'Leveraged ETF');
    if (isCrypto) {
      setInstrumentType('crypto_spot');
      setLeverageFactor(1);
    } else {
      setInstrumentType(isLev ? 'leveraged_etf' : 'cash_equity');
      setLeverageFactor(isLev ? Math.max(2, item.leverage_factor) : 1);
    }
    try {
      const res = await apiFetch<{ candles: Array<{ close: number }> }>(
        `/api/data/candles?symbol=${encodeURIComponent(item.symbol)}&timeframe=1d&adjustment=forward&limit=5`
      );
      const lastClose = res.candles?.[res.candles.length - 1]?.close;
      if (lastClose && lastClose > 0) {
        setEntryPrice(roundPrice(lastClose));
        const stopPct = isCrypto ? 0.08 : isLev ? 0.08 : 0.04;
        setStopPrice(roundPrice(lastClose * (1 - stopPct)));
      }
    } catch {
      // Keep user's existing prices if fetch fails
    }
  };

  const portfolioQuery = useQuery({
    queryKey: ['risk-portfolio'],
    queryFn: () =>
      apiFetch<{ accountEquity: number; positions: PositionItem[] }>('/api/risk/portfolio'),
  });

  useEffect(() => {
    if (!loadedFromPaper && portfolioQuery.data) {
      setAccountEquity(portfolioQuery.data.accountEquity);
      setPositions(portfolioQuery.data.positions);
      setLoadedFromPaper(true);
    }
  }, [portfolioQuery.data, loadedFromPaper]);

  const sim = useMemo(
    () =>
      simulatePortfolioRisk({
        accountEquity,
        riskPerTradePct,
        entryPrice,
        stopPrice,
        instrumentType,
        leverageFactor:
          instrumentType === 'leveraged_etf' || instrumentType === 'crypto_perp' ? leverageFactor : 1,
        maxPositionPctEquity,
        allowFractional: isCryptoMode,
        existingPositions: positions,
      }),
    [accountEquity, riskPerTradePct, entryPrice, stopPrice, instrumentType, leverageFactor, maxPositionPctEquity, isCryptoMode, positions]
  );

  const plannedDirection: 'long' | 'short' = entryPrice >= stopPrice ? 'long' : 'short';
  const plannedTarget2R = useMemo(() => {
    const dist = Math.abs(entryPrice - stopPrice);
    if (dist <= 0 || entryPrice <= 0) return null;
    const target = plannedDirection === 'long' ? entryPrice + dist * 2 : entryPrice - dist * 2;
    return target > 0 ? roundPrice(target) : null;
  }, [entryPrice, stopPrice, plannedDirection]);

  const stagePaperOrderMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ id: number }>('/api/paper-orders', {
        method: 'POST',
        body: JSON.stringify({
          symbol: plannedSymbol.trim().toUpperCase(),
          direction: plannedDirection,
          strategy_name: `Risk Simulator Sized (${riskPerTradePct}% risk)`,
          entry_price: roundPrice(entryPrice),
          shares: isCryptoMode ? sim.recommendedShares : Math.max(1, Math.floor(sim.recommendedShares)),
          stop_price: roundPrice(stopPrice),
          target_price: plannedTarget2R,
          leverage_factor:
            instrumentType === 'leveraged_etf' || instrumentType === 'crypto_perp' ? leverageFactor : 1,
        }),
      }),
    onSuccess: () => {
      setStageNotice({
        ok: true,
        text: `Staged ${fmtQty(sim.recommendedShares, plannedSymbol)} ${isCryptoMode ? 'units' : 'sh'} ${plannedSymbol} (${plannedDirection.toUpperCase()}) at ${fmtPrice(entryPrice)} with stop ${fmtPrice(stopPrice)} to Paper Blotter.`,
      });
      qc.invalidateQueries({ queryKey: ['paper-orders'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['risk-portfolio'] });
    },
    onError: (err) => {
      setStageNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to stage paper order.',
      });
    },
  });

  const addEmptyPosition = () => {
    setPositions((prev) => [
      ...prev,
      { symbol: 'SPY', shares: 10, entryPrice: 540, currentPrice: 545, stopPrice: 525, leverageFactor: 1 },
    ]);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
          Position Sizing & Overnight Gap Risk Simulator
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Size swing positions by stop distance, measure aggregate portfolio heat, and stress-test overnight gaps on cash equities and leveraged ETFs.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Inputs Panel */}
        <section className="xl:col-span-5 p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-100">Planned Trade Parameters</h2>
            <span className="text-xs font-mono text-slate-400">{plannedSymbol}</span>
          </div>

          <div>
            <span className="block text-xs text-slate-400 mb-1.5">Symbol (auto-fills latest price & leverage)</span>
            <SingleSymbolPicker
              value={plannedSymbol}
              buttonLabel={plannedSymbol}
              placeholder="Choose or add symbol (NVDA, TQQQ, AAPL...)"
              onSelect={handleSelectSymbol}
            />
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0B0F17] border border-slate-800">
            <button
              type="button"
              onClick={() => {
                setInstrumentType('cash_equity');
                setLeverageFactor(1);
              }}
              className={`flex-1 py-2 px-1.5 rounded text-xs font-medium cursor-pointer ${
                instrumentType === 'cash_equity' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Equity / 1x ETF
            </button>
            <button
              type="button"
              onClick={() => {
                setInstrumentType('leveraged_etf');
                if (leverageFactor < 2) setLeverageFactor(3);
              }}
              className={`flex-1 py-2 px-1.5 rounded text-xs font-medium cursor-pointer ${
                instrumentType === 'leveraged_etf' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Leveraged ETF
            </button>
            <button
              type="button"
              onClick={() => {
                setInstrumentType('crypto_spot');
                setLeverageFactor(1);
              }}
              className={`flex-1 py-2 px-1.5 rounded text-xs font-medium cursor-pointer ${
                isCryptoMode ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Crypto Spot/Perp
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="risk-equity" className="block text-xs text-slate-400 mb-1">
                Account Equity ($)
              </label>
              <input
                id="risk-equity"
                type="number"
                min={500}
                step={500}
                value={accountEquity}
                onChange={(e) => setAccountEquity(Number(e.target.value) || 0)}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-sm text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="risk-pct" className="block text-xs text-slate-400 mb-1">
                Risk Per Trade (%)
              </label>
              <input
                id="risk-pct"
                type="number"
                min={0.1}
                max={10}
                step={0.1}
                value={riskPerTradePct}
                onChange={(e) => setRiskPerTradePct(Number(e.target.value) || 0)}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-sm text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="risk-entry" className="block text-xs text-slate-400 mb-1">
                Planned Entry ($)
              </label>
              <input
                id="risk-entry"
                type="number"
                min={0.0000001}
                step="any"
                value={entryPrice}
                onChange={(e) => setEntryPrice(Number(e.target.value) || 0)}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-sm text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="risk-stop" className="block text-xs text-slate-400 mb-1">
                Stop Loss Price ($)
              </label>
              <input
                id="risk-stop"
                type="number"
                min={0.0000001}
                step="any"
                value={stopPrice}
                onChange={(e) => setStopPrice(Number(e.target.value) || 0)}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-sm text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="risk-maxpos" className="block text-xs text-slate-400 mb-1">
                Max Position Cap (% Eq)
              </label>
              <input
                id="risk-maxpos"
                type="number"
                min={2}
                max={100}
                step={1}
                value={maxPositionPctEquity}
                onChange={(e) => setMaxPositionPctEquity(Number(e.target.value) || 20)}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-sm text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="risk-lev" className="block text-xs text-slate-400 mb-1">
                {isCryptoMode ? 'Spot / Perp Leverage' : 'ETF Leverage Multiplier'}
              </label>
              {isCryptoMode ? (
                <select
                  id="risk-lev"
                  value={instrumentType === 'crypto_perp' ? leverageFactor : 1}
                  onChange={(e) => {
                    const lv = Number(e.target.value);
                    setLeverageFactor(lv);
                    setInstrumentType(lv > 1 ? 'crypto_perp' : 'crypto_spot');
                  }}
                  className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-sm text-slate-100"
                >
                  <option value={1}>1x Spot (No Liquidation)</option>
                  <option value={2}>2x Perp Futures</option>
                  <option value={3}>3x Perp Futures</option>
                  <option value={5}>5x Perp Futures (High Risk)</option>
                </select>
              ) : (
                <select
                  id="risk-lev"
                  disabled={instrumentType === 'cash_equity'}
                  value={instrumentType === 'cash_equity' ? 1 : leverageFactor}
                  onChange={(e) => setLeverageFactor(Number(e.target.value))}
                  className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-sm text-slate-100 disabled:opacity-50"
                >
                  <option value={1}>1x (Unleveraged)</option>
                  <option value={2}>2x Leveraged ETF</option>
                  <option value={3}>3x Leveraged ETF (SOXL/SOXS)</option>
                </select>
              )}
            </div>
          </div>

          {/* Existing Positions Editor */}
          <div className="pt-4 border-t border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-200">
                Existing Open Positions ({positions.length})
              </h3>
              <button
                type="button"
                onClick={addEmptyPosition}
                className="h-8 px-2.5 inline-flex items-center gap-1 rounded border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Position</span>
              </button>
            </div>

            {positions.length === 0 ? (
              <p className="text-xs text-slate-500">No existing positions included in heat calculation.</p>
            ) : (
              <div className="space-y-2">
                {positions.map((p, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-1.5 items-center text-xs font-mono">
                    <input
                      aria-label={`Position ${idx + 1} symbol`}
                      value={p.symbol}
                      onChange={(e) =>
                        setPositions((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, symbol: e.target.value.toUpperCase() } : item))
                        )
                      }
                      className="col-span-3 h-9 px-2 rounded bg-[#0B0F17] border border-slate-700 text-slate-100"
                    />
                    <input
                      aria-label={`Position ${idx + 1} shares`}
                      type="number"
                      value={p.shares}
                      onChange={(e) =>
                        setPositions((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, shares: Number(e.target.value) || 0 } : item))
                        )
                      }
                      className="col-span-2 h-9 px-2 rounded bg-[#0B0F17] border border-slate-700 text-slate-100"
                      title="Shares"
                    />
                    <input
                      aria-label={`Position ${idx + 1} price`}
                      type="number"
                      step={0.5}
                      value={p.currentPrice}
                      onChange={(e) =>
                        setPositions((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, currentPrice: Number(e.target.value) || 0 } : item))
                        )
                      }
                      className="col-span-3 h-9 px-2 rounded bg-[#0B0F17] border border-slate-700 text-slate-100"
                      title="Current Price"
                    />
                    <input
                      aria-label={`Position ${idx + 1} stop`}
                      type="number"
                      step={0.5}
                      value={p.stopPrice}
                      onChange={(e) =>
                        setPositions((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, stopPrice: Number(e.target.value) || 0 } : item))
                        )
                      }
                      className="col-span-3 h-9 px-2 rounded bg-[#0B0F17] border border-slate-700 text-slate-100"
                      title="Stop Price"
                    />
                    <button
                      type="button"
                      aria-label={`Remove position ${p.symbol}`}
                      onClick={() => setPositions((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 h-9 inline-flex items-center justify-center text-slate-500 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Results Panel */}
        <div className="xl:col-span-7 space-y-4">
          {/* Primary Sizing Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-5 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Recommended Position Size</p>
              <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-blue-300" data-testid="recommended-shares">
                {fmtQty(sim.recommendedShares, plannedSymbol)}{' '}
                <span className="text-sm font-sans text-slate-400">{isCryptoMode ? 'units' : 'shares'}</span>
              </p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-400">
                {fmtCurrency(sim.positionNotional)} ({fmtPct(sim.positionPctEquity, 1)} of equity)
              </p>
            </div>

            <div className="p-5 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">New Trade Stop Risk</p>
              <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-100">
                {fmtCurrency(sim.effectiveRiskDollar)}
              </p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-400">
                Stop dist {fmtPrice(sim.stopDistanceDollar)} ({fmtPct(sim.stopDistancePct, 1)})
              </p>
            </div>

            <div className="p-5 rounded-xl bg-[#111827] border border-slate-800">
              <p className="text-xs text-slate-400">Max Loss (All Stops Hit)</p>
              <p
                className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
                  sim.totalPortfolioHeatPct > 6 ? 'text-red-400' : 'text-amber-300'
                }`}
              >
                {fmtCurrency(sim.maxLossAllStopsDollar)}
              </p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-400">
                Total Portfolio Heat: {fmtPct(sim.totalPortfolioHeatPct, 2)}
              </p>
            </div>
          </div>

          {/* One-click Stage to Paper Blotter Bar */}
          <div className="p-4 rounded-xl bg-[#111827] border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-100">
                Ready to Paper Track: <span className="font-mono text-blue-300">{plannedSymbol}</span>{' '}
                <span className="uppercase text-slate-400">({plannedDirection})</span>
              </p>
              <p className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                {fmtQty(sim.recommendedShares, plannedSymbol)} {isCryptoMode ? 'units' : 'sh'} · Entry {fmtPrice(entryPrice)} · Stop {fmtPrice(stopPrice)}
                {plannedTarget2R ? ` · 2R Target ${fmtPrice(plannedTarget2R)}` : ''}
              </p>
            </div>
            <button
              type="button"
              disabled={
                stagePaperOrderMutation.isPending ||
                (isCryptoMode ? sim.recommendedShares <= 0 : sim.recommendedShares < 1) ||
                entryPrice <= 0 ||
                stopPrice <= 0 ||
                entryPrice === stopPrice
              }
              onClick={() => stagePaperOrderMutation.mutate()}
              className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{stagePaperOrderMutation.isPending ? 'Staging...' : 'Stage to Paper Blotter'}</span>
            </button>
          </div>

          {stageNotice && (
            <div
              role="status"
              className={`p-3.5 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                stageNotice.ok
                  ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
                  : 'bg-red-950/40 border-red-800/60 text-red-200'
              }`}
            >
              <div className="flex items-center gap-2">
                {stageNotice.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                )}
                <span>{stageNotice.text}</span>
              </div>
              {stageNotice.ok && onOpenBlotter && (
                <button
                  type="button"
                  onClick={onOpenBlotter}
                  className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-medium cursor-pointer whitespace-nowrap self-start sm:self-auto"
                >
                  <span>Open Blotter</span>
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {sim.warnings.length > 0 && (
            <div className="p-4 rounded-xl bg-amber-950/35 border border-amber-700/50 space-y-1.5 text-xs text-amber-200">
              {sim.warnings.map((w, idx) => (
                <p key={idx} className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </p>
              ))}
            </div>
          )}

          {/* Overnight Gap Stress Table */}
          <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800">
              <h2 className="text-sm font-semibold text-slate-100">
                {isCryptoMode
                  ? '24/7 Crypto Drawdown / Flash-Crash Stress Test'
                  : 'Overnight Gap-Down Stress Test (Stop-Through Risk)'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {isCryptoMode
                  ? 'Simulates sudden 24/7 liquidation cascades (-10% to -40%) where stop-market orders slip past planned stops.'
                  : 'Simulates index/underlying overnight gap openings where stop orders fill below your planned stop price.'}
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 font-sans">
                    <th className="py-3 px-5 font-medium">Underlying Gap</th>
                    <th className="py-3 px-3 text-right font-medium">Effective Position Gap</th>
                    <th className="py-3 px-3 text-right font-medium">Projected Portfolio Loss</th>
                    <th className="py-3 px-3 text-right font-medium">% of Equity</th>
                    <th className="py-3 px-5 text-right font-medium">Excess Over Stops</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {sim.gapScenarios.map((g) => (
                    <tr key={g.underlyingGapPct} className="hover:bg-slate-800/30">
                      <td className="py-3 px-5 text-slate-200">{g.underlyingGapPct}%</td>
                      <td className="py-3 px-3 text-right text-amber-300">{g.effectiveGapPct}%</td>
                      <td className="py-3 px-3 text-right text-red-400 font-semibold">
                        -{fmtCurrency(g.projectedLossDollar)}
                      </td>
                      <td className="py-3 px-3 text-right text-red-300">
                        -{fmtPct(g.projectedLossPctEquity, 2)}
                      </td>
                      <td className="py-3 px-5 text-right text-slate-300">
                        {g.exceedsPlannedStopByDollar > 0 ? `+${fmtCurrency(g.exceedsPlannedStopByDollar)}` : 'Covered'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
