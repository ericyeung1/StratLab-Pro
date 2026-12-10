import { isCryptoSymbol, roundPrice } from './cryptoUtils.ts';
import type { AdjustmentType, OHLCVBar, Timeframe } from './types.ts';

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SymbolProfile {
  startPrice: number;
  annualDrift: number;
  dailyVol: number;
  avgVolume: number;
  leverage: number;
  inverse?: boolean;
  beta: number;
  isCrypto?: boolean;
}

const SYMBOL_PROFILES: Record<string, SymbolProfile> = {
  SOXL: { startPrice: 24.0, annualDrift: 0.08, dailyVol: 0.038, avgVolume: 48_000_000, leverage: 3, beta: 2.3 },
  SOXS: {
    startPrice: 44.0,
    annualDrift: -0.09,
    dailyVol: 0.039,
    avgVolume: 36_000_000,
    leverage: 3,
    inverse: true,
    beta: -2.3,
  },
  TQQQ: { startPrice: 32.0, annualDrift: 0.12, dailyVol: 0.034, avgVolume: 56_000_000, leverage: 3, beta: 2.4 },
  SQQQ: { startPrice: 48.0, annualDrift: -0.14, dailyVol: 0.035, avgVolume: 64_000_000, leverage: 3, inverse: true, beta: -2.4 },
  UPRO: { startPrice: 38.0, annualDrift: 0.1, dailyVol: 0.028, avgVolume: 12_000_000, leverage: 3, beta: 2.2 },
  SPXU: { startPrice: 36.0, annualDrift: -0.12, dailyVol: 0.029, avgVolume: 18_000_000, leverage: 3, inverse: true, beta: -2.2 },
  TNA: { startPrice: 35.0, annualDrift: 0.06, dailyVol: 0.037, avgVolume: 14_000_000, leverage: 3, beta: 2.2 },
  LABU: { startPrice: 62.0, annualDrift: 0.04, dailyVol: 0.043, avgVolume: 9_000_000, leverage: 3, beta: 1.9 },
  NVDL: { startPrice: 28.0, annualDrift: 0.16, dailyVol: 0.045, avgVolume: 18_000_000, leverage: 2, beta: 2.4 },
  TSLL: { startPrice: 14.0, annualDrift: 0.09, dailyVol: 0.048, avgVolume: 32_000_000, leverage: 2, beta: 2.5 },
  QQQ: { startPrice: 215.0, annualDrift: 0.11, dailyVol: 0.0135, avgVolume: 42_000_000, leverage: 1, beta: 1.1 },
  SPY: { startPrice: 310.0, annualDrift: 0.085, dailyVol: 0.0102, avgVolume: 68_000_000, leverage: 1, beta: 1.0 },
  IWM: { startPrice: 158.0, annualDrift: 0.06, dailyVol: 0.0138, avgVolume: 34_000_000, leverage: 1, beta: 1.15 },
  DIA: { startPrice: 270.0, annualDrift: 0.075, dailyVol: 0.0098, avgVolume: 4_500_000, leverage: 1, beta: 0.92 },
  SMH: { startPrice: 112.0, annualDrift: 0.14, dailyVol: 0.021, avgVolume: 8_500_000, leverage: 1, beta: 1.45 },
  XLK: { startPrice: 92.0, annualDrift: 0.13, dailyVol: 0.0145, avgVolume: 7_200_000, leverage: 1, beta: 1.18 },
  XLF: { startPrice: 28.0, annualDrift: 0.08, dailyVol: 0.0125, avgVolume: 38_000_000, leverage: 1, beta: 1.05 },
  XLE: { startPrice: 58.0, annualDrift: 0.07, dailyVol: 0.0165, avgVolume: 18_000_000, leverage: 1, beta: 0.85 },
  GLD: { startPrice: 145.0, annualDrift: 0.08, dailyVol: 0.0095, avgVolume: 7_800_000, leverage: 1, beta: 0.15 },
  TLT: { startPrice: 122.0, annualDrift: -0.025, dailyVol: 0.0105, avgVolume: 24_000_000, leverage: 1, beta: -0.25 },
  ARKK: { startPrice: 48.0, annualDrift: 0.04, dailyVol: 0.028, avgVolume: 14_000_000, leverage: 1, beta: 1.65 },
  TSLA: { startPrice: 120.0, annualDrift: 0.11, dailyVol: 0.032, avgVolume: 82_000_000, leverage: 1, beta: 1.75 },
  NVDA: { startPrice: 48.0, annualDrift: 0.16, dailyVol: 0.029, avgVolume: 54_000_000, leverage: 1, beta: 1.65 },
  AMD: { startPrice: 54.0, annualDrift: 0.11, dailyVol: 0.027, avgVolume: 46_000_000, leverage: 1, beta: 1.55 },
  AAPL: { startPrice: 95.0, annualDrift: 0.11, dailyVol: 0.015, avgVolume: 61_000_000, leverage: 1, beta: 1.05 },
  MSFT: { startPrice: 168.0, annualDrift: 0.12, dailyVol: 0.0148, avgVolume: 28_000_000, leverage: 1, beta: 1.08 },
  META: { startPrice: 195.0, annualDrift: 0.13, dailyVol: 0.024, avgVolume: 19_000_000, leverage: 1, beta: 1.35 },
  AMZN: { startPrice: 102.0, annualDrift: 0.11, dailyVol: 0.0195, avgVolume: 44_000_000, leverage: 1, beta: 1.25 },
  GOOGL: { startPrice: 74.0, annualDrift: 0.115, dailyVol: 0.0175, avgVolume: 27_000_000, leverage: 1, beta: 1.15 },
  AVGO: { startPrice: 64.0, annualDrift: 0.15, dailyVol: 0.023, avgVolume: 22_000_000, leverage: 1, beta: 1.45 },
  NFLX: { startPrice: 340.0, annualDrift: 0.12, dailyVol: 0.024, avgVolume: 5_500_000, leverage: 1, beta: 1.3 },
  PLTR: { startPrice: 18.0, annualDrift: 0.15, dailyVol: 0.036, avgVolume: 52_000_000, leverage: 1, beta: 1.7 },
  COIN: { startPrice: 115.0, annualDrift: 0.11, dailyVol: 0.042, avgVolume: 11_000_000, leverage: 1, beta: 1.95 },
  MSTR: { startPrice: 85.0, annualDrift: 0.16, dailyVol: 0.046, avgVolume: 14_000_000, leverage: 1, beta: 2.1 },
  MU: { startPrice: 52.0, annualDrift: 0.1, dailyVol: 0.026, avgVolume: 21_000_000, leverage: 1, beta: 1.45 },
  ARM: { startPrice: 68.0, annualDrift: 0.14, dailyVol: 0.032, avgVolume: 9_500_000, leverage: 1, beta: 1.65 },
  CRWD: { startPrice: 128.0, annualDrift: 0.13, dailyVol: 0.027, avgVolume: 4_200_000, leverage: 1, beta: 1.4 },

  // Major Spot Cryptocurrencies (24/7 365-day markets)
  'BTC-USD': { startPrice: 14_500, annualDrift: 0.28, dailyVol: 0.034, avgVolume: 28_000_000_000, leverage: 1, beta: 1.0, isCrypto: true },
  'ETH-USD': { startPrice: 720, annualDrift: 0.24, dailyVol: 0.042, avgVolume: 14_000_000_000, leverage: 1, beta: 1.25, isCrypto: true },
  'SOL-USD': { startPrice: 18.5, annualDrift: 0.34, dailyVol: 0.056, avgVolume: 3_600_000_000, leverage: 1, beta: 1.55, isCrypto: true },
  'BNB-USD': { startPrice: 115, annualDrift: 0.22, dailyVol: 0.038, avgVolume: 1_800_000_000, leverage: 1, beta: 1.1, isCrypto: true },
  'XRP-USD': { startPrice: 0.48, annualDrift: 0.18, dailyVol: 0.049, avgVolume: 2_400_000_000, leverage: 1, beta: 1.2, isCrypto: true },
  'DOGE-USD': { startPrice: 0.075, annualDrift: 0.19, dailyVol: 0.062, avgVolume: 1_900_000_000, leverage: 1, beta: 1.45, isCrypto: true },
  'AVAX-USD': { startPrice: 14.2, annualDrift: 0.22, dailyVol: 0.055, avgVolume: 650_000_000, leverage: 1, beta: 1.5, isCrypto: true },
  'LINK-USD': { startPrice: 7.4, annualDrift: 0.21, dailyVol: 0.048, avgVolume: 580_000_000, leverage: 1, beta: 1.35, isCrypto: true },
  'ADA-USD': { startPrice: 0.34, annualDrift: 0.14, dailyVol: 0.047, avgVolume: 620_000_000, leverage: 1, beta: 1.3, isCrypto: true },
  'SUI-USD': { startPrice: 0.92, annualDrift: 0.3, dailyVol: 0.058, avgVolume: 780_000_000, leverage: 1, beta: 1.6, isCrypto: true },
  'LTC-USD': { startPrice: 64.0, annualDrift: 0.09, dailyVol: 0.041, avgVolume: 520_000_000, leverage: 1, beta: 1.1, isCrypto: true },
  'DOT-USD': { startPrice: 5.8, annualDrift: 0.11, dailyVol: 0.048, avgVolume: 310_000_000, leverage: 1, beta: 1.35, isCrypto: true },

  // Major Memecoins (High-Beta 24/7 Markets)
  'PEPE-USD': { startPrice: 0.0000045, annualDrift: 0.28, dailyVol: 0.078, avgVolume: 1_200_000_000, leverage: 1, beta: 1.85, isCrypto: true },
  'SHIB-USD': { startPrice: 0.0000095, annualDrift: 0.18, dailyVol: 0.068, avgVolume: 850_000_000, leverage: 1, beta: 1.65, isCrypto: true },
  'WIF-USD': { startPrice: 0.45, annualDrift: 0.25, dailyVol: 0.082, avgVolume: 620_000_000, leverage: 1, beta: 1.9, isCrypto: true },
  'BONK-USD': { startPrice: 0.000011, annualDrift: 0.24, dailyVol: 0.079, avgVolume: 480_000_000, leverage: 1, beta: 1.85, isCrypto: true },
  'FLOKI-USD': { startPrice: 0.000085, annualDrift: 0.22, dailyVol: 0.074, avgVolume: 320_000_000, leverage: 1, beta: 1.75, isCrypto: true },
  'POPCAT-USD': { startPrice: 0.24, annualDrift: 0.26, dailyVol: 0.085, avgVolume: 210_000_000, leverage: 1, beta: 1.95, isCrypto: true },
  'PENGU-USD': { startPrice: 0.018, annualDrift: 0.21, dailyVol: 0.081, avgVolume: 260_000_000, leverage: 1, beta: 1.85, isCrypto: true },
  'TRUMP-USD': { startPrice: 9.5, annualDrift: 0.16, dailyVol: 0.084, avgVolume: 740_000_000, leverage: 1, beta: 1.9, isCrypto: true },
  'FARTCOIN-USD': { startPrice: 0.32, annualDrift: 0.28, dailyVol: 0.089, avgVolume: 290_000_000, leverage: 1, beta: 2.0, isCrypto: true },
  'BRETT-USD': { startPrice: 0.055, annualDrift: 0.23, dailyVol: 0.079, avgVolume: 160_000_000, leverage: 1, beta: 1.85, isCrypto: true },
  'SPX-USD': { startPrice: 0.42, annualDrift: 0.25, dailyVol: 0.083, avgVolume: 145_000_000, leverage: 1, beta: 1.9, isCrypto: true },
};

