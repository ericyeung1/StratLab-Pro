import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  CandlestickChart,
  Check,
  Copy,
  ExternalLink,
  Flame,
  FlaskConical,
  Layers,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  createDefaultSmartMoneyFetcher,
  fmtPct,
  fmtPrice,
  fmtQty,
  roundPrice,
  type SmartMoneyFetcher,
} from '../utils';
import { SmartMoneyBacktestPanel } from './SmartMoneyBacktestWidget';

type SmartMoneyTab = 'signals' | 'memecoins' | 'radar' | 'wallets' | 'backtest' | 'tape-flows';
type WalletChain = 'BTC' | 'ETH' | 'BASE' | 'ARB' | 'BSC' | 'SOL' | 'HYPERLIQUID';
type WalletCategory =
  | 'Whale'
  | 'Exchange Reserve'
  | 'Market Maker'
  | 'Smart Trader'
  | 'Fund / Treasury'
  | 'Custom';

interface SmartMoneyLiveSignal {
  id: number;
  signalKey: string;
  chain: string;
  symbol: string;
  walletId: number | null;
  walletLabel: string;
  action: string;
  direction: 'long' | 'short';
  notionalUsd: number;
  referencePrice: number;
  confidenceScore: number;
  rationale: string;
  txHash: string;
  detectedAt: string;
}

interface SmartMoneyRadarItem {
  symbol: string;
  baseAsset: string;
  sector?: 'Major' | 'Memecoin';
  markPrice: number;
  change24hPct: number;
  dayVolumeUsd: number;
  openInterestUsd: number;
  fundingRateHourlyPct: number;
  fundingAprPct: number;
  basisPremiumBps: number;
  topTraderPositionRatio: number | null;
  topTraderAccountRatio: number | null;
  globalRetailRatio: number | null;
  smartVsRetailSpread: number | null;
  takerBuyUsd1h: number | null;
  takerSellUsd1h: number | null;
  takerBuyPct1h: number | null;
  smartScore: number;
  signalLabel: string;
  signalRationale: string;
  sources: string[];
}

interface MemecoinDexToken {
  id: string;
  chain: 'SOL' | 'BASE' | 'ETH' | 'BSC' | 'ARB';
  chainId: 'solana' | 'base' | 'ethereum' | 'bsc' | 'arbitrum';
  dexId: string;
  symbol: string;
  pairSymbol: string;
  name: string;
  tokenAddress: string;
  pairAddress: string;
  priceUsd: number;
  change5mPct: number;
  change1hPct: number;
  change24hPct: number;
  volume1hUsd: number;
  volume24hUsd: number;
  liquidityUsd: number;
  fdvUsd: number;
  buys1h: number;
  sells1h: number;
  buys5m: number;
  sells5m: number;
  buyPressure1hPct: number;
  volToLiqRatio: number;
  liquidityRisk: 'Healthy' | 'Moderate' | 'Thin / High Risk';
  smartMemeScore: number;
  direction: 'long' | 'short' | 'neutral';
  signalLabel: string;
  rationale: string;
  ageHours: number | null;
  boostAmount: number;
  explorerUrl: string;
}

interface MemecoinRadarResponse {
  updatedAt: string;
  chainFilter: string;
  query: string;
  perpMemecoins: SmartMoneyRadarItem[];
  dexTokens: MemecoinDexToken[];
  summary: {
    trackedPerpCount: number;
    trackedDexCount: number;
    dexBuySignals: number;
    totalDexVolume24hUsd: number;
    topChain: string | null;
  };
  sources: string[];
  warnings: string[];
}

interface SmartMoneyRadarResponse {
  updatedAt: string;
  assets: SmartMoneyRadarItem[];
  marketPulse: {
    totalTrackedOiUsd: number;
    avgFundingAprPct: number;
    bullishCount: number;
    bearishCount: number;
    highestConvictionAsset: string | null;
    mostCrowdedAsset: string | null;
  };
  warnings: string[];
}

interface WhaleTapeTrade {
  id: string;
  symbol: string;
  exchange: 'Coinbase' | 'Kraken';
  side: 'buy' | 'sell';
  price: number;
  size: number;
  notionalUsd: number;
  timestamp: string;
}

interface WhaleTapeResponse {
  updatedAt: string;
  symbol: string;
  minUsd: number;
  trades: WhaleTapeTrade[];
  summary: {
    whaleBuyUsd: number;
    whaleSellUsd: number;
    netFlowUsd: number;
    buyPressurePct: number;
    tradeCount: number;
    largestPrintUsd: number;
  };
  sources: string[];
  warnings: string[];
}

interface OnChainFlowsResponse {
  updatedAt: string;
  chains: Array<{
    name: string;
    tokenSymbol: string;
    tvlUsd: number;
    change1dPct: number | null;
    change7dPct: number | null;
  }>;
  stablecoins: Array<{
    name: string;
    symbol: string;
    circulatingUsd: number;
    change1dUsd: number;
    change7dUsd: number;
    change7dPct: number;
  }>;
  stablecoinTotals: {
    totalSupplyUsd: number;
    netFlow1dUsd: number;
    netFlow7dUsd: number;
  };
  hotProtocols: Array<{
    name: string;
    symbol: string;
    category: string;
    chain: string;
    tvlUsd: number;
    change1dPct: number | null;
    change7dPct: number | null;
  }>;
  sources: string[];
  warnings: string[];
}

interface WatchedWallet {
  id: number;
  label: string;
  chain: WalletChain;
  address: string;
  category: WalletCategory;
  notes: string;
  lastNativeBalance: number | null;
  prevNativeBalance: number | null;
  lastUsdValue: number | null;
  prevUsdValue: number | null;
  hyperliquidEquityUsd: number | null;
  openPerpCount: number;
  netFlowLabel: string;
  provider: string;
  lastCheckedAt: string | null;
  explorerUrl: string;
}

interface WalletActivityResponse {
  walletId: number;
  chain: WalletChain;
  address: string;
  label: string;
  snapshot: {
    chain: WalletChain;
    address: string;
    nativeSymbol: string;
    nativeBalance: number;
    usdValue: number;
    hyperliquidEquityUsd: number | null;
    openPerpCount: number;
    recentTxCount: number;
    netFlowLabel: string;
    provider: string;
    checkedAt: string;
    warning?: string;
  };
  transfers: Array<{
    hash: string;
    timestamp: string;
    direction: 'IN' | 'OUT' | 'PERP' | 'TX';
    asset: string;
    amount: number;
    usdValue: number | null;
    counterparty: string;
    note?: string;
  }>;
  perpPositions: Array<{
    coin: string;
    side: 'LONG' | 'SHORT';
    size: number;
    entryPrice: number;
    positionValueUsd: number;
    unrealizedPnlUsd: number;
    returnOnEquityPct: number;
    leverage: number;
    liquidationPrice: number | null;
  }>;
  explorerUrl: string;
  checkedAt: string;
  wallet?: WatchedWallet;
}

function fmtUsdCompact(val: number | null | undefined, signed = false): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = signed ? (val > 0 ? '+' : val < 0 ? '-' : '') : val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
}

function fmtShortTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 19).replace('T', ' ');
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function shortenAddr(addr: string): string {
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 8)}...${addr.slice(-6)}`;
}

function nativeTickerForChain(chain: WalletChain): string {
  if (chain === 'BTC') return 'BTC';
  if (chain === 'SOL') return 'SOL';
  if (chain === 'BSC') return 'BNB';
  return 'ETH';
}

function isSafeHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const ALL_CHAINS: WalletChain[] = ['BTC', 'ETH', 'BASE', 'ARB', 'BSC', 'SOL', 'HYPERLIQUID'];
const MEME_DEX_CHAINS: Array<{ id: string; label: string }> = [
  { id: 'all', label: 'All Chains' },
  { id: 'solana', label: 'Solana' },
  { id: 'base', label: 'Base' },
  { id: 'ethereum', label: 'Ethereum' },
  { id: 'bsc', label: 'BSC' },
  { id: 'arbitrum', label: 'Arbitrum' },
];
const TAPE_SYMBOLS = [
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
const WHALE_THRESHOLDS = [5000, 10000, 25000, 50000, 100000];
const WALLET_CATEGORIES: WalletCategory[] = [
  'Whale',
  'Smart Trader',
  'Exchange Reserve',
  'Market Maker',
  'Fund / Treasury',
  'Custom',
];

export interface SmartMoneyStageOrderPayload {
  symbol: string;
  direction: 'long' | 'short';
  strategy_name: string;
  entry_price: number;
  shares: number;
  stop_price: number;
  target_price: number;
  leverage_factor: number;
}

export interface SmartMoneyWidgetProps {
  /** Base API URL where createSmartMoneyRouter() is mounted (default: '/api/smart-money') */
  apiBase?: string;
  /** Optional custom HTTP fetcher (defaults to standard fetch) */
  fetcher?: SmartMoneyFetcher;
  /** Optional callback when user clicks "Chart" on a coin */
  onOpenSymbolChart?: (symbol: string) => void;
  /** Optional callback when user clicks "Open Paper Blotter" after staging a follow */
  onOpenBlotter?: () => void;
  /** Optional custom handler when user clicks "Paper Follow" (defaults to POST /api/paper-orders) */
  onStageOrder?: (payload: SmartMoneyStageOrderPayload) => Promise<{ id: number }>;
  /** Optional endpoint used by default Paper Follow handler (default: '/api/paper-orders') */
  paperOrdersEndpoint?: string;
}

export function SmartMoneyWidget({
  apiBase = '/api/smart-money',
  fetcher,
  onOpenSymbolChart = () => {},
  onOpenBlotter,
  onStageOrder,
  paperOrdersEndpoint = '/api/paper-orders',
}: SmartMoneyWidgetProps) {
  const apiFetch = useMemo(
    () => fetcher ?? createDefaultSmartMoneyFetcher(apiBase),
    [fetcher, apiBase]
  );
  const baseUrl = apiBase.replace(/\/$/, '');
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<SmartMoneyTab>('signals');
  const [tapeFlowsSubTab, setTapeFlowsSubTab] = useState<'tape' | 'flows'>('tape');
  const [pollIntervalMs, setPollIntervalMs] = useState<number>(0);

  // Backtest deep-link state
  const [replayWalletId, setReplayWalletId] = useState<number | null>(null);
  const [backtestInitialMode, setBacktestInitialMode] = useState<'signal' | 'wallet'>('signal');
  const [backtestInitialSymbol, setBacktestInitialSymbol] = useState<string | null>(null);

  // Live Signals state
  const [signalChainFilter, setSignalChainFilter] = useState<string>('ALL');
  const [signalDirectionFilter, setSignalDirectionFilter] = useState<'ALL' | 'long' | 'short'>('ALL');
  const [stagedNotice, setStagedNotice] = useState<{ symbol: string; direction: string; id: number } | null>(null);
  const [stagingKey, setStagingKey] = useState<string | null>(null);

  // Live Radar sector filter
  const [radarSectorFilter, setRadarSectorFilter] = useState<'ALL' | 'Major' | 'Memecoin'>('ALL');

  // Memecoins Radar & DEX Scanner state
  const [memeSubTab, setMemeSubTab] = useState<'dex' | 'perps'>('dex');
  const [memeChainFilter, setMemeChainFilter] = useState<string>('all');
  const [memeSearchDraft, setMemeSearchDraft] = useState<string>('');
  const [memeSearchApplied, setMemeSearchApplied] = useState<string>('');
  const [memeOnlyBuys, setMemeOnlyBuys] = useState<boolean>(false);

  // Whale Tape state
  const [tapeSymbol, setTapeSymbol] = useState<string>('BTC-USD');
  const [minWhaleUsd, setMinWhaleUsd] = useState<number>(10000);

  // Wallet Tracker state
  const [chainFilter, setChainFilter] = useState<'ALL' | WalletChain>('ALL');
  const [selectedWalletId, setSelectedWalletId] = useState<number | null>(null);
  const [showAddWallet, setShowAddWallet] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newChain, setNewChain] = useState<WalletChain>('ETH');
  const [newAddress, setNewAddress] = useState('');
  const [newCategory, setNewCategory] = useState<WalletCategory>('Smart Trader');
  const [newNotes, setNewNotes] = useState('');
  const [walletError, setWalletError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const radarQuery = useQuery({
    queryKey: ['smart-money-radar', baseUrl],
    queryFn: () => apiFetch<SmartMoneyRadarResponse>(`${baseUrl}/radar`),
    refetchInterval: pollIntervalMs || false,
    staleTime: 15_000,
  });

  const walletsQuery = useQuery({
    queryKey: ['smart-money-wallets', baseUrl],
    queryFn: () => apiFetch<{ wallets: WatchedWallet[] }>(`${baseUrl}/wallets`),
    staleTime: 20_000,
  });

  const flowsQuery = useQuery({
    queryKey: ['smart-money-flows', baseUrl],
    queryFn: () => apiFetch<OnChainFlowsResponse>(`${baseUrl}/flows`),
    staleTime: 60_000,
  });

  const signalsQuery = useQuery({
    queryKey: ['smart-money-signals', baseUrl],
    queryFn: () => apiFetch<{ signals: SmartMoneyLiveSignal[] }>(`${baseUrl}/signals`),
    refetchInterval: activeTab === 'signals' && pollIntervalMs ? pollIntervalMs : false,
    staleTime: 15_000,
  });

  const detectSignalsMutation = useMutation({
    mutationFn: () =>
      apiFetch<{
        scannedAt: string;
        checkedChains: string[];
        newlyDetected: number;
        signals: SmartMoneyLiveSignal[];
      }>(`${baseUrl}/signals/detect`, { method: 'POST', timeoutMs: 60_000 }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['smart-money-signals'] });
      qc.invalidateQueries({ queryKey: ['smart-money-wallets'] });
      qc.invalidateQueries({ queryKey: ['smart-money-radar'] });
    },
  });

  const memecoinsQuery = useQuery({
    queryKey: ['smart-money-memecoins', baseUrl, memeChainFilter, memeSearchApplied],
    queryFn: () => {
      const qs = new URLSearchParams({ chain: memeChainFilter });
      if (memeSearchApplied.trim()) qs.set('q', memeSearchApplied.trim());
      return apiFetch<MemecoinRadarResponse>(`${baseUrl}/memecoins?${qs.toString()}`);
    },
    enabled: activeTab === 'memecoins',
    refetchInterval: activeTab === 'memecoins' && pollIntervalMs ? pollIntervalMs : false,
    staleTime: 20_000,
  });

  const stagePaperFollowMutation = useMutation({
    mutationFn: async (sig: {
      signalKey: string;
      symbol: string;
      direction: 'long' | 'short';
      chain: string;
      walletLabel: string;
      referencePrice: number;
    }) => {
      setStagingKey(sig.signalKey);
      const refPrice = sig.referencePrice > 0 ? sig.referencePrice : 1;
      const targetNotionalUsd = 2500;
      const rawShares = targetNotionalUsd / refPrice;
      const shares =
        rawShares >= 1000 ? Math.round(rawShares) : Number(Math.max(0.0001, rawShares).toFixed(4));
      const isShort = sig.direction === 'short';
      const stopPrice = Math.max(1e-10, roundPrice(refPrice * (isShort ? 1.07 : 0.93)));
      const targetPrice = Math.max(1e-10, roundPrice(refPrice * (isShort ? 0.82 : 1.18)));
      const payload: SmartMoneyStageOrderPayload = {
        symbol: sig.symbol,
        direction: sig.direction,
        strategy_name: `Smart Money Follow (${sig.chain}: ${sig.walletLabel})`.slice(0, 120),
        entry_price: roundPrice(refPrice),
        shares,
        stop_price: stopPrice,
        target_price: targetPrice,
        leverage_factor: 1,
      };
      if (onStageOrder) {
        return onStageOrder(payload);
      }
      return apiFetch<{ id: number; liveTradingEnabled?: boolean }>(paperOrdersEndpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (res, sig) => {
      setStagingKey(null);
      setStagedNotice({ symbol: sig.symbol, direction: sig.direction.toUpperCase(), id: res.id });
      qc.invalidateQueries({ queryKey: ['paper-orders'] });
    },
    onError: () => {
      setStagingKey(null);
    },
  });

  const tapeQuery = useQuery({
    queryKey: ['smart-money-tape', baseUrl, tapeSymbol, minWhaleUsd],
    queryFn: () =>
      apiFetch<WhaleTapeResponse>(
        `${baseUrl}/whale-tape?symbol=${encodeURIComponent(tapeSymbol)}&minUsd=${minWhaleUsd}`
      ),
    enabled: activeTab === 'tape-flows' && tapeFlowsSubTab === 'tape',
    refetchInterval: activeTab === 'tape-flows' && tapeFlowsSubTab === 'tape' && pollIntervalMs ? pollIntervalMs : false,
    staleTime: 8_000,
  });

  const wallets = walletsQuery.data?.wallets ?? [];
  const filteredWallets = useMemo(
    () => (chainFilter === 'ALL' ? wallets : wallets.filter((w) => w.chain === chainFilter)),
    [wallets, chainFilter]
  );

  const effectiveSelectedId = useMemo(() => {
    if (selectedWalletId && wallets.some((w) => w.id === selectedWalletId)) return selectedWalletId;
    return filteredWallets[0]?.id ?? wallets[0]?.id ?? null;
  }, [selectedWalletId, wallets, filteredWallets]);

  const walletActivityQuery = useQuery({
    queryKey: ['smart-money-wallet-activity', baseUrl, effectiveSelectedId],
    queryFn: () => apiFetch<WalletActivityResponse>(`${baseUrl}/wallets/${effectiveSelectedId}/activity`),
    enabled: activeTab === 'wallets' && effectiveSelectedId !== null,
    staleTime: 25_000,
  });

  const addWalletMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ wallet: WatchedWallet }>(`${baseUrl}/wallets`, {
        method: 'POST',
        body: JSON.stringify({
          label: newLabel.trim(),
          chain: newChain,
          address: newAddress.trim(),
          category: newCategory,
          notes: newNotes.trim(),
          syncNow: true,
        }),
      }),
    onSuccess: (res) => {
      setWalletError(null);
      setNewLabel('');
      setNewAddress('');
      setNewNotes('');
      setShowAddWallet(false);
      setSelectedWalletId(res.wallet.id);
      qc.invalidateQueries({ queryKey: ['smart-money-wallets'] });
      qc.invalidateQueries({ queryKey: ['smart-money-wallet-activity', baseUrl, res.wallet.id] });
    },
    onError: (err: Error) => {
      setWalletError(err.message || 'Unable to add wallet.');
    },
  });

  const deleteWalletMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`${baseUrl}/wallets/${id}`, { method: 'DELETE' }),
    onSuccess: (_res, id) => {
      if (selectedWalletId === id) setSelectedWalletId(null);
      qc.invalidateQueries({ queryKey: ['smart-money-wallets'] });
    },
  });

  const refreshAllWalletsMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ wallets: WatchedWallet[]; warnings: string[]; refreshedAt: string }>(
        `${baseUrl}/wallets/refresh-all`,
        { method: 'POST', timeoutMs: 60_000 }
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['smart-money-wallets'] });
      if (effectiveSelectedId) {
        qc.invalidateQueries({ queryKey: ['smart-money-wallet-activity', effectiveSelectedId] });
      }
    },
  });

  const handleManualRefresh = () => {
    qc.invalidateQueries({ queryKey: ['smart-money-radar'] });
    qc.invalidateQueries({ queryKey: ['smart-money-flows'] });
    qc.invalidateQueries({ queryKey: ['smart-money-signals'] });
    if (activeTab === 'memecoins') qc.invalidateQueries({ queryKey: ['smart-money-memecoins'] });
    if (activeTab === 'tape-flows' && tapeFlowsSubTab === 'tape') qc.invalidateQueries({ queryKey: ['smart-money-tape'] });
    if (activeTab === 'wallets' && effectiveSelectedId) {
      qc.invalidateQueries({ queryKey: ['smart-money-wallet-activity', effectiveSelectedId] });
    }
  };

  const handleCopyAddress = (w: WatchedWallet) => {
    navigator.clipboard?.writeText(w.address).catch(() => {});
    setCopiedId(w.id);
    setTimeout(() => setCopiedId((cur) => (cur === w.id ? null : cur)), 1500);
  };

  const openWalletBacktest = (walletId: number) => {
    setReplayWalletId(walletId);
    setBacktestInitialMode('wallet');
    setActiveTab('backtest');
  };

  const openSignalBacktest = (sym: string) => {
    setBacktestInitialSymbol(sym);
    setBacktestInitialMode('signal');
    setActiveTab('backtest');
  };

  const totalTrackedWalletUsd = useMemo(
    () => wallets.reduce((sum, w) => sum + (w.lastUsdValue ?? 0), 0),
    [wallets]
  );

  const liveSignals = signalsQuery.data?.signals ?? [];
  const buySignalCount = useMemo(() => liveSignals.filter((s) => s.direction === 'long').length, [liveSignals]);
  const filteredSignals = useMemo(
    () =>
      liveSignals.filter((s) => {
        if (signalChainFilter !== 'ALL' && s.chain.toUpperCase() !== signalChainFilter) return false;
        if (signalDirectionFilter !== 'ALL' && s.direction !== signalDirectionFilter) return false;
        return true;
      }),
    [liveSignals, signalChainFilter, signalDirectionFilter]
  );

  const radarAssets = radarQuery.data?.assets ?? [];
  const filteredRadarAssets = useMemo(
    () =>
      radarSectorFilter === 'ALL'
        ? radarAssets
        : radarAssets.filter((a) => (a.sector ?? 'Major') === radarSectorFilter),
    [radarAssets, radarSectorFilter]
  );
  const memecoinPerpsCount = useMemo(
    () => radarAssets.filter((a) => a.sector === 'Memecoin').length,
    [radarAssets]
  );
  const pulse = radarQuery.data?.marketPulse;
  const stableTotals = flowsQuery.data?.stablecoinTotals;

  const dexMemeTokens = memecoinsQuery.data?.dexTokens ?? [];
  const visibleDexMemeTokens = useMemo(
    () => (memeOnlyBuys ? dexMemeTokens.filter((t) => t.direction === 'long') : dexMemeTokens),
    [dexMemeTokens, memeOnlyBuys]
  );
  const perpMemeAssets = memecoinsQuery.data?.perpMemecoins ?? radarAssets.filter((a) => a.sector === 'Memecoin');

  const isRefreshing =
    radarQuery.isFetching ||
    detectSignalsMutation.isPending ||
    (activeTab === 'signals' && signalsQuery.isFetching) ||
    (activeTab === 'memecoins' && memecoinsQuery.isFetching) ||
    (activeTab === 'tape-flows' && (tapeQuery.isFetching || flowsQuery.isFetching)) ||
    (activeTab === 'wallets' && (walletActivityQuery.isFetching || refreshAllWalletsMutation.isPending));

  return (
    <div className="space-y-6">
      {/* Page Header & Live Refresh Controls */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50 text-balance">
            Crypto Smart Money
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Detect live whale moves across 7 chains, stage paper copy-trades, and run realistic delayed copy-trade backtests.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center rounded-lg bg-[#111827] border border-slate-800 p-1 text-xs">
            {[
              { label: 'Manual', ms: 0 },
              { label: '30s Live', ms: 30_000 },
              { label: '60s Live', ms: 60_000 },
            ].map((opt) => (
              <button
                key={opt.label}
                type="button"
                onClick={() => setPollIntervalMs(opt.ms)}
                className={`px-2.5 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  pollIntervalMs === opt.ms
                    ? 'bg-blue-600/20 text-blue-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isRefreshing}
            className="h-10 sm:h-9 px-3.5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh Live</span>
          </button>
        </div>
      </div>

      {/* 4-Column Live KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
          <p className="text-xs text-slate-400">Tracked Perp Open Interest</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-50">
            {pulse ? fmtUsdCompact(pulse.totalTrackedOiUsd) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-400 font-mono tabular-nums">
            Avg Funding: {pulse ? fmtPct(pulse.avgFundingAprPct, 1, true) : '—'} APR · Hyperliquid
          </p>
        </div>

        <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
          <p className="text-xs text-slate-400">Top Smart Money Conviction</p>
          {pulse?.highestConvictionAsset ? (
            <button
              type="button"
              onClick={() => onOpenSymbolChart(pulse.highestConvictionAsset!)}
              className="mt-1.5 text-left group cursor-pointer"
            >
              <span className="text-2xl font-semibold font-mono tabular-nums text-emerald-400 group-hover:underline">
                {pulse.highestConvictionAsset}
              </span>
            </button>
          ) : (
            <p className="mt-1.5 text-2xl font-semibold font-mono text-slate-300">—</p>
          )}
          <p className="mt-1 text-xs text-slate-400">
            {radarAssets[0]
              ? `${radarAssets[0].signalLabel} · Score ${radarAssets[0].smartScore > 0 ? '+' : ''}${radarAssets[0].smartScore}`
              : 'Loading live derivatives...'}
          </p>
        </div>

        <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
          <p className="text-xs text-slate-400">Stablecoin Dry Powder (7D)</p>
          <p
            className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${
              (stableTotals?.netFlow7dUsd ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {stableTotals ? fmtUsdCompact(stableTotals.netFlow7dUsd, true) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-400 font-mono tabular-nums">
            Total Supply: {stableTotals ? fmtUsdCompact(stableTotals.totalSupplyUsd) : '—'} · DeFiLlama
          </p>
        </div>

        <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
          <p className="text-xs text-slate-400">Watched Multi-Chain Wallets</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-50">
            {wallets.length}
            <span className="ml-2 text-sm font-normal text-slate-400">
              {totalTrackedWalletUsd > 0 ? fmtUsdCompact(totalTrackedWalletUsd) : '7 Chains Ready'}
            </span>
          </p>
          <p className="mt-1 text-xs text-slate-400">
            BTC · ETH · Base · Arb · BSC · SOL · HL
          </p>
        </div>
      </div>

      {/* Primary Section Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800 overflow-x-auto">
          {[
            { id: 'signals' as SmartMoneyTab, label: `Live Signals (${liveSignals.length})`, icon: Radar },
            { id: 'memecoins' as SmartMoneyTab, label: 'Memecoins', icon: Flame },
            { id: 'radar' as SmartMoneyTab, label: 'Live Radar', icon: Activity },
            { id: 'wallets' as SmartMoneyTab, label: `Whale Wallets (${wallets.length})`, icon: Wallet },
            { id: 'backtest' as SmartMoneyTab, label: 'Copy Backtest', icon: FlaskConical },
            { id: 'tape-flows' as SmartMoneyTab, label: 'Tape & Flows', icon: Layers },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[38px] px-3.5 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-blue-600/20 text-blue-300'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <p className="text-xs text-slate-500 font-mono tabular-nums">
          {radarQuery.data?.updatedAt
            ? `Last sync ${fmtShortTime(radarQuery.data.updatedAt)}`
            : 'Syncing public crypto feeds...'}
        </p>
      </div>

      {/* ================================================================== */}
      {/* TAB 0: LIVE MULTI-CHAIN COPY-TRADE SIGNALS                         */}
      {/* ================================================================== */}
      {activeTab === 'signals' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800 overflow-x-auto">
                {[
                  { id: 'ALL' as const, label: `All Signals (${liveSignals.length})` },
                  { id: 'long' as const, label: `Buy Signals (${buySignalCount})` },
                  { id: 'short' as const, label: `Sell / Short (${liveSignals.length - buySignalCount})` },
                ].map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => setSignalDirectionFilter(d.id)}
                    className={`min-h-[36px] px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      signalDirectionFilter === d.id
                        ? d.id === 'long'
                          ? 'bg-emerald-600/20 text-emerald-300'
                          : d.id === 'short'
                          ? 'bg-rose-600/20 text-rose-300'
                          : 'bg-blue-600/20 text-blue-300'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {d.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => detectSignalsMutation.mutate()}
                disabled={detectSignalsMutation.isPending}
                className="min-h-[40px] sm:min-h-[36px] px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Radar className={`w-3.5 h-3.5 ${detectSignalsMutation.isPending ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{detectSignalsMutation.isPending ? 'Scanning 7 Chains...' : 'Scan 7 Chains Live'}</span>
              </button>
            </div>

            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800 overflow-x-auto">
              {['ALL', ...ALL_CHAINS].map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setSignalChainFilter(c)}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    signalChainFilter === c
                      ? 'bg-blue-600/20 text-blue-300'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {c === 'ALL' ? 'All Chains' : c}
                </button>
              ))}
            </div>
          </div>

          {detectSignalsMutation.error && (
            <div className="rounded-xl bg-rose-950/30 border border-rose-800/70 p-3 text-xs text-rose-200">
              {(detectSignalsMutation.error as Error).message}
            </div>
          )}

          {stagePaperFollowMutation.error && (
            <div className="rounded-xl bg-rose-950/30 border border-rose-800/70 p-3 text-xs text-rose-200">
              {(stagePaperFollowMutation.error as Error).message}
            </div>
          )}

          {stagedNotice && (
            <div className="rounded-xl bg-emerald-950/30 border border-emerald-800/60 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-emerald-200">
              <span>
                Paper Follow staged: <strong className="font-mono">{stagedNotice.direction} {stagedNotice.symbol}</strong>{' '}
                (Order #{stagedNotice.id}, 7% hard stop / 18% target — live trading remains disabled).
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {onOpenBlotter && (
                  <button
                    type="button"
                    onClick={onOpenBlotter}
                    className="px-3 py-1.5 rounded-md bg-emerald-600/25 hover:bg-emerald-600/35 text-emerald-100 font-medium cursor-pointer"
                  >
                    Open Paper Blotter
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setStagedNotice(null)}
                  className="px-2 py-1 text-emerald-300/80 hover:text-emerald-100 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {detectSignalsMutation.data && (
            <div className="rounded-xl bg-[#111827] border border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span>
                Scanned chains: <strong className="text-slate-200">{detectSignalsMutation.data.checkedChains.join(', ')}</strong>
              </span>
              <span className="font-mono tabular-nums">
                {detectSignalsMutation.data.newlyDetected} live signals detected · {fmtShortTime(detectSignalsMutation.data.scannedAt)}
              </span>
            </div>
          )}

          <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Live Multi-Chain Follow Signals
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  <strong className="text-emerald-400">BUY signals</strong> trigger on Smart Score ≥ +22 (majors &amp; memecoins), Short Squeeze funding, high-liquidity DEX Memecoin buy breakouts, Hyperliquid Whale Long ≥ $25K, or Whale Inflow / Exchange Outflow ≥ $50K.
                </p>
              </div>
              <span className="text-xs text-slate-500 whitespace-nowrap">
                {filteredSignals.length} shown · Confidence 75+ = Strong
              </span>
            </div>

            {signalsQuery.isLoading ? (
              <div className="p-6 space-y-3 animate-pulse">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-12 rounded-lg bg-slate-800/60" />
                ))}
              </div>
            ) : filteredSignals.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <p className="text-sm text-slate-300">
                  No live copy-trade signals saved for this chain filter yet.
                </p>
                <p className="text-xs text-slate-500">
                  Click &ldquo;Scan 7 Chains Live&rdquo; to scan Hyperliquid whales, OKX Top Trader divergence, and your 10 watched wallets across BTC, ETH, Base, Arbitrum, BSC, and Solana.
                </p>
                <button
                  type="button"
                  onClick={() => detectSignalsMutation.mutate()}
                  disabled={detectSignalsMutation.isPending}
                  className="h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
                >
                  <Radar className="w-3.5 h-3.5" />
                  <span>Scan 7 Chains Live Now</span>
                </button>
              </div>
            ) : (
              <>
                <div className="hidden lg:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-3 px-4">Chain · Asset</th>
                        <th className="py-3 px-3">Action</th>
                        <th className="py-3 px-3">Source &amp; Rationale</th>
                        <th className="py-3 px-3 text-right">Ref Price / Size</th>
                        <th className="py-3 px-3 text-right">Confidence</th>
                        <th className="py-3 px-4 text-right">Follow Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {filteredSignals.map((sig) => {
                        const isLong = sig.direction === 'long';
                        const isStagingThis = stagingKey === sig.signalKey && stagePaperFollowMutation.isPending;
                        return (
                          <tr key={sig.signalKey} className="hover:bg-slate-800/35 transition-colors">
                            <td className="py-3 px-4 font-mono whitespace-nowrap">
                              <div className="font-semibold text-slate-100">{sig.symbol}</div>
                              <div className="text-[11px] text-slate-400">
                                {sig.chain} · {fmtDateTime(sig.detectedAt)}
                              </div>
                            </td>
                            <td className="py-3 px-3 font-mono whitespace-nowrap">
                              <span className={`font-semibold ${isLong ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {isLong ? 'BUY · ' : 'SELL · '}
                                {sig.action}
                              </span>
                            </td>
                            <td className="py-3 px-3 max-w-[340px]">
                              <div className="font-medium text-slate-200 truncate">{sig.walletLabel}</div>
                              <div className="text-[11px] text-slate-400 truncate" title={sig.rationale}>
                                {sig.rationale}
                              </div>
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                              <div className="text-slate-100">
                                {sig.referencePrice > 0 ? fmtPrice(sig.referencePrice) : '—'}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {sig.notionalUsd > 0 ? fmtUsdCompact(sig.notionalUsd) : 'Radar Signal'}
                              </div>
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums">
                              <span
                                className={`font-semibold ${
                                  sig.confidenceScore >= 75
                                    ? 'text-emerald-400'
                                    : sig.confidenceScore >= 60
                                    ? 'text-blue-300'
                                    : 'text-slate-300'
                                }`}
                              >
                                {sig.confidenceScore}/100
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isStagingThis || sig.referencePrice <= 0}
                                  onClick={() => stagePaperFollowMutation.mutate(sig)}
                                  className="px-2.5 py-1.5 rounded-md bg-emerald-600/20 hover:bg-emerald-600/30 disabled:opacity-50 text-emerald-300 text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                                >
                                  <Send className="w-3 h-3" aria-hidden="true" />
                                  <span>{isStagingThis ? 'Staging...' : 'Paper Follow'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (sig.walletId) {
                                      openWalletBacktest(sig.walletId);
                                    } else {
                                      openSignalBacktest(sig.symbol);
                                    }
                                  }}
                                  className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                                >
                                  <FlaskConical className="w-3 h-3" aria-hidden="true" />
                                  <span>Backtest</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onOpenSymbolChart(sig.symbol)}
                                  className="px-2.5 py-1.5 rounded-md bg-blue-600/15 hover:bg-blue-600/25 text-blue-300 text-[11px] font-medium transition-colors cursor-pointer"
                                >
                                  Chart
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Signals Cards */}
                <div className="lg:hidden divide-y divide-slate-800">
                  {filteredSignals.map((sig) => {
                    const isLong = sig.direction === 'long';
                    return (
                      <div key={sig.signalKey} className="p-4 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2 font-mono text-xs">
                              <span className="font-semibold text-slate-100">{sig.symbol}</span>
                              <span className="text-slate-400">{sig.chain}</span>
                              <span className={`font-semibold ${isLong ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {isLong ? 'BUY · ' : 'SELL · '}
                                {sig.action}
                              </span>
                            </div>
                            <p className="text-xs font-medium text-slate-200 mt-0.5">{sig.walletLabel}</p>
                          </div>
                          <span className="text-xs font-mono font-semibold text-emerald-400">
                            {sig.confidenceScore}/100
                          </span>
                        </div>
                        <p className="text-xs text-slate-400">{sig.rationale}</p>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span className="text-[11px] font-mono text-slate-400">
                            {sig.referencePrice > 0 ? fmtPrice(sig.referencePrice) : '—'} ·{' '}
                            {sig.notionalUsd > 0 ? fmtUsdCompact(sig.notionalUsd) : 'Live Radar'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={sig.referencePrice <= 0 || stagePaperFollowMutation.isPending}
                              onClick={() => stagePaperFollowMutation.mutate(sig)}
                              className="min-h-[34px] px-3 rounded-lg bg-emerald-600/20 text-emerald-300 text-xs font-medium cursor-pointer"
                            >
                              Paper Follow
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenSymbolChart(sig.symbol)}
                              className="min-h-[34px] px-3 rounded-lg bg-blue-600/15 text-blue-300 text-xs font-medium cursor-pointer"
                            >
                              Chart
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 1B: LIVE MEMECOINS (ON-CHAIN DEX + PERP SMART MONEY)           */}
      {/* ================================================================== */}
      {activeTab === 'memecoins' && (
        <div className="space-y-5">
          {stagedNotice && (
            <div className="rounded-xl bg-emerald-950/30 border border-emerald-800/60 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-emerald-200">
              <span>
                Paper Follow staged: <strong className="font-mono">{stagedNotice.direction} {stagedNotice.symbol}</strong>{' '}
                (Order #{stagedNotice.id}, 7% hard stop / 18% target — live trading remains disabled).
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {onOpenBlotter && (
                  <button
                    type="button"
                    onClick={onOpenBlotter}
                    className="px-3 py-1.5 rounded-md bg-emerald-600/25 hover:bg-emerald-600/35 text-emerald-100 font-medium cursor-pointer"
                  >
                    Open Paper Blotter
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setStagedNotice(null)}
                  className="px-2 py-1 text-emerald-300/80 hover:text-emerald-100 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Sub-view Switcher & Summary */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800 self-start">
              <button
                type="button"
                onClick={() => setMemeSubTab('dex')}
                className={`min-h-[36px] px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  memeSubTab === 'dex' ? 'bg-blue-600/20 text-blue-300' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                On-Chain DEX Pulse ({dexMemeTokens.length})
              </button>
              <button
                type="button"
                onClick={() => setMemeSubTab('perps')}
                className={`min-h-[36px] px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  memeSubTab === 'perps' ? 'bg-blue-600/20 text-blue-300' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Memecoin Perps ({perpMemeAssets.length})
              </button>
            </div>

            {memecoinsQuery.data?.summary && (
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums text-slate-400">
                <span>
                  DEX Buy Signals:{' '}
                  <strong className="text-emerald-400">{memecoinsQuery.data.summary.dexBuySignals}</strong>
                </span>
                <span>
                  24H DEX Vol:{' '}
                  <strong className="text-slate-200">
                    {fmtUsdCompact(memecoinsQuery.data.summary.totalDexVolume24hUsd)}
                  </strong>
                </span>
                <span>
                  Sources: <strong className="text-slate-300">DexScreener · Hyperliquid · OKX</strong>
                </span>
              </div>
            )}
          </div>

          {memecoinsQuery.error && (
            <div className="rounded-xl bg-rose-950/30 border border-rose-800/70 p-4 text-xs text-rose-200">
              {(memecoinsQuery.error as Error).message}
            </div>
          )}

          {memecoinsQuery.data?.warnings && memecoinsQuery.data.warnings.length > 0 && (
            <div className="rounded-xl bg-amber-950/25 border border-amber-800/60 p-3 text-xs text-amber-200">
              {memecoinsQuery.data.warnings.join(' · ')}
            </div>
          )}

          {/* SUB-VIEW A: LIVE MULTI-CHAIN ON-CHAIN DEX MEMECOINS */}
          {memeSubTab === 'dex' && (
            <div className="space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800 overflow-x-auto">
                  {MEME_DEX_CHAINS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setMemeChainFilter(c.id)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        memeChainFilter === c.id
                          ? 'bg-blue-600/20 text-blue-300'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      setMemeSearchApplied(memeSearchDraft.trim());
                    }}
                    className="flex items-center gap-1.5 flex-1 sm:flex-initial"
                  >
                    <div className="relative flex-1 sm:w-60">
                      <Search
                        className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        value={memeSearchDraft}
                        onChange={(e) => setMemeSearchDraft(e.target.value)}
                        placeholder="Search PEPE, WIF, BONK, BRETT..."
                        className="w-full h-9 pl-8 pr-3 rounded-lg bg-[#0E1422] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <button
                      type="submit"
                      className="h-9 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                    >
                      Search
                    </button>
                    {memeSearchApplied && (
                      <button
                        type="button"
                        onClick={() => {
                          setMemeSearchDraft('');
                          setMemeSearchApplied('');
                        }}
                        className="h-9 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </form>

                  <button
                    type="button"
                    onClick={() => setMemeOnlyBuys((v) => !v)}
                    className={`h-9 px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      memeOnlyBuys
                        ? 'bg-emerald-600/20 border-emerald-700/60 text-emerald-300'
                        : 'bg-[#111827] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {memeOnlyBuys ? 'Showing BUY Only' : 'BUY Signals Only'}
                  </button>
                </div>
              </div>

              <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
                <div className="px-4 py-3.5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-100">
                      Live Multi-Chain On-Chain Memecoin Pulse
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Tracks live DEX buy/sell transaction dominance, vol/liquidity velocity, and pool depth across Solana, Base, Ethereum, BSC, and Arbitrum. Pools under $50K liquidity are auto-flagged as Thin Liquidity.
                    </p>
                  </div>
                  <span className="text-xs text-slate-500 whitespace-nowrap font-mono">
                    {visibleDexMemeTokens.length} live pools
                  </span>
                </div>

                {memecoinsQuery.isLoading ? (
                  <div className="p-6 space-y-3 animate-pulse">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <div key={i} className="h-12 rounded-lg bg-slate-800/60" />
                    ))}
                  </div>
                ) : visibleDexMemeTokens.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-400">
                    No matching DEX memecoin pools found for this filter. Try switching to All Chains or clearing the search query.
                  </div>
                ) : (
                  <>
                    <div className="hidden lg:block overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-800 text-slate-400 font-medium">
                            <th className="py-3 px-4">Token · Chain</th>
                            <th className="py-3 px-3 text-right">Price / 1H · 24H</th>
                            <th className="py-3 px-3 text-right">Liquidity / Risk</th>
                            <th className="py-3 px-3 text-right">1H / 24H Vol</th>
                            <th className="py-3 px-3 text-right">1H Buy Pressure</th>
                            <th className="py-3 px-3 text-right">Score</th>
                            <th className="py-3 px-4">Signal</th>
                            <th className="py-3 px-4 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80">
                          {visibleDexMemeTokens.map((tok) => {
                            const isBuy = tok.direction === 'long';
                            const isSell = tok.direction === 'short';
                            const isThin = tok.liquidityRisk === 'Thin / High Risk';
                            const tone = isThin
                              ? 'text-amber-400'
                              : isBuy
                              ? 'text-emerald-400'
                              : isSell
                              ? 'text-rose-400'
                              : 'text-slate-300';
                            const sigKey = `dex-${tok.id}`;
                            const isStagingThis = stagingKey === sigKey && stagePaperFollowMutation.isPending;
                            return (
                              <tr key={tok.id} className="hover:bg-slate-800/35 transition-colors">
                                <td className="py-3 px-4">
                                  <div className="flex items-center gap-2 font-mono">
                                    <span className="font-semibold text-slate-100">{tok.symbol}</span>
                                    <span className="text-[11px] text-blue-300">{tok.chain}</span>
                                    <span className="text-[11px] text-slate-500">{tok.dexId}</span>
                                  </div>
                                  <div className="text-[11px] text-slate-400 truncate max-w-[190px]" title={tok.name}>
                                    {tok.name} · FDV {tok.fdvUsd > 0 ? fmtUsdCompact(tok.fdvUsd) : '—'}
                                  </div>
                                </td>
                                <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                                  <div className="text-slate-100">{fmtPrice(tok.priceUsd)}</div>
                                  <div className="text-[11px]">
                                    <span className={tok.change1hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                      {fmtPct(tok.change1hPct, 1, true)}
                                    </span>
                                    <span className="text-slate-600 mx-1">/</span>
                                    <span className={tok.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                      {fmtPct(tok.change24hPct, 1, true)}
                                    </span>
                                  </div>
                                </td>
                                <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                                  <div className="text-slate-200">{fmtUsdCompact(tok.liquidityUsd)}</div>
                                  <div
                                    className={`text-[11px] ${
                                      tok.liquidityRisk === 'Healthy'
                                        ? 'text-emerald-400'
                                        : tok.liquidityRisk === 'Moderate'
                                        ? 'text-slate-400'
                                        : 'text-amber-400'
                                    }`}
                                  >
                                    {tok.liquidityRisk}
                                  </div>
                                </td>
                                <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                                  <div className="text-slate-200">{fmtUsdCompact(tok.volume1hUsd)}</div>
                                  <div className="text-[11px] text-slate-500">
                                    24h {fmtUsdCompact(tok.volume24hUsd)} · {tok.volToLiqRatio.toFixed(1)}×
                                  </div>
                                </td>
                                <td className="py-3 px-3 text-right font-mono tabular-nums">
                                  <div className="inline-flex flex-col items-end gap-1">
                                    <span
                                      className={
                                        tok.buyPressure1hPct >= 55
                                          ? 'text-emerald-400'
                                          : tok.buyPressure1hPct <= 45
                                          ? 'text-rose-400'
                                          : 'text-slate-300'
                                      }
                                    >
                                      {tok.buyPressure1hPct.toFixed(0)}% ({tok.buys1h}B/{tok.sells1h}S)
                                    </span>
                                    <div className="w-16 h-1.5 rounded-full bg-rose-500/40 overflow-hidden">
                                      <div
                                        className="h-full bg-emerald-400"
                                        style={{ width: `${Math.max(4, Math.min(96, tok.buyPressure1hPct))}%` }}
                                      />
                                    </div>
                                  </div>
                                </td>
                                <td className={`py-3 px-3 text-right font-mono tabular-nums text-sm font-semibold ${tone}`}>
                                  {tok.smartMemeScore > 0 ? `+${tok.smartMemeScore}` : tok.smartMemeScore}
                                </td>
                                <td className="py-3 px-4 max-w-[230px]">
                                  <div className={`font-semibold font-mono ${tone}`}>{tok.signalLabel}</div>
                                  <div className="text-[11px] text-slate-400 truncate" title={tok.rationale}>
                                    {tok.rationale}
                                  </div>
                                </td>
                                <td className="py-3 px-4 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={isThin || isStagingThis}
                                      title={isThin ? 'Disabled for thin liquidity pools (<$50K)' : 'Stage risk-capped paper order'}
                                      onClick={() =>
                                        stagePaperFollowMutation.mutate({
                                          signalKey: sigKey,
                                          symbol: tok.pairSymbol,
                                          direction: isSell ? 'short' : 'long',
                                          chain: tok.chain,
                                          walletLabel: `DEX ${tok.dexId}`,
                                          referencePrice: tok.priceUsd,
                                        })
                                      }
                                      className="px-2.5 py-1.5 rounded-md bg-emerald-600/20 hover:bg-emerald-600/30 disabled:opacity-40 text-emerald-300 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <Send className="w-3 h-3" aria-hidden="true" />
                                      <span>{isStagingThis ? 'Staging...' : 'Paper Follow'}</span>
                                    </button>
                                    {isSafeHttpsUrl(tok.explorerUrl) && (
                                      <a
                                        href={tok.explorerUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium inline-flex items-center gap-1"
                                      >
                                        <span>DEX</span>
                                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                                      </a>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile DEX Memecoins Cards */}
                    <div className="lg:hidden divide-y divide-slate-800">
                      {visibleDexMemeTokens.map((tok) => {
                        const isBuy = tok.direction === 'long';
                        const isSell = tok.direction === 'short';
                        const isThin = tok.liquidityRisk === 'Thin / High Risk';
                        const tone = isThin
                          ? 'text-amber-400'
                          : isBuy
                          ? 'text-emerald-400'
                          : isSell
                          ? 'text-rose-400'
                          : 'text-slate-300';
                        const sigKey = `dex-${tok.id}`;
                        return (
                          <div key={tok.id} className="p-4 space-y-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-2 font-mono text-xs">
                                  <span className="font-semibold text-slate-100">{tok.symbol}</span>
                                  <span className="text-blue-300">{tok.chain}</span>
                                  <span className="text-slate-300">{fmtPrice(tok.priceUsd)}</span>
                                </div>
                                <p className={`text-xs font-mono font-semibold mt-0.5 ${tone}`}>
                                  {tok.signalLabel} · Score {tok.smartMemeScore > 0 ? `+${tok.smartMemeScore}` : tok.smartMemeScore}
                                </p>
                              </div>
                              <span
                                className={`text-xs font-mono font-semibold ${
                                  tok.change1hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                1H {fmtPct(tok.change1hPct, 1, true)}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400">{tok.rationale}</p>
                            <div className="grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums text-slate-400">
                              <div>
                                <span className="block text-slate-500">Liquidity</span>
                                <span className="text-slate-200">{fmtUsdCompact(tok.liquidityUsd)}</span>
                              </div>
                              <div>
                                <span className="block text-slate-500">1H Vol</span>
                                <span className="text-slate-200">{fmtUsdCompact(tok.volume1hUsd)}</span>
                              </div>
                              <div>
                                <span className="block text-slate-500">1H Buys</span>
                                <span className="text-slate-200">{tok.buyPressure1hPct.toFixed(0)}%</span>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 pt-1">
                              <button
                                type="button"
                                disabled={isThin || stagePaperFollowMutation.isPending}
                                onClick={() =>
                                  stagePaperFollowMutation.mutate({
                                    signalKey: sigKey,
                                    symbol: tok.pairSymbol,
                                    direction: isSell ? 'short' : 'long',
                                    chain: tok.chain,
                                    walletLabel: `DEX ${tok.dexId}`,
                                    referencePrice: tok.priceUsd,
                                  })
                                }
                                className="min-h-[34px] px-3 rounded-lg bg-emerald-600/20 disabled:opacity-40 text-emerald-300 text-xs font-medium cursor-pointer"
                              >
                                Paper Follow
                              </button>
                              {isSafeHttpsUrl(tok.explorerUrl) && (
                                <a
                                  href={tok.explorerUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="min-h-[34px] px-3 rounded-lg bg-slate-800 text-slate-200 text-xs font-medium inline-flex items-center gap-1"
                                >
                                  <span>DexScreener</span>
                                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                                </a>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </section>
            </div>
          )}

          {/* SUB-VIEW B: MEMECOIN PERPS SMART MONEY (HYPERLIQUID + OKX) */}
          {memeSubTab === 'perps' && (
            <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
              <div className="px-4 py-3.5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-100">
                    Memecoin Perpetuals Smart Money (Hyperliquid &amp; OKX)
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Tracks live whale Open Interest, funding squeeze setups, and OKX Top Trader divergence on major liquid memecoins (1000× contracts auto-normalized to per-token USD price).
                  </p>
                </div>
                <span className="text-xs text-slate-500 font-mono whitespace-nowrap">
                  {perpMemeAssets.length} memecoin perps
                </span>
              </div>

              {perpMemeAssets.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-400">
                  Loading live memecoin perpetuals...
                </div>
              ) : (
                <>
                  <div className="hidden lg:block overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400 font-medium">
                          <th className="py-3 px-4">Memecoin</th>
                          <th className="py-3 px-3 text-right">Mark / 24h</th>
                          <th className="py-3 px-3 text-right">Open Interest</th>
                          <th className="py-3 px-3 text-right">Funding APR</th>
                          <th className="py-3 px-3 text-right">Top / Crowd</th>
                          <th className="py-3 px-3 text-right">Smart Score</th>
                          <th className="py-3 px-4">Signal</th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80">
                        {perpMemeAssets.map((a) => {
                          const scoreTone =
                            a.smartScore >= 15
                              ? 'text-emerald-400'
                              : a.smartScore <= -15
                              ? 'text-rose-400'
                              : 'text-slate-300';
                          const sigKey = `meme-perp-${a.symbol}`;
                          const isStagingThis = stagingKey === sigKey && stagePaperFollowMutation.isPending;
                          return (
                            <tr key={a.symbol} className="hover:bg-slate-800/35 transition-colors">
                              <td className="py-3 px-4">
                                <div className="font-semibold text-slate-100 font-mono">{a.symbol}</div>
                                <div className="text-[11px] text-slate-500">
                                  24h Vol {fmtUsdCompact(a.dayVolumeUsd)}
                                </div>
                              </td>
                              <td className="py-3 px-3 text-right font-mono tabular-nums">
                                <div className="text-slate-100">{fmtPrice(a.markPrice)}</div>
                                <div className={a.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                  {fmtPct(a.change24hPct, 2, true)}
                                </div>
                              </td>
                              <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-200">
                                {fmtUsdCompact(a.openInterestUsd)}
                              </td>
                              <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">
                                {fmtPct(a.fundingAprPct, 1, true)}
                              </td>
                              <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">
                                {a.topTraderPositionRatio !== null
                                  ? `${a.topTraderPositionRatio.toFixed(2)}× / ${a.globalRetailRatio?.toFixed(2) ?? '—'}×`
                                  : 'HL Perp'}
                              </td>
                              <td className={`py-3 px-3 text-right font-mono tabular-nums text-sm font-semibold ${scoreTone}`}>
                                {a.smartScore > 0 ? `+${a.smartScore}` : a.smartScore}
                              </td>
                              <td className="py-3 px-4 max-w-[230px]">
                                <div className={`font-medium ${scoreTone}`}>{a.signalLabel}</div>
                                <div className="text-[11px] text-slate-400 truncate" title={a.signalRationale}>
                                  {a.signalRationale}
                                </div>
                              </td>
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isStagingThis}
                                    onClick={() =>
                                      stagePaperFollowMutation.mutate({
                                        signalKey: sigKey,
                                        symbol: a.symbol,
                                        direction: a.smartScore < -15 ? 'short' : 'long',
                                        chain: 'HYPERLIQUID',
                                        walletLabel: a.sources.join(' + '),
                                        referencePrice: a.markPrice,
                                      })
                                    }
                                    className="px-2.5 py-1.5 rounded-md bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Send className="w-3 h-3" aria-hidden="true" />
                                    <span>Paper</span>
                                  </button>
                                  {TAPE_SYMBOLS.includes(a.symbol) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setTapeSymbol(a.symbol);
                                        setTapeFlowsSubTab('tape');
                                        setActiveTab('tape-flows');
                                      }}
                                      className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium cursor-pointer"
                                    >
                                      Tape
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => openSignalBacktest(a.symbol)}
                                    className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium cursor-pointer"
                                  >
                                    Backtest
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onOpenSymbolChart(a.symbol)}
                                    className="px-2.5 py-1.5 rounded-md bg-blue-600/15 hover:bg-blue-600/25 text-blue-300 text-[11px] font-medium cursor-pointer"
                                  >
                                    Chart
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Memecoin Perp Cards */}
                  <div className="lg:hidden divide-y divide-slate-800">
                    {perpMemeAssets.map((a) => {
                      const scoreTone =
                        a.smartScore >= 15
                          ? 'text-emerald-400'
                          : a.smartScore <= -15
                          ? 'text-rose-400'
                          : 'text-slate-300';
                      return (
                        <div key={a.symbol} className="p-4 space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2 font-mono text-xs">
                                <span className="font-semibold text-slate-100">{a.symbol}</span>
                                <span className="text-slate-300">{fmtPrice(a.markPrice)}</span>
                                <span className={a.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                  {fmtPct(a.change24hPct, 2, true)}
                                </span>
                              </div>
                              <p className={`text-xs font-medium mt-0.5 ${scoreTone}`}>
                                {a.signalLabel} · Score {a.smartScore > 0 ? `+${a.smartScore}` : a.smartScore}
                              </p>
                            </div>
                            <span className="text-xs font-mono text-slate-400">
                              OI {fmtUsdCompact(a.openInterestUsd)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-400">{a.signalRationale}</p>
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() =>
                                stagePaperFollowMutation.mutate({
                                  signalKey: `meme-perp-${a.symbol}`,
                                  symbol: a.symbol,
                                  direction: a.smartScore < -15 ? 'short' : 'long',
                                  chain: 'HYPERLIQUID',
                                  walletLabel: a.sources.join(' + '),
                                  referencePrice: a.markPrice,
                                })
                              }
                              className="min-h-[34px] px-3 rounded-lg bg-emerald-600/20 text-emerald-300 text-xs font-medium cursor-pointer"
                            >
                              Paper Follow
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenSymbolChart(a.symbol)}
                              className="min-h-[34px] px-3 rounded-lg bg-blue-600/15 text-blue-300 text-xs font-medium cursor-pointer"
                            >
                              Chart
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </section>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 1: LIVE SMART MONEY RADAR                                      */}
      {/* ================================================================== */}
      {activeTab === 'radar' && (
        <div className="space-y-6">
          {radarQuery.error && (
            <div className="rounded-xl bg-rose-950/30 border border-rose-800/70 p-4 text-sm text-rose-200">
              {(radarQuery.error as Error).message}
            </div>
          )}

          {radarQuery.data?.warnings && radarQuery.data.warnings.length > 0 && (
            <div className="rounded-xl bg-amber-950/25 border border-amber-800/60 p-3 text-xs text-amber-200">
              {radarQuery.data.warnings.join(' · ')}
            </div>
          )}

          <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Live Derivatives &amp; Institutional Positioning
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Combines Hyperliquid perp OI, annualized funding, OKX Top Trader vs. Retail Long/Short divergence, and 1H taker buy flow across Majors &amp; Memecoins.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0E1422] border border-slate-800 text-xs">
                  {[
                    { id: 'ALL' as const, label: `All (${radarAssets.length})` },
                    { id: 'Major' as const, label: `Majors (${radarAssets.length - memecoinPerpsCount})` },
                    { id: 'Memecoin' as const, label: `Memecoins (${memecoinPerpsCount})` },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setRadarSectorFilter(opt.id)}
                      className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        radarSectorFilter === opt.id
                          ? 'bg-blue-600/20 text-blue-300'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {radarQuery.isLoading ? (
              <div className="p-6 space-y-3 animate-pulse">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="h-11 rounded-lg bg-slate-800/60" />
                ))}
              </div>
            ) : radarAssets.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                No live derivatives data returned. Click Refresh Live to retry.
              </div>
            ) : (
              <>
                {/* Desktop High-Density Table */}
                <div className="hidden lg:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-xs text-slate-400 font-medium">
                        <th className="py-3 px-4">Asset</th>
                        <th className="py-3 px-3 text-right">Mark / 24h</th>
                        <th className="py-3 px-3 text-right">Open Interest</th>
                        <th className="py-3 px-3 text-right">Funding APR</th>
                        <th className="py-3 px-3 text-right">Top Traders vs Crowd</th>
                        <th className="py-3 px-3 text-right">1H Taker Buy</th>
                        <th className="py-3 px-3 text-right">Smart Score</th>
                        <th className="py-3 px-4">Live Signal</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 text-xs">
                      {filteredRadarAssets.map((a) => {
                        const scoreTone =
                          a.smartScore >= 15
                            ? 'text-emerald-400'
                            : a.smartScore <= -15
                            ? 'text-rose-400'
                            : 'text-slate-300';
                        const fundingTone =
                          a.fundingAprPct < -5
                            ? 'text-emerald-400'
                            : a.fundingAprPct > 30
                            ? 'text-amber-400'
                            : 'text-slate-300';
                        return (
                          <tr key={a.symbol} className="hover:bg-slate-800/35 transition-colors">
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2 font-mono">
                                <span className="font-semibold text-slate-100">{a.symbol}</span>
                                {a.sector === 'Memecoin' && (
                                  <span className="text-[10px] text-amber-400 uppercase tracking-wide">Meme</span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                24h Vol {fmtUsdCompact(a.dayVolumeUsd)}
                              </div>
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums">
                              <div className="text-slate-100">{fmtPrice(a.markPrice)}</div>
                              <div className={a.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                {fmtPct(a.change24hPct, 2, true)}
                              </div>
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-200">
                              <div>{fmtUsdCompact(a.openInterestUsd)}</div>
                              <div className="text-[11px] text-slate-500">
                                Basis {a.basisPremiumBps >= 0 ? '+' : ''}
                                {a.basisPremiumBps.toFixed(1)} bps
                              </div>
                            </td>
                            <td className={`py-3 px-3 text-right font-mono tabular-nums ${fundingTone}`}>
                              <div>{fmtPct(a.fundingAprPct, 1, true)}</div>
                              <div className="text-[11px] text-slate-500">
                                {a.fundingAprPct < 0 ? 'Shorts pay' : 'Longs pay'}
                              </div>
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums">
                              {a.topTraderPositionRatio !== null ? (
                                <>
                                  <div className="text-slate-100">
                                    {a.topTraderPositionRatio.toFixed(2)}×
                                    <span className="text-slate-500 mx-1">/</span>
                                    <span className="text-slate-400">
                                      {a.globalRetailRatio !== null ? `${a.globalRetailRatio.toFixed(2)}×` : '—'}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-slate-500">
                                    {a.smartVsRetailSpread !== null
                                      ? `Spread ${a.smartVsRetailSpread >= 0 ? '+' : ''}${a.smartVsRetailSpread.toFixed(2)}`
                                      : 'OKX Top Pos'}
                                  </div>
                                </>
                              ) : (
                                <span className="text-slate-500">HL Only</span>
                              )}
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums">
                              {a.takerBuyPct1h !== null ? (
                                <div className="inline-flex flex-col items-end gap-1">
                                  <span
                                    className={
                                      a.takerBuyPct1h >= 52
                                        ? 'text-emerald-400'
                                        : a.takerBuyPct1h <= 48
                                        ? 'text-rose-400'
                                        : 'text-slate-300'
                                    }
                                  >
                                    {a.takerBuyPct1h.toFixed(1)}% Buy
                                  </span>
                                  <div className="w-16 h-1.5 rounded-full bg-rose-500/40 overflow-hidden">
                                    <div
                                      className="h-full bg-emerald-400"
                                      style={{ width: `${Math.max(4, Math.min(96, a.takerBuyPct1h))}%` }}
                                    />
                                  </div>
                                </div>
                              ) : (
                                <span className="text-slate-500">—</span>
                              )}
                            </td>
                            <td className={`py-3 px-3 text-right font-mono tabular-nums text-sm font-semibold ${scoreTone}`}>
                              {a.smartScore > 0 ? `+${a.smartScore}` : a.smartScore}
                            </td>
                            <td className="py-3 px-4 max-w-[260px]">
                              <div className={`font-medium ${scoreTone}`}>{a.signalLabel}</div>
                              <div className="text-[11px] text-slate-400 truncate" title={a.signalRationale}>
                                {a.signalRationale}
                              </div>
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                {TAPE_SYMBOLS.includes(a.symbol) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setTapeSymbol(a.symbol);
                                      setTapeFlowsSubTab('tape');
                                      setActiveTab('tape-flows');
                                    }}
                                    className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium transition-colors cursor-pointer"
                                  >
                                    Tape
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => onOpenSymbolChart(a.symbol)}
                                  className="px-2.5 py-1.5 rounded-md bg-blue-600/15 hover:bg-blue-600/25 text-blue-300 text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                                >
                                  <CandlestickChart className="w-3 h-3" aria-hidden="true" />
                                  <span>Chart</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="lg:hidden divide-y divide-slate-800">
                  {filteredRadarAssets.map((a) => {
                    const scoreTone =
                      a.smartScore >= 15
                        ? 'text-emerald-400'
                        : a.smartScore <= -15
                        ? 'text-rose-400'
                        : 'text-slate-300';
                    return (
                      <div key={a.symbol} className="p-4 space-y-2.5">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-semibold text-slate-100">{a.symbol}</span>
                              <span className="text-xs font-mono text-slate-300">{fmtPrice(a.markPrice)}</span>
                              <span
                                className={`text-xs font-mono ${
                                  a.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {fmtPct(a.change24hPct, 2, true)}
                              </span>
                            </div>
                            <p className={`text-xs font-medium mt-0.5 ${scoreTone}`}>
                              {a.signalLabel} · Score {a.smartScore > 0 ? `+${a.smartScore}` : a.smartScore}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => onOpenSymbolChart(a.symbol)}
                            className="min-h-[36px] px-3 rounded-lg bg-blue-600/15 text-blue-300 text-xs font-medium shrink-0 cursor-pointer"
                          >
                            Chart
                          </button>
                        </div>
                        <p className="text-xs text-slate-400">{a.signalRationale}</p>
                        <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] font-mono tabular-nums text-slate-400">
                          <div>
                            <span className="block text-slate-500">OI</span>
                            <span className="text-slate-200">{fmtUsdCompact(a.openInterestUsd)}</span>
                          </div>
                          <div>
                            <span className="block text-slate-500">Funding APR</span>
                            <span className="text-slate-200">{fmtPct(a.fundingAprPct, 1, true)}</span>
                          </div>
                          <div>
                            <span className="block text-slate-500">Top / Crowd</span>
                            <span className="text-slate-200">
                              {a.topTraderPositionRatio !== null
                                ? `${a.topTraderPositionRatio.toFixed(2)}× / ${a.globalRetailRatio?.toFixed(2) ?? '—'}×`
                                : 'HL Perp'}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>

          {/* Visual Conviction & OI Comparison Charts */}
          {filteredRadarAssets.length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <section className="rounded-xl bg-[#111827] border border-slate-800 p-4">
                <h3 className="text-sm font-semibold text-slate-100">Smart Money Flow Score (-100 to +100)</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Positive bars show institutional long bias, taker buying, or short-squeeze funding.
                </p>
                <div className="mt-4 h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={filteredRadarAssets.slice(0, 14)} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                      <XAxis dataKey="baseAsset" stroke="#64748b" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                      <YAxis domain={[-100, 100]} stroke="#64748b" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                      <ReferenceLine y={0} stroke="#475569" />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0E1422',
                          borderColor: '#334155',
                          borderRadius: 8,
                          fontSize: 12,
                        }}
                        formatter={(val: unknown) => [`${Number(val) > 0 ? '+' : ''}${val}`, 'Smart Score']}
                      />
                      <Bar dataKey="smartScore" radius={[4, 4, 0, 0]}>
                        {filteredRadarAssets.slice(0, 14).map((entry) => (
                          <Cell
                            key={entry.baseAsset}
                            fill={
                              entry.smartScore >= 15
                                ? '#10b981'
                                : entry.smartScore <= -15
                                ? '#f43f5e'
                                : '#64748b'
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>

              <section className="rounded-xl bg-[#111827] border border-slate-800 p-4">
                <h3 className="text-sm font-semibold text-slate-100">Perpetual Open Interest ($M, Hyperliquid)</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Shows where leveraged whale capital is actively deployed on-chain right now.
                </p>
                <div className="mt-4 h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={filteredRadarAssets.slice(0, 14).map((a) => ({
                        baseAsset: a.baseAsset,
                        oiMillions: Number((a.openInterestUsd / 1e6).toFixed(1)),
                      }))}
                      margin={{ top: 8, right: 12, left: -4, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                      <XAxis dataKey="baseAsset" stroke="#64748b" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                      <YAxis stroke="#64748b" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0E1422',
                          borderColor: '#334155',
                          borderRadius: 8,
                          fontSize: 12,
                        }}
                        formatter={(val: unknown) => [`$${val}M`, 'Open Interest']}
                      />
                      <Bar dataKey="oiMillions" fill="#3b82f6" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </div>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 2: MULTI-CHAIN WHALE WALLET & HYPERLIQUID PERP TRACKER         */}
      {/* ================================================================== */}
      {activeTab === 'wallets' && (
        <div className="space-y-4">
          {/* Wallet Controls Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800 overflow-x-auto">
              {(['ALL', ...ALL_CHAINS] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setChainFilter(c)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    chainFilter === c
                      ? 'bg-blue-600/20 text-blue-300'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {c === 'ALL' ? 'All 7 Chains' : c}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => refreshAllWalletsMutation.mutate()}
                disabled={refreshAllWalletsMutation.isPending}
                className="h-9 px-3.5 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${refreshAllWalletsMutation.isPending ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Sync All Wallets</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddWallet((v) => !v);
                  setWalletError(null);
                }}
                className="h-9 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Track Wallet</span>
              </button>
            </div>
          </div>

          {refreshAllWalletsMutation.data?.warnings && refreshAllWalletsMutation.data.warnings.length > 0 && (
            <div className="rounded-xl bg-amber-950/25 border border-amber-800/60 p-3 text-xs text-amber-200">
              {refreshAllWalletsMutation.data.warnings.join(' · ')}
            </div>
          )}

          {/* Add Custom Wallet Form */}
          {showAddWallet && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                addWalletMutation.mutate();
              }}
              className="rounded-xl bg-[#111827] border border-slate-700 p-4 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                <h3 className="text-sm font-semibold text-slate-100">Add Smart Money Wallet to Local Watchlist</h3>
                <span className="text-xs text-slate-400">
                  Any 0x address checks native chain flows + Hyperliquid perp positions automatically
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Label</label>
                  <input
                    type="text"
                    required
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    placeholder="e.g. Wintermute Base Desk"
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Chain / Venue</label>
                  <select
                    value={newChain}
                    onChange={(e) => setNewChain(e.target.value as WalletChain)}
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    <option value="ETH">Ethereum (ETH + ERC-20 + HL)</option>
                    <option value="BASE">Base L2 (ETH + ERC-20 + HL)</option>
                    <option value="ARB">Arbitrum L2 (ETH + ERC-20 + HL)</option>
                    <option value="BSC">BNB Smart Chain (BNB + BEP-20 + HL)</option>
                    <option value="HYPERLIQUID">Hyperliquid Perp Trader (0x)</option>
                    <option value="BTC">Bitcoin (BTC)</option>
                    <option value="SOL">Solana (SOL)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Category</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as WalletCategory)}
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    {WALLET_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Wallet Address</label>
                  <input
                    type="text"
                    required
                    value={newAddress}
                    onChange={(e) => setNewAddress(e.target.value)}
                    placeholder={
                      newChain === 'BTC'
                        ? 'bc1q... or 3...'
                        : newChain === 'SOL'
                        ? 'Base58 Solana public key'
                        : '0x...'
                    }
                    className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm font-mono text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <input
                  type="text"
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="Optional research thesis (e.g., buys ETH dips before major rallies)"
                  className="flex-1 h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                />
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowAddWallet(false)}
                    className="h-10 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={addWalletMutation.isPending}
                    className="h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                  >
                    {addWalletMutation.isPending ? 'Saving & Syncing...' : 'Save & Sync Live'}
                  </button>
                </div>
              </div>

              {walletError && <p className="text-xs text-rose-400">{walletError}</p>}
            </form>
          )}

          {/* 2-Column Split: Watchlist + Live Wallet Activity Inspector */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Watchlist */}
            <section className="lg:col-span-5 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-100">Tracked Wallets</h2>
                <span className="text-xs text-slate-500">{filteredWallets.length} shown</span>
              </div>

              {filteredWallets.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  No wallets match this chain filter. Click Track Wallet to add one.
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80 max-h-[640px] overflow-y-auto">
                  {filteredWallets.map((w) => {
                    const selected = w.id === effectiveSelectedId;
                    const deltaNative =
                      w.lastNativeBalance !== null && w.prevNativeBalance !== null
                        ? w.lastNativeBalance - w.prevNativeBalance
                        : 0;
                    const flowColor =
                      w.netFlowLabel === 'Accumulating' || w.netFlowLabel === 'Active Perp Desk'
                        ? 'text-emerald-400'
                        : w.netFlowLabel === 'Distributing'
                        ? 'text-rose-400'
                        : 'text-slate-400';

                    return (
                      <div
                        key={w.id}
                        onClick={() => setSelectedWalletId(w.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedWalletId(w.id);
                          }
                        }}
                        className={`p-3.5 transition-colors cursor-pointer ${
                          selected ? 'bg-blue-600/12' : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-slate-100 truncate">{w.label}</p>
                            <p className="text-[11px] text-slate-400 mt-0.5">
                              <span>{w.chain}</span>
                              <span aria-hidden="true"> · </span>
                              <span>{w.category}</span>
                              <span aria-hidden="true"> · </span>
                              <span className={flowColor}>{w.netFlowLabel}</span>
                            </p>
                          </div>
                          <div className="text-right font-mono tabular-nums shrink-0">
                            <p className="text-sm font-semibold text-slate-100">
                              {w.lastUsdValue !== null ? fmtUsdCompact(w.lastUsdValue) : '—'}
                            </p>
                            <p className="text-[11px] text-slate-400">
                              {w.lastNativeBalance !== null
                                ? `${fmtQty(w.lastNativeBalance)} ${nativeTickerForChain(w.chain)}`
                                : 'Click to inspect'}
                            </p>
                          </div>
                        </div>

                        <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                          <div className="flex items-center gap-1.5 text-slate-500 font-mono min-w-0">
                            <span className="truncate">{shortenAddr(w.address)}</span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleCopyAddress(w);
                              }}
                              aria-label={`Copy address for ${w.label}`}
                              className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
                            >
                              {copiedId === w.id ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {Math.abs(deltaNative) > 0.0001 && (
                              <span
                                className={`font-mono tabular-nums ${
                                  deltaNative > 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {deltaNative > 0 ? '+' : ''}
                                {fmtQty(deltaNative)}
                              </span>
                            )}
                            {w.openPerpCount > 0 && (
                              <span className="text-blue-400 font-mono">{w.openPerpCount} Perps</span>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteWalletMutation.mutate(w.id);
                              }}
                              aria-label={`Remove ${w.label}`}
                              className="p-1 text-slate-500 hover:text-rose-400 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Live Wallet Activity Inspector */}
            <section className="lg:col-span-7 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
              {!effectiveSelectedId ? (
                <div className="p-8 text-center text-sm text-slate-400">
                  Select a wallet on the left to inspect its live on-chain balance, token transfers, and Hyperliquid perp positions.
                </div>
              ) : walletActivityQuery.isLoading ? (
                <div className="p-6 space-y-4 animate-pulse">
                  <div className="h-6 w-56 rounded bg-slate-800/70" />
                  <div className="grid grid-cols-3 gap-3">
                    <div className="h-16 rounded-lg bg-slate-800/60" />
                    <div className="h-16 rounded-lg bg-slate-800/60" />
                    <div className="h-16 rounded-lg bg-slate-800/60" />
                  </div>
                  <div className="h-44 rounded-lg bg-slate-800/60" />
                </div>
              ) : walletActivityQuery.error ? (
                <div className="p-6 text-sm text-rose-300">
                  {(walletActivityQuery.error as Error).message}
                </div>
              ) : walletActivityQuery.data ? (
                <div>
                  {(() => {
                    const act = walletActivityQuery.data;
                    const snap = act.snapshot;
                    const activeMeta = wallets.find((w) => w.id === act.walletId);
                    return (
                      <>
                        <div className="p-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h2 className="text-base font-semibold text-slate-100">{act.label}</h2>
                            <p className="text-xs text-slate-400 font-mono break-all mt-0.5">{act.address}</p>
                            {activeMeta?.notes && (
                              <p className="text-xs text-slate-400 mt-1.5">{activeMeta.notes}</p>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => openWalletBacktest(act.walletId)}
                              className="h-8 px-3 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Copy Backtest</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => walletActivityQuery.refetch()}
                              disabled={walletActivityQuery.isFetching}
                              className="h-8 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${walletActivityQuery.isFetching ? 'animate-spin' : ''}`}
                              />
                              <span>Sync</span>
                            </button>
                            {isSafeHttpsUrl(act.explorerUrl) && (
                              <a
                                href={act.explorerUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="h-8 px-3 rounded-lg bg-blue-600/15 hover:bg-blue-600/25 text-blue-300 text-xs font-medium inline-flex items-center gap-1.5"
                              >
                                <span>Explorer</span>
                                <ExternalLink className="w-3 h-3" aria-hidden="true" />
                              </a>
                            )}
                          </div>
                        </div>

                        {snap.warning && (
                          <div className="mx-4 mt-4 rounded-lg bg-amber-950/30 border border-amber-800/60 p-2.5 text-xs text-amber-200">
                            {snap.warning}
                          </div>
                        )}

                        {/* Balance Summary Strip */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 border-b border-slate-800 text-xs">
                          <div>
                            <p className="text-slate-500">Live Value</p>
                            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-100">
                              {fmtUsdCompact(snap.usdValue)}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500">Native Balance</p>
                            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-100">
                              {fmtQty(snap.nativeBalance)} {snap.nativeSymbol || nativeTickerForChain(snap.chain)}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500">
                              {snap.hyperliquidEquityUsd !== null ? 'Hyperliquid Equity' : 'Flow Classification'}
                            </p>
                            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-emerald-400">
                              {snap.hyperliquidEquityUsd !== null
                                ? fmtUsdCompact(snap.hyperliquidEquityUsd)
                                : snap.netFlowLabel}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500">Live Feed</p>
                            <p className="mt-1 text-xs font-medium text-slate-300">{snap.provider}</p>
                            <p className="text-[11px] text-slate-500 font-mono">{fmtShortTime(snap.checkedAt)}</p>
                          </div>
                        </div>

                        {/* Live Hyperliquid Open Perp Positions (if any) */}
                        {act.perpPositions.length > 0 && (
                          <div className="p-4 border-b border-slate-800 space-y-2.5">
                            <h3 className="text-xs font-semibold text-slate-200">
                              Open Hyperliquid Perp Positions ({act.perpPositions.length})
                            </h3>
                            <div className="overflow-x-auto">
                              <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                                <thead>
                                  <tr className="border-b border-slate-800 text-slate-400">
                                    <th className="py-2 pr-3">Asset</th>
                                    <th className="py-2 px-2">Side</th>
                                    <th className="py-2 px-2 text-right">Notional</th>
                                    <th className="py-2 px-2 text-right">Entry</th>
                                    <th className="py-2 px-2 text-right">Liq. Px</th>
                                    <th className="py-2 pl-2 text-right">Unrealized PnL</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/70">
                                  {act.perpPositions.map((p) => (
                                    <tr key={`${p.coin}-${p.side}`}>
                                      <td className="py-2 pr-3 font-semibold text-slate-100">
                                        {p.coin} <span className="text-slate-500 font-normal">{p.leverage}×</span>
                                      </td>
                                      <td
                                        className={`py-2 px-2 font-semibold ${
                                          p.side === 'LONG' ? 'text-emerald-400' : 'text-rose-400'
                                        }`}
                                      >
                                        {p.side}
                                      </td>
                                      <td className="py-2 px-2 text-right text-slate-200">
                                        {fmtUsdCompact(p.positionValueUsd)}
                                      </td>
                                      <td className="py-2 px-2 text-right text-slate-300">{fmtPrice(p.entryPrice)}</td>
                                      <td className="py-2 px-2 text-right text-amber-300">
                                        {p.liquidationPrice ? fmtPrice(p.liquidationPrice) : '—'}
                                      </td>
                                      <td
                                        className={`py-2 pl-2 text-right ${
                                          p.unrealizedPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                        }`}
                                      >
                                        {fmtUsdCompact(p.unrealizedPnlUsd, true)} ({fmtPct(p.returnOnEquityPct, 1, true)})
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {/* Recent On-Chain Transfers / Fills */}
                        <div className="p-4 space-y-2.5">
                          <div className="flex items-center justify-between">
                            <h3 className="text-xs font-semibold text-slate-200">
                              Recent Live On-Chain Activity ({act.transfers.length})
                            </h3>
                            <span className="text-[11px] text-slate-500">Latest confirmed & mempool events</span>
                          </div>

                          {act.transfers.length === 0 ? (
                            <p className="py-6 text-center text-xs text-slate-400">
                              No recent transfers or perp fills returned for this address.
                            </p>
                          ) : (
                            <div className="overflow-x-auto">
                              <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                  <tr className="border-b border-slate-800 text-slate-400">
                                    <th className="py-2 pr-3">Direction</th>
                                    <th className="py-2 px-2">Asset</th>
                                    <th className="py-2 px-2 text-right">Amount</th>
                                    <th className="py-2 px-2 text-right">Est. USD</th>
                                    <th className="py-2 px-2">Counterparty / Note</th>
                                    <th className="py-2 pl-2 text-right">Time</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/70">
                                  {act.transfers.map((tx, idx) => (
                                    <tr key={`${tx.hash}-${idx}`} className="hover:bg-slate-800/30">
                                      <td className="py-2 pr-3 font-mono font-semibold whitespace-nowrap">
                                        {tx.direction === 'IN' ? (
                                          <span className="text-emerald-400 inline-flex items-center gap-1">
                                            <ArrowDownRight className="w-3.5 h-3.5" /> IN
                                          </span>
                                        ) : tx.direction === 'OUT' ? (
                                          <span className="text-rose-400 inline-flex items-center gap-1">
                                            <ArrowUpRight className="w-3.5 h-3.5" /> OUT
                                          </span>
                                        ) : (
                                          <span className="text-blue-400">{tx.direction}</span>
                                        )}
                                      </td>
                                      <td className="py-2 px-2 font-mono text-slate-100">{tx.asset}</td>
                                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200">
                                        {tx.amount > 0 ? fmtQty(tx.amount) : 'Tx Sig'}
                                      </td>
                                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-300">
                                        {tx.usdValue !== null ? fmtUsdCompact(tx.usdValue) : '—'}
                                      </td>
                                      <td className="py-2 px-2 text-slate-400 max-w-[180px] truncate" title={tx.note || tx.counterparty}>
                                        {tx.note ? `${tx.counterparty} · ${tx.note}` : tx.counterparty}
                                      </td>
                                      <td className="py-2 pl-2 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                                        {fmtDateTime(tx.timestamp)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      </>
                    );
                  })()}
                </div>
              ) : null}
            </section>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 3: REALISTIC SMART MONEY & WALLET COPY-TRADE BACKTESTER        */}
      {/* ================================================================== */}
      {activeTab === 'backtest' && (
        <SmartMoneyBacktestPanel
          key={`${backtestInitialMode}-${replayWalletId ?? 'default'}-${backtestInitialSymbol ?? 'default'}`}
          wallets={wallets}
          initialWalletId={replayWalletId}
          initialMode={backtestInitialMode}
          initialSymbol={backtestInitialSymbol}
          apiBase={baseUrl}
          fetcher={apiFetch}
        />
      )}

      {/* ================================================================== */}
      {/* TAB 4: WHALE SPOT TAPE & CAPITAL ROTATION FLOWS                    */}
      {/* ================================================================== */}
      {activeTab === 'tape-flows' && (
        <div className="space-y-4">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800">
            <button
              type="button"
              onClick={() => setTapeFlowsSubTab('tape')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                tapeFlowsSubTab === 'tape' ? 'bg-blue-600/20 text-blue-300' : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Live Whale Spot Tape (Coinbase + Kraken)
            </button>
            <button
              type="button"
              onClick={() => setTapeFlowsSubTab('flows')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                tapeFlowsSubTab === 'flows' ? 'bg-blue-600/20 text-blue-300' : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Capital Rotation &amp; Stablecoin Dry Powder
            </button>
          </div>

          {tapeFlowsSubTab === 'tape' && (
            <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800 overflow-x-auto">
              {TAPE_SYMBOLS.map((sym) => (
                <button
                  key={sym}
                  type="button"
                  onClick={() => setTapeSymbol(sym)}
                  className={`px-3 py-1.5 rounded-md text-xs font-mono font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    tapeSymbol === sym
                      ? 'bg-blue-600/20 text-blue-300'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {sym.replace('-USD', '')}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 text-xs shrink-0">
              <span className="text-slate-400">Min Print:</span>
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800">
                {WHALE_THRESHOLDS.map((thr) => (
                  <button
                    key={thr}
                    type="button"
                    onClick={() => setMinWhaleUsd(thr)}
                    className={`px-2.5 py-1 rounded font-mono transition-colors cursor-pointer ${
                      minWhaleUsd === thr
                        ? 'bg-blue-600/20 text-blue-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    ${thr >= 1000 ? `${thr / 1000}K` : thr}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {tapeQuery.data?.warnings && tapeQuery.data.warnings.length > 0 && (
            <div className="rounded-xl bg-amber-950/25 border border-amber-800/60 p-3 text-xs text-amber-200">
              {tapeQuery.data.warnings.join(' · ')}
            </div>
          )}

          {/* Whale Tape Summary Strip */}
          {tapeQuery.data && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
                <p className="text-xs text-slate-400">Whale Buy Flow</p>
                <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-emerald-400">
                  {fmtUsdCompact(tapeQuery.data.summary.whaleBuyUsd)}
                </p>
              </div>
              <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
                <p className="text-xs text-slate-400">Whale Sell Flow</p>
                <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-rose-400">
                  {fmtUsdCompact(tapeQuery.data.summary.whaleSellUsd)}
                </p>
              </div>
              <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
                <p className="text-xs text-slate-400">Net Spot Whale Delta</p>
                <p
                  className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                    tapeQuery.data.summary.netFlowUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {fmtUsdCompact(tapeQuery.data.summary.netFlowUsd, true)}
                </p>
              </div>
              <div className="rounded-xl bg-[#111827] border border-slate-800 p-4">
                <p className="text-xs text-slate-400">Buy Aggressor Share</p>
                <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-100">
                  {tapeQuery.data.summary.buyPressurePct.toFixed(1)}%
                </p>
                <div className="mt-2 h-1.5 rounded-full bg-rose-500/40 overflow-hidden">
                  <div
                    className="h-full bg-emerald-400"
                    style={{ width: `${Math.max(4, Math.min(96, tapeQuery.data.summary.buyPressurePct))}%` }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Whale Prints Table */}
          <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Live Spot Whale Prints · {tapeSymbol}
                </h2>
                <p className="text-xs text-slate-400">
                  Sources: {tapeQuery.data?.sources.join(' + ') || 'Coinbase + Kraken'} · Largest print:{' '}
                  {fmtUsdCompact(tapeQuery.data?.summary.largestPrintUsd)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onOpenSymbolChart(tapeSymbol)}
                className="h-8 px-3 rounded-lg bg-blue-600/15 hover:bg-blue-600/25 text-blue-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CandlestickChart className="w-3.5 h-3.5" />
                <span>Open Chart</span>
              </button>
            </div>

            {tapeQuery.isLoading ? (
              <div className="p-6 space-y-2.5 animate-pulse">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="h-9 rounded bg-slate-800/60" />
                ))}
              </div>
            ) : (tapeQuery.data?.trades.length ?? 0) === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No recent prints available for {tapeSymbol}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 font-sans">
                      <th className="py-2.5 px-4">Time</th>
                      <th className="py-2.5 px-3">Venue</th>
                      <th className="py-2.5 px-3">Aggressor Side</th>
                      <th className="py-2.5 px-3 text-right">Price</th>
                      <th className="py-2.5 px-3 text-right">Size</th>
                      <th className="py-2.5 px-4 text-right">Notional (USD)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {tapeQuery.data!.trades.map((t) => (
                      <tr key={t.id} className="hover:bg-slate-800/35">
                        <td className="py-2.5 px-4 text-slate-400 whitespace-nowrap">{fmtShortTime(t.timestamp)}</td>
                        <td className="py-2.5 px-3 font-sans text-slate-300">{t.exchange}</td>
                        <td
                          className={`py-2.5 px-3 font-semibold ${
                            t.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {t.side === 'buy' ? 'WHALE BUY' : 'WHALE SELL'}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-100">{fmtPrice(t.price)}</td>
                        <td className="py-2.5 px-3 text-right text-slate-300">{fmtQty(t.size, t.symbol)}</td>
                        <td className="py-2.5 px-4 text-right font-semibold text-slate-100">
                          ${t.notionalUsd.toLocaleString('en-US')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

          {tapeFlowsSubTab === 'flows' && (
            <div className="space-y-6">
          {flowsQuery.error && (
            <div className="rounded-xl bg-rose-950/30 border border-rose-800/70 p-4 text-sm text-rose-200">
              {(flowsQuery.error as Error).message}
            </div>
          )}

          {/* Stablecoin Dry Powder Table */}
          <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-100">Stablecoin Dry Powder Inflows & Outflows</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Tracks net 24h and 7d mint/burn supply changes across top USD stablecoins — expanding supply signals fresh liquidity entering crypto.
                </p>
              </div>
              {stableTotals && (
                <span className="text-xs font-mono tabular-nums text-slate-400 whitespace-nowrap">
                  24h: {fmtUsdCompact(stableTotals.netFlow1dUsd, true)} · 7d: {fmtUsdCompact(stableTotals.netFlow7dUsd, true)}
                </span>
              )}
            </div>

            {flowsQuery.isLoading ? (
              <div className="p-6 space-y-2.5 animate-pulse">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-9 rounded bg-slate-800/60" />
                ))}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2.5 px-4">Stablecoin</th>
                      <th className="py-2.5 px-3 text-right">Circulating Supply</th>
                      <th className="py-2.5 px-3 text-right">24h Net Flow</th>
                      <th className="py-2.5 px-3 text-right">7d Net Flow</th>
                      <th className="py-2.5 px-4 text-right">7d Change</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                    {(flowsQuery.data?.stablecoins ?? []).map((s) => (
                      <tr key={s.symbol} className="hover:bg-slate-800/35">
                        <td className="py-2.5 px-4 font-sans">
                          <span className="font-semibold text-slate-100">{s.symbol}</span>
                          <span className="text-slate-500 ml-2">{s.name}</span>
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-200">{fmtUsdCompact(s.circulatingUsd)}</td>
                        <td
                          className={`py-2.5 px-3 text-right ${
                            s.change1dUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtUsdCompact(s.change1dUsd, true)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right ${
                            s.change7dUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtUsdCompact(s.change7dUsd, true)}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right ${
                            s.change7dPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtPct(s.change7dPct, 2, true)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 2-Column Split: Chain TVL Rotation + Fastest Growing Protocols */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
              <div className="px-4 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100">Ecosystem Capital Rotation (Chain TVL)</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Where DeFi liquidity is concentrated and shifting over the last 7 days.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2.5 px-4">Chain</th>
                      <th className="py-2.5 px-3 text-right">TVL</th>
                      <th className="py-2.5 px-3 text-right">1D</th>
                      <th className="py-2.5 px-4 text-right">7D</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                    {(flowsQuery.data?.chains ?? []).map((c) => (
                      <tr key={c.name} className="hover:bg-slate-800/35">
                        <td className="py-2.5 px-4 font-sans">
                          <span className="font-medium text-slate-100">{c.name}</span>
                          <span className="text-slate-500 ml-1.5 font-mono text-[11px]">{c.tokenSymbol}</span>
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-200">{fmtUsdCompact(c.tvlUsd)}</td>
                        <td
                          className={`py-2.5 px-3 text-right ${
                            (c.change1dPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {c.change1dPct !== null ? fmtPct(c.change1dPct, 1, true) : '—'}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right ${
                            (c.change7dPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {c.change7dPct !== null ? fmtPct(c.change7dPct, 1, true) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
              <div className="px-4 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100">Fastest-Growing Protocols (TVL ≥ $100M)</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Highlights which sectors and on-chain venues are attracting rapid 7-day inflows.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2.5 px-4">Protocol</th>
                      <th className="py-2.5 px-3">Sector · Chain</th>
                      <th className="py-2.5 px-3 text-right">TVL</th>
                      <th className="py-2.5 px-4 text-right">7D Inflow</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {(flowsQuery.data?.hotProtocols ?? []).map((p) => (
                      <tr key={p.name} className="hover:bg-slate-800/35">
                        <td className="py-2.5 px-4 font-medium text-slate-100">{p.name}</td>
                        <td className="py-2.5 px-3 text-slate-400">
                          {p.category} · {p.chain}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                          {fmtUsdCompact(p.tvlUsd)}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right font-mono tabular-nums ${
                            (p.change7dPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {p.change7dPct !== null ? fmtPct(p.change7dPct, 1, true) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
