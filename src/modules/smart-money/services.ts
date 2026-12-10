import { isMemecoinSymbol, roundPrice } from './utils.ts';
import type { SmartMoneyHistoryPoint, WalletHistoricalEvent } from './types.ts';

export type WalletChain = 'BTC' | 'ETH' | 'BASE' | 'ARB' | 'BSC' | 'SOL' | 'HYPERLIQUID';

export type WalletCategory =
  | 'Whale'
  | 'Exchange Reserve'
  | 'Market Maker'
  | 'Smart Trader'
  | 'Fund / Treasury'
  | 'Custom';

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
  topTraderPositionRatio: number | null; // OKX top trader L/S position ratio (>1 = net long)
  topTraderAccountRatio: number | null; // OKX top trader L/S account ratio
  globalRetailRatio: number | null; // OKX global crowd L/S ratio
  smartVsRetailSpread: number | null; // topTraderPositionRatio - globalRetailRatio
  takerBuyUsd1h: number | null;
  takerSellUsd1h: number | null;
  takerBuyPct1h: number | null;
  smartScore: number; // -100 to +100 composite derived strictly from live metrics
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
}

// Strict chain-specific address validation (prevents SSRF / path injection)
const BTC_ADDRESS_RE = /^(bc1[a-zA-HJ-NP-Z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/;
const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const SOL_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidWalletAddress(chain: WalletChain, address: string): boolean {
  const trimmed = address.trim();
  if (chain === 'BTC') return BTC_ADDRESS_RE.test(trimmed);
  if (
    chain === 'ETH' ||
    chain === 'BASE' ||
    chain === 'ARB' ||
    chain === 'BSC' ||
    chain === 'HYPERLIQUID'
  ) {
    return EVM_ADDRESS_RE.test(trimmed);
  }
  if (chain === 'SOL') return SOL_ADDRESS_RE.test(trimmed);
  return false;
}

export function buildExplorerUrl(chain: WalletChain, address: string): string {
  const safe = encodeURIComponent(address.trim());
  switch (chain) {
    case 'BTC':
      return `https://mempool.space/address/${safe}`;
    case 'ETH':
      return `https://eth.blockscout.com/address/${safe}`;
    case 'BASE':
      return `https://basescan.org/address/${safe}`;
    case 'ARB':
      return `https://arbiscan.io/address/${safe}`;
    case 'BSC':
      return `https://bscscan.com/address/${safe}`;
    case 'HYPERLIQUID':
      return `https://app.hyperliquid.xyz/explorer/address/${safe}`;
    case 'SOL':
      return `https://solscan.io/account/${safe}`;
  }
}

export const DEFAULT_SMART_MONEY_COINS = [
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'AVAX',
  'LINK',
  'SUI',
  'AAVE',
  'HYPE',
  'DOGE',
  'PEPE',
  'SHIB',
  'WIF',
  'BONK',
  'FLOKI',
  'POPCAT',
  'FARTCOIN',
  'PENGU',
  'TRUMP',
  'SPX',
  'BRETT',
];

export const MEMECOIN_PERP_COINS = [
  'DOGE',
  'PEPE',
  'SHIB',
  'WIF',
  'BONK',
  'FLOKI',
  'POPCAT',
  'FARTCOIN',
  'PENGU',
  'TRUMP',
  'SPX',
  'BRETT',
  'PNUT',
  'MOODENG',
  'TURBO',
  'MEW',
  'BOME',
];

// Hyperliquid lists micro-priced memecoins as 1000-unit contracts (e.g. kPEPE = 1000 PEPE)
const HL_1000X_TO_HL: Record<string, string> = {
  PEPE: 'kPEPE',
  SHIB: 'kSHIB',
  BONK: 'kBONK',
  FLOKI: 'kFLOKI',
  NEIRO: 'kNEIRO',
  LUNC: 'kLUNC',
};
const HL_1000X_FROM_HL: Record<string, string> = {
  KPEPE: 'PEPE',
  KSHIB: 'SHIB',
  KBONK: 'BONK',
  KFLOKI: 'FLOKI',
  KNEIRO: 'NEIRO',
  KLUNC: 'LUNC',
};

function toHyperliquidCoinName(base: string): string {
  const upper = base.toUpperCase();
  return HL_1000X_TO_HL[upper] ?? upper;
}

function normalizeHyperliquidCoin(hlCoin: string): { base: string; priceDivisor: number } {
  const upper = hlCoin.toUpperCase();
  const mapped = HL_1000X_FROM_HL[upper];
  if (mapped) return { base: mapped, priceDivisor: 1000 };
  return { base: upper, priceDivisor: 1 };
}

const OKX_TOP_COINS = new Set([
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'DOGE',
  'AVAX',
  'LINK',
  'SUI',
  'PEPE',
  'SHIB',
  'WIF',
  'BONK',
  'TRUMP',
  'PENGU',
]);

const KRAKEN_PAIR_MAP: Record<string, string> = {
  BTC: 'XBTUSD',
  ETH: 'ETHUSD',
  SOL: 'SOLUSD',
  XRP: 'XRPUSD',
  DOGE: 'XDGUSD',
  AVAX: 'AVAXUSD',
  LINK: 'LINKUSD',
  SUI: 'SUIUSD',
  AAVE: 'AAVEUSD',
  PEPE: 'PEPEUSD',
  SHIB: 'SHIBUSD',
  WIF: 'WIFUSD',
  BONK: 'BONKUSD',
  FLOKI: 'FLOKIUSD',
  POPCAT: 'POPCATUSD',
  PENGU: 'PENGUUSD',
  TRUMP: 'TRUMPUSD',
  FARTCOIN: 'FARTCOINUSD',
};

// Lightweight in-memory TTL cache to keep refreshes fast and polite to public APIs
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}
const memCache = new Map<string, CacheEntry<unknown>>();

function getCached<T>(key: string): T | null {
  const hit = memCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    memCache.delete(key);
    return null;
  }
  return hit.value as T;
}

function setCached<T>(key: string, value: T, ttlMs: number): T {
  if (memCache.size > 120) {
    const oldest = memCache.keys().next().value;
    if (oldest) memCache.delete(oldest);
  }
  memCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 6000
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'ApexSwingLab/1.0',
        ...(init.headers || {}),
      },
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err instanceof Error ? err.message : 'Network error',
    };
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================================
// 1. LIVE SPOT REFERENCE PRICES (via Hyperliquid / Coinbase)
// ============================================================================
interface HyperliquidAssetSnapshot {
  coin: string;
  markPx: number;
  oraclePx: number;
  prevDayPx: number;
  change24hPct: number;
  fundingHourly: number;
  openInterestCoins: number;
  openInterestUsd: number;
  dayNtlVlm: number;
  premium: number;
}

async function fetchHyperliquidMarketMap(): Promise<{
  map: Map<string, HyperliquidAssetSnapshot>;
  warning?: string;
}> {
  const cacheKey = 'hl_meta_ctxs';
  const cached = getCached<Map<string, HyperliquidAssetSnapshot>>(cacheKey);
  if (cached) return { map: cached };

  const res = await fetchJsonWithTimeout<[ { universe: Array<{ name: string }> }, Array<Record<string, string>> ]>(
    'https://api.hyperliquid.xyz/info',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
    },
    6500
  );

  if (!res.ok || !Array.isArray(res.data) || res.data.length < 2) {
    return { map: new Map(), warning: `Hyperliquid Perps unavailable (${res.error || 'empty'})` };
  }

  const universe = res.data[0]?.universe ?? [];
  const ctxs = res.data[1] ?? [];
  const map = new Map<string, HyperliquidAssetSnapshot>();

  for (let i = 0; i < Math.min(universe.length, ctxs.length); i++) {
    const coin = String(universe[i]?.name || '').toUpperCase();
    const ctx = ctxs[i];
    if (!coin || !ctx) continue;
    const markPx = Number(ctx.markPx ?? ctx.midPx ?? 0);
    const oraclePx = Number(ctx.oraclePx ?? markPx);
    const prevDayPx = Number(ctx.prevDayPx ?? markPx);
    const fundingHourly = Number(ctx.funding ?? 0);
    const openInterestCoins = Number(ctx.openInterest ?? 0);
    const dayNtlVlm = Number(ctx.dayNtlVlm ?? 0);
    const premium = Number(ctx.premium ?? 0);
    if (!Number.isFinite(markPx) || markPx <= 0) continue;

    const change24hPct = prevDayPx > 0 ? ((markPx - prevDayPx) / prevDayPx) * 100 : 0;
    const snap: HyperliquidAssetSnapshot = {
      coin,
      markPx,
      oraclePx,
      prevDayPx,
      change24hPct,
      fundingHourly: Number.isFinite(fundingHourly) ? fundingHourly : 0,
      openInterestCoins: Number.isFinite(openInterestCoins) ? openInterestCoins : 0,
      openInterestUsd: Number.isFinite(openInterestCoins) ? openInterestCoins * markPx : 0,
      dayNtlVlm: Number.isFinite(dayNtlVlm) ? dayNtlVlm : 0,
      premium: Number.isFinite(premium) ? premium : 0,
    };
    map.set(coin, snap);

    // Also expose per-token spot-equivalent alias for 1000x memecoin perps (e.g. KPEPE -> PEPE)
    const { base, priceDivisor } = normalizeHyperliquidCoin(coin);
    if (priceDivisor > 1 && !map.has(base)) {
      map.set(base, {
        ...snap,
        coin: base,
        markPx: markPx / priceDivisor,
        oraclePx: oraclePx / priceDivisor,
        prevDayPx: prevDayPx / priceDivisor,
        openInterestCoins: snap.openInterestCoins * priceDivisor,
      });
    }
  }

  setCached(cacheKey, map, 20_000);
  return { map };
}

export async function getLiveSpotUsdPrices(): Promise<Record<string, number>> {
  const { map } = await fetchHyperliquidMarketMap();
  const prices: Record<string, number> = {};
  for (const [coin, snap] of map.entries()) {
    prices[coin] = snap.markPx;
  }
  return prices;
}

export interface LiveCryptoPriceQuote {
  price: number;
  source: 'Hyperliquid Live' | 'Coinbase Live' | 'DexScreener Live';
  updatedAt: string;
}

/**
 * Resolves the real-time USD spot/mark price for any crypto or memecoin ticker
 * (e.g. LINK-USD, BTC-USD, PEPE-USD, BRETT-USD, or on-chain DEX memecoins).
 * Lookup order: Hyperliquid (instant batch cache) -> Coinbase Exchange -> DexScreener.
 */
export async function resolveLiveCryptoPricesBatch(
  symbols: string[]
): Promise<Map<string, LiveCryptoPriceQuote>> {
  const result = new Map<string, LiveCryptoPriceQuote>();
  const unique = Array.from(
    new Set(
      symbols
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length >= 2)
    )
  );
  if (unique.length === 0) return result;

  const nowIso = new Date().toISOString();
  const spotPrices = await getLiveSpotUsdPrices();

  const missing: Array<{ symbol: string; base: string }> = [];
  for (const sym of unique) {
    const base = sym.replace(/[-/](USD|USDT|USDC)$/, '');
    const hlPx = spotPrices[base];
    if (Number.isFinite(hlPx) && hlPx > 0) {
      result.set(sym, { price: roundPrice(hlPx), source: 'Hyperliquid Live', updatedAt: nowIso });
    } else {
      missing.push({ symbol: sym, base });
    }
  }

  // Fallback for coins not on Hyperliquid (Coinbase Spot -> DexScreener)
  await Promise.all(
    missing.slice(0, 12).map(async ({ symbol, base }) => {
      const cacheKey = `live_mark_${symbol}`;
      const cached = getCached<LiveCryptoPriceQuote>(cacheKey);
      if (cached) {
        result.set(symbol, cached);
        return;
      }

      // 1) Coinbase Exchange live ticker
      const cbSym = `${base}-USD`;
      const cbRes = await fetchJsonWithTimeout<{ price?: string }>(
        `https://api.exchange.coinbase.com/products/${encodeURIComponent(cbSym)}/ticker`,
        {},
        3000
      );
      const cbPx = Number(cbRes.data?.price ?? 0);
      if (cbRes.ok && Number.isFinite(cbPx) && cbPx > 0) {
        const q: LiveCryptoPriceQuote = {
          price: roundPrice(cbPx),
          source: 'Coinbase Live',
          updatedAt: nowIso,
        };
        setCached(cacheKey, q, 15_000);
        result.set(symbol, q);
        return;
      }

      // 2) DexScreener highest-liquidity live pool price (for DEX-only memecoins)
      if (/^[A-Z0-9]{2,14}$/.test(base)) {
        const dxRes = await fetchJsonWithTimeout<{ pairs?: RawDexScreenerPair[] }>(
          `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(base)}`,
          {},
          3500
        );
        if (dxRes.ok && Array.isArray(dxRes.data?.pairs)) {
          const matching = dxRes.data.pairs
            .filter(
              (p) =>
                String(p.baseToken?.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === base &&
                Number(p.priceUsd ?? 0) > 0
            )
            .sort((a, b) => Number(b.liquidity?.usd ?? 0) - Number(a.liquidity?.usd ?? 0));
          const best = matching[0];
          const dxPx = Number(best?.priceUsd ?? 0);
          if (best && Number.isFinite(dxPx) && dxPx > 0) {
            const q: LiveCryptoPriceQuote = {
              price: roundPrice(dxPx),
              source: 'DexScreener Live',
              updatedAt: nowIso,
            };
            setCached(cacheKey, q, 25_000);
            result.set(symbol, q);
          }
        }
      }
    })
  );

  return result;
}

