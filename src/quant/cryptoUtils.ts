import type { Timeframe } from './types.ts';

export const MEMECOIN_BASES = new Set([
  'DOGE',
  'SHIB',
  'PEPE',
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
  'NEIRO',
  'MOG',
  'GIGA',
  'MEME',
  'DEGEN',
  'TOSHI',
  'SPX6900',
  'GOAT',
  'ACT',
  'CHILLGUY',
]);

const KNOWN_CRYPTO_BASES = new Set([
  'BTC',
  'ETH',
  'SOL',
  'BNB',
  'XRP',
  'DOGE',
  'ADA',
  'AVAX',
  'LINK',
  'SUI',
  'DOT',
  'LTC',
  'SHIB',
  'PEPE',
  'UNI',
  'AAVE',
  'NEAR',
  'ATOM',
  'ARB',
  'OP',
  'TON',
  'TRX',
  'HBAR',
  'APT',
  'BCH',
  'XLM',
  'MATIC',
  'POL',
  'FIL',
  'INJ',
  'RNDR',
  'RENDER',
  'FET',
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
  'NEIRO',
  'MOG',
  'GIGA',
  'MEME',
  'DEGEN',
  'TOSHI',
  'GOAT',
  'HYPE',
  'SEI',
  'TIA',
  'ICP',
  'ALGO',
  'VET',
  'ETC',
  'XMR',
]);

const CRYPTO_PAIR_RE = /^[A-Z0-9]{2,14}[-/](USD|USDT|USDC|BTC|ETH|EUR|GBP|JPY|BUSD|FDUSD)$/;

/**
 * Returns true if the ticker represents a cryptocurrency spot/perp pair
 * (e.g. BTC-USD, ETH-USDT, SOL-USD, DOGE-USD, PEPE-USD, or bare BTC/ETH/SOL).
 */
export function isCryptoSymbol(symbol: string | null | undefined): boolean {
  if (!symbol) return false;
  const upper = symbol.trim().toUpperCase();
  if (CRYPTO_PAIR_RE.test(upper)) return true;
  if (KNOWN_CRYPTO_BASES.has(upper)) return true;
  return false;
}

export function isMemecoinSymbol(symbol: string | null | undefined): boolean {
  if (!symbol) return false;
  const base = symbol
    .trim()
    .toUpperCase()
    .replace(/[-/](USD|USDT|USDC|BTC|ETH|EUR|GBP|JPY|BUSD|FDUSD)$/, '')
    .replace(/^K(?=PEPE$|SHIB$|BONK$|FLOKI$|NEIRO$|LUNC$)/, '');
  return MEMECOIN_BASES.has(base);
}

export function isCryptoUniverse(symbols: string[]): boolean {
  return symbols.length > 0 && symbols.every((s) => isCryptoSymbol(s));
}

export function hasAnyCryptoSymbol(symbols: string[]): boolean {
  return symbols.some((s) => isCryptoSymbol(s));
}

/**
 * Normalizes a crypto ticker into standard Yahoo/Coinbase USD pair format (e.g. BTC -> BTC-USD).
 * Non-crypto tickers are returned uppercase unchanged.
 */
export function normalizeCryptoTicker(symbol: string): string {
  const upper = symbol.trim().toUpperCase().replace(/\//g, '-');
  if (KNOWN_CRYPTO_BASES.has(upper)) return `${upper}-USD`;
  return upper;
}

/**
 * Dynamic decimal precision appropriate for asset price scale:
 * - >= $10: 2 decimals (stocks, BTC, ETH, SOL)
 * - $1 .. < $10: 4 decimals (XRP, SUI, LINK, AVAX, WIF, TRUMP)
 * - $0.01 .. < $1: 5 decimals (DOGE, ADA, POPCAT, PENGU, FARTCOIN)
 * - $0.0001 .. < $0.01: 6 decimals (FLOKI, BRETT, TURBO)
 * - $0.000001 .. < $0.0001: 8 decimals (SHIB, PEPE, BONK)
 * - < $0.000001: 10 decimals (micro-cap DEX memecoins)
 */
export function priceDecimals(price: number): number {
  const abs = Math.abs(price);
  if (!Number.isFinite(abs) || abs === 0) return 2;
  if (abs >= 10) return 2;
  if (abs >= 1) return 4;
  if (abs >= 0.01) return 5;
  if (abs >= 0.0001) return 6;
  if (abs >= 0.000001) return 8;
  return 10;
}

export function roundPrice(price: number): number {
  if (!Number.isFinite(price)) return 0;
  const d = priceDecimals(price);
  return Number(price.toFixed(d));
}

/**
 * Indicator precision: preserves extra precision for sub-dollar & micro-cap coins
 * while remaining compact for >= $1 assets.
 */
export function roundIndicator(val: number): number {
  if (!Number.isFinite(val)) return 0;
  const abs = Math.abs(val);
  if (abs === 0) return 0;
  if (abs >= 1) return Number(val.toFixed(4));
  if (abs >= 0.01) return Number(val.toFixed(6));
  return Number(val.toFixed(8));
}

/**
 * Floors quantity safely so rounding never exceeds available cash.
 * Equities/ETFs floor to whole shares; crypto floors to fractional coin units.
 */
export function floorQty(rawQty: number, fractional: boolean): number {
  if (!Number.isFinite(rawQty) || rawQty <= 0) return 0;
  if (!fractional) return Math.floor(rawQty);
  const scale = rawQty >= 1000 ? 100 : rawQty >= 10 ? 10000 : 1_000_000;
  return Math.floor(rawQty * scale) / scale;
}

/**
 * Returns annualized bar count for Sharpe / Sortino / Walk-Forward conversions.
 */
export function barsPerYearFor(timeframe: Timeframe, isCrypto: boolean): number {
  const daysPerYear = isCrypto ? 365 : 252;
  if (timeframe === '1d') return daysPerYear;
  if (isCrypto) {
    const map: Record<Exclude<Timeframe, '1d'>, number> = {
      '4h': 6,
      '1h': 24,
      '15m': 96,
      '5m': 288,
      '1m': 1440,
    };
    return daysPerYear * map[timeframe];
  }
  const equityMap: Record<Exclude<Timeframe, '1d'>, number> = {
    '4h': 2,
    '1h': 7,
    '15m': 26,
    '5m': 39,
    '1m': 60,
  };
  return daysPerYear * equityMap[timeframe];
}
