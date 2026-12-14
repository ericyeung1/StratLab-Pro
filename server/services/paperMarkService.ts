import { db } from '../db.ts';
import { isCryptoSymbol, roundPrice } from '../../src/quant/cryptoUtils.ts';

async function fetchStandaloneCryptoMarks(symbols: string[]): Promise<Map<string, LiveMarkQuote>> {
  const out = new Map<string, LiveMarkQuote>();
  for (const sym of symbols.slice(0, 20)) {
    const base = sym.replace(/-USD$/i, '').toUpperCase();
    const pair = `${base}USDT`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(pair)}`, {
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { price?: string };
      const price = Number(data?.price);
      if (Number.isFinite(price) && price > 0) {
        out.set(sym, { price, source: 'binance_spot_fallback', updatedAt: new Date().toISOString() });
      }
    } catch {
      // ignore offline fallback errors
    } finally {
      clearTimeout(timer);
    }
  }
  return out;
}

export interface LiveMarkQuote {
  price: number;
  source: string;
  updatedAt: string;
}

const equityLiveQuoteCache = new Map<string, LiveMarkQuote & { expiresAt: number }>();

export async function fetchLiveEquityQuote(symbol: string, forceRefresh = false): Promise<LiveMarkQuote | null> {
  const sym = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.\-^]{1,16}$/.test(sym)) return null;

  const now = Date.now();
  const cached = equityLiveQuoteCache.get(sym);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return { price: cached.price, source: cached.source, updatedAt: cached.updatedAt };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5d&interval=1d`,
      {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (compatible; ApexSwingLab/1.0)',
        },
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      chart?: {
        result?: Array<{
          meta?: { regularMarketPrice?: number; chartPreviousClose?: number };
          indicators?: { quote?: Array<{ close?: Array<number | null> }> };
        }>;
      };
    };
    const item = data?.chart?.result?.[0];
    let price = Number(item?.meta?.regularMarketPrice ?? 0);
    if (!Number.isFinite(price) || price <= 0) {
      const closes = item?.indicators?.quote?.[0]?.close ?? [];
      for (let i = closes.length - 1; i >= 0; i--) {
        const c = Number(closes[i]);
        if (Number.isFinite(c) && c > 0) {
          price = c;
          break;
        }
      }
    }
    if (!Number.isFinite(price) || price <= 0) return null;

    const quote: LiveMarkQuote = {
      price: roundPrice(price),
      source: 'Yahoo Live',
      updatedAt: new Date().toISOString(),
    };
    equityLiveQuoteCache.set(sym, { ...quote, expiresAt: now + 30_000 });
    return quote;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveLivePaperMarkPrices(
  symbols: string[],
  forceRefresh = false
): Promise<Map<string, LiveMarkQuote>> {
  const unique = Array.from(
    new Set(
      symbols
        .map((s) => String(s || '').trim().toUpperCase())
        .filter((s) => s.length >= 1)
    )
  );
  const result = new Map<string, LiveMarkQuote>();
  if (unique.length === 0) return result;

  const cryptoSymbols = unique.filter((s) => isCryptoSymbol(s));
  const equitySymbols = unique.filter((s) => !isCryptoSymbol(s));

  const [cryptoQuotes, equityQuotes] = await Promise.all([
    cryptoSymbols.length > 0
      ? fetchStandaloneCryptoMarks(cryptoSymbols).catch(() => new Map<string, LiveMarkQuote>())
      : Promise.resolve(new Map<string, LiveMarkQuote>()),
    Promise.all(
      equitySymbols.slice(0, 20).map(async (sym) => {
        const q = await fetchLiveEquityQuote(sym, forceRefresh);
        return [sym, q] as const;
      })
    ),
  ]);

  for (const [sym, q] of cryptoQuotes.entries()) {
    if (Number.isFinite(q.price) && q.price > 0) {
      result.set(sym, q);
    }
  }
  for (const [sym, q] of equityQuotes) {
    if (q && Number.isFinite(q.price) && q.price > 0) {
      result.set(sym, q);
    }
  }
  return result;
}

export async function syncAndEnrichOpenPaperOrders(rows: any[], forceRefresh = false) {
  const openSymbols = rows
    .filter((po) => po.status === 'OPEN')
    .map((po) => String(po.symbol || '').trim().toUpperCase());

  const liveMarks = await resolveLivePaperMarkPrices(openSymbols, forceRefresh);
  const updateMarkStmt = db.prepare(`UPDATE paper_orders SET current_price = ? WHERE id = ?`);
  const nonSeedBarStmt = db.prepare(
    `SELECT pb.close, d.provider
     FROM price_bars pb
     JOIN datasets d
       ON d.symbol = pb.symbol AND d.timeframe = pb.timeframe AND d.adjustment = pb.adjustment
     WHERE pb.symbol = ?
       AND pb.timeframe = '1d'
       AND pb.adjustment = 'forward'
       AND COALESCE(d.provider, '') NOT LIKE '%Seed%'
       AND COALESCE(d.provider, '') NOT LIKE '%Simulated%'
     ORDER BY pb.timestamp DESC
     LIMIT 1`
  );

  const syncedAt = new Date().toISOString();

  return rows.map((po) => {
    const sym = String(po.symbol || '').trim().toUpperCase();
    let latestClose = Number(po.current_price);
    let markSource = po.status === 'OPEN' ? 'Entry / Stored' : 'Closed';
    let markUpdatedAt = syncedAt;

    if (po.status === 'OPEN') {
      const live = liveMarks.get(sym);
      if (live && Number.isFinite(live.price) && live.price > 0) {
        latestClose = live.price;
        markSource = live.source;
        markUpdatedAt = live.updatedAt;
        if (Math.abs(Number(po.current_price) - latestClose) > 1e-12) {
          try {
            updateMarkStmt.run(latestClose, po.id);
          } catch {
            // Non-fatal persistence skip if row was deleted concurrently
          }
        }
      } else {
        // Offline fallback: ONLY trust verified non-seed price bars (never overwrite with synthetic seed prices)
        const cached = nonSeedBarStmt.get(sym) as { close: number; provider?: string } | undefined;
        if (cached && Number.isFinite(cached.close) && cached.close > 0) {
          latestClose = cached.close;
          markSource = cached.provider ? `${cached.provider} (Cached)` : 'Cached Close';
        }
      }
    }

    const roundedMark = roundPrice(latestClose);
    const unrealizedPnl =
      (po.direction === 'long' ? roundedMark - Number(po.entry_price) : Number(po.entry_price) - roundedMark) *
      Number(po.shares);
    const stopRiskDollar = Math.max(0, Math.abs(roundedMark - Number(po.stop_price))) * Number(po.shares);

    return {
      ...po,
      current_price: roundedMark,
      unrealized_pnl: Number(unrealizedPnl.toFixed(2)),
      stop_risk_dollar: Number(stopRiskDollar.toFixed(2)),
      mark_source: markSource,
      mark_updated_at: markUpdatedAt,
    };
  });
}