// ============================================================================
// 2. OKX INSTITUTIONAL TOP-TRADER POSITIONING & TAKER FLOW
// ============================================================================
interface OkxSmartMetrics {
  topPosRatio: number | null;
  topAccRatio: number | null;
  globalRatio: number | null;
  takerBuyUsd: number | null;
  takerSellUsd: number | null;
  fundingRate8h: number | null;
}

async function fetchOkxSmartMetricsForCoin(coin: string): Promise<OkxSmartMetrics> {
  const cacheKey = `okx_smart_${coin}`;
  const cached = getCached<OkxSmartMetrics>(cacheKey);
  if (cached) return cached;

  const instId = `${coin}-USDT-SWAP`;
  const [topPosRes, topAccRes, globalRes, takerRes] = await Promise.all([
    fetchJsonWithTimeout<{ code: string; data: Array<[string, string]> }>(
      `https://www.okx.com/api/v5/rubik/stat/contracts/long-short-position-ratio-contract-top-trader?instId=${encodeURIComponent(instId)}&period=1H`,
      {},
      5000
    ),
    fetchJsonWithTimeout<{ code: string; data: Array<[string, string]> }>(
      `https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio-contract-top-trader?instId=${encodeURIComponent(instId)}&period=1H`,
      {},
      5000
    ),
    fetchJsonWithTimeout<{ code: string; data: Array<[string, string]> }>(
      `https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${encodeURIComponent(coin)}&period=1H`,
      {},
      5000
    ),
    fetchJsonWithTimeout<{ code: string; data: Array<[string, string, string]> }>(
      `https://www.okx.com/api/v5/rubik/stat/taker-volume?ccy=${encodeURIComponent(coin)}&instType=CONTRACTS&period=1H`,
      {},
      5000
    ),
  ]);

  const parseNum = (val: unknown): number | null => {
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  };

  // OKX taker-volume returns [ts, sellVol, buyVol]
  const takerRow = takerRes.ok && takerRes.data?.data?.[0] ? takerRes.data.data[0] : null;
  const metrics: OkxSmartMetrics = {
    topPosRatio: topPosRes.ok ? parseNum(topPosRes.data?.data?.[0]?.[1]) : null,
    topAccRatio: topAccRes.ok ? parseNum(topAccRes.data?.data?.[0]?.[1]) : null,
    globalRatio: globalRes.ok ? parseNum(globalRes.data?.data?.[0]?.[1]) : null,
    takerSellUsd: takerRow ? parseNum(takerRow[1]) : null,
    takerBuyUsd: takerRow ? parseNum(takerRow[2]) : null,
    fundingRate8h: null,
  };

  return setCached(cacheKey, metrics, 30_000);
}

// ============================================================================
// 3. SMART MONEY RADAR (COMPOSITE LIVE CONVICTION ENGINE)
// ============================================================================
function computeSmartScore(input: {
  change24hPct: number;
  fundingAprPct: number;
  basisPremiumBps: number;
  topPosRatio: number | null;
  globalRatio: number | null;
  takerBuyPct1h: number | null;
}): {
  score: number;
  label: SmartMoneyRadarItem['signalLabel'];
  rationale: string;
} {
  let score = 0;
  const notes: string[] = [];

  // 1) Top Trader vs. Retail Divergence (most prized smart-money derivatives signal)
  if (input.topPosRatio !== null) {
    // Top trader position ratio > 1.15 means whale capital is tilted long; < 0.85 tilted short
    const posComponent = Math.max(-30, Math.min(30, (input.topPosRatio - 1.0) * 55));
    score += posComponent;
    if (input.globalRatio !== null) {
      const divergence = input.topPosRatio - input.globalRatio;
      // Positive divergence (whales MORE long than retail, or less short than retail)
      // Note: When retail is heavily long (>1.8) while whales are <1.0, that's bearish distribution
      if (input.topPosRatio >= 1.1 && input.globalRatio <= 1.15) {
        score += 14;
        notes.push(`Top traders net long (${input.topPosRatio.toFixed(2)}×) while crowd is cautious`);
      } else if (input.topPosRatio < 0.95 && input.globalRatio > 1.4) {
        score -= 20;
        notes.push(`Whale positions leaning short (${input.topPosRatio.toFixed(2)}×) vs. crowded retail longs (${input.globalRatio.toFixed(2)}×)`);
      } else if (Math.abs(divergence) > 0.25) {
        score += Math.max(-15, Math.min(15, divergence * 15));
      }
    }
  }

  // 2) Aggressive Taker Buy/Sell Flow (1H institutional market orders)
  if (input.takerBuyPct1h !== null) {
    const takerDelta = (input.takerBuyPct1h - 50) * 1.4; // +/- 28 pts around 70%/30%
    score += Math.max(-28, Math.min(28, takerDelta));
    if (input.takerBuyPct1h >= 55) {
      notes.push(`Aggressive taker buying (${input.takerBuyPct1h.toFixed(1)}% 1H buy share)`);
    } else if (input.takerBuyPct1h <= 45) {
      notes.push(`Aggressive taker selling (${(100 - input.takerBuyPct1h).toFixed(1)}% 1H sell share)`);
    }
  }

  // 3) Funding Rate Contrarian / Squeeze Fuel
  // Slightly negative funding during stable/up price = short squeeze fuel; extreme positive (>35% APR) = crowded longs
  if (input.fundingAprPct < -5 && input.change24hPct > -2) {
    score += 16;
    notes.push(`Negative perp funding (${input.fundingAprPct.toFixed(1)}% APR) building short-squeeze fuel`);
  } else if (input.fundingAprPct > 35) {
    score -= 18;
    notes.push(`Elevated perp funding (${input.fundingAprPct.toFixed(1)}% APR) signals crowded leveraged longs`);
  } else if (input.fundingAprPct >= 5 && input.fundingAprPct <= 22 && input.change24hPct > 0) {
    score += 8;
  }

  // 4) Spot/Perp Basis & 24h Momentum Confirmation
  score += Math.max(-14, Math.min(14, input.change24hPct * 1.8));
  if (input.basisPremiumBps > 4) {
    score += 5;
  } else if (input.basisPremiumBps < -6) {
    score -= 5;
  }

  const clamped = Math.round(Math.max(-100, Math.min(100, score)));

  let label: SmartMoneyRadarItem['signalLabel'] = 'Balanced Flow';
  if (input.fundingAprPct < -8 && clamped >= 12) {
    label = 'Short Squeeze Setup';
  } else if (input.fundingAprPct > 35 && clamped <= 10) {
    label = 'Crowded Longs';
  } else if (clamped >= 35) {
    label = 'Strong Accumulation';
  } else if (clamped >= 15) {
    label = 'Smart Money Long';
  } else if (clamped <= -20) {
    label = 'Distribution Pressure';
  }

  const rationale =
    notes.length > 0
      ? notes.slice(0, 2).join(' · ')
      : input.change24hPct >= 0
      ? `24h +${input.change24hPct.toFixed(1)}% with balanced perp funding (${input.fundingAprPct.toFixed(1)}% APR)`
      : `24h ${input.change24hPct.toFixed(1)}% with neutral perp positioning (${input.fundingAprPct.toFixed(1)}% APR)`;

  return { score: clamped, label, rationale };
}

export async function fetchSmartMoneyRadar(coinsInput?: string[]): Promise<SmartMoneyRadarResponse> {
  const coins = (coinsInput && coinsInput.length > 0 ? coinsInput : DEFAULT_SMART_MONEY_COINS)
    .map((c) => c.toUpperCase().replace(/-USD$|-USDT$|-USDC$/, '').trim())
    .filter((c) => /^[A-Z0-9]{2,12}$/.test(c))
    .slice(0, 24);

  const cacheKey = `smart_radar_${coins.join(',')}`;
  const cached = getCached<SmartMoneyRadarResponse>(cacheKey);
  if (cached) return cached;

  const warnings: string[] = [];
  const { map: hlMap, warning: hlWarn } = await fetchHyperliquidMarketMap();
  if (hlWarn) warnings.push(hlWarn);

  const okxResults = await Promise.all(
    coins.map(async (coin) => {
      if (!OKX_TOP_COINS.has(coin)) return [coin, null] as const;
      const m = await fetchOkxSmartMetricsForCoin(coin);
      return [coin, m] as const;
    })
  );
  const okxMap = new Map<string, OkxSmartMetrics | null>(okxResults);

  const assets: SmartMoneyRadarItem[] = [];
  for (const coin of coins) {
    const hl = hlMap.get(coin);
    const okx = okxMap.get(coin) ?? null;
    if (!hl) continue;

    const fundingHourlyPct = hl.fundingHourly * 100;
    const fundingAprPct = hl.fundingHourly * 24 * 365 * 100;
    const basisPremiumBps = hl.premium * 10_000;

    const takerBuy = okx?.takerBuyUsd ?? null;
    const takerSell = okx?.takerSellUsd ?? null;
    const takerBuyPct1h =
      takerBuy !== null && takerSell !== null && takerBuy + takerSell > 0
        ? (takerBuy / (takerBuy + takerSell)) * 100
        : null;

    const topPos = okx?.topPosRatio ?? null;
    const globalRatio = okx?.globalRatio ?? null;
    const smartVsRetailSpread =
      topPos !== null && globalRatio !== null ? Number((topPos - globalRatio).toFixed(3)) : null;

    const { score, label, rationale } = computeSmartScore({
      change24hPct: hl.change24hPct,
      fundingAprPct,
      basisPremiumBps,
      topPosRatio: topPos,
      globalRatio,
      takerBuyPct1h,
    });

    const sources = ['Hyperliquid Perps'];
    if (topPos !== null || takerBuyPct1h !== null) sources.push('OKX Top Traders');

    assets.push({
      symbol: `${coin}-USD`,
      baseAsset: coin,
      sector: isMemecoinSymbol(coin) ? 'Memecoin' : 'Major',
      markPrice: roundPrice(hl.markPx),
      change24hPct: Number(hl.change24hPct.toFixed(2)),
      dayVolumeUsd: Math.round(hl.dayNtlVlm),
      openInterestUsd: Math.round(hl.openInterestUsd),
      fundingRateHourlyPct: Number(fundingHourlyPct.toFixed(4)),
      fundingAprPct: Number(fundingAprPct.toFixed(2)),
      basisPremiumBps: Number(basisPremiumBps.toFixed(2)),
      topTraderPositionRatio: topPos !== null ? Number(topPos.toFixed(2)) : null,
      topTraderAccountRatio: okx?.topAccRatio !== null && okx?.topAccRatio !== undefined ? Number(okx.topAccRatio.toFixed(2)) : null,
      globalRetailRatio: globalRatio !== null ? Number(globalRatio.toFixed(2)) : null,
      smartVsRetailSpread,
      takerBuyUsd1h: takerBuy !== null ? Math.round(takerBuy) : null,
      takerSellUsd1h: takerSell !== null ? Math.round(takerSell) : null,
      takerBuyPct1h: takerBuyPct1h !== null ? Number(takerBuyPct1h.toFixed(1)) : null,
      smartScore: score,
      signalLabel: label,
      signalRationale: rationale,
      sources,
    });
  }

  assets.sort((a, b) => b.smartScore - a.smartScore);

  const totalTrackedOiUsd = assets.reduce((s, a) => s + a.openInterestUsd, 0);
  const avgFundingAprPct =
    assets.length > 0 ? Number((assets.reduce((s, a) => s + a.fundingAprPct, 0) / assets.length).toFixed(2)) : 0;
  const bullishCount = assets.filter((a) => a.smartScore >= 15).length;
  const bearishCount = assets.filter((a) => a.smartScore <= -15).length;
  const highestConvictionAsset = assets.length > 0 ? assets[0].symbol : null;
  const mostCrowded = [...assets].sort((a, b) => b.fundingAprPct - a.fundingAprPct)[0] ?? null;

  const response: SmartMoneyRadarResponse = {
    updatedAt: new Date().toISOString(),
    assets,
    marketPulse: {
      totalTrackedOiUsd,
      avgFundingAprPct,
      bullishCount,
      bearishCount,
      highestConvictionAsset,
      mostCrowdedAsset: mostCrowded ? mostCrowded.symbol : null,
    },
    warnings,
  };

  return setCached(cacheKey, response, 20_000);
}

