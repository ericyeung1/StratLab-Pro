import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_PORT = 3942;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
let tempDataDir = '';
let serverProc: ChildProcess | null = null;

async function waitForHealth(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch {
      // server still starting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for isolated ApexSwing Lab test server to boot');
}

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apexswing-api-test-'));
  serverProc = spawn(process.execPath, ['server.ts', '--port', String(TEST_PORT), '--host', '127.0.0.1'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DATA_DIR: tempDataDir,
      PORT: String(TEST_PORT),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForHealth();
});

after(async () => {
  if (serverProc && serverProc.exitCode === null) {
    const exitPromise = new Promise<number | null>((resolve) => {
      serverProc!.once('exit', (code) => resolve(code));
    });
    serverProc.kill('SIGTERM');
    await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 3000))]);
  }
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test('GET /api/health confirms DB connectivity and live trading locked off', async () => {
  const res = await fetch(`${BASE_URL}/api/health`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as any;
  assert.equal(body.ok, true);
  assert.equal(body.dbOk, true);
  assert.equal(body.liveTradingEnabled, false);
  assert.equal(typeof body.uptimeSec, 'number');
});

test('unknown API routes return JSON 404 and malformed JSON returns JSON 400', async () => {
  const nf = await fetch(`${BASE_URL}/api/does-not-exist`);
  assert.equal(nf.status, 404);
  const nfBody = (await nf.json()) as any;
  assert.ok(typeof nfBody.error === 'string' && nfBody.error.length > 0);

  const bad = await fetch(`${BASE_URL}/api/scanner/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{invalid-json',
  });
  assert.equal(bad.status, 400);
  const badBody = (await bad.json()) as any;
  assert.ok(badBody.error.includes('Malformed JSON'));
});

test('GET /api/dashboard returns SPY regime and data source provenance per symbol', async () => {
  const res = await fetch(`${BASE_URL}/api/dashboard`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as any;
  assert.ok(body.spyRegime && typeof body.spyRegime.label === 'string');
  assert.ok(Array.isArray(body.symbols) && body.symbols.length >= 4);
  assert.ok('provider' in body.symbols[0], 'Expected provider field on dashboard symbols');
  assert.ok(Array.isArray(body.strategies) && body.strategies.length >= 4);
});

test('paper orders lifecycle: stage, enrich mark-to-market, close to journal, and cleanup', async () => {
  const createRes = await fetch(`${BASE_URL}/api/paper-orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      symbol: 'SPY',
      direction: 'long',
      strategy_name: 'API Integration Test',
      entry_price: 520,
      shares: 10,
      stop_price: 500,
      target_price: 560,
      leverage_factor: 1,
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as any;
  assert.ok(typeof created.id === 'number');

  const listRes = await fetch(`${BASE_URL}/api/paper-orders`);
  assert.equal(listRes.status, 200);
  const list = (await listRes.json()) as any;
  assert.equal(list.liveTradingEnabled, false);
  const staged = list.orders.find((o: any) => o.id === created.id);
  assert.ok(staged, 'Newly staged paper order must appear in GET /api/paper-orders');
  assert.equal(typeof staged.unrealized_pnl, 'number');
  assert.equal(typeof staged.stop_risk_dollar, 'number');

  const closeRes = await fetch(`${BASE_URL}/api/paper-orders/${created.id}/close-to-journal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ exit_price: 550, notes: 'Closed in integration test', emotions: 'Disciplined' }),
  });
  assert.equal(closeRes.status, 200);
  const closed = (await closeRes.json()) as any;
  assert.equal(closed.ok, true);
  assert.equal(closed.realizedPnl, 300);
  assert.ok(typeof closed.journalTradeId === 'number');

  const delRes = await fetch(`${BASE_URL}/api/paper-orders/${created.id}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
});

test('portfolio combine preserves exact small starting capital and backup export strips webhook URL', async () => {
  const dash = (await (await fetch(`${BASE_URL}/api/dashboard`)).json()) as any;
  const strats = dash.strategies.slice(0, 3);
  const blendRes = await fetch(`${BASE_URL}/api/portfolio/combine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      allocations: strats.map((s: any) => ({ strategyId: s.id, weightPct: 33.3 })),
      startDate: '2023-01-03',
      endDate: '2025-12-31',
      initialCapital: 2000,
    }),
  });
  assert.equal(blendRes.status, 200);
  const blend = (await blendRes.json()) as any;
  const startEq = blend.result.equityCurve[0].blendedEquity;
  assert.ok(Math.abs(startEq - 2000) < 50, `Expected start equity ~2000, got ${startEq}`);

  const backupRes = await fetch(`${BASE_URL}/api/backup/export`);
  assert.equal(backupRes.status, 200);
  const backup = (await backupRes.json()) as any;
  assert.equal(backup.settings?.webhook_url ?? '', '');
  assert.ok(Array.isArray(backup.strategies) && backup.strategies.length >= 4);

  const restoreRes = await fetch(`${BASE_URL}/api/backup/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(backup),
  });
  assert.equal(restoreRes.status, 200);
  const restoreBody = (await restoreRes.json()) as any;
  assert.equal(restoreBody.ok, true);
});
