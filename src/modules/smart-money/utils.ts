/**
 * Portable Crypto & Memecoin Smart Money Module — Self-Contained Utilities
 * Pure math, formatting, sub-penny precision, and lightweight fetch helpers with zero external app imports.
 */
import type { OHLCVBar } from './types.ts';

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

export function isMemecoinSymbol(symbol: string | null | undefined): boolean {
  if (!symbol) return false;
  const base = symbol
    .trim()
    .toUpperCase()
    .replace(/[-/](USD|USDT|USDC|BTC|ETH|EUR|GBP|JPY|BUSD|FDUSD)$/, '')
    .replace(/^K(?=PEPE$|SHIB$|BONK$|FLOKI$|NEIRO$|LUNC$)/, '');
  return MEMECOIN_BASES.has(base);
}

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

export function floorQty(rawQty: number, fractional = true): number {
  if (!Number.isFinite(rawQty) || rawQty <= 0) return 0;
  if (!fractional) return Math.floor(rawQty);
  const scale = rawQty >= 1000 ? 100 : rawQty >= 10 ? 10000 : 1_000_000;
  return Math.floor(rawQty * scale) / scale;
}

// ============================================================================
// PURE INDICATOR SERIES (USED BY PORTABLE SMART MONEY BACKTESTER)
// ============================================================================
export function computeSmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function computeEmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let ema = seed / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function computeRsi14Series(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function computeDonchianHighSeries(bars: OHLCVBar[], period = 20): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (period <= 0) return out;
  for (let i = period; i < bars.length; i++) {
    let hi = -Infinity;
    for (let j = i - period; j < i; j++) {
      if (bars[j].high > hi) hi = bars[j].high;
    }
    out[i] = hi;
  }
  return out;
}

// ============================================================================
// DISPLAY, SAFETY & PORTABLE FETCHER HELPERS
// ============================================================================
export function fmtCurrency(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtSignedCurrency(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtPct(val: number | null | undefined, digits = 2, signed = false): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = signed && val > 0 ? '+' : '';
  return `${sign}${val.toFixed(digits)}%`;
}

export function fmtPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const dec = priceDecimals(val);
  const sign = val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  })}`;
}

export function fmtQty(val: number | null | undefined, _symbol?: string): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const abs = Math.abs(val);
  const maxFrac = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return val.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFrac,
  });
}

export function fmtUsdCompact(val: number | null | undefined, signed = false): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = signed ? (val > 0 ? '+' : val < 0 ? '-' : '') : val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
}

export function isSafeHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function csvCell(val: unknown): string {
  const s = String(val ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

export type SmartMoneyFetcher = <T = any>(
  path: string,
  options?: RequestInit & { timeoutMs?: number }
) => Promise<T>;

export function createDefaultSmartMoneyFetcher(apiBase = '/api/smart-money'): SmartMoneyFetcher {
  const base = apiBase.replace(/\/$/, '');
  return async <T = any>(path: string, options: RequestInit & { timeoutMs?: number } = {}): Promise<T> => {
    const { timeoutMs = 45_000, ...rest } = options;
    const headers = new Headers(rest.headers || {});
    if (!headers.has('Content-Type') && typeof rest.body === 'string') {
      headers.set('Content-Type', 'application/json');
    }
    const controller = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const url = path.startsWith('http://') || path.startsWith('https://') || path.startsWith('/api/')
        ? path
        : `${base}${path.startsWith('/') ? path : `/${path}`}`;
      const res = await fetch(url, { ...rest, headers, signal: controller.signal });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok) {
        let msg = `Request failed (${res.status})`;
        if (ct.includes('application/json')) {
          const data = await res.json().catch(() => null);
          if (data?.error) msg = data.error;
        }
        throw new Error(msg);
      }
      return (ct.includes('application/json') ? await res.json() : await res.text()) as T;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