// ============================================================================
// 4. LIVE WHALE TAPE (COINBASE + KRAKEN LARGE SPOT SWEEPS)
// ============================================================================
export async function fetchWhaleTape(symbolInput = 'BTC-USD', minUsd = 10000): Promise<WhaleTapeResponse> {
  const norm = symbolInput.toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const base = norm.split('-')[0] || 'BTC';
  const symbol = `${base}-USD`;
  const clampedMinUsd = Math.max(1000, Math.min(5_000_000, Math.round(minUsd)));

  const cacheKey = `whale_tape_${symbol}_${clampedMinUsd}`;
  const cached = getCached<WhaleTapeResponse>(cacheKey);
  if (cached) return cached;

  const warnings: string[] = [];
  const sources: string[] = [];
  const allPrints: WhaleTapeTrade[] = [];

  // 1) Coinbase Exchange Live Spot Trades
  const cbRes = await fetchJsonWithTimeout<
    Array<{ trade_id: number; side: string; size: string; price: string; time: string }>
  >(`https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol)}/trades?limit=100`, {}, 5500);

  if (cbRes.ok && Array.isArray(cbRes.data)) {
    sources.push('Coinbase Spot');
    for (const row of cbRes.data) {
      const price = Number(row.price);
      const size = Number(row.size);
      if (!Number.isFinite(price) || !Number.isFinite(size) || price <= 0 || size <= 0) continue;
      const notional = price * size;
      // Note: On Coinbase Exchange public trades, side='buy' means maker was buy (taker SOLD into bid),
      // side='sell' means maker was sell (taker BOUGHT lifting ask). Invert to reflect aggressive taker side!
      const aggressorSide: 'buy' | 'sell' = row.side === 'sell' ? 'buy' : 'sell';
      allPrints.push({
        id: `cb-${row.trade_id}`,
        symbol,
        exchange: 'Coinbase',
        side: aggressorSide,
        price: roundPrice(price),
        size: Number(size.toFixed(6)),
        notionalUsd: Math.round(notional),
        timestamp: row.time,
      });
    }
  } else {
    warnings.push(`Coinbase tape unavailable for ${symbol} (${cbRes.error || 'no data'})`);
  }

  // 2) Kraken Live Spot Trades
  const krakenPair = KRAKEN_PAIR_MAP[base];
  if (krakenPair) {
    const krRes = await fetchJsonWithTimeout<{
      error: string[];
      result?: Record<string, Array<[string, string, number, string, string, string, number]>>;
    }>(`https://api.kraken.com/0/public/Trades?pair=${encodeURIComponent(krakenPair)}&count=100`, {}, 5500);

    if (krRes.ok && krRes.data?.result) {
      const pairKey = Object.keys(krRes.data.result).find((k) => k !== 'last');
      const rows = pairKey ? krRes.data.result[pairKey] : [];
      if (Array.isArray(rows) && rows.length > 0) {
        sources.push('Kraken Spot');
        for (const r of rows) {
          const price = Number(r[0]);
          const size = Number(r[1]);
          const tsSec = Number(r[2]);
          const sideChar = r[3];
          if (!Number.isFinite(price) || !Number.isFinite(size) || price <= 0 || size <= 0) continue;
          const notional = price * size;
          allPrints.push({
            id: `kr-${r[6] ?? Math.round(tsSec * 1000)}`,
            symbol,
            exchange: 'Kraken',
            side: sideChar === 'b' ? 'buy' : 'sell',
            price: roundPrice(price),
            size: Number(size.toFixed(6)),
            notionalUsd: Math.round(notional),
            timestamp: new Date(tsSec * 1000).toISOString(),
          });
        }
      }
    }
  }

  // Filter whale sweeps >= minUsd (and if none meet threshold, still show top 12 largest prints with a note)
  const whalePrints = allPrints
    .filter((t) => t.notionalUsd >= clampedMinUsd)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 60);

  let effectiveTrades = whalePrints;
  if (effectiveTrades.length === 0 && allPrints.length > 0) {
    effectiveTrades = [...allPrints]
      .sort((a, b) => b.notionalUsd - a.notionalUsd)
      .slice(0, 15);
    warnings.push(
      `No prints >= $${clampedMinUsd.toLocaleString()} in the latest 200 trades for ${symbol}; showing the largest live prints instead.`
    );
  }

  const whaleBuyUsd = effectiveTrades.filter((t) => t.side === 'buy').reduce((s, t) => s + t.notionalUsd, 0);
  const whaleSellUsd = effectiveTrades.filter((t) => t.side === 'sell').reduce((s, t) => s + t.notionalUsd, 0);
  const totalVol = whaleBuyUsd + whaleSellUsd;
  const largestPrintUsd = effectiveTrades.reduce((m, t) => Math.max(m, t.notionalUsd), 0);

  const response: WhaleTapeResponse = {
    updatedAt: new Date().toISOString(),
    symbol,
    minUsd: clampedMinUsd,
    trades: effectiveTrades,
    summary: {
      whaleBuyUsd,
      whaleSellUsd,
      netFlowUsd: whaleBuyUsd - whaleSellUsd,
      buyPressurePct: totalVol > 0 ? Number(((whaleBuyUsd / totalVol) * 100).toFixed(1)) : 50,
      tradeCount: effectiveTrades.length,
      largestPrintUsd,
    },
    sources,
    warnings,
  };

  return setCached(cacheKey, response, 12_000);
}

// ============================================================================
// 5. LIVE ON-CHAIN CAPITAL & STABLECOIN ROTATION (DEFILLAMA)
// ============================================================================
export async function fetchOnChainFlows(): Promise<OnChainFlowsResponse> {
  const cacheKey = 'defillama_flows';
  const cached = getCached<OnChainFlowsResponse>(cacheKey);
  if (cached) return cached;

  const warnings: string[] = [];
  const sources: string[] = [];

  const [chainsRes, stablesRes, protocolsRes] = await Promise.all([
    fetchJsonWithTimeout<Array<{ name: string; tokenSymbol?: string; tvl?: number }>>(
      'https://api.llama.fi/v2/chains',
      {},
      7000
    ),
    fetchJsonWithTimeout<{
      peggedAssets?: Array<{
        name: string;
        symbol: string;
        circulating?: { peggedUSD?: number };
        circulatingPrevDay?: { peggedUSD?: number };
        circulatingPrevWeek?: { peggedUSD?: number };
      }>;
    }>('https://stablecoins.llama.fi/stablecoins?includePrices=false', {}, 7000),
    fetchJsonWithTimeout<
      Array<{
        name: string;
        symbol?: string;
        category?: string;
        chain?: string;
        tvl?: number;
        change_1d?: number | null;
        change_7d?: number | null;
      }>
    >('https://api.llama.fi/protocols', {}, 8000),
  ]);

  const chains: ChainFlowItem[] = [];
  if (chainsRes.ok && Array.isArray(chainsRes.data)) {
    sources.push('DeFiLlama Chains');
    const topChains = chainsRes.data
      .filter((c) => typeof c.tvl === 'number' && c.tvl > 150_000_000)
      .sort((a, b) => (b.tvl || 0) - (a.tvl || 0))
      .slice(0, 12);

    // Build 1d/7d chain growth from protocols if needed, or aggregate from top protocols per chain
    const chainProtoStats = new Map<string, { w1d: number; w7d: number; tvl: number }>();
    if (protocolsRes.ok && Array.isArray(protocolsRes.data)) {
      for (const p of protocolsRes.data) {
        if (!p.chain || typeof p.tvl !== 'number' || p.tvl <= 0) continue;
        const curr = chainProtoStats.get(p.chain) ?? { w1d: 0, w7d: 0, tvl: 0 };
        if (typeof p.change_1d === 'number' && Number.isFinite(p.change_1d)) {
          curr.w1d += p.change_1d * p.tvl;
        }
        if (typeof p.change_7d === 'number' && Number.isFinite(p.change_7d)) {
          curr.w7d += p.change_7d * p.tvl;
        }
        curr.tvl += p.tvl;
        chainProtoStats.set(p.chain, curr);
      }
    }

    for (const c of topChains) {
      const agg = chainProtoStats.get(c.name);
      chains.push({
        name: c.name,
        tokenSymbol: c.tokenSymbol || '—',
        tvlUsd: Math.round(c.tvl || 0),
        change1dPct: agg && agg.tvl > 0 ? Number((agg.w1d / agg.tvl).toFixed(2)) : null,
        change7dPct: agg && agg.tvl > 0 ? Number((agg.w7d / agg.tvl).toFixed(2)) : null,
      });
    }
  } else {
    warnings.push(`DeFiLlama chain TVL unavailable (${chainsRes.error || 'error'})`);
  }

  const stablecoins: StablecoinFlowItem[] = [];
  let totalSupplyUsd = 0;
  let netFlow1dUsd = 0;
  let netFlow7dUsd = 0;

  if (stablesRes.ok && Array.isArray(stablesRes.data?.peggedAssets)) {
    sources.push('DeFiLlama Stablecoins');
    const assets = stablesRes.data.peggedAssets
      .map((a) => {
        const cur = Number(a.circulating?.peggedUSD ?? 0);
        const prev1d = Number(a.circulatingPrevDay?.peggedUSD ?? cur);
        const prev7d = Number(a.circulatingPrevWeek?.peggedUSD ?? cur);
        return {
          name: a.name,
          symbol: a.symbol,
          circulatingUsd: cur,
          change1dUsd: cur - prev1d,
          change7dUsd: cur - prev7d,
          change7dPct: prev7d > 0 ? ((cur - prev7d) / prev7d) * 100 : 0,
        };
      })
      .filter((a) => a.circulatingUsd > 100_000_000)
      .sort((a, b) => b.circulatingUsd - a.circulatingUsd);

    for (const a of assets) {
      totalSupplyUsd += a.circulatingUsd;
      netFlow1dUsd += a.change1dUsd;
      netFlow7dUsd += a.change7dUsd;
    }

    for (const a of assets.slice(0, 8)) {
      stablecoins.push({
        name: a.name,
        symbol: a.symbol,
        circulatingUsd: Math.round(a.circulatingUsd),
        change1dUsd: Math.round(a.change1dUsd),
        change7dUsd: Math.round(a.change7dUsd),
        change7dPct: Number(a.change7dPct.toFixed(2)),
      });
    }
  } else {
    warnings.push(`DeFiLlama stablecoin supply unavailable (${stablesRes.error || 'error'})`);
  }

  const hotProtocols: ProtocolRotationItem[] = [];
  if (protocolsRes.ok && Array.isArray(protocolsRes.data)) {
    sources.push('DeFiLlama Protocols');
    const ranked = protocolsRes.data
      .filter(
        (p) =>
          typeof p.tvl === 'number' &&
          p.tvl >= 100_000_000 &&
          typeof p.change_7d === 'number' &&
          Number.isFinite(p.change_7d) &&
          p.category !== 'CEX'
      )
      .sort((a, b) => (b.change_7d || 0) - (a.change_7d || 0))
      .slice(0, 10);

    for (const p of ranked) {
      hotProtocols.push({
        name: p.name,
        symbol: p.symbol || '—',
        category: p.category || 'DeFi',
        chain: p.chain || 'Multi-Chain',
        tvlUsd: Math.round(p.tvl || 0),
        change1dPct: typeof p.change_1d === 'number' ? Number(p.change_1d.toFixed(2)) : null,
        change7dPct: typeof p.change_7d === 'number' ? Number(p.change_7d.toFixed(2)) : null,
      });
    }
  }

  const response: OnChainFlowsResponse = {
    updatedAt: new Date().toISOString(),
    chains,
    stablecoins,
    stablecoinTotals: {
      totalSupplyUsd: Math.round(totalSupplyUsd),
      netFlow1dUsd: Math.round(netFlow1dUsd),
      netFlow7dUsd: Math.round(netFlow7dUsd),
    },
    hotProtocols,
    sources,
    warnings,
  };

  return setCached(cacheKey, response, 90_000);
}

