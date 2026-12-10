import { isCryptoSymbol, roundIndicator } from './cryptoUtils.ts';
import type { AdjustmentType, DataQualityReport, IndicatorSeries, OHLCVBar, Timeframe } from './types.ts';

export function computeSMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return result;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) result[i] = roundIndicator(sum / period);
  }
  return result;
}

export function computeEMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return result;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  result[period - 1] = roundIndicator(prev);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    result[i] = roundIndicator(prev);
  }
  return result;
}

export function computeRSI(closes: number[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= period) return result;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;

  const firstRs = avgLoss === 0 ? 100 : avgGain / avgLoss;
  result[period] = Number((avgLoss === 0 ? 100 : 100 - 100 / (1 + firstRs)).toFixed(2));

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    if (avgLoss === 0) {
      result[i] = 100;
    } else {
      const rs = avgGain / avgLoss;
      result[i] = Number((100 - 100 / (1 + rs)).toFixed(2));
    }
  }
  return result;
}

export function computeStochRSI(
  closes: number[],
  rsiPeriod = 14,
  stochPeriod = 14,
  kSmooth = 3,
  dSmooth = 3
): { k: (number | null)[]; d: (number | null)[] } {
  const rsi = computeRSI(closes, rsiPeriod);
  const rawStoch: (number | null)[] = new Array(closes.length).fill(null);

  for (let i = 0; i < closes.length; i++) {
    if (i < rsiPeriod + stochPeriod - 1) continue;
    let minR = Infinity;
    let maxR = -Infinity;
    let valid = true;
    for (let j = i - stochPeriod + 1; j <= i; j++) {
      const val = rsi[j];
      if (val === null) {
        valid = false;
        break;
      }
      if (val < minR) minR = val;
      if (val > maxR) maxR = val;
    }
    if (!valid) continue;
    const denom = maxR - minR;
    rawStoch[i] = denom <= 1e-9 ? 50 : ((rsi[i]! - minR) / denom) * 100;
  }

  const smoothNullable = (arr: (number | null)[], win: number): (number | null)[] => {
    const out: (number | null)[] = new Array(arr.length).fill(null);
    for (let i = win - 1; i < arr.length; i++) {
      let sum = 0;
      let ok = true;
      for (let j = i - win + 1; j <= i; j++) {
        if (arr[j] === null) {
          ok = false;
          break;
        }
        sum += arr[j]!;
      }
      if (ok) out[i] = Number((sum / win).toFixed(2));
    }
    return out;
  };

  const k = smoothNullable(rawStoch, kSmooth);
  const d = smoothNullable(k, dSmooth);
  return { k, d };
}

export function computeMACD(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9
): {
  line: (number | null)[];
  signal: (number | null)[];
  hist: (number | null)[];
} {
  const emaFast = computeEMA(closes, fast);
  const emaSlow = computeEMA(closes, slow);
  const line: (number | null)[] = new Array(closes.length).fill(null);
  const validLineValues: number[] = [];
  const validIndices: number[] = [];

  for (let i = 0; i < closes.length; i++) {
    if (emaFast[i] !== null && emaSlow[i] !== null) {
      const val = roundIndicator(emaFast[i]! - emaSlow[i]!);
      line[i] = val;
      validLineValues.push(val);
      validIndices.push(i);
    }
  }

  const signalEma = computeEMA(validLineValues, signal);
  const sigArr: (number | null)[] = new Array(closes.length).fill(null);
  const histArr: (number | null)[] = new Array(closes.length).fill(null);

  for (let idx = 0; idx < validIndices.length; idx++) {
    const barIdx = validIndices[idx];
    const sigVal = signalEma[idx];
    if (sigVal !== null && line[barIdx] !== null) {
      sigArr[barIdx] = sigVal;
      histArr[barIdx] = roundIndicator(line[barIdx]! - sigVal);
    }
  }

  return { line, signal: sigArr, hist: histArr };
}

export function computeATR(bars: OHLCVBar[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(bars.length).fill(null);
  if (bars.length <= period) return result;
  const trs: number[] = [bars[0].high - bars[0].low];
  for (let i = 1; i < bars.length; i++) {
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose)
    );
    trs.push(tr);
  }
  let atr = trs.slice(1, period + 1).reduce((a, b) => a + b, 0) / period;
  result[period] = roundIndicator(atr);
  for (let i = period + 1; i < bars.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    result[i] = roundIndicator(atr);
  }
  return result;
}