function getProfile(symbol: string): SymbolProfile {
  const upper = symbol.toUpperCase();
  if (SYMBOL_PROFILES[upper]) return SYMBOL_PROFILES[upper];
  const crypto = isCryptoSymbol(upper);
  const seed = hashSeed(upper);
  const rand = mulberry32(seed);
  if (crypto) {
    return {
      startPrice: roundPrice(0.15 + rand() * 35),
      annualDrift: 0.14 + rand() * 0.22,
      dailyVol: 0.038 + rand() * 0.028,
      avgVolume: Math.round(120_000_000 + rand() * 900_000_000),
      leverage: 1,
      beta: 1.05 + rand() * 0.6,
      isCrypto: true,
    };
  }
  return {
    startPrice: Number((28 + rand() * 140).toFixed(2)),
    annualDrift: 0.06 + rand() * 0.1,
    dailyVol: 0.014 + rand() * 0.02,
    avgVolume: Math.round(4_000_000 + rand() * 30_000_000),
    leverage: 1,
    beta: 0.85 + rand() * 0.85,
  };
}

function generateTradingDays(startStr: string, endStr: string, includeWeekends = false): string[] {
  const dates: string[] = [];
  const cur = new Date(`${startStr}T12:00:00Z`);
  const end = new Date(`${endStr}T12:00:00Z`);
  while (cur <= end) {
    const dow = cur.getUTCDay();
    if (includeWeekends || (dow !== 0 && dow !== 6)) {
      dates.push(cur.toISOString().slice(0, 10));
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

/**
 * Generates deterministic, regime-rich OHLCV candles with authentic swing cycles,
 * volatility clusters, and correlated market-factor moves so all local research
 * works immediately before live feeds are connected.
 * Equities/ETFs use Mon–Fri 252-day calendars; Crypto pairs use 24/7 365-day calendars.
 */
export function generateHistoricalBars(
  symbol: string,
  timeframe: Timeframe = '1d',
  startDate = '2019-01-02',
  endDate = '2026-12-01',
  adjustment: AdjustmentType = 'forward'
): OHLCVBar[] {
  const upper = symbol.toUpperCase();
  const profile = getProfile(upper);
  const crypto = Boolean(profile.isCrypto || isCryptoSymbol(upper));
  const tradingDays = generateTradingDays(startDate, endDate, crypto);
  const daysPerYear = crypto ? 365 : 252;

  // Shared market factor for cross-symbol realism (equities vs US factor; crypto vs BTC/crypto cycle)
  const marketRand = mulberry32(
    hashSeed(crypto ? 'CRYPTO_MARKET_FACTOR_2019_2026' : 'US_MARKET_FACTOR_2019_2026')
  );
  const symRand = mulberry32(hashSeed(`SYM_${upper}_${timeframe}`));

  const boxMuller = (r: () => number): number => {
    const u1 = Math.max(1e-7, r());
    const u2 = r();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  };

  // Precompute zero-mean daily market returns with cyclical bull/bear & swing waves
  const marketReturns: number[] = [];
  const marketVolScale: number[] = [];
  let volState = 1.0;
  for (let i = 0; i < tradingDays.length; i++) {
    const t = i / daysPerYear;
    const macroCycle = crypto
      ? Math.sin(t * 1.65) * 0.0014 +
        (t > 2.8 && t < 3.9 ? -0.0022 : 0.00045) +
        Math.sin((i / 21) * Math.PI) * 0.0042
      : Math.sin(t * 1.55) * 0.00055 +
        (t > 2.9 && t < 3.85 ? -0.0012 : 0.00018) +
        Math.sin((i / 17) * Math.PI) * 0.0024;
    const z = boxMuller(marketRand);
    volState = Math.max(0.65, Math.min(2.2, 0.92 * volState + 0.08 * (0.85 + Math.abs(z) * 0.5)));
    marketVolScale.push(volState);
    marketReturns.push(macroCycle + z * (crypto ? 0.022 : 0.0095) * volState);
  }

  const dailyBars: OHLCVBar[] = [];
  let price = profile.startPrice;
  let momentum = 0;
  const minPriceFloor = crypto ? Math.max(1e-7, profile.startPrice * 0.04) : 1.0;

  for (let i = 0; i < tradingDays.length; i++) {
    const t = i / daysPerYear;
    const mRet = marketReturns[i];
    const vScale = marketVolScale[i];
    const idioZ = boxMuller(symRand);

    // Gentle Ornstein-Uhlenbeck log-price anchor so multi-year synthetic series stay in realistic trading bands
    const targetTrendPrice = profile.startPrice * Math.exp(profile.annualDrift * t);
    const logDeviation = Math.log(Math.max(minPriceFloor, price) / Math.max(minPriceFloor, targetTrendPrice));
    const meanReversionPull = -logDeviation * (profile.leverage > 1 ? 0.012 : 0.0075);

    // Swing oscillation + correlated market move + idiosyncratic volatility
    const swingWave = Math.sin((i + (hashSeed(upper) % 13)) / 5.8) * profile.dailyVol * 0.32;
    const dailyDrift = profile.annualDrift / daysPerYear;
    const rawReturn =
      dailyDrift +
      meanReversionPull +
      mRet * profile.beta * 0.55 +
      idioZ * profile.dailyVol * 0.62 * vScale +
      swingWave +
      momentum * 0.06;

    const retCap = crypto ? 0.3 : 0.22;
    const clampedRet = Math.max(-retCap, Math.min(retCap, rawReturn));
    momentum = clampedRet * 0.35;

    // 24/7 crypto has continuous close-to-open transitions; stocks have overnight gaps
    const overnightGap = crypto ? 0 : boxMuller(symRand) * profile.dailyVol * 0.22;
    const open = Math.max(crypto ? minPriceFloor : 1.2, price * (1 + overnightGap));
    const close = Math.max(minPriceFloor, price * (1 + clampedRet));
    const rangeSpread = Math.abs(boxMuller(symRand)) * profile.dailyVol * 0.62 * vScale;
    const high = Math.max(open, close) * (1 + rangeSpread * 0.7);
    const low = Math.max(crypto ? minPriceFloor * 0.8 : 0.8, Math.min(open, close) * (1 - rangeSpread * 0.65));

    const volSpike = 1 + (Math.abs(clampedRet) / Math.max(0.005, profile.dailyVol)) * 0.55;
    const volume = Math.max(
      50_000,
      Math.round(profile.avgVolume * (0.7 + symRand() * 0.6) * volSpike)
    );

    // Apply subtle adjustment scaling if unadjusted/backward requested (equities only; crypto has no splits)
    const adjFactor =
      !crypto && adjustment === 'unadjusted' && i < tradingDays.length * 0.35
        ? upper === 'SOXL' || upper === 'TSLA'
          ? 2.0
          : 1.04
        : !crypto && adjustment === 'backward'
          ? 1.015
          : 1.0;

    const rOpen = crypto ? roundPrice(open * adjFactor) : Number((open * adjFactor).toFixed(2));
    const rHigh = crypto ? roundPrice(high * adjFactor) : Number((high * adjFactor).toFixed(2));
    const rLow = crypto ? roundPrice(low * adjFactor) : Number((low * adjFactor).toFixed(2));
    const rClose = crypto ? roundPrice(close * adjFactor) : Number((close * adjFactor).toFixed(2));

    dailyBars.push({
      timestamp: tradingDays[i],
      open: rOpen,
      high: Math.max(rHigh, rOpen, rClose),
      low: Math.min(rLow, rOpen, rClose),
      close: rClose,
      volume,
    });

    price = close;
  }

  if (timeframe === '1d') {
    return dailyBars;
  }

  // Subdivide recent days into intraday bars (24/7 UTC for crypto; US RTH 09:30+ for equities)
  const barsPerDayMap: Record<Exclude<Timeframe, '1d'>, number> = crypto
    ? { '4h': 6, '1h': 24, '15m': 96, '5m': 144, '1m': 180 }
    : { '4h': 2, '1h': 7, '15m': 26, '5m': 39, '1m': 60 };

  const lookbackDaysMap: Record<Exclude<Timeframe, '1d'>, number> = crypto
    ? { '4h': 420, '1h': 120, '15m': 14, '5m': 5, '1m': 2 }
    : { '4h': 180, '1h': 90, '15m': 30, '5m': 12, '1m': 5 };

  const stepMinutesMap: Record<Exclude<Timeframe, '1d'>, number> = {
    '4h': 240,
    '1h': 60,
    '15m': 15,
    '5m': 5,
    '1m': 1,
  };

  const count = barsPerDayMap[timeframe];
  const daysToSlice = dailyBars.slice(-lookbackDaysMap[timeframe]);
  const stepMin = stepMinutesMap[timeframe];
  const intraday: OHLCVBar[] = [];

  for (const day of daysToSlice) {
    let cur = day.open;
    const totalMove = day.close - day.open;
    for (let s = 0; s < count; s++) {
      const minutesFromOpen = s * stepMin;
      const baseHour = crypto ? 0 : 9;
      const baseMin = crypto ? 0 : 30;
      const totalMin = baseHour * 60 + baseMin + minutesFromOpen;
      const hr = Math.floor(totalMin / 60) % 24;
      const min = totalMin % 60;
      const ts = `${day.timestamp}T${String(hr).padStart(2, '0')}:${String(min).padStart(2, '0')}:00`;
      const frac = (s + 1) / count;
      const target = day.open + totalMove * frac;
      const noise = (symRand() - 0.5) * (day.high - day.low) * 0.28;
      const open = cur;
      const close = s === count - 1 ? day.close : Math.max(day.low, Math.min(day.high, target + noise));
      const wick = (day.high - day.low) / (count * 1.4);
      const high = Math.min(day.high, Math.max(open, close) + wick * symRand());
      const low = Math.max(day.low, Math.min(open, close) - wick * symRand());
      const rO = crypto ? roundPrice(open) : Number(open.toFixed(2));
      const rH = crypto ? roundPrice(high) : Number(high.toFixed(2));
      const rL = crypto ? roundPrice(low) : Number(low.toFixed(2));
      const rC = crypto ? roundPrice(close) : Number(close.toFixed(2));
      intraday.push({
        timestamp: ts,
        open: rO,
        high: Math.max(rH, rO, rC),
        low: Math.min(rL, rO, rC),
        close: rC,
        volume: Math.max(1000, Math.round((day.volume / count) * (0.65 + symRand() * 0.7))),
      });
      cur = close;
    }
  }

  return intraday;
}