// ============================================================================
// 6. MULTI-CHAIN LIVE WHALE WALLET & HYPERLIQUID PERP TRADER INSPECTOR
// ============================================================================
async function fetchHyperliquidAccountPositions(address: string): Promise<{
  equityUsd: number | null;
  positions: HyperliquidOpenPosition[];
  recentFills: WalletTransferItem[];
}> {
  const [stateRes, fillsRes] = await Promise.all([
    fetchJsonWithTimeout<{
      marginSummary?: { accountValue?: string };
      assetPositions?: Array<{
        position?: {
          coin?: string;
          szi?: string;
          entryPx?: string;
          positionValue?: string;
          unrealizedPnl?: string;
          returnOnEquity?: string;
          liquidationPx?: string | null;
          leverage?: { value?: number };
        };
      }>;
    }>(
      'https://api.hyperliquid.xyz/info',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'clearinghouseState', user: address }),
      },
      5500
    ),
    fetchJsonWithTimeout<
      Array<{
        coin?: string;
        side?: string;
        px?: string;
        sz?: string;
        time?: number;
        dir?: string;
        closedPnl?: string;
        hash?: string;
      }>
    >(
      'https://api.hyperliquid.xyz/info',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'userFills', user: address }),
      },
      5500
    ),
  ]);

  const equityRaw = Number(stateRes.data?.marginSummary?.accountValue);
  const equityUsd = stateRes.ok && Number.isFinite(equityRaw) ? equityRaw : null;

  const positions: HyperliquidOpenPosition[] = [];
  if (stateRes.ok && Array.isArray(stateRes.data?.assetPositions)) {
    for (const item of stateRes.data.assetPositions) {
      const p = item?.position;
      if (!p || !p.coin) continue;
      const szi = Number(p.szi ?? 0);
      if (!Number.isFinite(szi) || Math.abs(szi) === 0) continue;
      const entryPrice = Number(p.entryPx ?? 0);
      const posVal = Number(p.positionValue ?? Math.abs(szi) * entryPrice);
      const upnl = Number(p.unrealizedPnl ?? 0);
      const roe = Number(p.returnOnEquity ?? 0) * 100;
      const liq = p.liquidationPx ? Number(p.liquidationPx) : null;
      positions.push({
        coin: p.coin,
        side: szi > 0 ? 'LONG' : 'SHORT',
        size: Number(Math.abs(szi).toFixed(4)),
        entryPrice: roundPrice(entryPrice),
        positionValueUsd: Math.round(posVal),
        unrealizedPnlUsd: Math.round(upnl),
        returnOnEquityPct: Number(roe.toFixed(2)),
        leverage: Number(p.leverage?.value ?? 1),
        liquidationPrice: liq && Number.isFinite(liq) ? roundPrice(liq) : null,
      });
    }
    positions.sort((a, b) => b.positionValueUsd - a.positionValueUsd);
  }

  const recentFills: WalletTransferItem[] = [];
  if (fillsRes.ok && Array.isArray(fillsRes.data)) {
    for (const f of fillsRes.data.slice(0, 12)) {
      const sz = Number(f.sz ?? 0);
      const px = Number(f.px ?? 0);
      if (!f.coin || !Number.isFinite(sz) || !Number.isFinite(px)) continue;
      const closedPnl = Number(f.closedPnl ?? 0);
      recentFills.push({
        hash: f.hash || `hl-${f.time || Date.now()}`,
        timestamp: f.time ? new Date(f.time).toISOString() : new Date().toISOString(),
        direction: 'PERP',
        asset: `${f.coin}-PERP`,
        amount: Number(sz.toFixed(4)),
        usdValue: Math.round(sz * px),
        counterparty: f.dir || (f.side === 'B' ? 'Buy Perp' : 'Sell Perp'),
        note: closedPnl !== 0 ? `Realized PnL: ${closedPnl >= 0 ? '+' : '-'}$${Math.abs(Math.round(closedPnl)).toLocaleString()}` : undefined,
      });
    }
  }

  return { equityUsd, positions, recentFills };
}

export async function fetchWalletLiveActivity(
  walletId: number,
  chain: WalletChain,
  address: string,
  label: string
): Promise<WalletActivityResponse> {
  if (!isValidWalletAddress(chain, address)) {
    throw new Error(`Invalid ${chain} wallet address format.`);
  }

  const cacheKey = `wallet_act_${chain}_${address}`;
  const cached = getCached<WalletActivityResponse>(cacheKey);
  if (cached) {
    return { ...cached, walletId, label };
  }

  const spotPrices = await getLiveSpotUsdPrices();
  const checkedAt = new Date().toISOString();
  const explorerUrl = buildExplorerUrl(chain, address);

  // --- BITCOIN (mempool.space -> blockstream.info) ---
  if (chain === 'BTC') {
    const btcPrice = spotPrices.BTC || 60000;
    const enc = encodeURIComponent(address);
    let addrRes = await fetchJsonWithTimeout<{
      chain_stats?: { funded_txo_sum?: number; spent_txo_sum?: number; tx_count?: number };
      mempool_stats?: { funded_txo_sum?: number; spent_txo_sum?: number; tx_count?: number };
    }>(`https://mempool.space/api/address/${enc}`, {}, 6500);
    let provider = 'Mempool.space (Live)';
    let txBase = 'https://mempool.space/api';

    if (!addrRes.ok) {
      addrRes = await fetchJsonWithTimeout(`https://blockstream.info/api/address/${enc}`, {}, 6500);
      provider = 'Blockstream (Live)';
      txBase = 'https://blockstream.info/api';
    }

    const funded = (addrRes.data?.chain_stats?.funded_txo_sum ?? 0) + (addrRes.data?.mempool_stats?.funded_txo_sum ?? 0);
    const spent = (addrRes.data?.chain_stats?.spent_txo_sum ?? 0) + (addrRes.data?.mempool_stats?.spent_txo_sum ?? 0);
    const txCount = (addrRes.data?.chain_stats?.tx_count ?? 0) + (addrRes.data?.mempool_stats?.tx_count ?? 0);
    const btcBal = Math.max(0, (funded - spent) / 1e8);

    const txsRes = await fetchJsonWithTimeout<
      Array<{
        txid: string;
        status?: { confirmed?: boolean; block_time?: number };
        vin?: Array<{ prevout?: { scriptpubkey_address?: string; value?: number } }>;
        vout?: Array<{ scriptpubkey_address?: string; value?: number }>;
      }>
    >(`${txBase}/address/${enc}/txs`, {}, 6500);

    const transfers: WalletTransferItem[] = [];
    let recentNetBtc = 0;
    if (txsRes.ok && Array.isArray(txsRes.data)) {
      for (const tx of txsRes.data.slice(0, 12)) {
        const inSats = (tx.vout ?? [])
          .filter((v) => v.scriptpubkey_address === address)
          .reduce((s, v) => s + (v.value ?? 0), 0);
        const outSats = (tx.vin ?? [])
          .filter((v) => v.prevout?.scriptpubkey_address === address)
          .reduce((s, v) => s + (v.prevout?.value ?? 0), 0);
        const netBtc = (inSats - outSats) / 1e8;
        recentNetBtc += netBtc;
        const ts = tx.status?.block_time
          ? new Date(tx.status.block_time * 1000).toISOString()
          : checkedAt;
        transfers.push({
          hash: tx.txid,
          timestamp: ts,
          direction: netBtc >= 0 ? 'IN' : 'OUT',
          asset: 'BTC',
          amount: Number(Math.abs(netBtc).toFixed(4)),
          usdValue: Math.round(Math.abs(netBtc) * btcPrice),
          counterparty: tx.status?.confirmed ? 'Confirmed On-Chain' : 'Pending Mempool',
        });
      }
    }

    const netFlowLabel: WalletLiveSnapshot['netFlowLabel'] =
      transfers.length === 0
        ? 'Dormant'
        : recentNetBtc > 0.5
        ? 'Accumulating'
        : recentNetBtc < -0.5
        ? 'Distributing'
        : 'Active Rotation';

    const result: WalletActivityResponse = {
      walletId,
      chain,
      address,
      label,
      snapshot: {
        chain,
        address,
        nativeSymbol: 'BTC',
        nativeBalance: Number(btcBal.toFixed(4)),
        usdValue: Math.round(btcBal * btcPrice),
        hyperliquidEquityUsd: null,
        openPerpCount: 0,
        recentTxCount: txCount,
        netFlowLabel,
        provider,
        checkedAt,
        warning: addrRes.ok ? undefined : `Bitcoin explorer unavailable (${addrRes.error || 'network'})`,
      },
      transfers,
      perpPositions: [],
      explorerUrl,
      checkedAt,
    };
    return setCached(cacheKey, result, 30_000);
  }

  // --- ETHEREUM & HYPERLIQUID (Blockscout v2 + Hyperliquid Perps API) ---
  if (chain === 'ETH' || chain === 'HYPERLIQUID') {
    const enc = encodeURIComponent(address);
    const ethFallbackPrice = spotPrices.ETH || 2500;

    const [addrRes, tokenTxRes, hlData] = await Promise.all([
      fetchJsonWithTimeout<{
        coin_balance?: string;
        exchange_rate?: string;
      }>(`https://eth.blockscout.com/api/v2/addresses/${enc}`, {}, 6500),
      fetchJsonWithTimeout<{
        items?: Array<{
          transaction_hash?: string;
          timestamp?: string;
          from?: { hash?: string; name?: string | null };
          to?: { hash?: string; name?: string | null };
          token?: { symbol?: string; decimals?: string; exchange_rate?: string | null };
          total?: { value?: string; decimals?: string };
        }>;
      }>(`https://eth.blockscout.com/api/v2/addresses/${enc}/token-transfers`, {}, 6500),
      fetchHyperliquidAccountPositions(address),
    ]);

    const weiStr = addrRes.data?.coin_balance ?? '0';
    const ethBal = Number(weiStr) / 1e18;
    const ethPrice = Number(addrRes.data?.exchange_rate) || ethFallbackPrice;
    const safeEthBal = Number.isFinite(ethBal) ? ethBal : 0;

    const transfers: WalletTransferItem[] = [];
    const lowerAddr = address.toLowerCase();
    let tokenInUsd = 0;
    let tokenOutUsd = 0;

    if (chain === 'HYPERLIQUID' && hlData.recentFills.length > 0) {
      transfers.push(...hlData.recentFills);
    }

    if (tokenTxRes.ok && Array.isArray(tokenTxRes.data?.items)) {
      for (const item of tokenTxRes.data.items.slice(0, 12)) {
        const decimals = Number(item.total?.decimals ?? item.token?.decimals ?? 18);
        const rawVal = Number(item.total?.value ?? 0);
        const amount = Number.isFinite(rawVal) && Number.isFinite(decimals) ? rawVal / Math.pow(10, Math.min(decimals, 24)) : 0;
        const sym = (item.token?.symbol || 'ERC20').slice(0, 16);
        const tokenRate = Number(item.token?.exchange_rate ?? 0) || (sym === 'USDT' || sym === 'USDC' || sym === 'DAI' ? 1 : spotPrices[sym.toUpperCase()] || 0);
        const usdVal = tokenRate > 0 ? Math.round(amount * tokenRate) : null;
        const isIn = (item.to?.hash || '').toLowerCase() === lowerAddr;
        if (usdVal) {
          if (isIn) tokenInUsd += usdVal;
          else tokenOutUsd += usdVal;
        }
        const peer = isIn
          ? item.from?.name || (item.from?.hash ? `${item.from.hash.slice(0, 6)}...${item.from.hash.slice(-4)}` : 'Unknown')
          : item.to?.name || (item.to?.hash ? `${item.to.hash.slice(0, 6)}...${item.to.hash.slice(-4)}` : 'Unknown');

        transfers.push({
          hash: item.transaction_hash || `eth-${Date.now()}`,
          timestamp: item.timestamp || checkedAt,
          direction: isIn ? 'IN' : 'OUT',
          asset: sym,
          amount: Number(amount.toFixed(amount >= 100 ? 2 : 4)),
          usdValue: usdVal,
          counterparty: peer,
        });
      }
    }

    const totalUsd = Math.round(safeEthBal * ethPrice + (hlData.equityUsd ?? 0));
    const netFlowLabel: WalletLiveSnapshot['netFlowLabel'] =
      hlData.positions.length > 0
        ? 'Active Perp Desk'
        : tokenInUsd > tokenOutUsd * 1.25 && tokenInUsd > 10_000
        ? 'Accumulating'
        : tokenOutUsd > tokenInUsd * 1.25 && tokenOutUsd > 10_000
        ? 'Distributing'
        : transfers.length > 0
        ? 'Active Rotation'
        : 'Dormant';

    const provider =
      chain === 'HYPERLIQUID'
        ? 'Hyperliquid + Blockscout (Live)'
        : hlData.equityUsd && hlData.equityUsd > 0
        ? 'Blockscout ETH + Hyperliquid (Live)'
        : 'Blockscout ETH (Live)';

    const result: WalletActivityResponse = {
      walletId,
      chain,
      address,
      label,
      snapshot: {
        chain,
        address,
        nativeSymbol: chain === 'HYPERLIQUID' ? 'USDC/ETH' : 'ETH',
        nativeBalance: Number(safeEthBal.toFixed(4)),
        usdValue: totalUsd,
        hyperliquidEquityUsd: hlData.equityUsd !== null ? Math.round(hlData.equityUsd) : null,
        openPerpCount: hlData.positions.length,
        recentTxCount: transfers.length,
        netFlowLabel,
        provider,
        checkedAt,
        warning: !addrRes.ok && hlData.equityUsd === null ? 'Ethereum / Hyperliquid RPC temporarily busy' : undefined,
      },
      transfers: transfers.slice(0, 15),
      perpPositions: hlData.positions,
      explorerUrl,
      checkedAt,
    };
    return setCached(cacheKey, result, 30_000);
  }

  // --- EVM L2 / ALT-L1 CHAINS: BASE, ARBITRUM, BSC (Zero-Key Public JSON-RPC + ERC-20 Transfer Logs) ---
  if (chain === 'BASE' || chain === 'ARB' || chain === 'BSC') {
    const rpcConfig: Record<
      'BASE' | 'ARB' | 'BSC',
      { rpcUrl: string; nativeSymbol: string; priceKey: string; provider: string; fallbackPrice: number }
    > = {
      BASE: {
        rpcUrl: 'https://mainnet.base.org',
        nativeSymbol: 'ETH',
        priceKey: 'ETH',
        provider: 'Base Mainnet RPC (Live)',
        fallbackPrice: 2500,
      },
      ARB: {
        rpcUrl: 'https://arb1.arbitrum.io/rpc',
        nativeSymbol: 'ETH',
        priceKey: 'ETH',
        provider: 'Arbitrum One RPC (Live)',
        fallbackPrice: 2500,
      },
      BSC: {
        rpcUrl: 'https://bsc-dataseed.binance.org',
        nativeSymbol: 'BNB',
        priceKey: 'BNB',
        provider: 'BNB Smart Chain RPC (Live)',
        fallbackPrice: 580,
      },
    };
    const cfg = rpcConfig[chain];
    const nativePrice = spotPrices[cfg.priceKey] || cfg.fallbackPrice;

    const [balRes, blockRes, nonceRes, hlData] = await Promise.all([
      fetchJsonWithTimeout<{ result?: string }>(
        cfg.rpcUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] }),
        },
        6000
      ),
      fetchJsonWithTimeout<{ result?: string }>(
        cfg.rpcUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] }),
        },
        5000
      ),
      fetchJsonWithTimeout<{ result?: string }>(
        cfg.rpcUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'eth_getTransactionCount', params: [address, 'latest'] }),
        },
        5000
      ),
      fetchHyperliquidAccountPositions(address),
    ]);

    let nativeBal = 0;
    if (balRes.ok && balRes.data?.result && balRes.data.result.startsWith('0x')) {
      try {
        nativeBal = Number(BigInt(balRes.data.result)) / 1e18;
      } catch {
        nativeBal = 0;
      }
    }
    const txNonce = nonceRes.ok && nonceRes.data?.result ? parseInt(nonceRes.data.result, 16) : 0;

    // Fetch recent ERC-20 Transfer logs involving this wallet over the latest ~800 blocks
    const transfers: WalletTransferItem[] = [];
    const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
    const paddedAddr = `0x000000000000000000000000${address.slice(2).toLowerCase()}`;
    const latestBlock = blockRes.ok && blockRes.data?.result ? parseInt(blockRes.data.result, 16) : 0;

    if (latestBlock > 1000) {
      const fromHex = `0x${Math.max(0, latestBlock - 600).toString(16)}`;
      const [inLogsRes, outLogsRes] = await Promise.all([
        fetchJsonWithTimeout<{
          result?: Array<{ transactionHash: string; address: string; topics: string[]; data: string }>;
        }>(
          cfg.rpcUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 4,
              method: 'eth_getLogs',
              params: [{ fromBlock: fromHex, toBlock: 'latest', topics: [ERC20_TRANSFER_TOPIC, null, paddedAddr] }],
            }),
          },
          5000
        ),
        fetchJsonWithTimeout<{
          result?: Array<{ transactionHash: string; address: string; topics: string[]; data: string }>;
        }>(
          cfg.rpcUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 5,
              method: 'eth_getLogs',
              params: [{ fromBlock: fromHex, toBlock: 'latest', topics: [ERC20_TRANSFER_TOPIC, paddedAddr, null] }],
            }),
          },
          5000
        ),
      ]);

      const knownTokens: Record<string, { sym: string; dec: number; usd: number }> = {
        '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': { sym: 'USDC', dec: 6, usd: 1 }, // Base USDC
        '0x4200000000000000000000000000000000000006': { sym: 'WETH', dec: 18, usd: spotPrices.ETH || 2500 }, // Base WETH
        '0xaf88d065e77c8cc2239327c5edb3a432268e5831': { sym: 'USDC', dec: 6, usd: 1 }, // Arb USDC
        '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': { sym: 'USDT', dec: 6, usd: 1 }, // Arb USDT
        '0x82af49447d8a07e3bd95bd0d56f35241523fbab1': { sym: 'WETH', dec: 18, usd: spotPrices.ETH || 2500 }, // Arb WETH
        '0x55d398326f99059ff775485246999027b3197955': { sym: 'USDT', dec: 18, usd: 1 }, // BSC USDT
        '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': { sym: 'USDC', dec: 18, usd: 1 }, // BSC USDC
        '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': { sym: 'WBNB', dec: 18, usd: spotPrices.BNB || 580 }, // BSC WBNB
      };

      const pushLogs = (
        logs: Array<{ transactionHash: string; address: string; topics: string[]; data: string }> | undefined,
        dir: 'IN' | 'OUT'
      ) => {
        if (!Array.isArray(logs)) return;
        for (const lg of logs.slice(-8).reverse()) {
          const tok = knownTokens[lg.address.toLowerCase()];
          let amt = 0;
          try {
            const raw = BigInt(lg.data || '0x0');
            amt = Number(raw) / Math.pow(10, tok?.dec ?? 18);
          } catch {
            amt = 0;
          }
          const peerTopic = dir === 'IN' ? lg.topics?.[1] : lg.topics?.[2];
          const peerAddr = peerTopic && peerTopic.length === 66 ? `0x${peerTopic.slice(26)}` : 'Contract';
          transfers.push({
            hash: lg.transactionHash,
            timestamp: checkedAt,
            direction: dir,
            asset: tok?.sym ?? `${chain}-ERC20`,
            amount: Number(amt.toFixed(amt >= 100 ? 2 : 4)),
            usdValue: tok ? Math.round(amt * tok.usd) : null,
            counterparty: `${peerAddr.slice(0, 6)}...${peerAddr.slice(-4)}`,
            note: `Recent ${chain} block log`,
          });
        }
      };
      pushLogs(inLogsRes.data?.result, 'IN');
      pushLogs(outLogsRes.data?.result, 'OUT');
    }

    const inCount = transfers.filter((t) => t.direction === 'IN').length;
    const outCount = transfers.filter((t) => t.direction === 'OUT').length;
    const netFlowLabel: WalletLiveSnapshot['netFlowLabel'] =
      hlData.positions.length > 0
        ? 'Active Perp Desk'
        : inCount > outCount + 1
        ? 'Accumulating'
        : outCount > inCount + 1
        ? 'Distributing'
        : transfers.length > 0 || txNonce > 0
        ? 'Active Rotation'
        : 'Dormant';

    const result: WalletActivityResponse = {
      walletId,
      chain,
      address,
      label,
      snapshot: {
        chain,
        address,
        nativeSymbol: cfg.nativeSymbol,
        nativeBalance: Number(nativeBal.toFixed(4)),
        usdValue: Math.round(nativeBal * nativePrice + (hlData.equityUsd ?? 0)),
        hyperliquidEquityUsd: hlData.equityUsd !== null ? Math.round(hlData.equityUsd) : null,
        openPerpCount: hlData.positions.length,
        recentTxCount: Math.max(transfers.length, txNonce),
        netFlowLabel,
        provider: cfg.provider,
        checkedAt,
        warning: balRes.ok ? undefined : `${chain} RPC busy (${balRes.error || 'timeout'})`,
      },
      transfers: transfers.slice(0, 15),
      perpPositions: hlData.positions,
      explorerUrl,
      checkedAt,
    };
    return setCached(cacheKey, result, 30_000);
  }

  // --- SOLANA (Public Mainnet JSON-RPC) ---
  const solPrice = spotPrices.SOL || 150;
  const [balRes, sigRes] = await Promise.all([
    fetchJsonWithTimeout<{ result?: { value?: number } }>(
      'https://api.mainnet-beta.solana.com',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [address] }),
      },
      6000
    ),
    fetchJsonWithTimeout<{
      result?: Array<{ signature: string; blockTime?: number | null; err?: unknown; memo?: string | null }>;
    }>(
      'https://api.mainnet-beta.solana.com',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'getSignaturesForAddress',
          params: [address, { limit: 12 }],
        }),
      },
      6000
    ),
  ]);

  const lamports = Number(balRes.data?.result?.value ?? 0);
  const solBal = Number.isFinite(lamports) ? lamports / 1e9 : 0;

  const transfers: WalletTransferItem[] = [];
  if (sigRes.ok && Array.isArray(sigRes.data?.result)) {
    for (const s of sigRes.data.result) {
      transfers.push({
        hash: s.signature,
        timestamp: s.blockTime ? new Date(s.blockTime * 1000).toISOString() : checkedAt,
        direction: 'TX',
        asset: 'SOL',
        amount: 0,
        usdValue: null,
        counterparty: s.err ? 'Failed Tx' : 'Confirmed On-Chain',
        note: s.memo ? s.memo.slice(0, 60) : undefined,
      });
    }
  }

  const result: WalletActivityResponse = {
    walletId,
    chain,
    address,
    label,
    snapshot: {
      chain,
      address,
      nativeSymbol: 'SOL',
      nativeBalance: Number(solBal.toFixed(2)),
      usdValue: Math.round(solBal * solPrice),
      hyperliquidEquityUsd: null,
      openPerpCount: 0,
      recentTxCount: transfers.length,
      netFlowLabel: transfers.length > 0 ? 'Active Rotation' : 'Dormant',
      provider: 'Solana Mainnet RPC (Live)',
      checkedAt,
      warning: balRes.ok ? undefined : `Solana RPC rate-limited (${balRes.error || 'error'})`,
    },
    transfers,
    perpPositions: [],
    explorerUrl,
    checkedAt,
  };
  return setCached(cacheKey, result, 30_000);
}

