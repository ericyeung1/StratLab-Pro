import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface ServerHandle {
  base: string;
  dir: string;
  proc: ChildProcess;
}

const jsonHeaders = { 'Content-Type': 'application/json' };

async function startServer(port: number): Promise<ServerHandle> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratlab-s03-'));
  const proc = spawn(process.execPath, ['server.ts', '--port', String(port), '--host', '127.0.0.1'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      LOCAL_NO_AUTH: 'true',
      DATA_DIR: dir,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`Server exited early (${proc.exitCode})`);
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return { base, dir, proc };
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  proc.kill('SIGTERM');
  throw new Error('Server failed to start');
}

async function stopServer(h: ServerHandle | undefined): Promise<void> {
  if (!h) return;
  if (h.proc.exitCode === null) {
    const done = new Promise((resolve) => h.proc.once('exit', resolve));
    h.proc.kill('SIGTERM');
    await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
  }
  fs.rmSync(h.dir, { recursive: true, force: true });
}

function buildFrozenCsv(): string {
  const rows = ['timestamp,open,high,low,close,volume'];
  let day = new Date(Date.UTC(2023, 0, 2));
  let bars = 0;
  let prevClose = 100;
  while (bars < 420) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) {
      const wave = Math.sin(bars / 8) * 14 + Math.cos(bars / 21) * 8 + bars * 0.12;
      const close = Number((100 + wave).toFixed(2));
      const open = Number((prevClose + (close - prevClose) * 0.3).toFixed(2));
      const high = Number((Math.max(open, close) + 2.2).toFixed(2));
      const low = Number((Math.min(open, close) - 2.0).toFixed(2));
      const volume = 2500000 + (bars % 7) * 350000;
      rows.push(`${day.toISOString().slice(0, 10)},${open},${high},${low},${close},${volume}`);
      prevClose = close;
      bars++;
    }
    day = new Date(day.getTime() + 86_400_000);
  }
  return rows.join('\n');
}

const FROZEN_REAL_STRATEGY_YAML = `strategy_id: char_frozen_real_v1
name: S03 Frozen Real CSV Strategy
thesis: Fixed characterization fixture for S03 refactor
direction: long
universe:
  - CHARFIX
timeframe: 1d
data_start: "2023-01-02"
data_end: "2025-12-31"

entry:
  require_all:
    - close_above_ema: 9
    - rsi_below: 55

exit:
  any_of:
    - rsi_above: 65
    - take_profit_pct: 12
    - time_stop_days: 15

risk:
  position_sizing: fixed_dollar_risk
  risk_per_trade: 250
  max_position_pct_equity: 25
  max_open_positions: 2
  stop_loss_pct: 8
  daily_loss_limit_pct: 3

costs:
  commission_per_share: 0.005
  slippage_bps: 5

validation:
  walk_forward:
    train_window: 540d
    test_window: 180d
    step: 90d
    mode: rolling
    purge_bars: 3
    embargo_bars: 2
  holdout:
    last_pct: 20
`;

