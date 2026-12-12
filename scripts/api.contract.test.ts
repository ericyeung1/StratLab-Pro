import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface TestServer {
  base: string;
  dir: string;
  proc: ChildProcess;
}

async function startServer(port: number, noAuth: boolean): Promise<TestServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratlab-contract-'));
  const proc = spawn(process.execPath, ['server.ts', '--port', String(port), '--host', '127.0.0.1'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: noAuth ? 'test' : 'production',
      LOCAL_NO_AUTH: noAuth ? 'true' : 'false',
      DATA_DIR: dir,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return { base, dir, proc };
    } catch {
      // still booting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill('SIGTERM');
  throw new Error(`Server on port ${port} did not become healthy`);
}

async function stopServer(s: TestServer | undefined): Promise<void> {
  if (!s) return;
  if (s.proc.exitCode === null) {
    const exited = new Promise((resolve) => s.proc.once('exit', resolve));
    s.proc.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  }
  fs.rmSync(s.dir, { recursive: true, force: true });
}

const json = { 'Content-Type': 'application/json' };
let secured: TestServer | undefined;
let open: TestServer | undefined;

before(async () => {
  secured = await startServer(3943, false);
  open = await startServer(3944, true);
});

after(async () => {
  await stopServer(secured);
  await stopServer(open);
});

test('protected routes return 401 without a valid token when LOCAL_NO_AUTH is off', async () => {
  const health = await fetch(`${secured!.base}/api/health`);
  assert.equal(health.status, 200);

  for (const p of ['/api/dashboard', '/api/symbols', '/api/strategies', '/api/auth/me']) {
    const res = await fetch(`${secured!.base}${p}`);
    assert.equal(res.status, 401, `${p} must require auth`);
  }

  const bad = await fetch(`${secured!.base}/api/dashboard`, { headers: { Authorization: 'Bearer not-a-real-token' } });
  assert.equal(bad.status, 401);
});

test('registration: first account bootstraps, later anonymous registration is rejected', async () => {
  const status = (await (await fetch(`${secured!.base}/api/auth/status`)).json()) as any;
  if (!status.hasUsers) {
    const first = await fetch(`${secured!.base}/api/auth/register`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ username: 'contract-admin', password: 'contract-pass-123' }),
    });
    assert.equal(first.status, 201);
    const firstBody = (await first.json()) as any;
    assert.equal(firstBody.user.role, 'admin');

    const me = await fetch(`${secured!.base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${firstBody.token}` },
    });
    assert.equal(me.status, 200);
  }

  const second = await fetch(`${secured!.base}/api/auth/register`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ username: 'contract-intruder', password: 'contract-pass-456' }),
  });
  assert.equal(second.status, 403);
});

test('generated bars are labelled SYNTHETIC, never as a provider', async () => {
  const add = await fetch(`${open!.base}/api/symbols`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ symbol: 'ZZTEST', name: 'Contract Test', asset_class: 'Equity', leverage_factor: 1, demoMode: true }),
  });
  assert.ok(add.status === 200 || add.status === 201);

  const list = (await (await fetch(`${open!.base}/api/symbols`)).json()) as any;
  const row = list.symbols.find((s: any) => s.symbol === 'ZZTEST');
  assert.ok(row, 'ZZTEST must be listed');
  assert.ok(String(row.provider).startsWith('SYNTHETIC'), `Unexpected provider label: ${row.provider}`);
  assert.equal(row.provenance_class, 'SYNTHETIC');
});

test('identical backtest requests produce identical reproducibility hashes', async () => {
  const strategies = (await (await fetch(`${open!.base}/api/strategies`)).json()) as any;
  const strat = strategies.strategies[0];
  assert.ok(strat, 'Expected a seeded strategy');

  const body = JSON.stringify({
    strategyId: strat.id,
    symbols: ['SPY'],
    startDate: '2023-01-03',
    endDate: '2025-12-31',
    initialCapital: 25000,
    commissionPerShare: 0,
    slippageBps: 5,
    seed: 42,
    allowDemoData: true,
  });

  const hashes: string[] = [];
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${open!.base}/api/backtests`, { method: 'POST', headers: json, body });
    assert.equal(res.status, 201);
    const out = (await res.json()) as any;
    assert.ok(typeof out.result?.reproducibilityHash === 'string' && out.result.reproducibilityHash.length > 0);
    hashes.push(out.result.reproducibilityHash);
  }
  assert.equal(hashes[0], hashes[1]);
  console.log(`[contract] baseline reproducibility hash: ${hashes[0]}`);
});