export function computeBollingerBands(
  closes: number[],
  period = 20,
  stdDevMult = 2
): {
  upper: (number | null)[];
  mid: (number | null)[];
  lower: (number | null)[];
} {
  const mid = computeSMA(closes, period);
  const upper: (number | null)[] = new Array(closes.length).fill(null);
  const lower: (number | null)[] = new Array(closes.length).fill(null);

  for (let i = period - 1; i < closes.length; i++) {
    const mean = mid[i]!;
    let sqSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = closes[j] - mean;
      sqSum += diff * diff;
    }
    const sd = Math.sqrt(sqSum / period);
    upper[i] = roundIndicator(mean + stdDevMult * sd);
    lower[i] = roundIndicator(mean - stdDevMult * sd);
  }

  return { upper, mid, lower };
}

export function computeDonchian(
  bars: OHLCVBar[],
  period = 20
): { high: (number | null)[]; low: (number | null)[] } {
  const high: (number | null)[] = new Array(bars.length).fill(null);
  const low: (number | null)[] = new Array(bars.length).fill(null);
  for (let i = period; i < bars.length; i++) {
    let maxH = -Infinity;
    let minL = Infinity;
    // Prior N bars strictly before current bar i to avoid self-breakout leakage
    for (let j = i - period; j < i; j++) {
      if (bars[j].high > maxH) maxH = bars[j].high;
      if (bars[j].low < minL) minL = bars[j].low;
    }
    high[i] = roundIndicator(maxH);
    low[i] = roundIndicator(minL);
  }
  return { high, low };
}

export function computeRollingVWAP(bars: OHLCVBar[], window = 20): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  for (let i = 0; i < bars.length; i++) {
    const start = Math.max(0, i - window + 1);
    let pv = 0;
    let vol = 0;
    for (let j = start; j <= i; j++) {
      const typical = (bars[j].high + bars[j].low + bars[j].close) / 3;
      pv += typical * bars[j].volume;
      vol += bars[j].volume;
    }
    out[i] = vol > 0 ? roundIndicator(pv / vol) : bars[i].close;
  }
  return out;
}

export function computeADX(bars: OHLCVBar[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(bars.length).fill(null);
  if (bars.length < period * 2 + 1) return result;

  const trs: number[] = [0];
  const plusDMs: number[] = [0];
  const minusDMs: number[] = [0];

  for (let i = 1; i < bars.length; i++) {
    const highDiff = bars[i].high - bars[i - 1].high;
    const lowDiff = bars[i - 1].low - bars[i].low;
    const plusDM = highDiff > lowDiff && highDiff > 0 ? highDiff : 0;
    const minusDM = lowDiff > highDiff && lowDiff > 0 ? lowDiff : 0;
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose)
    );
    trs.push(tr);
    plusDMs.push(plusDM);
    minusDMs.push(minusDM);
  }

  let smoothTR = 0;
  let smoothPlusDM = 0;
  let smoothMinusDM = 0;
  for (let i = 1; i <= period; i++) {
    smoothTR += trs[i];
    smoothPlusDM += plusDMs[i];
    smoothMinusDM += minusDMs[i];
  }

  const dxs: (number | null)[] = new Array(bars.length).fill(null);
  const calcDx = (sTR: number, sPlus: number, sMinus: number): number => {
    if (sTR <= 1e-9) return 0;
    const plusDI = (100 * sPlus) / sTR;
    const minusDI = (100 * sMinus) / sTR;
    const sumDI = plusDI + minusDI;
    if (sumDI <= 1e-9) return 0;
    return (100 * Math.abs(plusDI - minusDI)) / sumDI;
  };

  dxs[period] = calcDx(smoothTR, smoothPlusDM, smoothMinusDM);
  for (let i = period + 1; i < bars.length; i++) {
    smoothTR = smoothTR - smoothTR / period + trs[i];
    smoothPlusDM = smoothPlusDM - smoothPlusDM / period + plusDMs[i];
    smoothMinusDM = smoothMinusDM - smoothMinusDM / period + minusDMs[i];
    dxs[i] = calcDx(smoothTR, smoothPlusDM, smoothMinusDM);
  }

  const firstAdxIdx = period * 2 - 1;
  let adxSum = 0;
  for (let i = period; i <= firstAdxIdx; i++) {
    adxSum += dxs[i] ?? 0;
  }
  let adx = adxSum / period;
  result[firstAdxIdx] = Number(Math.max(0, Math.min(100, adx)).toFixed(2));

  for (let i = firstAdxIdx + 1; i < bars.length; i++) {
    adx = (adx * (period - 1) + (dxs[i] ?? 0)) / period;
    result[i] = Number(Math.max(0, Math.min(100, adx)).toFixed(2));
  }

  return result;
}