// Exact frozen baseline recorded before S03 server split
const EXPECTED_REAL_CSV_DIGEST = 'a167b1f3b22cc1dadad14b2e396f0c3367771a8951a42175bcd36922998cbe6c';
const EXPECTED_REAL_FIXTURE = {
  reproducibilityHash: 'd7885c8b',
  provenanceClass: 'REAL',
  totalTrades: 8,
  finalEquity: 27150.52,
  netPnl: 2150.52,
  totalReturnPct: 8.6,
  sharpeRatio: 5.96,
  maxDrawdownPct: 0,
  profitFactor: 5,
  trades: [
    { id: 1, entryDate: '2023-03-06', exitDate: '2023-03-16', entryPrice: 91.78, exitPrice: 103.38, shares: 34, netPnl: 394.14, exitReason: 'RSI(14) > 65' },
    { id: 2, entryDate: '2023-05-09', exitDate: '2023-05-17', entryPrice: 94.3, exitPrice: 103.44, shares: 33, netPnl: 301.33, exitReason: 'RSI(14) > 65' },
    { id: 3, entryDate: '2023-07-21', exitDate: '2023-07-31', entryPrice: 112.85, exitPrice: 120.68, shares: 27, netPnl: 211.23, exitReason: 'RSI(14) > 65' },
    { id: 4, entryDate: '2023-09-29', exitDate: '2023-10-11', entryPrice: 103.91, exitPrice: 116.62, shares: 30, netPnl: 380.99, exitReason: 'RSI(14) > 65' },
    { id: 5, entryDate: '2023-12-06', exitDate: '2023-12-13', entryPrice: 119.53, exitPrice: 126.63, shares: 26, netPnl: 184.26, exitReason: 'RSI(14) > 65' },
    { id: 6, entryDate: '2024-02-20', exitDate: '2024-03-01', entryPrice: 126.2, exitPrice: 136.88, shares: 24, netPnl: 256.04, exitReason: 'RSI(14) > 65' },
    { id: 7, entryDate: '2024-04-26', exitDate: '2024-05-06', entryPrice: 122.58, exitPrice: 132.64, shares: 25, netPnl: 251.31, exitReason: 'RSI(14) > 65' },
    { id: 8, entryDate: '2024-07-05', exitDate: '2024-07-15', entryPrice: 142.73, exitPrice: 150.89, shares: 21, netPnl: 171.22, exitReason: 'RSI(14) > 65' },
  ],
};

const EXPECTED_SEEDED_FIXTURE = {
  strategyKey: 'soxl_stoch_macd_v1',
  reproducibilityHash: '86df3ca2',
  provenanceClass: 'SYNTHETIC',
  totalTrades: 34,
  finalEquity: 26590.16,
  netPnl: 1590.16,
  totalReturnPct: 6.36,
  sharpeRatio: 0.7,
  maxDrawdownPct: 4.13,
  profitFactor: 1.79,
  firstTrade: {
    symbol: 'SOXL',
    entryDate: '2022-01-12',
    exitDate: '2022-01-17',
    entryPrice: 18.07,
    exitPrice: 16.25,
    shares: 138,
    netPnl: -251.85,
    exitReason: 'Stop Loss',
  },
  lastTrade: {
    symbol: 'QQQ',
    entryDate: '2025-09-01',
    exitDate: '2025-09-23',
    entryPrice: 475.54,
    exitPrice: 478.85,
    shares: 5,
    netPnl: 16.51,
    exitReason: 'Time Stop (15d)',
  },
};

let srv: ServerHandle | undefined;

before(async () => {
  srv = await startServer(3975);
});

after(async () => {
  await stopServer(srv);
});

test('S03.1: Frozen REAL CSV dataset + strategy produces exact metrics, trades, and reproducibility hash', async () => {
  const impRes = await fetch(`${srv!.base}/api/data/import-csv`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      symbol: 'CHARFIX',
      timeframe: '1d',
      adjustment: 'forward',
      csvText: buildFrozenCsv(),
    }),
  });
  assert.equal(impRes.status, 200);
  const imp = (await impRes.json()) as any;
  assert.equal(imp.provenanceClass, 'REAL');
  assert.equal(imp.contentDigest, EXPECTED_REAL_CSV_DIGEST);

  const stratRes = await fetch(`${srv!.base}/api/strategies`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      name: 'S03 Frozen Real CSV Strategy',
      thesis: 'Fixed characterization fixture for S03 refactor',
      specYaml: FROZEN_REAL_STRATEGY_YAML,
    }),
  });
  assert.equal(stratRes.status, 201);
  const strat = (await stratRes.json()) as any;

  const btRes = await fetch(`${srv!.base}/api/backtests`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      strategyId: strat.id,
      symbols: ['CHARFIX'],
      startDate: '2023-01-02',
      endDate: '2025-12-31',
      initialCapital: 25000,
      commissionPerShare: 0.005,
      slippageBps: 5,
      seed: 42,
    }),
  });
  assert.equal(btRes.status, 201);
  const bt = (await btRes.json()) as any;
  assert.equal(bt.provenanceClass, EXPECTED_REAL_FIXTURE.provenanceClass);
  assert.equal(bt.isDemoRun, false);
  assert.equal(bt.result.reproducibilityHash, EXPECTED_REAL_FIXTURE.reproducibilityHash);
  assert.equal(bt.result.metrics.totalTrades, EXPECTED_REAL_FIXTURE.totalTrades);
  assert.equal(bt.result.metrics.finalEquity, EXPECTED_REAL_FIXTURE.finalEquity);
  assert.equal(bt.result.metrics.netPnl, EXPECTED_REAL_FIXTURE.netPnl);
  assert.equal(bt.result.metrics.totalReturnPct, EXPECTED_REAL_FIXTURE.totalReturnPct);
  assert.equal(bt.result.metrics.sharpeRatio, EXPECTED_REAL_FIXTURE.sharpeRatio);
  assert.equal(bt.result.metrics.maxDrawdownPct, EXPECTED_REAL_FIXTURE.maxDrawdownPct);
  assert.equal(bt.result.metrics.profitFactor, EXPECTED_REAL_FIXTURE.profitFactor);

  const actualTrades = bt.result.trades.map((t: any) => ({
    id: t.id,
    entryDate: t.entryDate,
    exitDate: t.exitDate,
    entryPrice: t.entryPrice,
    exitPrice: t.exitPrice,
    shares: t.shares,
    netPnl: t.netPnl,
    exitReason: t.exitReason,
  }));
  assert.deepEqual(actualTrades, EXPECTED_REAL_FIXTURE.trades);
});

