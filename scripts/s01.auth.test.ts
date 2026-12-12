import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';

interface ServerHandle {
  base: string;
  dir: string;
  proc: ChildProcess;
}

const jsonHeaders = { 'Content-Type': 'application/json' };

async function startServer(port: number, envOverrides: Record<string, string>): Promise<ServerHandle> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratlab-s01-'));
  const proc = spawn(process.execPath, ['server.ts', '--port', String(port), '--host', '127.0.0.1'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      LOCAL_NO_AUTH: 'false',
      DATA_DIR: dir,
      PORT: String(port),
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Server exited early with code ${proc.exitCode}`);
    }
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return { base, dir, proc };
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  proc.kill('SIGTERM');
  throw new Error(`Server on port ${port} failed to become healthy`);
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

let srv: ServerHandle | undefined;
let adminToken = '';
let userAToken = '';
let userBToken = '';

before(async () => {
  srv = await startServer(3951, { NODE_ENV: 'production', LOCAL_NO_AUTH: 'false' });
});

after(async () => {
  await stopServer(srv);
});

test('S01.1: LOCAL_NO_AUTH=true is strictly refused when NODE_ENV=production', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratlab-s01-prod-noauth-'));
  try {
    const proc = spawn(process.execPath, ['server.ts', '--port', '3952', '--host', '127.0.0.1'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        LOCAL_NO_AUTH: 'true',
        DATA_DIR: dir,
        PORT: '3952',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    proc.stderr?.on('data', (c) => {
      stderr += c.toString();
    });
    const exitCode = await new Promise<number | null>((resolve) => {
      const t = setTimeout(() => {
        proc.kill('SIGTERM');
        resolve(null);
      }, 4000);
      proc.once('exit', (code) => {
        clearTimeout(t);
        resolve(code);
      });
    });
    assert.notEqual(exitCode, null, 'Server MUST exit immediately when LOCAL_NO_AUTH=true in production');
    assert.notEqual(exitCode, 0, 'Server MUST exit with non-zero code');
    assert.match(stderr, /LOCAL_NO_AUTH/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S01.2: Absent, malformed, expired, and revoked tokens are rejected with 401 across read & write methods', async () => {
  // Absent token across GET, POST, PUT, PATCH, DELETE
  const writeProbes: Array<[string, string, unknown?]> = [
    ['GET', '/api/strategies'],
    ['POST', '/api/strategies', { name: 'Unauth', thesis: 'x', spec_yaml: '' }],
    ['PUT', '/api/strategies/1', { name: 'Unauth' }],
    ['DELETE', '/api/strategies/1'],
    ['POST', '/api/backtests', { strategyId: 1 }],
    ['POST', '/api/paper-orders', { symbol: 'SPY', entry_price: 100, shares: 1, stop_price: 90 }],
    ['PATCH', '/api/paper-orders/1', { stop_price: 95 }],
    ['DELETE', '/api/paper-orders/1'],
    ['PUT', '/api/settings', { default_initial_capital: 10000 }],
    ['GET', '/api/backup/export'],
    ['POST', '/api/backup/restore', {}],
  ];

  for (const [method, urlPath, body] of writeProbes) {
    const res = await fetch(`${srv!.base}${urlPath}`, {
      method,
      headers: body ? jsonHeaders : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.status, 401, `${method} ${urlPath} must return 401 without token`);
  }

  // Malformed Authorization headers
  for (const hdr of ['Basic dXNlcjpwYXNz', 'Bearer ', 'Bearer malformed-token-xyz', 'Token abc']) {
    const res = await fetch(`${srv!.base}/api/strategies`, { headers: { Authorization: hdr } });
    assert.equal(res.status, 401, `Malformed header "${hdr}" must return 401`);
  }

  // Bootstrap first admin account
  const bootRes = await fetch(`${srv!.base}/api/auth/register`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ username: 's01_admin', password: 'AdminPassword!123' }),
  });
  assert.equal(bootRes.status, 201);
  const boot = (await bootRes.json()) as any;
  assert.equal(boot.user.role, 'admin');
  adminToken = boot.token;

  // Expired token inserted directly into DB
  const expiredRaw = 'expired-token-' + crypto.randomBytes(16).toString('hex');
  const expiredHash = crypto.createHash('sha256').update(expiredRaw).digest('hex');
  const db = new Database(path.join(srv!.dir, 'swing_lab.db'));
  db.prepare(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`
  ).run('sess-expired', boot.user.id, expiredHash, '2020-01-01T00:00:00.000Z');
  db.close();

  const expRes = await fetch(`${srv!.base}/api/auth/me`, {
    headers: { Authorization: `Bearer ${expiredRaw}` },
  });
  assert.equal(expRes.status, 401, 'Expired token must return 401');

  // Revoked token (logout invalidates token immediately)
  const loginRes = await fetch(`${srv!.base}/api/auth/login`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ username: 's01_admin', password: 'AdminPassword!123' }),
  });
  assert.equal(loginRes.status, 200);
  const tempToken = ((await loginRes.json()) as any).token;

  const logoutRes = await fetch(`${srv!.base}/api/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tempToken}` },
  });
  assert.equal(logoutRes.status, 200);

  const afterRevoke = await fetch(`${srv!.base}/api/auth/me`, {
    headers: { Authorization: `Bearer ${tempToken}` },
  });
  assert.equal(afterRevoke.status, 401, 'Revoked token must return 401 after logout');
});