// ============================================================================
// 7. HISTORICAL SMART MONEY DATA SYNC (FOR REALISTIC BACKTESTING)
// ============================================================================
async function fetchHistoricalStablecoinSeries(): Promise<
  Map<string, { supplyUsd: number; flow7dUsd: number | null }>
> {
  const cacheKey = 'llama_stablecoin_history_map';
  const cached = getCached<Map<string, { supplyUsd: number; flow7dUsd: number | null }>>(cacheKey);
  if (cached) return cached;

  const res = await fetchJsonWithTimeout<
    Array<{ date: string; totalCirculatingUSD?: { peggedUSD?: number }; totalCirculating?: { peggedUSD?: number } }>
  >('https://stablecoins.llama.fi/stablecoincharts/all', {}, 9000);

  const map = new Map<string, { supplyUsd: number; flow7dUsd: number | null }>();
  if (!res.ok || !Array.isArray(res.data)) return map;

  const rows: Array<{ date: string; supply: number }> = [];
  for (const r of res.data) {
    const sec = Number(r.date);
    const val = Number(r.totalCirculatingUSD?.peggedUSD ?? r.totalCirculating?.peggedUSD ?? 0);
    if (!Number.isFinite(sec) || !Number.isFinite(val) || val <= 0) continue;
    const isoDate = new Date(sec * 1000).toISOString().slice(0, 10);
    rows.push({ date: isoDate, supply: val });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));

  for (let i = 0; i < rows.length; i++) {
    const prev = i >= 7 ? rows[i - 7].supply : null;
    map.set(rows[i].date, {
      supplyUsd: Math.round(rows[i].supply),
      flow7dUsd: prev !== null ? Math.round(rows[i].supply - prev) : null,
    });
  }

  return setCached(cacheKey, map, 10 * 60_000);
}