test('S03.2: Frozen seeded SOXL+QQQ strategy produces exact 34-trade baseline & reproducibility hash', async () => {
  const strats = (await (await fetch(`${srv!.base}/api/strategies`)).json()) as any;
  const dailyStrat = strats.strategies.find((s: any) => s.strategy_key === EXPECTED_SEEDED_FIXTURE.strategyKey);
  assert.ok(dailyStrat, `Expected seeded strategy ${EXPECTED_SEEDED_FIXTURE.strategyKey}`);

  const btRes = await fetch(`${srv!.base}/api/backtests`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      strategyId: dailyStrat.id,
      symbols: ['SOXL', 'QQQ'],
      startDate: '2022-01-03',
      endDate: '2025-12-31',
      initialCapital: 25000,
      commissionPerShare: 0.005,
      slippageBps: 5,
      seed: 42,
      allowDemoData: true,
    }),
  });
  assert.equal(btRes.status, 201);
  const bt = (await btRes.json()) as any;
  assert.equal(bt.provenanceClass, EXPECTED_SEEDED_FIXTURE.provenanceClass);
  assert.equal(bt.result.reproducibilityHash, EXPECTED_SEEDED_FIXTURE.reproducibilityHash);
  assert.equal(bt.result.metrics.totalTrades, EXPECTED_SEEDED_FIXTURE.totalTrades);
  assert.equal(bt.result.metrics.finalEquity, EXPECTED_SEEDED_FIXTURE.finalEquity);
  assert.equal(bt.result.metrics.netPnl, EXPECTED_SEEDED_FIXTURE.netPnl);
  assert.equal(bt.result.metrics.totalReturnPct, EXPECTED_SEEDED_FIXTURE.totalReturnPct);
  assert.equal(bt.result.metrics.sharpeRatio, EXPECTED_SEEDED_FIXTURE.sharpeRatio);
  assert.equal(bt.result.metrics.maxDrawdownPct, EXPECTED_SEEDED_FIXTURE.maxDrawdownPct);
  assert.equal(bt.result.metrics.profitFactor, EXPECTED_SEEDED_FIXTURE.profitFactor);

  const first = bt.result.trades[0];
  const last = bt.result.trades[bt.result.trades.length - 1];
  assert.deepEqual(
    {
      symbol: first.symbol,
      entryDate: first.entryDate,
      exitDate: first.exitDate,
      entryPrice: first.entryPrice,
      exitPrice: first.exitPrice,
      shares: first.shares,
      netPnl: first.netPnl,
      exitReason: first.exitReason,
    },
    EXPECTED_SEEDED_FIXTURE.firstTrade
  );
  assert.deepEqual(
    {
      symbol: last.symbol,
      entryDate: last.entryDate,
      exitDate: last.exitDate,
      entryPrice: last.entryPrice,
      exitPrice: last.exitPrice,
      shares: last.shares,
      netPnl: last.netPnl,
      exitReason: last.exitReason,
    },
    EXPECTED_SEEDED_FIXTURE.lastTrade
  );
});