test('S01.3: Registration disabled in single-user mode after first admin; explicit admin-only registration when multi-user enabled', async () => {
  // Single-user mode is ON by default -> even admin cannot register a second account
  const blockedSingle = await fetch(`${srv!.base}/api/auth/register`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ username: 'researcher_a', password: 'Password!12345' }),
  });
  assert.equal(blockedSingle.status, 403, 'Single-user mode must disable further registration even for admin');

  // Switch workspace to multi-user mode as admin
  const enableMulti = await fetch(`${srv!.base}/api/settings`, {
    method: 'PUT',
    headers: { ...jsonHeaders, Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ single_user_mode: false }),
  });
  assert.equal(enableMulti.status, 200);

  // Anonymous signup still rejected
  const anonSignup = await fetch(`${srv!.base}/api/auth/register`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ username: 'anon_user', password: 'Password!12345' }),
  });
  assert.ok(anonSignup.status === 401 || anonSignup.status === 403);

  // Admin creates researcher A and researcher B
  const createA = await fetch(`${srv!.base}/api/auth/register`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ username: 'researcher_a', password: 'Password!12345' }),
  });
  assert.equal(createA.status, 201);
  const bodyA = (await createA.json()) as any;
  assert.equal(bodyA.user.role, 'researcher');
  userAToken = bodyA.token;

  const createB = await fetch(`${srv!.base}/api/auth/register`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ username: 'researcher_b', password: 'Password!12345' }),
  });
  assert.equal(createB.status, 201);
  userBToken = ((await createB.json()) as any).token;

  // Researcher A cannot create another user (wrong role)
  const researcherReg = await fetch(`${srv!.base}/api/auth/register`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${userAToken}` },
    body: JSON.stringify({ username: 'researcher_c', password: 'Password!12345' }),
  });
  assert.equal(researcherReg.status, 403, 'Non-admin must not register new users');
});

test('S01.4: Object-level ownership & role checks block wrong user and wrong role across strategies, runs, exports, and admin routes', async () => {
  // Wrong role: researcher cannot modify settings, export/restore backups, read audit logs, or delete symbols
  const adminOnlyChecks: Array<[string, string, unknown?]> = [
    ['PUT', '/api/settings', { default_initial_capital: 99999 }],
    ['GET', '/api/backup/export'],
    ['POST', '/api/backup/restore', { strategies: [] }],
    ['GET', '/api/audit-logs'],
    ['DELETE', '/api/symbols/TSLA'],
  ];
  for (const [method, urlPath, body] of adminOnlyChecks) {
    const res = await fetch(`${srv!.base}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${userAToken}`,
        ...(body ? jsonHeaders : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.status, 403, `Researcher must get 403 on admin route ${method} ${urlPath}`);
  }

  // User A creates a private strategy, a paper order, a journal trade, and runs a backtest
  const stratYaml = `strategy_id: user_a_private_strat
name: User A Private Strategy
thesis: Private research test
direction: long
universe: [SPY]
timeframe: 1d
data_start: "2023-01-03"
data_end: "2025-12-31"
entry:
  require_all:
    - rsi_below: 45
exit:
  any_of:
    - rsi_above: 65
    - time_stop_days: 15
risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 25
  max_open_positions: 3
  stop_loss_pct: 5
  daily_loss_limit_pct: 3
costs:
  commission_per_share: 0.005
  commission_bps: 0
  slippage_bps: 5
validation:
  walk_forward:
    train_window: "540d"
    test_window: "180d"
    step: "90d"
    mode: rolling
    purge_bars: 2
    embargo_bars: 2
  holdout:
    last_pct: 20
`;

  const stratRes = await fetch(`${srv!.base}/api/strategies`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${userAToken}` },
    body: JSON.stringify({ name: 'User A Private Strategy', thesis: 'Private', specYaml: stratYaml }),
  });
  assert.equal(stratRes.status, 201);
  const stratId = ((await stratRes.json()) as any).id;

  // User A imports a private CSV dataset
  const csvBars = [
    'timestamp,open,high,low,close,volume',
    '2025-01-02,100,102,99,101,100000',
    '2025-01-03,101,103,100,102,110000',
    '2025-01-06,102,105,101,104,120000',
    '2025-01-07,104,106,103,105,130000',
    '2025-01-08,105,107,104,106,140000',
  ].join('\n');
  const impRes = await fetch(`${srv!.base}/api/data/import-csv`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${userAToken}` },
    body: JSON.stringify({ symbol: 'PRIVA', timeframe: '1d', adjustment: 'forward', csvText: csvBars }),
  });
  assert.equal(impRes.status, 200);

  const btRes = await fetch(`${srv!.base}/api/backtests`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${userAToken}` },
    body: JSON.stringify({
      strategyId: stratId,
      symbols: ['SPY'],
      startDate: '2023-01-03',
      endDate: '2025-12-31',
      initialCapital: 25000,
      commissionPerShare: 0.005,
      slippageBps: 5,
      seed: 42,
      allowDemoData: true,
    }),
  });
  assert.equal(btRes.status, 201);
  const btId = ((await btRes.json()) as any).id;

  const paperRes = await fetch(`${srv!.base}/api/paper-orders`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${userAToken}` },
    body: JSON.stringify({
      symbol: 'SPY',
      direction: 'long',
      strategy_name: 'User A Private Strategy',
      entry_price: 500,
      shares: 5,
      stop_price: 480,
    }),
  });
  assert.equal(paperRes.status, 201);
  const paperId = ((await paperRes.json()) as any).id;

  const journalRes = await fetch(`${srv!.base}/api/journal/trades`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${userAToken}` },
    body: JSON.stringify({
      symbol: 'SPY',
      direction: 'long',
      entry_time: '2026-10-01 09:30',
      planned_entry: 500,
      actual_entry: 500,
      planned_qty: 5,
      actual_qty: 5,
      stop_price: 480,
    }),
  });
  assert.equal(journalRes.status, 201);
  const journalId = ((await journalRes.json()) as any).id;

  // User B MUST receive 403 on User A's private strategy, dataset export, backtest, trades export, paper order, and journal entry
  const wrongUserChecks: Array<[string, string, unknown?]> = [
    ['GET', `/api/strategies/${stratId}`],
    ['PUT', `/api/strategies/${stratId}`, { name: 'Hijacked' }],
    ['DELETE', `/api/strategies/${stratId}`],
    ['POST', `/api/strategies/${stratId}/versions`, { specYaml: stratYaml, changeNotes: 'hijack' }],
    ['POST', `/api/backtests`, { strategyId: stratId, symbols: ['SPY'], startDate: '2023-01-03', endDate: '2025-12-31' }],
    ['GET', `/api/backtests/${btId}`],
    ['GET', `/api/backtests/${btId}/trades`],
    ['GET', `/api/backtests/${btId}/trades?format=csv`],
    ['GET', `/api/data/export-csv?symbol=PRIVA&timeframe=1d&adjustment=forward`],
    ['PATCH', `/api/paper-orders/${paperId}`, { stop_price: 450 }],
    ['DELETE', `/api/paper-orders/${paperId}`],
    ['PUT', `/api/journal/trades/${journalId}`, { symbol: 'SPY', direction: 'long', entry_time: '2026-10-01 09:30', planned_entry: 500, actual_entry: 500, planned_qty: 5, actual_qty: 5, stop_price: 480, notes: 'hijack' }],
    ['DELETE', `/api/journal/trades/${journalId}`],
  ];

  for (const [method, urlPath, body] of wrongUserChecks) {
    const res = await fetch(`${srv!.base}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${userBToken}`,
        ...(body ? jsonHeaders : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.status, 403, `Wrong user B must get 403 on ${method} ${urlPath}, got ${res.status}`);
  }

  // User A can export own backtest trades as CSV and own dataset as CSV
  const ownCsv = await fetch(`${srv!.base}/api/backtests/${btId}/trades?format=csv`, {
    headers: { Authorization: `Bearer ${userAToken}` },
  });
  assert.equal(ownCsv.status, 200);
  assert.match(ownCsv.headers.get('content-type') || '', /text\/csv/i);

  const ownDatasetCsv = await fetch(`${srv!.base}/api/data/export-csv?symbol=PRIVA&timeframe=1d&adjustment=forward`, {
    headers: { Authorization: `Bearer ${userAToken}` },
  });
  assert.equal(ownDatasetCsv.status, 200);

  // User B's list endpoints must NOT leak User A's private backtest or paper order
  const listBtB = (await (await fetch(`${srv!.base}/api/backtests`, { headers: { Authorization: `Bearer ${userBToken}` } })).json()) as any;
  assert.ok(!listBtB.backtests.some((r: any) => r.id === btId), 'User B must not see User A backtest in list');

  // Admin can still access User A's resources
  const adminRead = await fetch(`${srv!.base}/api/backtests/${btId}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminRead.status, 200);
});

test('S01.5: LOCAL_NO_AUTH=true refuses non-loopback host binding even in non-production', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratlab-s01-nonloop-'));
  try {
    const proc = spawn(process.execPath, ['server.ts', '--port', '3953', '--host', '0.0.0.0'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        LOCAL_NO_AUTH: 'true',
        DATA_DIR: dir,
        PORT: '3953',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    proc.stderr?.on('data', (c) => {
      stderr += c.toString();
    });
    const exitCode = await new Promise<number | null>((resolve) => {
      const t = setTimeout(() => {
        proc.kill('SIGTERM');
        resolve(null);
      }, 4000);
      proc.once('exit', (code) => {
        clearTimeout(t);
        resolve(code);
      });
    });
    assert.notEqual(exitCode, null, 'Server must exit when LOCAL_NO_AUTH=true is combined with non-loopback host');
    assert.notEqual(exitCode, 0);
    assert.match(stderr, /loopback|LOCAL_NO_AUTH/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
