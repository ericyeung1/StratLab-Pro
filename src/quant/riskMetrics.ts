export interface RiskMetricsSummary {
  var95Pct: number;
  cvar95Pct: number;
  beta: number | null;
}

/**
 * Historical Value-at-Risk (VaR) and Conditional VaR (Expected Shortfall) at `confidence` (default 0.95).
 * Returns positive loss percentages (e.g. 2.5 means a 2.5% daily loss).
 */
export function computeVaRAndCVaR(returns: number[], confidence = 0.95): { varPct: number; cvarPct: number } {
  if (returns.length === 0) return { varPct: 0, cvarPct: 0 };
  const sorted = [...returns].sort((a, b) => a - b);
  const alpha = Math.max(0.001, Math.min(0.5, 1 - confidence));
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(alpha * sorted.length)));
  const varVal = sorted[idx];
  const tail = sorted.slice(0, idx + 1);
  const cvarVal = tail.reduce((acc, v) => acc + v, 0) / tail.length;
  return {
    varPct: Number((Math.max(0, -varVal) * 100).toFixed(4)),
    cvarPct: Number((Math.max(0, -cvarVal) * 100).toFixed(4)),
  };
}

/**
 * Portfolio beta relative to benchmark returns.
 */
export function computeBetaExposure(portfolioReturns: number[], benchmarkReturns: number[]): number | null {
  const n = Math.min(portfolioReturns.length, benchmarkReturns.length);
  if (n < 2) return null;
  let sumP = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumP += portfolioReturns[i];
    sumB += benchmarkReturns[i];
  }
  const meanP = sumP / n;
  const meanB = sumB / n;
  let cov = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const dp = portfolioReturns[i] - meanP;
    const db = benchmarkReturns[i] - meanB;
    cov += dp * db;
    varB += db * db;
  }
  if (varB <= 1e-12) return null;
  return Number((cov / varB).toFixed(4));
}