export function computeAllIndicators(bars: OHLCVBar[]): IndicatorSeries {
  const closes = bars.map((b) => b.close);
  const volumes = bars.map((b) => b.volume);
  const stoch = computeStochRSI(closes, 14, 14, 3, 3);
  const macd = computeMACD(closes, 12, 26, 9);
  const bb = computeBollingerBands(closes, 20, 2);
  const donchian = computeDonchian(bars, 20);

  return {
    ema9: computeEMA(closes, 9),
    ema21: computeEMA(closes, 21),
    sma50: computeSMA(closes, 50),
    sma200: computeSMA(closes, 200),
    rsi14: computeRSI(closes, 14),
    rsi2: computeRSI(closes, 2),
    adx14: computeADX(bars, 14),
    stochK: stoch.k,
    stochD: stoch.d,
    macdLine: macd.line,
    macdSignal: macd.signal,
    macdHist: macd.hist,
    atr14: computeATR(bars, 14),
    bbUpper: bb.upper,
    bbMid: bb.mid,
    bbLower: bb.lower,
    vwap: computeRollingVWAP(bars, 20),
    donchianHigh20: donchian.high,
    donchianLow20: donchian.low,
    volSma20: computeSMA(volumes, 20),
  };
}

/**
 * Computes a rolling 1–99 IBD-style Relative Strength (RS) rating versus a benchmark (SPY).
 * Weighted excess return across 3M (40%), 6M (20%), 9M (20%), and 12M (20%) lookbacks
 * mapped cleanly onto a 1..99 scale where 50 = benchmark parity, 80+ = strong leader.
 */
export function computeRelativeStrengthSeries(
  bars: OHLCVBar[],
  benchmarkBars: OHLCVBar[]
): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  if (bars.length < 64 || benchmarkBars.length < 64) return out;

  const benchDates = benchmarkBars.map((b) => b.timestamp.slice(0, 10));
  const benchByDate = new Map<string, number>();
  benchDates.forEach((dt, idx) => benchByDate.set(dt, idx));

  // Strictly non-lookahead lookup: exact date match or latest benchmark bar on or before date d
  const findBenchIdxOnOrBefore = (d: string): number | undefined => {
    const exact = benchByDate.get(d);
    if (exact !== undefined) return exact;
    let lo = 0;
    let hi = benchDates.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (benchDates[mid] <= d) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best >= 0 ? best : undefined;
  };

  const weightedRet = (arr: OHLCVBar[], idx: number): number | null => {
    if (idx < 63) return null;
    const c = arr[idx].close;
    const r63 = arr[idx - 63]?.close > 0 ? (c - arr[idx - 63].close) / arr[idx - 63].close : 0;
    const r126 = idx >= 126 && arr[idx - 126]?.close > 0 ? (c - arr[idx - 126].close) / arr[idx - 126].close : r63;
    const r189 = idx >= 189 && arr[idx - 189]?.close > 0 ? (c - arr[idx - 189].close) / arr[idx - 189].close : r126;
    const r252 = idx >= 252 && arr[idx - 252]?.close > 0 ? (c - arr[idx - 252].close) / arr[idx - 252].close : r189;
    return 0.4 * r63 + 0.2 * r126 + 0.2 * r189 + 0.2 * r252;
  };

  for (let i = 63; i < bars.length; i++) {
    const d = bars[i].timestamp.slice(0, 10);
    const bIdx = findBenchIdxOnOrBefore(d);
    if (bIdx === undefined || bIdx < 63) continue;
    const symScore = weightedRet(bars, i);
    const benchScore = weightedRet(benchmarkBars, bIdx);
    if (symScore === null || benchScore === null) continue;
    const excess = symScore - benchScore;
    // Logistic scaling: excess = 0 -> 50, +0.25 -> ~82, +0.50 -> ~94, -0.25 -> ~18
    const scaled = 100 / (1 + Math.exp(-6.0 * excess));
    out[i] = Math.max(1, Math.min(99, Math.round(scaled)));
  }

  return out;
}

