import React, { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Download, Play, RefreshCw } from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  createDefaultSmartMoneyFetcher,
  csvCell,
  downloadTextFile,
  fmtCurrency,
  fmtPct,
  fmtPrice,
  fmtQty,
  fmtSignedCurrency,
  type SmartMoneyFetcher,
} from '../utils';

export interface SmartMoneyWalletSummary {
  id: number;
  label: string;
  chain: string;
  address: string;
  category: string;
}

interface CopyBacktestMetrics {
  initialCapital: number;
  finalEquity: number;
  netPnl: number;
  totalReturnPct: number;
  benchmarkReturnPct: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  winRatePct: number;
  profitFactor: number;
  expectancyR: number;
  totalTrades: number;
  totalFeesUsd: number;
  totalSlippageUsd: number;
  totalFundingDragUsd: number;
  avgHoldingBars: number;
}

interface CopyTradeRow {
  id: number;
  symbol: string;
  direction: 'long' | 'short';
  signalDate: string;
  entryDate: string;
  exitDate: string;
  whaleEntryPrice: number | null;
  copyEntryPrice: number;
  exitPrice: number;
  qty: number;
  notionalUsd: number;
  grossPnl: number;
  feesUsd: number;
  slippageUsd: number;
  fundingDragUsd: number;
  netPnl: number;
  returnPct: number;
  rMultiple: number;
  holdingBars: number;
  exitReason: string;
}

interface EquityPoint {
  date: string;
  strategyEquity: number;
  baselineEquity?: number;
  benchmarkEquity: number;
  drawdownPct: number;
}

interface SignalBacktestResult {
  mode: 'signal_strategy';
  symbol: string;
  dateRange: { start: string; end: string };
  historyCoverage: {
    totalBars: number;
    barsWithFunding: number;
    barsWithTopTrader: number;
    barsWithStablecoins: number;
  };
  metrics: CopyBacktestMetrics;
  baselineMetrics: CopyBacktestMetrics;
  filterImpact: {
    tradesFilteredOut: number;
    returnDeltaPct: number;
    sharpeDelta: number;
    drawdownReductionPct: number;
    expectancyRDelta: number;
  };
  equityCurve: EquityPoint[];
  trades: CopyTradeRow[];
  warnings: string[];
}

interface WalletCopyReplayResult {
  mode: 'wallet_copy_replay';
  walletLabel: string;
  chain: string;
  symbol: string;
  eventsAnalyzed: number;
  eventsExecuted: number;
  metrics: CopyBacktestMetrics;
  rawWhaleMetrics: CopyBacktestMetrics;
  latencyFrictionDragUsd: number;
  equityCurve: EquityPoint[];
  trades: CopyTradeRow[];
  warnings: string[];
}

const BACKTEST_COINS = [
  'BTC-USD',
  'ETH-USD',
  'SOL-USD',
  'XRP-USD',
  'DOGE-USD',
  'AVAX-USD',
  'LINK-USD',
  'SUI-USD',
  'PEPE-USD',
  'SHIB-USD',
  'WIF-USD',
  'BONK-USD',
  'FLOKI-USD',
  'POPCAT-USD',
  'PENGU-USD',
  'TRUMP-USD',
  'FARTCOIN-USD',
];

export interface SmartMoneyBacktestPanelProps {
  wallets: SmartMoneyWalletSummary[];
  initialWalletId?: number | null;
  initialMode?: 'signal' | 'wallet';
  initialSymbol?: string | null;
  apiBase?: string;
  fetcher?: SmartMoneyFetcher;
}