export async function fetchHistoricalSmartMoneySeries(symbolInput: string): Promise<{
  symbol: string;
  points: SmartMoneyHistoryPoint[];
  sources: string[];
  warnings: string[];
}> {
  const base = symbolInput.toUpperCase().replace(/-USD$|-USDT$|-USDC$/, '').replace(/[^A-Z0-9]/g, '') || 'BTC';
  const symbol = `${base}-USD`;
  const instId = `${base}-USDT-SWAP`;
  const hlCoin = toHyperliquidCoinName(base);

  const warnings: string[] = [];
  const sources: string[] = [];

  // Pull ~365d of Hyperliquid funding + OKX daily Top Trader L/S + Crowd L/S + Taker + DeFiLlama multi-year stablecoins
  const startMs = Date.now() - 365 * 86400 * 1000;

  const [stableMap, hlFundRes, okxFundRes, okxTopRes, okxCrowdRes, okxTakerRes] = await Promise.all([
    fetchHistoricalStablecoinSeries(),
    fetchJsonWithTimeout<Array<{ coin: string; fundingRate: string; time: number }>>(
      'https://api.hyperliquid.xyz/info',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'fundingHistory', coin: hlCoin, startTime: startMs }),
      },
      7500
    ),
    fetchJsonWithTimeout<{ code: string; data: Array<{ fundingRate: string; fundingTime: string }> }>(
      `https://www.okx.com/api/v5/public/funding-rate-history?instId=${encodeURIComponent(instId)}&limit=100`,
      {},
      6500
    ),
    fetchJsonWithTimeout<{ code: string; data: Array<[string, string]> }>(
      `https://www.okx.com/api/v5/rubik/stat/contracts/long-short-position-ratio-contract-top-trader?instId=${encodeURIComponent(instId)}&period=1D`,
      {},
      6500
    ),
    fetchJsonWithTimeout<{ code: string; data: Array<[string, string]> }>(
      `https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${encodeURIComponent(base)}&period=1D`,
      {},
      6500
    ),
    fetchJsonWithTimeout<{ code: string; data: Array<[string, string, string]> }>(
      `https://www.okx.com/api/v5/rubik/stat/taker-volume?ccy=${encodeURIComponent(base)}&instType=CONTRACTS&period=1D`,
      {},
      6500
    ),
  ]);

  const byDate = new Map<string, SmartMoneyHistoryPoint>();
  const ensureDate = (d: string): SmartMoneyHistoryPoint => {
    let pt = byDate.get(d);
    if (!pt) {
      pt = {
        date: d,
        fundingAprPct: null,
        topTraderLs: null,
        crowdLs: null,
        takerBuyPct: null,
        stablecoinSupplyUsd: null,
        stablecoin7dFlowUsd: null,
      };
      byDate.set(d, pt);
    }
    return pt;
  };

  // 1) Multi-year stablecoin macro dry-powder series (last 5 years)
  if (stableMap.size > 0) {
    sources.push('DeFiLlama Stablecoins (Daily)');
    const cutoff = new Date(Date.now() - 5 * 365 * 86400 * 1000).toISOString().slice(0, 10);
    for (const [d, s] of stableMap.entries()) {
      if (d < cutoff) continue;
      const pt = ensureDate(d);
      pt.stablecoinSupplyUsd = s.supplyUsd;
      pt.stablecoin7dFlowUsd = s.flow7dUsd;
    }
  } else {
    warnings.push('DeFiLlama historical stablecoin archive temporarily unavailable.');
  }

  // 2) Hyperliquid hourly funding aggregated to daily APR %
  const hlDaySums = new Map<string, { sum: number; count: number }>();
  if (hlFundRes.ok && Array.isArray(hlFundRes.data) && hlFundRes.data.length > 0) {
    sources.push('Hyperliquid Funding History');
    for (const row of hlFundRes.data) {
      const rate = Number(row.fundingRate);
      const t = Number(row.time);
      if (!Number.isFinite(rate) || !Number.isFinite(t)) continue;
      const d = new Date(t).toISOString().slice(0, 10);
      const cur = hlDaySums.get(d) ?? { sum: 0, count: 0 };
      cur.sum += rate * 24 * 365 * 100; // hourly rate -> APR %
      cur.count += 1;
      hlDaySums.set(d, cur);
    }
    for (const [d, agg] of hlDaySums.entries()) {
      ensureDate(d).fundingAprPct = Number((agg.sum / agg.count).toFixed(2));
    }
  }

  // Fill any missing funding dates with OKX 8h funding history
  if (okxFundRes.ok && Array.isArray(okxFundRes.data?.data) && okxFundRes.data.data.length > 0) {
    if (!sources.includes('Hyperliquid Funding History')) sources.push('OKX Funding History');
    const okxDaySums = new Map<string, { sum: number; count: number }>();
    for (const row of okxFundRes.data.data) {
      const rate8h = Number(row.fundingRate);
      const t = Number(row.fundingTime);
      if (!Number.isFinite(rate8h) || !Number.isFinite(t)) continue;
      const d = new Date(t).toISOString().slice(0, 10);
      const cur = okxDaySums.get(d) ?? { sum: 0, count: 0 };
      cur.sum += rate8h * 3 * 365 * 100; // 8h rate -> APR %
      cur.count += 1;
      okxDaySums.set(d, cur);
    }
    for (const [d, agg] of okxDaySums.entries()) {
      const pt = ensureDate(d);
      if (pt.fundingAprPct === null) {
        pt.fundingAprPct = Number((agg.sum / agg.count).toFixed(2));
      }
    }
  }

  // 3) OKX Daily Top Trader Position L/S, Crowd L/S, and Taker Buy %
  if (okxTopRes.ok && Array.isArray(okxTopRes.data?.data) && okxTopRes.data.data.length > 0) {
    sources.push('OKX Top Trader L/S (1D)');
    for (const row of okxTopRes.data.data) {
      const t = Number(row[0]);
      const v = Number(row[1]);
      if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
      ensureDate(new Date(t).toISOString().slice(0, 10)).topTraderLs = Number(v.toFixed(3));
    }
  }

  if (okxCrowdRes.ok && Array.isArray(okxCrowdRes.data?.data)) {
    for (const row of okxCrowdRes.data.data) {
      const t = Number(row[0]);
      const v = Number(row[1]);
      if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
      ensureDate(new Date(t).toISOString().slice(0, 10)).crowdLs = Number(v.toFixed(3));
    }
  }

  if (okxTakerRes.ok && Array.isArray(okxTakerRes.data?.data) && okxTakerRes.data.data.length > 0) {
    sources.push('OKX Taker Flow (1D)');
    for (const row of okxTakerRes.data.data) {
      const t = Number(row[0]);
      const sell = Number(row[1]);
      const buy = Number(row[2]);
      if (!Number.isFinite(t) || !Number.isFinite(sell) || !Number.isFinite(buy) || sell + buy <= 0) continue;
      ensureDate(new Date(t).toISOString().slice(0, 10)).takerBuyPct = Number(((buy / (buy + sell)) * 100).toFixed(2));
    }
  }

  const points = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  return { symbol, points, sources, warnings };
}

// ============================================================================
// 8. WALLET HISTORICAL EVENT EXTRACTOR (FOR REALISTIC COPY-TRADE REPLAY)
// ============================================================================
export async function fetchWalletHistoricalEvents(
  chain: WalletChain,
  address: string,
  category: string,
  targetCoin: string
): Promise<{ events: WalletHistoricalEvent[]; source: string; warnings: string[] }> {
  const coin = targetCoin.toUpperCase().replace(/-USD$|-USDT$|-USDC$/, '');
  const warnings: string[] = [];
  const spotPrices = await getLiveSpotUsdPrices();

  // 1) For Hyperliquid or any 0x EVM address: check Hyperliquid real historical perp fills first!
  if (chain === 'HYPERLIQUID' || chain === 'ETH' || chain === 'BASE' || chain === 'ARB' || chain === 'BSC') {
    const fillsRes = await fetchJsonWithTimeout<
      Array<{
        coin?: string;
        side?: string;
        px?: string;
        sz?: string;
        time?: number;
        dir?: string;
        hash?: string;
      }>
    >(
      'https://api.hyperliquid.xyz/info',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'userFills', user: address }),
      },
      7000
    );

    if (fillsRes.ok && Array.isArray(fillsRes.data) && fillsRes.data.length > 0) {
      const events: WalletHistoricalEvent[] = [];
      for (const f of fillsRes.data) {
        if (!f.coin) continue;
        const normFill = normalizeHyperliquidCoin(f.coin);
        if (normFill.base !== coin) continue;
        const rawPx = Number(f.px ?? 0);
        const sz = Number(f.sz ?? 0);
        const t = Number(f.time ?? 0);
        if (!Number.isFinite(rawPx) || !Number.isFinite(sz) || !Number.isFinite(t) || rawPx <= 0 || sz <= 0) continue;
        const px = rawPx / normFill.priceDivisor;

        const dir = (f.dir || '').toLowerCase();
        let action: WalletHistoricalEvent['action'] = f.side === 'B' ? 'OPEN_LONG' : 'CLOSE_LONG';
        if (dir.includes('open long')) action = 'OPEN_LONG';
        else if (dir.includes('close long')) action = 'CLOSE_LONG';
        else if (dir.includes('open short')) action = 'OPEN_SHORT';
        else if (dir.includes('close short')) action = 'CLOSE_SHORT';

        const iso = new Date(t).toISOString();
        events.push({
          timestamp: iso,
          date: iso.slice(0, 10),
          coin,
          action,
          whalePrice: roundPrice(px),
          notionalUsd: Math.round(rawPx * sz),
          txHash: f.hash || `hl-${t}`,
          note: f.dir || 'Hyperliquid Fill',
        });
      }
      if (events.length > 0) {
        return {
          events: events.sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
          source: 'Hyperliquid Historical Fills (Live)',
          warnings,
        };
      }
    }
  }

  // 2) Bitcoin On-Chain Historical Tx Replay (mempool.space)
  if (chain === 'BTC') {
    const enc = encodeURIComponent(address);
    const btcPrice = spotPrices.BTC || 60000;
    const txsRes = await fetchJsonWithTimeout<
      Array<{
        txid: string;
        status?: { confirmed?: boolean; block_time?: number };
        vin?: Array<{ prevout?: { scriptpubkey_address?: string; value?: number } }>;
        vout?: Array<{ scriptpubkey_address?: string; value?: number }>;
      }>
    >(`https://mempool.space/api/address/${enc}/txs`, {}, 7000);

    const events: WalletHistoricalEvent[] = [];
    const isExchange = category === 'Exchange Reserve';
    if (txsRes.ok && Array.isArray(txsRes.data)) {
      for (const tx of txsRes.data) {
        if (!tx.status?.block_time) continue;
        const inSats = (tx.vout ?? [])
          .filter((v) => v.scriptpubkey_address === address)
          .reduce((s, v) => s + (v.value ?? 0), 0);
        const outSats = (tx.vin ?? [])
          .filter((v) => v.prevout?.scriptpubkey_address === address)
          .reduce((s, v) => s + (v.prevout?.value ?? 0), 0);
        const netBtc = (inSats - outSats) / 1e8;
        if (Math.abs(netBtc) < 0.1) continue;
        const iso = new Date(tx.status.block_time * 1000).toISOString();
        // For Exchange Reserves, net OUTFLOW (coins leaving exchange to cold wallets) is bullish accumulation!
        // For Whale/Fund wallets, net INFLOW is accumulation!
        const isBullishAccum = isExchange ? netBtc < 0 : netBtc > 0;
        events.push({
          timestamp: iso,
          date: iso.slice(0, 10),
          coin: 'BTC',
          action: isBullishAccum ? 'OPEN_LONG' : 'CLOSE_LONG',
          whalePrice: null,
          notionalUsd: Math.round(Math.abs(netBtc) * btcPrice),
          txHash: tx.txid,
          note: isExchange
            ? netBtc < 0
              ? `Exchange outflow (${Math.abs(netBtc).toFixed(2)} BTC)`
              : `Exchange inflow (${netBtc.toFixed(2)} BTC)`
            : netBtc > 0
            ? `Whale accumulation (+${netBtc.toFixed(2)} BTC)`
            : `Whale distribution (-${Math.abs(netBtc).toFixed(2)} BTC)`,
        });
      }
    }
    return {
      events: events.sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
      source: 'Mempool.space On-Chain Tx History',
      warnings: events.length === 0 ? ['No qualifying BTC on-chain flows found in recent mempool pages.'] : warnings,
    };
  }

  // 3) Ethereum Mainnet Historical ETH/ERC-20 Tx Replay (Blockscout v2)
  if (chain === 'ETH') {
    const enc = encodeURIComponent(address);
    const ethPrice = spotPrices.ETH || 2500;
    const isExchange = category === 'Exchange Reserve';
    const txRes = await fetchJsonWithTimeout<{
      items?: Array<{
        hash?: string;
        timestamp?: string;
        from?: { hash?: string };
        to?: { hash?: string };
        value?: string;
      }>;
    }>(`https://eth.blockscout.com/api/v2/addresses/${enc}/transactions`, {}, 7000);

    const events: WalletHistoricalEvent[] = [];
    const lower = address.toLowerCase();
    if (txRes.ok && Array.isArray(txRes.data?.items)) {
      for (const tx of txRes.data.items) {
        if (!tx.timestamp || !tx.value) continue;
        const ethVal = Number(tx.value) / 1e18;
        if (!Number.isFinite(ethVal) || ethVal < 0.5) continue;
        const isIn = (tx.to?.hash || '').toLowerCase() === lower;
        const isBullishAccum = isExchange ? !isIn : isIn;
        events.push({
          timestamp: tx.timestamp,
          date: tx.timestamp.slice(0, 10),
          coin: 'ETH',
          action: isBullishAccum ? 'OPEN_LONG' : 'CLOSE_LONG',
          whalePrice: null,
          notionalUsd: Math.round(ethVal * ethPrice),
          txHash: tx.hash || `eth-${tx.timestamp}`,
          note: `${isIn ? 'Inflow' : 'Outflow'} ${ethVal.toFixed(2)} ETH`,
        });
      }
    }
    return {
      events: events.sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
      source: 'Blockscout ETH Tx History',
      warnings:
        events.length === 0
          ? ['No large ETH transfers found on this wallet in recent Blockscout pages.']
          : warnings,
    };
  }

  warnings.push(
    `Public ${chain} RPC nodes do not index full multi-month wallet tx archives without an indexer key. Use Historical Smart Money Signal Backtest for ${coin}-USD, or paste a Hyperliquid/ETH/BTC whale address for wallet replay.`
  );
  return { events: [], source: `${chain} RPC`, warnings };
}

// ============================================================================
// 9. LIVE MULTI-CHAIN MEMECOIN DEX RADAR (DEXSCREENER ZERO-KEY PUBLIC API)
// ============================================================================
export type MemecoinDexChain = 'solana' | 'base' | 'ethereum' | 'bsc' | 'arbitrum';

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