export function computeLatestRsRating(
  bars: OHLCVBar[],
  benchmarkBars: OHLCVBar[]
): { rsRating: number | null; rel63dPct: number | null } {
  if (bars.length < 64 || benchmarkBars.length < 64) {
    return { rsRating: null, rel63dPct: null };
  }
  const series = computeRelativeStrengthSeries(bars, benchmarkBars);
  let latest: number | null = null;
  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i] !== null) {
      latest = series[i];
      break;
    }
  }
  const i = bars.length - 1;
  const b = benchmarkBars.length - 1;
  const sym63 = bars[i - 63]?.close > 0 ? ((bars[i].close - bars[i - 63].close) / bars[i - 63].close) * 100 : 0;
  const bench63 =
    benchmarkBars[b - 63]?.close > 0
      ? ((benchmarkBars[b].close - benchmarkBars[b - 63].close) / benchmarkBars[b - 63].close) * 100
      : 0;
  return {
    rsRating: latest,
    rel63dPct: Number((sym63 - bench63).toFixed(1)),
  };
}

export function validateOHLCVBars(
  symbol: string,
  timeframe: Timeframe,
  adjustment: AdjustmentType,
  bars: OHLCVBar[]
): DataQualityReport {
  const seen = new Set<string>();
  let duplicateBars = 0;
  let invalidOhlcBars = 0;
  let negativeVolumeBars = 0;
  let missingBars = 0;

  const sorted = [...bars].sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i];
    if (seen.has(b.timestamp)) duplicateBars++;
    seen.add(b.timestamp);

    const maxOC = Math.max(b.open, b.close);
    const minOC = Math.min(b.open, b.close);
    if (b.high < maxOC - 1e-6 || b.low > minOC + 1e-6 || b.high < b.low) {
      invalidOhlcBars++;
    }
    if (b.volume < 0) {
      negativeVolumeBars++;
    }
    if (timeframe === '1d' && i > 0) {
      const prev = new Date(sorted[i - 1].timestamp).getTime();
      const curr = new Date(b.timestamp).getTime();
      const dayGap = Math.round((curr - prev) / 86_400_000);
      // Crypto trades 24/7 (max expected gap = 1 day); equities allow weekends/3-day holidays (max = 4 days)
      const maxAllowedGap = isCryptoSymbol(symbol) ? 1 : 4;
      if (dayGap > maxAllowedGap) {
        missingBars += Math.max(0, dayGap - maxAllowedGap);
      }
    }
  }

  const warnings: string[] = [];
  if (duplicateBars > 0) warnings.push(`${duplicateBars} duplicate timestamp bar(s) detected.`);
  if (invalidOhlcBars > 0) warnings.push(`${invalidOhlcBars} bar(s) violate OHLC high/low bounds.`);
  if (negativeVolumeBars > 0) warnings.push(`${negativeVolumeBars} bar(s) contain negative volume.`);
  if (missingBars > 0) warnings.push(`${missingBars} unexpected calendar gap bar(s) detected.`);
  if (bars.length < 250 && timeframe === '1d') {
    warnings.push(`Limited history (${bars.length} daily bars): long-term regime stats may be noisy.`);
  }

  return {
    symbol,
    timeframe,
    adjustment,
    barCount: bars.length,
    startDate: sorted.length > 0 ? sorted[0].timestamp : null,
    endDate: sorted.length > 0 ? sorted[sorted.length - 1].timestamp : null,
    missingBars,
    duplicateBars,
    invalidOhlcBars,
    negativeVolumeBars,
    warnings,
    lastUpdated: new Date().toISOString(),
  };
}
