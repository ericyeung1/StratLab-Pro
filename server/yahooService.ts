import type { AdjustmentType, OHLCVBar, Timeframe } from '../src/quant/types.ts';
import { isCryptoSymbol, roundPrice } from '../src/quant/cryptoUtils.ts';

const SAFE_TICKER_RE = /^[A-Z0-9.-]{1,16}$/;

const INTERVAL_MAP: Record<Timeframe, { interval: string; range: string }> = {
  '1d': { interval: '1d', range: '5y' },
  '4h': { interval: '60m', range: '6mo' },
  '1h': { interval: '60m', range: '3mo' },
  '15m': { interval: '15m', range: '1mo' },
  '5m': { interval: '5m', range: '5d' },
  '1m': { interval: '1m', range: '5d' },
};

function aggregateTo4h(hourlyBars: OHLCVBar[], isCrypto = false): OHLCVBar[] {
  const buckets = new Map<string, OHLCVBar[]>();
  for (const bar of hourlyBars) {
    const day = bar.timestamp.slice(0, 10);
    const hour = Number(bar.timestamp.slice(11, 13)) || 0;
    const slot = isCrypto
      ? `${String(Math.floor(hour / 4) * 4).padStart(2, '0')}:00:00`
      : hour < 13
        ? '09:30:00'
        : '13:30:00';
    const key = `${day}T${slot}`;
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
      volume: list.reduce((s, b) => s + b.volume, 0),
    });
  }
  return out.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

export interface YahooFetchResult {
  ok: boolean;
  bars: OHLCVBar[];
  providerLabel: string;
  warning?: string;
}

/**
 * Fetches live historical OHLCV bars from Yahoo Finance's public v8 chart endpoint
 * with strict ticker validation (fixed host, no SSRF), timeout, and safe OHLCV cleaning.
 */
export async function fetchYahooHistoricalBars(
  symbol: string,
  timeframe: Timeframe = '1d',
  adjustment: AdjustmentType = 'forward'
): Promise<YahooFetchResult> {
  const upper = symbol.trim().toUpperCase();
  if (!SAFE_TICKER_RE.test(upper)) {
    return { ok: false, bars: [], providerLabel: 'Yahoo Finance', warning: 'Invalid ticker format.' };
  }

  // Yahoo uses '-' instead of '.' for share classes (e.g., BRK-B)
  const yahooTicker = upper.replace(/\./g, '-');
  const cfg = INTERVAL_MAP[timeframe] ?? INTERVAL_MAP['1d'];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooTicker)}?range=${cfg.range}&interval=${cfg.interval}&includePrePost=false&events=div,splits`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7500);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ApexSwingLab/1.0',
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      return {
        ok: false,
        bars: [],
        providerLabel: 'Yahoo Finance',
        warning: `Yahoo Finance returned HTTP ${res.status}.`,
      };
    }

    const payload = (await res.json()) as any;
    const result = payload?.chart?.result?.[0];
    const timestamps: number[] = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    const adjCloseArr: Array<number | null> = result?.indicators?.adjclose?.[0]?.adjclose ?? [];

    if (!Array.isArray(timestamps) || !quote || timestamps.length < 5) {
      return {
        ok: false,
        bars: [],
        providerLabel: 'Yahoo Finance',
        warning: 'Yahoo Finance returned insufficient bars for this ticker/timeframe.',
      };
    }

    const bars: OHLCVBar[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const tsSec = timestamps[i];
      const o = quote.open?.[i];
      const h = quote.high?.[i];
      const l = quote.low?.[i];
      const c = quote.close?.[i];
      const v = quote.volume?.[i];

      if (
        typeof tsSec !== 'number' ||
        typeof o !== 'number' ||
        typeof h !== 'number' ||
        typeof l !== 'number' ||
        typeof c !== 'number' ||
        !Number.isFinite(o) ||
        !Number.isFinite(h) ||
        !Number.isFinite(l) ||
        !Number.isFinite(c) ||
        o <= 0 ||
        c <= 0
      ) {
        continue;
      }

      // Apply forward/backward adjustment ratio when adjclose is available on daily bars
      let ratio = 1;
      const adjC = adjCloseArr?.[i];
      if (timeframe === '1d' && adjustment !== 'unadjusted' && typeof adjC === 'number' && Number.isFinite(adjC) && adjC > 0 && c > 0) {
        ratio = adjC / c;
      }

      const d = new Date(tsSec * 1000);
      const iso = d.toISOString();
      const tsStr = timeframe === '1d' ? iso.slice(0, 10) : iso.slice(0, 19);

      const adjO = roundPrice(o * ratio);
      const adjH = roundPrice(Math.max(h, o, c) * ratio);
      const adjL = roundPrice(Math.min(l, o, c) * ratio);
      const adjCloseVal = roundPrice(c * ratio);

      bars.push({
        timestamp: tsStr,
        open: adjO,
        high: Math.max(adjH, adjO, adjCloseVal),
        low: Math.min(adjL, adjO, adjCloseVal),
        close: adjCloseVal,
        volume: typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0,
      });
    }

    const finalBars = timeframe === '4h' ? aggregateTo4h(bars, isCryptoSymbol(upper)) : bars;
    if (finalBars.length < 5) {
      return {
        ok: false,
        bars: [],
        providerLabel: 'Yahoo Finance',
        warning: 'Cleaned Yahoo dataset had fewer than 5 valid bars.',
      };
    }

    return {
      ok: true,
      bars: finalBars,
      providerLabel: 'Yahoo Finance (Live)',
    };
  } catch (err) {
    return {
      ok: false,
      bars: [],
      providerLabel: 'Yahoo Finance',
      warning: err instanceof Error ? err.message : 'Network error reaching Yahoo Finance.',
    };
  } finally {
    clearTimeout(timer);
  }
}