const DEX_CHAIN_META: Record<MemecoinDexChain, { short: MemecoinDexToken['chain']; fallbackQuery: string }> = {
  solana: { short: 'SOL', fallbackQuery: 'BONK' },
  base: { short: 'BASE', fallbackQuery: 'BRETT' },
  ethereum: { short: 'ETH', fallbackQuery: 'PEPE' },
  bsc: { short: 'BSC', fallbackQuery: 'FLOKI' },
  arbitrum: { short: 'ARB', fallbackQuery: 'PEPE' },
};

const SUPPORTED_DEX_CHAINS = new Set<string>(Object.keys(DEX_CHAIN_META));

const EXCLUDED_NON_MEME_BASES = new Set([
  'USDC',
  'USDT',
  'DAI',
  'FDUSD',
  'USDE',
  'USDS',
  'BUSD',
  'PYUSD',
  'WETH',
  'ETH',
  'WSOL',
  'SOL',
  'WBTC',
  'BTC',
  'CBBTC',
  'WBNB',
  'BNB',
  'WAVAX',
  'WMATIC',
  'STETH',
  'WSTETH',
  'RETH',
  'JITOSOL',
  'MSOL',
]);

interface RawDexScreenerPair {
  chainId?: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  baseToken?: { address?: string; name?: string; symbol?: string };
  quoteToken?: { address?: string; name?: string; symbol?: string };
  priceUsd?: string;
  txns?: {
    m5?: { buys?: number; sells?: number };
    h1?: { buys?: number; sells?: number };
    h24?: { buys?: number; sells?: number };
  };
  volume?: { m5?: number; h1?: number; h24?: number };
  priceChange?: { m5?: number; h1?: number; h24?: number };
  liquidity?: { usd?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
  boosts?: { active?: number };
}

function isSafeDexScreenerUrl(url: string | undefined): string {
  if (!url) return 'https://dexscreener.com';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('dexscreener.com')) {
      return parsed.toString();
    }
  } catch {
    // fallback below
  }
  return 'https://dexscreener.com';
}

function scoreDexMemecoin(pair: RawDexScreenerPair, boostAmount: number): MemecoinDexToken | null {
  const chainIdRaw = String(pair.chainId || '').toLowerCase();
  if (!SUPPORTED_DEX_CHAINS.has(chainIdRaw)) return null;
  const chainId = chainIdRaw as MemecoinDexChain;
  const chainMeta = DEX_CHAIN_META[chainId];

  const rawSym = String(pair.baseToken?.symbol || '').trim();
  const cleanSym = rawSym.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14);
  if (!cleanSym || EXCLUDED_NON_MEME_BASES.has(cleanSym)) return null;

  const priceUsd = Number(pair.priceUsd ?? 0);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;

  const liquidityUsd = Math.max(0, Number(pair.liquidity?.usd ?? 0));
  const volume1hUsd = Math.max(0, Number(pair.volume?.h1 ?? 0));
  const volume24hUsd = Math.max(0, Number(pair.volume?.h24 ?? 0));
  const fdvUsd = Math.max(0, Number(pair.fdv ?? pair.marketCap ?? 0));
  const change5mPct = Number(pair.priceChange?.m5 ?? 0);
  const change1hPct = Number(pair.priceChange?.h1 ?? 0);
  const change24hPct = Number(pair.priceChange?.h24 ?? 0);

  const buys1h = Math.max(0, Math.round(Number(pair.txns?.h1?.buys ?? 0)));
  const sells1h = Math.max(0, Math.round(Number(pair.txns?.h1?.sells ?? 0)));
  const buys5m = Math.max(0, Math.round(Number(pair.txns?.m5?.buys ?? 0)));
  const sells5m = Math.max(0, Math.round(Number(pair.txns?.m5?.sells ?? 0)));

  const total1h = buys1h + sells1h;
  const total5m = buys5m + sells5m;
  const buyPressure1hPct = total1h > 0 ? (buys1h / total1h) * 100 : 50;
  const buyPressure5mPct = total5m > 0 ? (buys5m / total5m) * 100 : 50;
  const volToLiqRatio = liquidityUsd > 0 ? volume24hUsd / liquidityUsd : 0;

  const liquidityRisk: MemecoinDexToken['liquidityRisk'] =
    liquidityUsd >= 250_000 ? 'Healthy' : liquidityUsd >= 50_000 ? 'Moderate' : 'Thin / High Risk';

  let score = 0;
  const notes: string[] = [];

  // 1) 1H & 5M On-Chain DEX Buy/Sell Transaction Dominance
  score += Math.max(-34, Math.min(34, (buyPressure1hPct - 50) * 1.8));
  if (total5m >= 8) {
    score += Math.max(-14, Math.min(14, (buyPressure5mPct - 50) * 0.7));
  }
  if (buyPressure1hPct >= 56 && total1h >= 20) {
    notes.push(`${buyPressure1hPct.toFixed(0)}% 1H buy tx dominance (${buys1h}B/${sells1h}S)`);
  } else if (buyPressure1hPct <= 44 && total1h >= 20) {
    notes.push(`Sell pressure (${(100 - buyPressure1hPct).toFixed(0)}% 1H sells)`);
  }

  // 2) Smart Flow Velocity (24H Vol / Liquidity)
  if (volToLiqRatio >= 1.5 && volToLiqRatio <= 14) {
    score += 12;
    notes.push(`${volToLiqRatio.toFixed(1)}× vol/liq rotation`);
  } else if (volToLiqRatio > 25) {
    score -= 8;
    notes.push(`Extreme ${volToLiqRatio.toFixed(0)}× churn`);
  }

  // 3) Price Momentum Confirmation (avoiding chasing exhausted vertical spikes)
  if (change1hPct > 1 && change1hPct <= 60) {
    score += Math.min(16, change1hPct * 0.7);
  } else if (change1hPct < -8) {
    score -= Math.min(18, Math.abs(change1hPct) * 0.7);
  }
  if (change24hPct > 5 && change24hPct <= 250) {
    score += 8;
  } else if (change24hPct < -20) {
    score -= 10;
  }

  // 4) Liquidity Depth Guardrail
  if (liquidityUsd >= 1_000_000) score += 14;
  else if (liquidityUsd >= 250_000) score += 8;
  else if (liquidityUsd < 50_000) score = Math.min(score, 10);

  const clamped = Math.round(Math.max(-100, Math.min(100, score)));

  let signalLabel: MemecoinDexToken['signalLabel'] = 'WATCH · MOMENTUM';
  let direction: MemecoinDexToken['direction'] = 'neutral';

  if (liquidityUsd < 50_000) {
    signalLabel = 'THIN LIQUIDITY';
    direction = 'neutral';
    notes.unshift(`Thin pool ($${Math.round(liquidityUsd).toLocaleString()} liq) — high rug/slippage risk`);
  } else if (clamped >= 36 && buyPressure1hPct >= 55 && volume1hUsd >= 40_000) {
    signalLabel = 'BUY · WHALE BREAKOUT';
    direction = 'long';
  } else if (clamped >= 18 && buyPressure1hPct >= 51 && volume1hUsd >= 10_000) {
    signalLabel = 'BUY · SMART ACCUM.';
    direction = 'long';
  } else if (clamped <= -18 || (buyPressure1hPct <= 42 && total1h >= 20)) {
    signalLabel = 'SELL · DISTRIBUTION';
    direction = 'short';
  }

  const createdMs = Number(pair.pairCreatedAt ?? 0);
  const ageHours =
    Number.isFinite(createdMs) && createdMs > 1_500_000_000_000 && createdMs <= Date.now() + 86_400_000
      ? Number(((Date.now() - createdMs) / 3_600_000).toFixed(1))
      : null;

  const rationale =
    notes.length > 0
      ? notes.slice(0, 2).join(' · ')
      : `1H ${change1hPct >= 0 ? '+' : ''}${change1hPct.toFixed(1)}% · $${Math.round(volume1hUsd).toLocaleString()} 1H vol`;

  const pairAddr = String(pair.pairAddress || '');
  const tokenAddr = String(pair.baseToken?.address || '');
  const activeBoost = boostAmount || Number(pair.boosts?.active ?? 0);

  return {
    id: `${chainId}:${pairAddr || tokenAddr || cleanSym}`,
    chain: chainMeta.short,
    chainId,
    dexId: String(pair.dexId || 'dex'),
    symbol: cleanSym,
    pairSymbol: `${cleanSym}-USD`,
    name: String(pair.baseToken?.name || cleanSym).slice(0, 48),
    tokenAddress: tokenAddr,
    pairAddress: pairAddr,
    priceUsd: roundPrice(priceUsd),
    change5mPct: Number((Number.isFinite(change5mPct) ? change5mPct : 0).toFixed(2)),
    change1hPct: Number((Number.isFinite(change1hPct) ? change1hPct : 0).toFixed(2)),
    change24hPct: Number((Number.isFinite(change24hPct) ? change24hPct : 0).toFixed(2)),
    volume1hUsd: Math.round(volume1hUsd),
    volume24hUsd: Math.round(volume24hUsd),
    liquidityUsd: Math.round(liquidityUsd),
    fdvUsd: Math.round(fdvUsd),
    buys1h,
    sells1h,
    buys5m,
    sells5m,
    buyPressure1hPct: Number(buyPressure1hPct.toFixed(1)),
    volToLiqRatio: Number(volToLiqRatio.toFixed(2)),
    liquidityRisk,
    smartMemeScore: clamped,
    direction,
    signalLabel,
    rationale,
    ageHours,
    boostAmount: Math.round(activeBoost),
    explorerUrl: isSafeDexScreenerUrl(pair.url),
  };
}

export async function fetchMemecoinDexPulse(
  chainFilterInput = 'ALL',
  searchQueryInput = ''
): Promise<{ tokens: MemecoinDexToken[]; sources: string[]; warnings: string[] }> {
  const normalizedChain = chainFilterInput.trim().toLowerCase();
  const chainFilter: 'all' | MemecoinDexChain = SUPPORTED_DEX_CHAINS.has(normalizedChain)
    ? (normalizedChain as MemecoinDexChain)
    : 'all';
  const query = searchQueryInput.trim().replace(/[^A-Za-z0-9 _.-]/g, '').slice(0, 48);

  const cacheKey = `dex_meme_${chainFilter}_${query.toLowerCase()}`;
  const cached = getCached<{ tokens: MemecoinDexToken[]; sources: string[]; warnings: string[] }>(cacheKey);
  if (cached) return cached;

  const warnings: string[] = [];
  const sources: string[] = [];
  const rawPairs: Array<{ pair: RawDexScreenerPair; boost: number }> = [];

  if (query.length > 0) {
    const searchRes = await fetchJsonWithTimeout<{ pairs?: RawDexScreenerPair[] }>(
      `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(query)}`,
      {},
      6500
    );
    if (searchRes.ok && Array.isArray(searchRes.data?.pairs)) {
      sources.push('DexScreener Live Search');
      for (const p of searchRes.data.pairs) {
        if (chainFilter !== 'all' && String(p.chainId || '').toLowerCase() !== chainFilter) continue;
        rawPairs.push({ pair: p, boost: Number(p.boosts?.active ?? 0) });
      }
    } else {
      warnings.push(`DexScreener search unavailable (${searchRes.error || 'timeout'}).`);
    }
  } else {
    // 1) Fetch live top boosted on-chain tokens from DexScreener across Solana, Base, ETH, BSC, Arbitrum
    const boostsRes = await fetchJsonWithTimeout<
      Array<{ chainId?: string; tokenAddress?: string; totalAmount?: number }>
    >('https://api.dexscreener.com/token-boosts/top/v1', {}, 6000);

    const byChain = new Map<MemecoinDexChain, Array<{ addr: string; boost: number }>>();
    if (boostsRes.ok && Array.isArray(boostsRes.data)) {
      sources.push('DexScreener Live Boosts');
      for (const b of boostsRes.data) {
        const cid = String(b.chainId || '').toLowerCase();
        const addr = String(b.tokenAddress || '').trim();
        if (!SUPPORTED_DEX_CHAINS.has(cid) || !addr) continue;
        if (chainFilter !== 'all' && cid !== chainFilter) continue;
        const list = byChain.get(cid as MemecoinDexChain) ?? [];
        if (list.length < 15 && !list.some((x) => x.addr.toLowerCase() === addr.toLowerCase())) {
          list.push({ addr, boost: Number(b.totalAmount ?? 0) });
          byChain.set(cid as MemecoinDexChain, list);
        }
      }
    } else {
      warnings.push(`DexScreener boosts unavailable (${boostsRes.error || 'timeout'}).`);
    }

    // Batch-resolve boosted tokens per chain
    const boostLookupTasks = Array.from(byChain.entries()).map(async ([cid, items]) => {
      const boostMap = new Map(items.map((it) => [it.addr.toLowerCase(), it.boost]));
      const joined = items.map((it) => encodeURIComponent(it.addr)).join(',');
      const tokRes = await fetchJsonWithTimeout<RawDexScreenerPair[]>(
        `https://api.dexscreener.com/tokens/v1/${cid}/${joined}`,
        {},
        6500
      );
      if (tokRes.ok && Array.isArray(tokRes.data)) {
        for (const p of tokRes.data) {
          const baseAddr = String(p.baseToken?.address || '').toLowerCase();
          rawPairs.push({ pair: p, boost: boostMap.get(baseAddr) ?? 0 });
        }
      }
    });

    // Always also include major benchmark memecoins on Base/ETH/Solana so blue-chip DEX memes are tracked too
    const benchmarkQueries =
      chainFilter === 'all'
        ? ['PEPE', 'BONK', 'BRETT']
        : [DEX_CHAIN_META[chainFilter].fallbackQuery];

    const benchTasks = benchmarkQueries.map(async (q) => {
      const res = await fetchJsonWithTimeout<{ pairs?: RawDexScreenerPair[] }>(
        `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(q)}`,
        {},
        6000
      );
      if (res.ok && Array.isArray(res.data?.pairs)) {
        if (!sources.includes('DexScreener DEX Pools')) sources.push('DexScreener DEX Pools');
        for (const p of res.data.pairs.slice(0, 12)) {
          const cid = String(p.chainId || '').toLowerCase();
          if (!SUPPORTED_DEX_CHAINS.has(cid)) continue;
          if (chainFilter !== 'all' && cid !== chainFilter) continue;
          rawPairs.push({ pair: p, boost: Number(p.boosts?.active ?? 0) });
        }
      }
    });

    await Promise.all([...boostLookupTasks, ...benchTasks]);
  }

  // Deduplicate by chainId + tokenAddress, keeping the deepest-liquidity pool for each token
  const bestByToken = new Map<string, MemecoinDexToken>();
  for (const { pair, boost } of rawPairs) {
    const scored = scoreDexMemecoin(pair, boost);
    if (!scored) continue;
    // Skip dead pools with zero 24h volume
    if (scored.volume24hUsd < 2_500 && scored.liquidityUsd < 10_000) continue;
    const dedupKey = `${scored.chainId}:${(scored.tokenAddress || scored.symbol).toLowerCase()}`;
    const existing = bestByToken.get(dedupKey);
    if (!existing || scored.liquidityUsd > existing.liquidityUsd) {
      bestByToken.set(dedupKey, scored);
    }
  }

  const tokens = Array.from(bestByToken.values())
    .sort((a, b) => {
      // Prioritize actionable healthy/moderate liquidity tokens above thin liquidity
      const aThin = a.liquidityRisk === 'Thin / High Risk' ? 1 : 0;
      const bThin = b.liquidityRisk === 'Thin / High Risk' ? 1 : 0;
      if (aThin !== bThin) return aThin - bThin;
      return b.smartMemeScore - a.smartMemeScore || b.volume1hUsd - a.volume1hUsd;
    })
    .slice(0, 36);

  return setCached(cacheKey, { tokens, sources, warnings }, 25_000);
}