export function SmartMoneyBacktestPanel({
  wallets,
  initialWalletId = null,
  initialMode = 'signal',
  initialSymbol = null,
  apiBase = '/api/smart-money',
  fetcher,
}: SmartMoneyBacktestPanelProps) {
  const apiFetch = useMemo(
    () => fetcher ?? createDefaultSmartMoneyFetcher(apiBase),
    [fetcher, apiBase]
  );
  const baseUrl = apiBase.replace(/\/$/, '');
  const [mode, setMode] = useState<'signal' | 'wallet'>(initialMode);

  // Shared realistic execution & risk parameters
  const [symbol, setSymbol] = useState(() =>
    initialSymbol && BACKTEST_COINS.includes(initialSymbol) ? initialSymbol : 'BTC-USD'
  );
  const [initialCapital, setInitialCapital] = useState(25000);
  const [positionPctEquity, setPositionPctEquity] = useState(40);
  const [stopLossPct, setStopLossPct] = useState(7);
  const [takeProfitPct, setTakeProfitPct] = useState(20);
  const [trailingStopPct, setTrailingStopPct] = useState(8);
  const [maxHoldBars, setMaxHoldBars] = useState(21);
  const [executionDelayBars, setExecutionDelayBars] = useState(1);
  const [commissionBps, setCommissionBps] = useState(10);
  const [slippageBps, setSlippageBps] = useState(20);

  // Mode A: Historical Smart-Money Signal Strategy params
  const [baseTrigger, setBaseTrigger] = useState<'ema_trend' | 'donchian_breakout' | 'rsi_pullback' | 'smart_money_only'>('ema_trend');
  const [startDate, setStartDate] = useState('2024-01-01');
  const [endDate, setEndDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [maxFundingAprPct, setMaxFundingAprPct] = useState<string>('30');
  const [minFundingSqueezeBonus, setMinFundingSqueezeBonus] = useState(true);
  const [minTopTraderLs, setMinTopTraderLs] = useState<string>('');
  const [requireTopAboveCrowd, setRequireTopAboveCrowd] = useState(false);
  const [minTakerBuyPct, setMinTakerBuyPct] = useState<string>('');
  const [requireStablecoinInflow, setRequireStablecoinInflow] = useState(true);

  // Mode B: Wallet Copy-Trade Replay params
  const [selectedWalletId, setSelectedWalletId] = useState<number>(() => {
    if (initialWalletId && wallets.some((w) => w.id === initialWalletId)) return initialWalletId;
    const btcOrHl = wallets.find((w) => w.chain === 'HYPERLIQUID' || w.chain === 'BTC' || w.chain === 'ETH');
    return btcOrHl?.id ?? wallets[0]?.id ?? 0;
  });
  const [minEventUsd, setMinEventUsd] = useState(50000);
  const [followShorts, setFollowShorts] = useState(true);
  const [mirrorWalletExits, setMirrorWalletExits] = useState(true);

  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const syncHistoryMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ symbol: string; syncedDays: number; sources: string[]; warnings: string[] }>(
        `${baseUrl}/history/sync`,
        { method: 'POST', body: JSON.stringify({ symbol }), timeoutMs: 45_000 }
      ),
    onSuccess: (res) => {
      setSyncNotice(`Synced ${res.syncedDays} daily historical rows for ${res.symbol} (${res.sources.join(' + ')}).`);
    },
  });

  const signalBacktestMutation = useMutation({
    mutationFn: (forceSync: boolean) =>
      apiFetch<{ result: SignalBacktestResult; syncSources: string[] }>(`${baseUrl}/backtest/signal`, {
        method: 'POST',
        timeoutMs: 45_000,
        body: JSON.stringify({
          symbol,
          baseTrigger,
          startDate,
          endDate,
          initialCapital,
          positionPctEquity,
          stopLossPct,
          takeProfitPct,
          trailingStopPct,
          maxHoldBars,
          commissionBps,
          slippageBps,
          executionDelayBars,
          maxFundingAprPct: maxFundingAprPct.trim() === '' ? null : Number(maxFundingAprPct),
          minFundingSqueezeBonus,
          minTopTraderLs: minTopTraderLs.trim() === '' ? null : Number(minTopTraderLs),
          requireTopAboveCrowd,
          minTakerBuyPct: minTakerBuyPct.trim() === '' ? null : Number(minTakerBuyPct),
          requireStablecoinInflow,
          forceSync,
        }),
      }),
  });

  const walletReplayMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ result: WalletCopyReplayResult; eventSource: string }>(`${baseUrl}/backtest/wallet-copy`, {
        method: 'POST',
        timeoutMs: 45_000,
        body: JSON.stringify({
          walletId: selectedWalletId,
          symbol,
          initialCapital,
          positionPctEquity,
          stopLossPct,
          takeProfitPct,
          trailingStopPct,
          maxHoldBars,
          executionDelayBars,
          copySlippageBps: slippageBps,
          commissionBps,
          minEventUsd,
          followShorts,
          mirrorWalletExits,
        }),
      }),
  });

  const activeResult =
    mode === 'signal' ? signalBacktestMutation.data?.result ?? null : walletReplayMutation.data?.result ?? null;
  const activeError = mode === 'signal' ? signalBacktestMutation.error : walletReplayMutation.error;
  const isRunning = signalBacktestMutation.isPending || walletReplayMutation.isPending;

  const selectedWallet = useMemo(
    () => wallets.find((w) => w.id === selectedWalletId) ?? wallets[0] ?? null,
    [wallets, selectedWalletId]
  );

  const exportTradesCsv = () => {
    if (!activeResult || activeResult.trades.length === 0) return;
    const headers = [
      'ID',
      'Symbol',
      'Direction',
      'Signal Date',
      'Entry Date',
      'Exit Date',
      'Whale Entry',
      'Copy Entry',
      'Exit Price',
      'Qty',
      'Fees USD',
      'Slippage USD',
      'Funding Drag USD',
      'Net PnL USD',
      'Return %',
      'R Multiple',
      'Hold Bars',
      'Exit Reason',
    ];
    const rows = activeResult.trades.map((t) =>
      [
        t.id,
        t.symbol,
        t.direction,
        t.signalDate,
        t.entryDate,
        t.exitDate,
        t.whaleEntryPrice ?? '',
        t.copyEntryPrice,
        t.exitPrice,
        t.qty,
        t.feesUsd,
        t.slippageUsd,
        t.fundingDragUsd,
        t.netPnl,
        t.returnPct,
        t.rMultiple,
        t.holdingBars,
        t.exitReason,
      ]
        .map(csvCell)
        .join(',')
    );
    downloadTextFile(
      `smart-money-backtest-${activeResult.symbol.toLowerCase()}.csv`,
      [headers.join(','), ...rows].join('\n'),
      'text/csv;charset=utf-8'
    );
  };

  return (
    <div className="space-y-6">
      {/* Mode Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800">
          <button
            type="button"
            onClick={() => setMode('signal')}
            className={`px-3.5 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              mode === 'signal' ? 'bg-blue-600/20 text-blue-300' : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Historical Smart-Money A/B Backtest
          </button>
          <button
            type="button"
            onClick={() => setMode('wallet')}
            className={`px-3.5 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              mode === 'wallet' ? 'bg-blue-600/20 text-blue-300' : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Wallet Copy-Trade Replay
          </button>
        </div>

        {mode === 'signal' && (
          <button
            type="button"
            onClick={() => syncHistoryMutation.mutate()}
            disabled={syncHistoryMutation.isPending}
            className="h-9 px-3.5 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncHistoryMutation.isPending ? 'animate-spin' : ''}`} />
            <span>Sync Historical Funding + Stablecoins</span>
          </button>
        )}
      </div>

      {syncNotice && (
        <div className="rounded-xl bg-emerald-950/30 border border-emerald-800/60 p-3 text-xs text-emerald-200">
          {syncNotice}
        </div>
      )}

      {/* Configuration Form */}
      <section className="rounded-xl bg-[#111827] border border-slate-800 p-4 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              {mode === 'signal'
                ? 'Realistic Smart-Money Signal Backtest (Zero-Lookahead A/B Proof)'
                : 'Realistic Wallet Copy-Trade Replay (Delayed Execution & Slippage Friction)'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {mode === 'signal'
                ? 'Tests your crypto strategy with real historical Hyperliquid/OKX funding, Top Trader L/S, Taker Flow, and DeFiLlama stablecoin supply — automatically compared against a Price-Only baseline.'
                : 'Replays a watched wallet’s real historical Hyperliquid fills or BTC/ETH on-chain flows with copy-execution delay, adverse slippage, exchange fees, and your own hard stop-loss guardrails.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => (mode === 'signal' ? signalBacktestMutation.mutate(false) : walletReplayMutation.mutate())}
            disabled={isRunning || (mode === 'wallet' && !selectedWallet)}
            className="h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isRunning ? 'Simulating...' : 'Run Realistic Backtest'}</span>
          </button>
        </div>

        {/* Core Parameters Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          {mode === 'wallet' && (
            <div className="col-span-2">
              <label className="block text-slate-400 mb-1">Watched Wallet to Follow</label>
              <select
                value={selectedWalletId}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  setSelectedWalletId(id);
                  const w = wallets.find((x) => x.id === id);
                  if (w?.chain === 'BTC') setSymbol('BTC-USD');
                  else if (w?.chain === 'ETH' || w?.chain === 'BASE' || w?.chain === 'ARB') setSymbol('ETH-USD');
                  else if (w?.chain === 'SOL') setSymbol('SOL-USD');
                }}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-slate-100"
              >
                {wallets.map((w) => (
                  <option key={w.id} value={w.id}>
                    [{w.chain}] {w.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-slate-400 mb-1">Crypto Pair</label>
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            >
              {BACKTEST_COINS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          {mode === 'signal' && (
            <div>
              <label className="block text-slate-400 mb-1">Base Entry Trigger</label>
              <select
                value={baseTrigger}
                onChange={(e) => setBaseTrigger(e.target.value as any)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-slate-100"
              >
                <option value="ema_trend">EMA 9 &gt; EMA 21 Trend</option>
                <option value="donchian_breakout">Donchian 20d Breakout</option>
                <option value="rsi_pullback">RSI(14) Pullback Dip</option>
                <option value="smart_money_only">Pure Smart Money Gate</option>
              </select>
            </div>
          )}

          {mode === 'signal' && (
            <>
              <div>
                <label className="block text-slate-400 mb-1">Start Date</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">End Date</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-slate-400 mb-1">Capital ($)</label>
            <input
              type="number"
              min={500}
              step={500}
              value={initialCapital}
              onChange={(e) => setInitialCapital(Number(e.target.value) || 25000)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Copy Delay (Bars)</label>
            <select
              value={executionDelayBars}
              onChange={(e) => setExecutionDelayBars(Number(e.target.value))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            >
              <option value={1}>+1 Bar Open (Realistic)</option>
              <option value={2}>+2 Bars Open (Late Copy)</option>
              <option value={3}>+3 Bars Open (Stress Test)</option>
            </select>
          </div>
        </div>

        {/* Friction & Risk Guardrails Row */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs pt-2 border-t border-slate-800/80">
          <div>
            <label className="block text-slate-400 mb-1">Size (% Equity)</label>
            <input
              type="number"
              min={5}
              max={100}
              value={positionPctEquity}
              onChange={(e) => setPositionPctEquity(Number(e.target.value) || 30)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Hard Stop (%)</label>
            <input
              type="number"
              min={1}
              max={40}
              step={0.5}
              value={stopLossPct}
              onChange={(e) => setStopLossPct(Number(e.target.value) || 7)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Take Profit (%)</label>
            <input
              type="number"
              min={2}
              max={150}
              value={takeProfitPct}
              onChange={(e) => setTakeProfitPct(Number(e.target.value) || 20)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Trailing Stop (%)</label>
            <input
              type="number"
              min={0}
              max={40}
              step={0.5}
              value={trailingStopPct}
              onChange={(e) => setTrailingStopPct(Number(e.target.value) || 0)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Copy Slippage (bps)</label>
            <input
              type="number"
              min={0}
              max={200}
              value={slippageBps}
              onChange={(e) => setSlippageBps(Number(e.target.value) || 0)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Exchange Fee (bps)</label>
            <input
              type="number"
              min={0}
              max={100}
              value={commissionBps}
              onChange={(e) => setCommissionBps(Number(e.target.value) || 0)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
            />
          </div>
        </div>

        {/* Mode-Specific Filters */}
        {mode === 'signal' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs pt-2 border-t border-slate-800/80">
            <div>
              <label className="block text-slate-400 mb-1">Max Funding APR (%)</label>
              <input
                type="number"
                value={maxFundingAprPct}
                onChange={(e) => setMaxFundingAprPct(e.target.value)}
                placeholder="e.g. 30 (blank=off)"
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Min Top Trader L/S</label>
              <input
                type="number"
                step={0.05}
                value={minTopTraderLs}
                onChange={(e) => setMinTopTraderLs(e.target.value)}
                placeholder="e.g. 1.05 (blank=off)"
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Min Taker Buy (%)</label>
              <input
                type="number"
                step={1}
                value={minTakerBuyPct}
                onChange={(e) => setMinTakerBuyPct(e.target.value)}
                placeholder="e.g. 51 (blank=off)"
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            </div>
            <label className="flex items-center gap-2 pt-4 text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={requireStablecoinInflow}
                onChange={(e) => setRequireStablecoinInflow(e.target.checked)}
                className="rounded border-slate-600 bg-[#0B0F17]"
              />
              <span>Require Stablecoin 7D Inflow</span>
            </label>
            <div className="flex flex-col justify-center gap-1.5 pt-2">
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={minFundingSqueezeBonus}
                  onChange={(e) => setMinFundingSqueezeBonus(e.target.checked)}
                  className="rounded border-slate-600 bg-[#0B0F17]"
                />
                <span>Allow Short-Squeeze Override</span>
              </label>
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireTopAboveCrowd}
                  onChange={(e) => setRequireTopAboveCrowd(e.target.checked)}
                  className="rounded border-slate-600 bg-[#0B0F17]"
                />
                <span>Require Top Traders &gt; Crowd</span>
              </label>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-2 border-t border-slate-800/80">
            <div>
              <label className="block text-slate-400 mb-1">Min Whale Event Size (USD)</label>
              <input
                type="number"
                min={1000}
                step={10000}
                value={minEventUsd}
                onChange={(e) => setMinEventUsd(Number(e.target.value) || 25000)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            </div>
            <label className="flex items-center gap-2 pt-4 text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={mirrorWalletExits}
                onChange={(e) => setMirrorWalletExits(e.target.checked)}
                className="rounded border-slate-600 bg-[#0B0F17]"
              />
              <span>Mirror Whale Exits (Delayed)</span>
            </label>
            <label className="flex items-center gap-2 pt-4 text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={followShorts}
                onChange={(e) => setFollowShorts(e.target.checked)}
                className="rounded border-slate-600 bg-[#0B0F17]"
              />
              <span>Copy Short Perp Positions Too</span>
            </label>
          </div>
        )}
      </section>

      {activeError && (
        <div className="rounded-xl bg-rose-950/30 border border-rose-800/70 p-4 text-sm text-rose-200">
          {(activeError as Error).message}
        </div>
      )}

      {/* Results View */}
      {activeResult && (
        <div className="space-y-6">
          {activeResult.warnings.length > 0 && (
            <div className="rounded-xl bg-amber-950/25 border border-amber-800/60 p-3 text-xs text-amber-200">
              {activeResult.warnings.join(' · ')}
            </div>
          )}

          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
              <p className="text-xs text-slate-400">Net Return (Realistic)</p>
              <p
                className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                  activeResult.metrics.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {fmtPct(activeResult.metrics.totalReturnPct, 2, true)}
              </p>
              <p className="text-[11px] text-slate-500 font-mono">
                {fmtSignedCurrency(activeResult.metrics.netPnl)} · B&amp;H {fmtPct(activeResult.metrics.benchmarkReturnPct, 1, true)}
              </p>
            </div>

            <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
              <p className="text-xs text-slate-400">Sharpe / Profit Factor</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-100">
                {activeResult.metrics.sharpeRatio.toFixed(2)}
                <span className="text-sm text-slate-400 ml-1.5">/ PF {activeResult.metrics.profitFactor.toFixed(2)}</span>
              </p>
              <p className="text-[11px] text-slate-500 font-mono">
                Exp {activeResult.metrics.expectancyR >= 0 ? '+' : ''}
                {activeResult.metrics.expectancyR.toFixed(2)}R · Win {activeResult.metrics.winRatePct}%
              </p>
            </div>

            <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
              <p className="text-xs text-slate-400">Max Drawdown</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-rose-400">
                -{activeResult.metrics.maxDrawdownPct.toFixed(2)}%
              </p>
              <p className="text-[11px] text-slate-500 font-mono">
                {activeResult.metrics.totalTrades} trades · Avg {activeResult.metrics.avgHoldingBars}d hold
              </p>
            </div>

            <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
              <p className="text-xs text-slate-400">Realism Friction Cost</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-amber-300">
                {fmtCurrency(
                  activeResult.metrics.totalFeesUsd +
                    activeResult.metrics.totalSlippageUsd +
                    Math.max(0, activeResult.metrics.totalFundingDragUsd)
                )}
              </p>
              <p className="text-[11px] text-slate-500 font-mono">
                Fees {fmtCurrency(activeResult.metrics.totalFeesUsd, 0)} · Slip {fmtCurrency(activeResult.metrics.totalSlippageUsd, 0)}
              </p>
            </div>

            <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
              <p className="text-xs text-slate-400">
                {activeResult.mode === 'signal_strategy' ? 'Smart Money A/B Lift' : 'Copy Latency Drag'}
              </p>
              {activeResult.mode === 'signal_strategy' ? (
                <>
                  <p
                    className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                      activeResult.filterImpact.sharpeDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {activeResult.filterImpact.sharpeDelta >= 0 ? '+' : ''}
                    {activeResult.filterImpact.sharpeDelta.toFixed(2)} Sharpe
                  </p>
                  <p className="text-[11px] text-slate-500 font-mono">
                    DD {activeResult.filterImpact.drawdownReductionPct >= 0 ? '-' : '+'}
                    {Math.abs(activeResult.filterImpact.drawdownReductionPct).toFixed(1)}% · Filtered{' '}
                    {activeResult.filterImpact.tradesFilteredOut}
                  </p>
                </>
              ) : (
                <>
                  <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-amber-300">
                    {fmtSignedCurrency(-activeResult.latencyFrictionDragUsd)}
                  </p>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {activeResult.eventsExecuted}/{activeResult.eventsAnalyzed} whale moves copied
                  </p>
                </>
              )}
            </div>
          </div>

          {/* Equity Curve Comparison */}
          <section className="rounded-xl bg-[#111827] border border-slate-800 p-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Equity Curve Comparison · {activeResult.symbol}
                </h3>
                <p className="text-xs text-slate-400">
                  {activeResult.mode === 'signal_strategy'
                    ? `Smart-Money Filtered vs. Price-Only Baseline vs. Buy & Hold (${activeResult.historyCoverage.barsWithStablecoins}d stablecoins, ${activeResult.historyCoverage.barsWithFunding}d funding, ${activeResult.historyCoverage.barsWithTopTrader}d top-trader)`
                    : `Realistic Delayed Copy-Trade vs. Idealized Zero-Delay Whale Entry vs. Buy & Hold`}
                </p>
              </div>
              {activeResult.trades.length > 0 && (
                <button
                  type="button"
                  onClick={exportTradesCsv}
                  className="h-8 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              )}
            </div>

            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={activeResult.equityCurve} margin={{ top: 8, right: 16, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="date" stroke="#64748b" tick={{ fill: '#94a3b8', fontSize: 11 }} minTickGap={28} />
                  <YAxis
                    stroke="#64748b"
                    tick={{ fill: '#94a3b8', fontSize: 11 }}
                    tickFormatter={(v) => `$${(Number(v) / 1000).toFixed(0)}k`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E1422',
                      borderColor: '#334155',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                    formatter={(val: unknown) => [fmtCurrency(Number(val)), '']}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line
                    type="monotone"
                    dataKey="strategyEquity"
                    name={activeResult.mode === 'signal_strategy' ? 'Smart Money Strategy' : 'Realistic Copy-Trade'}
                    stroke="#10b981"
                    strokeWidth={2}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="baselineEquity"
                    name={activeResult.mode === 'signal_strategy' ? 'Price-Only Baseline' : 'Idealized Whale (0-Delay)'}
                    stroke="#3b82f6"
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="benchmarkEquity"
                    name={`Buy & Hold ${activeResult.symbol}`}
                    stroke="#64748b"
                    strokeWidth={1.25}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Trade Ledger */}
          <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">
                Simulated Copy-Trade Ledger ({activeResult.trades.length} Trades)
              </h3>
              <span className="text-xs text-slate-500">All fills include delay, copy slippage &amp; exchange fees</span>
            </div>
            {activeResult.trades.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No closed trades matched your criteria in this window. Try loosening filters or widening the date range.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 font-sans">
                      <th className="py-2.5 px-4">Signal → Entry</th>
                      <th className="py-2.5 px-3">Exit</th>
                      <th className="py-2.5 px-3">Side</th>
                      <th className="py-2.5 px-3 text-right">Copy Entry</th>
                      <th className="py-2.5 px-3 text-right">Exit Px</th>
                      <th className="py-2.5 px-3 text-right">Qty</th>
                      <th className="py-2.5 px-3 text-right">Fees + Slip</th>
                      <th className="py-2.5 px-3 text-right">Net PnL</th>
                      <th className="py-2.5 px-3 text-right">R</th>
                      <th className="py-2.5 px-4">Exit Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {activeResult.trades.slice(0, 60).map((t) => (
                      <tr key={t.id} className="hover:bg-slate-800/35">
                        <td className="py-2.5 px-4 text-slate-300 whitespace-nowrap">
                          {t.signalDate.slice(0, 10)} → {t.entryDate.slice(0, 10)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">{t.exitDate.slice(0, 10)}</td>
                        <td
                          className={`py-2.5 px-3 font-semibold uppercase ${
                            t.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {t.direction}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-100">{fmtPrice(t.copyEntryPrice)}</td>
                        <td className="py-2.5 px-3 text-right text-slate-300">{fmtPrice(t.exitPrice)}</td>
                        <td className="py-2.5 px-3 text-right text-slate-300">{fmtQty(t.qty, t.symbol)}</td>
                        <td className="py-2.5 px-3 text-right text-amber-300">
                          {fmtCurrency(t.feesUsd + t.slippageUsd)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-semibold ${
                            t.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtSignedCurrency(t.netPnl)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right ${
                            t.rMultiple >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {t.rMultiple >= 0 ? '+' : ''}
                          {t.rMultiple.toFixed(2)}R
                        </td>
                        <td className="py-2.5 px-4 font-sans text-slate-400">{t.exitReason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
