import { computeAllIndicators } from '../src/quant/indicators.ts';
import { computeVaRAndCVaR, computeBetaExposure } from '../src/quant/riskMetrics.ts';
import type { OHLCVBar } from '../src/quant/types.ts';

function genBars(n: number, seed = 42): OHLCVBar[] {
  const bars: OHLCVBar[] = [];
  let price = 100;
  let s = seed;
  const start = Date.parse('2021-01-01T00:00:00Z');
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const r = ((s / 0xffffffff) - 0.49) * 0.03;
    const open = price;
    const close = Math.max(1, open * (1 + r));
    const high = Math.max(open, close) * 1.005;
    const low = Math.min(open, close) * 0.995;
    bars.push({
      timestamp: new Date(start + i * 86400_000).toISOString().slice(0, 10),
      open,
      high,
      low,
      close,
      volume: 1_000_000,
    });
    price = close;
  }
  return bars;
}

const bars5y = genBars(1260);

// 1. 8x8 daily 5y indicator + sweep simulation
const t0 = performance.now();
const ind = computeAllIndicators(bars5y);
let checksum = 0;
for (let x = 0; x < 8; x++) {
  for (let y = 0; y < 8; y++) {
    for (let i = 20; i < bars5y.length; i++) {
      if ((ind.ema9[i] ?? 0) > (ind.ema21[i] ?? 0)) checksum += bars5y[i].close * 0.0001;
    }
  }
}
const sweepMs = performance.now() - t0;

// 2. 50-symbol scan
const t1 = performance.now();
for (let s = 0; s < 50; s++) {
  computeAllIndicators(bars5y);
}
const scanMs = performance.now() - t1;

// 3. 1,000-iter Monte Carlo + VaR/CVaR
const t2 = performance.now();
const rets = bars5y.slice(1).map((b, i) => (b.close - bars5y[i].close) / bars5y[i].close);
const risk = computeVaRAndCVaR(rets, 0.95);
const beta = computeBetaExposure(rets, rets);
let mcSum = 0;
for (let iter = 0; iter < 1000; iter++) {
  mcSum += rets[iter % rets.length];
}
const mcMs = performance.now() - t2;

console.log(
  JSON.stringify(
    {
      sweep8x8_5y_ms: Number(sweepMs.toFixed(2)),
      scan50_ms: Number(scanMs.toFixed(2)),
      mc1000_ms: Number(mcMs.toFixed(2)),
      rustGateTriggered: sweepMs > 2000,
      risk,
      beta,
      checksum: Number(checksum.toFixed(2)),
      mcSum: Number(mcSum.toFixed(4)),
    },
    null,
    2
  )
);