export async function fetchMemecoinRadar(
  chainFilter = 'ALL',
  searchQuery = ''
): Promise<MemecoinRadarResponse> {
  const [perpRadar, dexPulse] = await Promise.all([
    fetchSmartMoneyRadar(MEMECOIN_PERP_COINS),
    fetchMemecoinDexPulse(chainFilter, searchQuery),
  ]);

  const perpMemecoins = perpRadar.assets.filter((a) => a.sector === 'Memecoin');
  const dexTokens = dexPulse.tokens;

  const chainCounts = new Map<string, number>();
  for (const t of dexTokens) {
    chainCounts.set(t.chain, (chainCounts.get(t.chain) ?? 0) + 1);
  }
  const topChain =
    Array.from(chainCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  return {
    updatedAt: new Date().toISOString(),
    chainFilter: chainFilter.toUpperCase(),
    query: searchQuery.trim(),
    perpMemecoins,
    dexTokens,
    summary: {
      trackedPerpCount: perpMemecoins.length,
      trackedDexCount: dexTokens.length,
      dexBuySignals: dexTokens.filter((t) => t.direction === 'long').length,
      totalDexVolume24hUsd: dexTokens.reduce((s, t) => s + t.volume24hUsd, 0),
      topChain,
    },
    sources: Array.from(new Set(['Hyperliquid Memecoin Perps', 'OKX Top Traders', ...dexPulse.sources])),
    warnings: [...perpRadar.warnings, ...dexPulse.warnings],
  };
}

// ============================================================================
// 10. MULTI-CHAIN LIVE COPY-TRADE SIGNAL DETECTOR (MAJORS + MEMECOINS)
// ============================================================================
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
}

export async function detectLiveSmartMoneySignals(
  wallets: Array<{ id: number; label: string; chain: WalletChain; address: string; category: string }>
): Promise<{ signals: DetectedLiveSignal[]; checkedChains: string[]; scannedAt: string }> {
  const scannedAt = new Date().toISOString();
  const signals: DetectedLiveSignal[] = [];
  const checkedChains = new Set<string>(['HYPERLIQUID', 'OKX', 'DEXSCREENER']);

  // 1) Scan Live Derivatives Radar (Majors + Memecoins) & Live Multi-Chain DEX Memecoins in parallel
  const [radar, dexPulse] = await Promise.all([
    fetchSmartMoneyRadar(),
    fetchMemecoinDexPulse('ALL', ''),
  ]);

  for (const a of radar.assets) {
    const isMeme = a.sector === 'Memecoin';
    if (a.smartScore >= 22 || a.signalLabel === 'Short Squeeze Setup') {
      signals.push({
        signalKey: `radar-${a.symbol}-${a.signalLabel}-${scannedAt.slice(0, 13)}`,
        chain: 'HYPERLIQUID',
        symbol: a.symbol,
        walletId: null,
        walletLabel: `${a.sources.join(' + ')}${isMeme ? ' (Memecoin)' : ''}`,
        action:
          a.signalLabel === 'Short Squeeze Setup'
            ? 'SHORT SQUEEZE LONG'
            : isMeme
            ? 'MEME WHALE BUY'
            : 'FOLLOW LONG',
        direction: 'long',
        notionalUsd: a.openInterestUsd,
        referencePrice: a.markPrice,
        confidenceScore: Math.min(98, Math.max(55, 50 + Math.abs(a.smartScore))),
        rationale: a.signalRationale,
        txHash: '',
        detectedAt: scannedAt,
      });
    } else if (a.smartScore <= -22) {
      signals.push({
        signalKey: `radar-${a.symbol}-dist-${scannedAt.slice(0, 13)}`,
        chain: 'HYPERLIQUID',
        symbol: a.symbol,
        walletId: null,
        walletLabel: `${a.sources.join(' + ')}${isMeme ? ' (Memecoin)' : ''}`,
        action: 'DISTRIBUTION ALERT',
        direction: 'short',
        notionalUsd: a.openInterestUsd,
        referencePrice: a.markPrice,
        confidenceScore: Math.min(95, Math.max(55, 50 + Math.abs(a.smartScore))),
        rationale: a.signalRationale,
        txHash: '',
        detectedAt: scannedAt,
      });
    }
  }

  // 1b) Top high-liquidity On-Chain DEX Memecoin Signals (Solana, Base, ETH, BSC, Arbitrum)
  const qualifyingDexMemes = dexPulse.tokens
    .filter(
      (t) =>
        t.liquidityUsd >= 200_000 &&
        t.volume1hUsd >= 50_000 &&
        t.direction !== 'neutral' &&
        Math.abs(t.smartMemeScore) >= 24
    )
    .slice(0, 6);

  for (const m of qualifyingDexMemes) {
    checkedChains.add(m.chain);
    const isLong = m.direction === 'long';
    signals.push({
      signalKey: `dex-meme-${m.chainId}-${m.symbol}-${m.direction}-${scannedAt.slice(0, 13)}`,
      chain: m.chain,
      symbol: m.pairSymbol,
      walletId: null,
      walletLabel: `DEX Memecoin (${m.dexId})`,
      action: isLong ? 'MEME WHALE BUY' : 'DISTRIBUTION ALERT',
      direction: isLong ? 'long' : 'short',
      notionalUsd: m.volume1hUsd,
      referencePrice: m.priceUsd,
      confidenceScore: Math.min(92, Math.max(58, 48 + Math.abs(m.smartMemeScore))),
      rationale: `${m.name} · Liq $${Math.round(m.liquidityUsd).toLocaleString()} · ${m.rationale}`,
      txHash: m.pairAddress || m.tokenAddress,
      detectedAt: scannedAt,
    });
  }

  // 2) Scan Watched Multi-Chain Wallets in bounded batches (BTC, ETH, BASE, ARB, BSC, SOL, HYPERLIQUID)
  const spotPrices = await getLiveSpotUsdPrices();
  for (let i = 0; i < wallets.length; i += 3) {
    const batch = wallets.slice(i, i + 3);
    await Promise.all(
      batch.map(async (w) => {
        checkedChains.add(w.chain);
        try {
          const act = await fetchWalletLiveActivity(w.id, w.chain, w.address, w.label);

          // A) Open Hyperliquid Whale Perp Positions -> Direct FOLLOW LONG / FOLLOW SHORT (handles kPEPE/kBONK/etc.)
          for (const pos of act.perpPositions.slice(0, 3)) {
            if (pos.positionValueUsd < 25_000) continue;
            const normCoin = normalizeHyperliquidCoin(pos.coin);
            const sym = `${normCoin.base}-USD`;
            const adjEntry = roundPrice(pos.entryPrice / normCoin.priceDivisor);
            signals.push({
              signalKey: `hl-pos-${w.id}-${normCoin.base}-${pos.side}-${Math.round(pos.positionValueUsd / 10000)}`,
              chain: 'HYPERLIQUID',
              symbol: sym,
              walletId: w.id,
              walletLabel: w.label,
              action: pos.side === 'LONG' ? 'FOLLOW LONG' : 'FOLLOW SHORT',
              direction: pos.side === 'LONG' ? 'long' : 'short',
              notionalUsd: pos.positionValueUsd,
              referencePrice: spotPrices[normCoin.base] || adjEntry,
              confidenceScore: Math.min(95, 65 + Math.min(25, Math.round(pos.positionValueUsd / 250_000))),
              rationale: `Live ${pos.leverage}× ${pos.side} perp at ${adjEntry} (uPnL ${pos.unrealizedPnlUsd >= 0 ? '+' : '-'}$${Math.abs(pos.unrealizedPnlUsd).toLocaleString()})`,
              txHash: w.address,
              detectedAt: scannedAt,
            });
          }

          // B) Significant On-Chain Transfers across BTC / ETH / BASE / ARB / BSC
          const isExchange = w.category === 'Exchange Reserve';
          const topTransfer = act.transfers.find((t) => (t.usdValue ?? 0) >= 50_000);
          if (topTransfer && topTransfer.usdValue) {
            const mappedCoin =
              topTransfer.asset === 'WETH'
                ? 'ETH'
                : topTransfer.asset === 'WBNB'
                ? 'BNB'
                : [
                    'BTC',
                    'ETH',
                    'SOL',
                    'LINK',
                    'AAVE',
                    'AVAX',
                    'DOGE',
                    'XRP',
                    'SUI',
                    'BNB',
                    'PEPE',
                    'SHIB',
                    'FLOKI',
                    'BRETT',
                  ].includes(topTransfer.asset.toUpperCase())
                ? topTransfer.asset.toUpperCase()
                : w.chain === 'BTC'
                ? 'BTC'
                : w.chain === 'SOL'
                ? 'SOL'
                : w.chain === 'BSC'
                ? 'BNB'
                : 'ETH';
            const bullish =
              isExchange ? topTransfer.direction === 'OUT' : topTransfer.direction === 'IN';
            signals.push({
              signalKey: `tx-${w.chain}-${topTransfer.hash.slice(0, 20)}-${topTransfer.direction}`,
              chain: w.chain,
              symbol: `${mappedCoin}-USD`,
              walletId: w.id,
              walletLabel: w.label,
              action: bullish ? 'WHALE ACCUMULATION' : 'DISTRIBUTION ALERT',
              direction: bullish ? 'long' : 'short',
              notionalUsd: topTransfer.usdValue,
              referencePrice: spotPrices[mappedCoin] || 0,
              confidenceScore: topTransfer.usdValue >= 1_000_000 ? 84 : 68,
              rationale: `${w.chain} ${topTransfer.direction} of ${topTransfer.amount} ${topTransfer.asset} (~$${Math.round(topTransfer.usdValue).toLocaleString()}) · ${isExchange ? (topTransfer.direction === 'OUT' ? 'Exchange outflow (bullish)' : 'Exchange deposit (sell supply)') : topTransfer.direction === 'IN' ? 'Whale inflow' : 'Whale outflow'}`,
              txHash: topTransfer.hash,
              detectedAt: topTransfer.timestamp || scannedAt,
            });
          }
        } catch {
          // Ignore single-wallet RPC timeouts during multi-chain sweep
        }
      })
    );
  }

  signals.sort((a, b) => b.confidenceScore - a.confidenceScore || b.notionalUsd - a.notionalUsd);
  return { signals: signals.slice(0, 32), checkedChains: Array.from(checkedChains), scannedAt };
}