test('S03.3: Core route paths and response shapes remain intact across all router domains', async () => {
  const routes: Array<{ path: string; keys: string[] }> = [
    { path: '/api/health', keys: ['ok', 'dbOk', 'liveTradingEnabled', 'uptimeSec'] },
    { path: '/api/dashboard', keys: ['moomoo', 'symbols', 'recentBacktests', 'strategies', 'spyRegime', 'portfolioRisk'] },
    { path: '/api/symbols', keys: ['symbols'] },
    { path: '/api/strategies', keys: ['strategies'] },
    { path: '/api/backtests', keys: ['backtests'] },
    { path: '/api/optimizations', keys: ['optimizations'] },
    { path: '/api/validations', keys: ['validations'] },
    { path: '/api/jobs', keys: ['jobs'] },
    { path: '/api/journal/trades', keys: ['trades', 'summary'] },
    { path: '/api/journal/summary', keys: ['totalTrades', 'winRatePct', 'weeklySummary'] },
    { path: '/api/earnings', keys: ['earnings'] },
    { path: '/api/paper-orders', keys: ['orders', 'liveTradingEnabled'] },
    { path: '/api/ai/providers', keys: ['providers'] },
    { path: '/api/ai/threads', keys: ['threads'] },
    { path: '/api/moomoo/status', keys: ['connected'] },
    { path: '/api/settings', keys: ['settings', 'moomoo', 'aiProviders'] },
    { path: '/api/audit-logs', keys: ['logs'] },
    { path: '/api/smart-money/wallets', keys: ['wallets'] },
  ];
  for (const r of routes) {
    const res = await fetch(`${srv!.base}${r.path}`);
    assert.equal(res.status, 200, `Expected 200 on GET ${r.path}, got ${res.status}`);
    const body = (await res.json()) as Record<string, unknown>;
    for (const k of r.keys) {
      assert.ok(k in body, `Expected key "${k}" in response from GET ${r.path}`);
    }
  }
});

test('S03.4: Exported createApp() factory serves HTTP requests in-process with identical auth, 404, and JSON error contracts', async () => {
  const http = await import('node:http');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratlab-s03-factory-'));
  const prevDbPath = process.env.DB_PATH;
  const prevLocalNoAuth = process.env.LOCAL_NO_AUTH;
  process.env.DB_PATH = path.join(tmpDir, 'factory.db');
  delete process.env.LOCAL_NO_AUTH;

  let server: import('node:http').Server | undefined;
  try {
    const { createApp } = await import('../server/app.ts');
    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const base = `http://127.0.0.1:${addr.port}`;

    // Health succeeds
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as any;
    assert.equal(health.ok, true);
    assert.equal(health.liveTradingEnabled, false);

    // Fail-closed auth when LOCAL_NO_AUTH is unset
    const unauthRes = await fetch(`${base}/api/strategies`);
    assert.equal(unauthRes.status, 401);

    // Clean JSON 404 on unknown API route
    const notFoundRes = await fetch(`${base}/api/does-not-exist-s03`);
    assert.equal(notFoundRes.status, 404);
    const nf = (await notFoundRes.json()) as any;
    assert.ok(typeof nf.error === 'string');

    // Clean JSON 400 on malformed JSON body via globalErrorHandler
    const badJsonRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJsonRes.status, 400);
    const badJson = (await badJsonRes.json()) as any;
    assert.match(badJson.error, /Malformed JSON/i);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    try {
      const { db } = await import('../server/db.ts');
      db.close();
    } catch {
      // ignore
    }
    if (prevDbPath === undefined) delete process.env.DB_PATH;
    else process.env.DB_PATH = prevDbPath;
    if (prevLocalNoAuth === undefined) delete process.env.LOCAL_NO_AUTH;
    else process.env.LOCAL_NO_AUTH = prevLocalNoAuth;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

