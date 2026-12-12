/**
 * Portable Crypto & Memecoin Smart Money Module — Pure Signal Logic
 *
 * Strictly pure, deterministic scoring and signal derivation functions with
 * ZERO dependencies on Express, SQLite/storage adapters, network fetchers,
 * collectors, or host application code.
 *
 * Shared contract (Stage S05): Terminal evaluates live inputs with this package;
 * StratLab Pro evaluates immutable historical snapshots with the exact same versioned rules.
 */
import type {
  DetectedLiveSignal,
  MemecoinDexChain,
  MemecoinDexToken,
  SmartMoneyRadarItem,
} from './types.ts';
import { roundPrice } from './utils.ts';

export const SIGNAL_ALGORITHM_VERSION = '1.0.0';

export const DEX_CHAIN_META: Record<
  MemecoinDexChain,
  { short: MemecoinDexToken['chain']; fallbackQuery: string }
> = {
  solana: { short: 'SOL', fallbackQuery: 'BONK' },
  base: { short: 'BASE', fallbackQuery: 'BRETT' },
  ethereum: { short: 'ETH', fallbackQuery: 'PEPE' },
  bsc: { short: 'BSC', fallbackQuery: 'FLOKI' },
  arbitrum: { short: 'ARB', fallbackQuery: 'PEPE' },
};

export const SUPPORTED_DEX_CHAINS = new Set<string>(Object.keys(DEX_CHAIN_META));

export const EXCLUDED_NON_MEME_BASES = new Set([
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

export interface RawDexScreenerPair {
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

export interface SmartScoreInput {
  change24hPct: number;
  fundingAprPct: number;
  basisPremiumBps: number;
  topPosRatio: number | null;
  globalRatio: number | null;
  takerBuyPct1h: number | null;
}

export interface SmartScoreOutput {
  score: number;
  label: SmartMoneyRadarItem['signalLabel'];
  rationale: string;
}

export function isSafeDexScreenerUrl(url: string | undefined): string {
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

export function computeSmartScore(input: SmartScoreInput): SmartScoreOutput {
  let score = 0;
  const notes: string[] = [];

  // 1) Top Trader vs. Retail Divergence (most prized smart-money derivatives signal)
  if (input.topPosRatio !== null) {
    const posComponent = Math.max(-30, Math.min(30, (input.topPosRatio - 1.0) * 55));
    score += posComponent;
    if (input.globalRatio !== null) {
      const divergence = input.topPosRatio - input.globalRatio;
      if (input.topPosRatio >= 1.1 && input.globalRatio <= 1.15) {
        score += 14;
        notes.push(`Top traders net long (${input.topPosRatio.toFixed(2)}×) while crowd is cautious`);
      } else if (input.topPosRatio < 0.95 && input.globalRatio > 1.4) {
        score -= 20;
        notes.push(
          `Whale positions leaning short (${input.topPosRatio.toFixed(2)}×) vs. crowded retail longs (${input.globalRatio.toFixed(2)}×)`
        );
      } else if (Math.abs(divergence) > 0.25) {
        score += Math.max(-15, Math.min(15, divergence * 15));
      }
    }
  }

  // 2) Aggressive Taker Buy/Sell Flow (1H institutional market orders)
  if (input.takerBuyPct1h !== null) {
    const takerDelta = (input.takerBuyPct1h - 50) * 1.4;
    score += Math.max(-28, Math.min(28, takerDelta));
    if (input.takerBuyPct1h >= 55) {
      notes.push(`Aggressive taker buying (${input.takerBuyPct1h.toFixed(1)}% 1H buy share)`);
    } else if (input.takerBuyPct1h <= 45) {
      notes.push(`Aggressive taker selling (${(100 - input.takerBuyPct1h).toFixed(1)}% 1H sell share)`);
    }
  }

  // 3) Funding Rate Contrarian / Squeeze Fuel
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

export function scoreDexMemecoin(
  pair: RawDexScreenerPair,
  boostAmount: number,
  nowMs: number = Date.now()
): MemecoinDexToken | null {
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

  score += Math.max(-34, Math.min(34, (buyPressure1hPct - 50) * 1.8));
  if (total5m >= 8) {
    score += Math.max(-14, Math.min(14, (buyPressure5mPct - 50) * 0.7));
  }
  if (buyPressure1hPct >= 56 && total1h >= 20) {
    notes.push(`${buyPressure1hPct.toFixed(0)}% 1H buy tx dominance (${buys1h}B/${sells1h}S)`);
  } else if (buyPressure1hPct <= 44 && total1h >= 20) {
    notes.push(`Sell pressure (${(100 - buyPressure1hPct).toFixed(0)}% 1H sells)`);
  }

  if (volToLiqRatio >= 1.5 && volToLiqRatio <= 14) {
    score += 12;
    notes.push(`${volToLiqRatio.toFixed(1)}× vol/liq rotation`);
  } else if (volToLiqRatio > 25) {
    score -= 8;
    notes.push(`Extreme ${volToLiqRatio.toFixed(0)}× churn`);
  }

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
    Number.isFinite(createdMs) && createdMs > 1_500_000_000_000 && createdMs <= nowMs + 86_400_000
      ? Number(((nowMs - createdMs) / 3_600_000).toFixed(1))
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

export function deriveRadarSignals(
  assets: SmartMoneyRadarItem[],
  scannedAt: string
): DetectedLiveSignal[] {
  const signals: DetectedLiveSignal[] = [];
  for (const a of assets) {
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
        availableAt: scannedAt,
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
        availableAt: scannedAt,
      });
    }
  }
  return signals;
}

export function deriveDexMemecoinSignals(
  tokens: MemecoinDexToken[],
  scannedAt: string
): DetectedLiveSignal[] {
  const qualifying = tokens
    .filter(
      (t) =>
        t.liquidityUsd >= 200_000 &&
        t.volume1hUsd >= 50_000 &&
        t.direction !== 'neutral' &&
        Math.abs(t.smartMemeScore) >= 24
    )
    .slice(0, 6);

  return qualifying.map((m) => {
    const isLong = m.direction === 'long';
    return {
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
      availableAt: scannedAt,
    };
  });
}
