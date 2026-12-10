import type { OHLCVBar, Timeframe } from '../src/quant/types.ts';
import { normalizeCryptoTicker, roundPrice } from '../src/quant/cryptoUtils.ts';

const SAFE_CRYPTO_TICKER_RE = /^[A-Z0-9-]{2,16}$/;

export interface CryptoFetchResult {
  ok: boolean;
  bars: OHLCVBar[];
  providerLabel: string;
  warning?: string;
}

const BINANCE_INTERVAL: Record<Timeframe, string> = {
  '1d': '1d',
  '4h': '4h',
  '1h': '1h',
  '15m': '15m',
  '5m': '5m',
  '1m': '1m',
};

const COINBASE_GRANULARITY: Record<Timeframe, number> = {
  '1d': 86400,
  '4h': 3600, // fetched at 1h and aggregated cleanly into UTC 4h candles
  '1h': 3600,
  '15m': 900,
  '5m': 300,
  '1m': 60,
};

function splitCryptoBaseQuote(symbol: string): { base: string; quote: string } {
  const norm = normalizeCryptoTicker(symbol);
  const parts = norm.split('-');
  if (parts.length >= 2) {
    return { base: parts[0], quote: parts[1] };
  }
  return { base: norm, quote: 'USD' };
}

function aggregateUtc4h(hourlyBars: OHLCVBar[]): OHLCVBar[] {
  const buckets = new Map<string, OHLCVBar[]>();
  for (const bar of hourlyBars) {
    const day = bar.timestamp.slice(0, 10);
    const hour = Number(bar.timestamp.slice(11, 13)) || 0;
    const slotHour = Math.floor(hour / 4) * 4;
    const key = `${day}T${String(slotHour).padStart(2, '0')}:00:00`;
    const list = buckets.get(key) ?? [];
    list.push(bar);
    buckets.set(key, list);
  }
  const out: OHLCVBar[] = [];
  for (const [ts, list] of buckets.entries()) {
    if (list.length === 0) continue;
    out.push({
      timestamp: ts,
      open: list[0].open,
      high: Math.max(...list.map((b) => b.high)),
      low: Math.min(...list.map((b) => b.low)),
      close: list[list.length - 1].close,
      volume: Math.round(list.reduce((s, b) => s + b.volume, 0)),
    });
  }
  return out.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

async function fetchBinanceKlines(
  baseUrl: string,
  pair: string,
  timeframe: Timeframe,
  providerLabel: string
): Promise<CryptoFetchResult> {
  const interval = BINANCE_INTERVAL[timeframe] ?? '1d';
  const limit = timeframe === '1d' ? 1000 : timeframe === '4h' ? 1000 : 720;
  const url = `${baseUrl}/api/v3/klines?symbol=${encodeURIComponent(pair)}&interval=${interval}&limit=${limit}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'ApexSwingLab/1.0' },
    });
    if (!res.ok) {
      return { ok: false, bars: [], providerLabel, warning: `${providerLabel} HTTP ${res.status}` };
    }
    const rows = (await res.json()) as unknown;
    if (!Array.isArray(rows) || rows.length < 5) {
      return { ok: false, bars: [], providerLabel, warning: `${providerLabel} returned insufficient bars.` };
    }

    const bars: OHLCVBar[] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const openTimeMs = Number(row[0]);
      const o = Number(row[1]);
      const h = Number(row[2]);
      const l = Number(row[3]);
      const c = Number(row[4]);
      const v = Number(row[5]);
      if (
        !Number.isFinite(openTimeMs) ||
        !Number.isFinite(o) ||
        !Number.isFinite(h) ||
        !Number.isFinite(l) ||
        !Number.isFinite(c) ||
        o <= 0 ||
        c <= 0
      ) {
        continue;
      }

      const iso = new Date(openTimeMs).toISOString();
      const ts = timeframe === '1d' ? iso.slice(0, 10) : iso.slice(0, 19);
      const ro = roundPrice(o);
      const rc = roundPrice(c);
      const rh = roundPrice(Math.max(h, o, c));
      const rl = roundPrice(Math.min(l, o, c));

      bars.push({
        timestamp: ts,
        open: ro,
        high: Math.max(rh, ro, rc),
        low: Math.min(rl, ro, rc),
        close: rc,
        volume: Number.isFinite(v) && v >= 0 ? Math.round(v) : 0,
      });
    }

    const sorted = bars.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    if (sorted.length < 5) {
      return { ok: false, bars: [], providerLabel, warning: `${providerLabel} cleaned dataset had < 5 bars.` };
    }
    return { ok: true, bars: sorted, providerLabel };
  } catch (err) {
    return {
      ok: false,
      bars: [],
      providerLabel,
      warning: err instanceof Error ? err.message : `Network error reaching ${providerLabel}.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCoinbaseCandles(pair: string, timeframe: Timeframe): Promise<CryptoFetchResult> {
  const providerLabel = 'Coinbase Spot (Live)';
  const granularity = COINBASE_GRANULARITY[timeframe] ?? 86400;
  const url = `https://api.exchange.coinbase.com/products/${encodeURIComponent(pair)}/candles?granularity=${granularity}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'ApexSwingLab/1.0' },
    });
    if (!res.ok) {
      return { ok: false, bars: [], providerLabel, warning: `Coinbase HTTP ${res.status}` };
    }
    const rows = (await res.json()) as unknown;
    if (!Array.isArray(rows) || rows.length < 5) {
      return { ok: false, bars: [], providerLabel, warning: 'Coinbase returned insufficient bars.' };
    }

    // Coinbase format: [timeSec, low, high, open, close, volume]
    const rawBars: OHLCVBar[] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const timeSec = Number(row[0]);
      const l = Number(row[1]);
      const h = Number(row[2]);
      const o = Number(row[3]);
      const c = Number(row[4]);
      const v = Number(row[5]);
      if (
        !Number.isFinite(timeSec) ||
        !Number.isFinite(o) ||
        !Number.isFinite(h) ||
        !Number.isFinite(l) ||
        !Number.isFinite(c) ||
        o <= 0 ||
        c <= 0
      ) {
        continue;
      }

      const iso = new Date(timeSec * 1000).toISOString();
      const ts = timeframe === '1d' ? iso.slice(0, 10) : iso.slice(0, 19);
      const ro = roundPrice(o);
      const rc = roundPrice(c);
      const rh = roundPrice(Math.max(h, o, c));
      const rl = roundPrice(Math.min(l, o, c));

      rawBars.push({
        timestamp: ts,
        open: ro,
        high: Math.max(rh, ro, rc),
        low: Math.min(rl, ro, rc),
        close: rc,
        volume: Number.isFinite(v) && v >= 0 ? Math.round(v) : 0,
      });
    }

    const sorted = rawBars.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const finalBars = timeframe === '4h' ? aggregateUtc4h(sorted) : sorted;
    if (finalBars.length < 5) {
      return { ok: false, bars: [], providerLabel, warning: 'Coinbase cleaned dataset had < 5 bars.' };
    }
    return { ok: true, bars: finalBars, providerLabel };
  } catch (err) {
    return {
      ok: false,
      bars: [],
      providerLabel,
      warning: err instanceof Error ? err.message : 'Network error reaching Coinbase.',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches live 24/7 spot cryptocurrency OHLCV candles without requiring API keys.
 * Tries Binance global spot -> Binance US spot -> Coinbase Exchange public candles.
 */
export async function fetchCryptoSpotBars(
  symbol: string,
  timeframe: Timeframe = '1d'
): Promise<CryptoFetchResult> {
  const upper = normalizeCryptoTicker(symbol);
  if (!SAFE_CRYPTO_TICKER_RE.test(upper)) {
    return { ok: false, bars: [], providerLabel: 'Crypto Spot', warning: 'Invalid crypto ticker format.' };
  }

  const { base, quote } = splitCryptoBaseQuote(upper);
  const binancePair = quote === 'USD' ? `${base}USDT` : `${base}${quote}`;
  const coinbasePair = quote === 'USDT' || quote === 'USDC' ? `${base}-USD` : `${base}-${quote}`;
  const warnings: string[] = [];

  // 1. Binance Global Public Spot Klines (up to 1000 1d/4h/1h candles)
  const binanceGlobal = await fetchBinanceKlines(
    'https://api.binance.com',
    binancePair,
    timeframe,
    'Binance Spot (Live)'
  );
  if (binanceGlobal.ok) return binanceGlobal;
  if (binanceGlobal.warning) warnings.push(binanceGlobal.warning);

  // 2. Binance US Public Spot Klines (if global is geo-blocked)
  const binanceUs = await fetchBinanceKlines(
    'https://api.binance.us',
    quote === 'USD' ? `${base}USDT` : `${base}${quote}`,
    timeframe,
    'Binance US Spot (Live)'
  );
  if (binanceUs.ok) return binanceUs;
  if (binanceUs.warning) warnings.push(binanceUs.warning);

  // 3. Coinbase Exchange Public Candles
  const coinbase = await fetchCoinbaseCandles(coinbasePair, timeframe);
  if (coinbase.ok) return coinbase;
  if (coinbase.warning) warnings.push(coinbase.warning);

  return {
    ok: false,
    bars: [],
    providerLabel: 'Crypto Spot',
    warning: warnings.join(' | ') || 'Unable to reach public crypto spot feeds.',
  };
}
