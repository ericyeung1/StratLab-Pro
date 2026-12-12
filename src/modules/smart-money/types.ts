/**
 * Portable Crypto & Memecoin Smart Money Module — Shared TypeScript Types
 * Zero coupling to any host application; copy `src/modules/smart-money/` to reuse anywhere.
 */

export type WalletChain = 'BTC' | 'ETH' | 'BASE' | 'ARB' | 'BSC' | 'SOL' | 'HYPERLIQUID';

export type WalletCategory =
  | 'Whale'
  | 'Exchange Reserve'
  | 'Market Maker'
  | 'Smart Trader'
  | 'Fund / Treasury'
  | 'Custom';

export type MemecoinDexChain = 'solana' | 'base' | 'ethereum' | 'bsc' | 'arbitrum';

export interface OHLCVBar {
  timestamp: string; // YYYY-MM-DD or ISO timestamp
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SmartMoneyRadarItem {
  symbol: string; // e.g. BTC-USD
  baseAsset: string; // e.g. BTC
  sector: 'Major' | 'Memecoin';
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
  smartScore: number; // -100 to +100
  signalLabel:
    | 'Strong Accumulation'
    | 'Smart Money Long'
    | 'Short Squeeze Setup'
    | 'Balanced Flow'
    | 'Crowded Longs'
    | 'Distribution Pressure';
  signalRationale: string;
  sources: string[];
}

export interface SmartMoneyRadarResponse {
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

export interface MemecoinDexToken {
  id: string;
  chain: 'SOL' | 'BASE' | 'ETH' | 'BSC' | 'ARB';
  chainId: MemecoinDexChain;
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
  smartMemeScore: number; // -100 to +100
  direction: 'long' | 'short' | 'neutral';
  signalLabel:
    | 'BUY · WHALE BREAKOUT'
    | 'BUY · SMART ACCUM.'
    | 'WATCH · MOMENTUM'
    | 'SELL · DISTRIBUTION'
    | 'THIN LIQUIDITY';
  rationale: string;
  ageHours: number | null;
  boostAmount: number;
  explorerUrl: string;
}

export interface MemecoinRadarResponse {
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

export interface WhaleTapeTrade {
  id: string;
  symbol: string;
  exchange: 'Coinbase' | 'Kraken';
  side: 'buy' | 'sell';
  price: number;
  size: number;
  notionalUsd: number;
  timestamp: string;
}

export interface WhaleTapeResponse {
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

export interface ChainFlowItem {
  name: string;
  tokenSymbol: string;
  tvlUsd: number;
  change1dPct: number | null;
  change7dPct: number | null;
}

export interface StablecoinFlowItem {
  name: string;
  symbol: string;
  circulatingUsd: number;
  change1dUsd: number;
  change7dUsd: number;
  change7dPct: number;
}

export interface ProtocolRotationItem {
  name: string;
  symbol: string;
  category: string;
  chain: string;
  tvlUsd: number;
  change1dPct: number | null;
  change7dPct: number | null;
}

export interface OnChainFlowsResponse {
  updatedAt: string;
  chains: ChainFlowItem[];
  stablecoins: StablecoinFlowItem[];
  stablecoinTotals: {
    totalSupplyUsd: number;
    netFlow1dUsd: number;
    netFlow7dUsd: number;
  };
  hotProtocols: ProtocolRotationItem[];
  sources: string[];
  warnings: string[];
}

export interface HyperliquidOpenPosition {
  coin: string;
  side: 'LONG' | 'SHORT';
  size: number;
  entryPrice: number;
  positionValueUsd: number;
  unrealizedPnlUsd: number;
  returnOnEquityPct: number;
  leverage: number;
  liquidationPrice: number | null;
}

export interface WalletTransferItem {
  hash: string;
  timestamp: string;
  direction: 'IN' | 'OUT' | 'PERP' | 'TX';
  asset: string;
  amount: number;
  usdValue: number | null;
  counterparty: string;
  note?: string;
}

export interface WalletLiveSnapshot {
  chain: WalletChain;
  address: string;
  nativeSymbol: string;
  nativeBalance: number;
  usdValue: number;
  hyperliquidEquityUsd: number | null;
  openPerpCount: number;
  recentTxCount: number;
  netFlowLabel: 'Accumulating' | 'Distributing' | 'Active Perp Desk' | 'Active Rotation' | 'Dormant';
  provider: string;
  checkedAt: string;
  warning?: string;
}

export interface WalletActivityResponse {
  walletId: number;
  chain: WalletChain;
  address: string;
  label: string;
  snapshot: WalletLiveSnapshot;
  transfers: WalletTransferItem[];
  perpPositions: HyperliquidOpenPosition[];
  explorerUrl: string;
  checkedAt: string;
  wallet?: WatchedWalletRecord;
}

export interface WatchedWalletRecord {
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
  availableAt?: string | null;
  revision?: number;
  ownerUserId?: number | null;
}

export interface DetectedLiveSignal {
  signalKey: string;
  chain: string;
  symbol: string;
  walletId: number | null;
  walletLabel: string;
  action:
    | 'FOLLOW LONG'
    | 'FOLLOW SHORT'
    | 'WHALE ACCUMULATION'
    | 'SHORT SQUEEZE LONG'
    | 'MEME WHALE BUY'
    | 'DISTRIBUTION ALERT';
  direction: 'long' | 'short';
  notionalUsd: number;
  referencePrice: number;
  confidenceScore: number;
  rationale: string;
  txHash: string;
  detectedAt: string;
  availableAt?: string | null;
  revision?: number;
  ownerUserId?: number | null;
}

export interface SavedLiveSignal extends DetectedLiveSignal {
  id: number;
}

export interface SmartMoneyHistoryPoint {
  date: string; // YYYY-MM-DD
  fundingAprPct: number | null;
  topTraderLs: number | null;
  crowdLs: number | null;
  takerBuyPct: number | null;
  stablecoinSupplyUsd: number | null;
  stablecoin7dFlowUsd: number | null;
  availableAt?: string | null;
  revision?: number;
  ownerUserId?: number | null;
}

export interface SmartMoneyHistoryRecord extends SmartMoneyHistoryPoint {
  symbol: string;
  source?: string;
}

export interface WalletHistoricalEvent {
  timestamp: string;
  date: string;
  coin: string;
  action: 'OPEN_LONG' | 'CLOSE_LONG' | 'OPEN_SHORT' | 'CLOSE_SHORT';
  whalePrice: number | null;
  notionalUsd: number;
  txHash: string;
  note?: string;
}

export interface CopyTradeBacktestTrade {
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

export interface CopyBacktestMetrics {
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

export interface CopyBacktestEquityPoint {
  date: string;
  strategyEquity: number;
  baselineEquity?: number;
  benchmarkEquity: number;
  drawdownPct: number;
}

export interface SmartMoneySignalBacktestConfig {
  symbol: string;
  baseTrigger: 'ema_trend' | 'donchian_breakout' | 'rsi_pullback' | 'smart_money_only';
  startDate: string;
  endDate: string;
  initialCapital: number;
  positionPctEquity: number;
  stopLossPct: number;
  takeProfitPct: number;
  trailingStopPct: number;
  maxHoldBars: number;
  commissionBps: number;
  slippageBps: number;
  executionDelayBars: number;
  maxFundingAprPct: number | null;
  minFundingSqueezeBonus: boolean;
  minTopTraderLs: number | null;
  requireTopAboveCrowd: boolean;
  minTakerBuyPct: number | null;
  requireStablecoinInflow: boolean;
}

export interface SmartMoneySignalBacktestResult {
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
  equityCurve: CopyBacktestEquityPoint[];
  trades: CopyTradeBacktestTrade[];
  warnings: string[];
}

export interface WalletCopyReplayConfig {
  walletLabel: string;
  chain: string;
  symbol: string;
  initialCapital: number;
  positionPctEquity: number;
  stopLossPct: number;
  takeProfitPct: number;
  trailingStopPct: number;
  maxHoldBars: number;
  executionDelayBars: number;
  copySlippageBps: number;
  commissionBps: number;
  minEventUsd: number;
  followShorts: boolean;
  mirrorWalletExits: boolean;
}

export interface WalletCopyReplayResult {
  mode: 'wallet_copy_replay';
  walletLabel: string;
  chain: string;
  symbol: string;
  eventsAnalyzed: number;
  eventsExecuted: number;
  metrics: CopyBacktestMetrics;
  rawWhaleMetrics: CopyBacktestMetrics;
  latencyFrictionDragUsd: number;
  equityCurve: CopyBacktestEquityPoint[];
  trades: CopyTradeBacktestTrade[];
  warnings: string[];
}

export interface CreateWalletInput {
  label: string;
  chain: WalletChain;
  address: string;
  category: WalletCategory;
  notes: string;
  ownerUserId?: number | null;
}

export interface UpdateWalletInput {
  label?: string;
  category?: WalletCategory;
  notes?: string;
}

/**
 * Pluggable persistence adapter so the Smart Money router can run on
 * SQLite, PostgreSQL, MongoDB, or zero-setup In-Memory storage.
 */
export interface SmartMoneyStorageAdapter {
  listWallets(): Promise<WatchedWalletRecord[]> | WatchedWalletRecord[];
  getWallet(id: number): Promise<WatchedWalletRecord | null> | WatchedWalletRecord | null;
  createWallet(input: CreateWalletInput): Promise<WatchedWalletRecord> | WatchedWalletRecord;
  updateWallet(id: number, input: UpdateWalletInput): Promise<WatchedWalletRecord | null> | WatchedWalletRecord | null;
  deleteWallet(id: number): Promise<boolean> | boolean;
  saveWalletSnapshot(id: number, snapshot: WalletLiveSnapshot): Promise<WatchedWalletRecord | null> | WatchedWalletRecord | null;

  listSignals(limit?: number): Promise<SavedLiveSignal[]> | SavedLiveSignal[];
  upsertSignals(signals: DetectedLiveSignal[]): Promise<SavedLiveSignal[]> | SavedLiveSignal[];

  loadHistory(symbol: string): Promise<SmartMoneyHistoryPoint[]> | SmartMoneyHistoryPoint[];
  upsertHistory(symbol: string, points: SmartMoneyHistoryPoint[], sourceLabel: string): Promise<void> | void;
  listAllHistory?(symbol?: string, limit?: number): Promise<SmartMoneyHistoryRecord[]> | SmartMoneyHistoryRecord[];
}
