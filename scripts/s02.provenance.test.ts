import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

interface ServerHandle {
  base: string;
  dir: string;
  proc: ChildProcess;
}

const jsonHeaders = { 'Content-Type': 'application/json' };

async function startServer(port: number): Promise<ServerHandle> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratlab-s02-'));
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

let srv: ServerHandle | undefined;

before(async () => {
  srv = await startServer(3961);
});

after(async () => {
  await stopServer(srv);
});

test('S02.1: POST /api/symbols never silently generates synthetic bars unless explicit demoMode is true', async () => {
  const addReal = await fetch(`${srv!.base}/api/symbols`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ symbol: 'NOSYNTH', name: 'No Synthetic Test', asset_class: 'Equity', leverage_factor: 1 }),
  });
  assert.equal(addReal.status, 201);
  const bodyReal = (await addReal.json()) as any;
  assert.equal(bodyReal.barCount, 0, 'Adding a symbol must not silently generate synthetic bars');

  const statusRes = await fetch(`${srv!.base}/api/data/status/NOSYNTH`);
  assert.equal(statusRes.status, 200);
  const statusBody = (await statusRes.json()) as any;
  assert.equal(statusBody.datasets.length, 0, 'No synthetic dataset should be created implicitly');

  // Explicit demoMode: true generates clearly labelled, quarantined SYNTHETIC bars with digest
  const addDemo = await fetch(`${srv!.base}/api/symbols`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      symbol: 'DEMOSYM',
      name: 'Demo Symbol',
      asset_class: 'Equity',
      leverage_factor: 1,
      demoMode: true,
    }),
  });
  assert.equal(addDemo.status, 201);
  const bodyDemo = (await addDemo.json()) as any;
  assert.ok(bodyDemo.barCount > 100);
  assert.equal(bodyDemo.provenanceClass, 'SYNTHETIC');

  const demoStatus = (await (await fetch(`${srv!.base}/api/data/status/DEMOSYM`)).json()) as any;
  assert.equal(demoStatus.datasets[0].provenance_class, 'SYNTHETIC');
  assert.equal(demoStatus.datasets[0].is_quarantined, 1);
  assert.match(String(demoStatus.datasets[0].content_digest || ''), /^[a-f0-9]{64}$/);
  assert.ok(Boolean(demoStatus.datasets[0].retrieved_at));
});

test('S02.2: POST /api/data/download fails cleanly (503) instead of falling back to synthetic bars; CSV import records REAL provenance', async () => {
  const dlMoomoo = await fetch(`${srv!.base}/api/data/download`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      symbol: 'NOSYNTH',
      timeframe: '1d',
      adjustment: 'forward',
      provider: 'moomoo',
    }),
  });
  assert.equal(dlMoomoo.status, 503, 'Unavailable moomoo provider must return 503 instead of fabricating synthetic bars');

  // CSV import stores REAL provenance with content digest & unquarantined
  const rows = ['timestamp,open,high,low,close,volume'];
  let price = 100;
  for (let i = 0; i < 90; i++) {
    const dt = new Date(Date.UTC(2025, 0, 2 + i));
    if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
    const dStr = dt.toISOString().slice(0, 10);
    price = Number((price + (i % 3 === 0 ? -1.2 : 1.1)).toFixed(2));
    rows.push(`${dStr},${price},${(price + 1.5).toFixed(2)},${(price - 1.5).toFixed(2)},${(price + 0.4).toFixed(2)},1500000`);
  }
  const impRes = await fetch(`${srv!.base}/api/data/import-csv`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      symbol: 'REALCSV',
      timeframe: '1d',
      adjustment: 'forward',
      csvText: rows.join('\n'),
    }),
  });
  assert.equal(impRes.status, 200);
  const impBody = (await impRes.json()) as any;
  assert.equal(impBody.provenanceClass, 'REAL');
  assert.match(String(impBody.contentDigest || ''), /^[a-f0-9]{64}$/);

  // Export CSV includes provenance metadata header
  const expRes = await fetch(`${srv!.base}/api/data/export-csv?symbol=REALCSV&timeframe=1d&adjustment=forward`);
  assert.equal(expRes.status, 200);
  assert.equal(expRes.headers.get('x-data-provenance'), 'REAL');
  const csvText = await expRes.text();
  assert.match(csvText, /provenance_class=REAL/);
});

test('S02.3: Backtests, optimizations, and validations block SYNTHETIC/UNKNOWN data with 422 unless allowDemoData is true', async () => {
  const stratList = (await (await fetch(`${srv!.base}/api/strategies`)).json()) as any;
  const strat = stratList.strategies[0];
  assert.ok(strat);

  // Seeded SPY bars are SYNTHETIC/quarantined -> backtest MUST be blocked without allowDemoData
  const blockedBt = await fetch(`${srv!.base}/api/backtests`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      strategyId: strat.id,
      symbols: ['SPY'],
      startDate: '2023-01-03',
      endDate: '2025-12-31',
      initialCapital: 25000,
    }),
  });
  assert.equal(blockedBt.status, 422, 'Backtest on synthetic/quarantined SPY must be blocked with 422');
  const blockedBody = (await blockedBt.json()) as any;
  assert.match(String(blockedBody.error || ''), /demo|synthetic|quarantin/i);
  assert.ok(Array.isArray(blockedBody.blockedDatasets) && blockedBody.blockedDatasets.length >= 1);

  // Optimization also blocked with 422
  const blockedOpt = await fetch(`${srv!.base}/api/optimizations`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      strategyId: strat.id,
      symbols: ['SPY'],
      startDate: '2023-01-03',
      endDate: '2025-12-31',
      paramXName: 'stop_loss_pct',
      xValues: [4, 6],
      paramYName: 'rsi_below',
      yValues: [35, 45],
    }),
  });
  assert.equal(blockedOpt.status, 422, 'Optimization on synthetic/quarantined SPY must be blocked with 422');

  // Validation also blocked with 422
  const blockedVal = await fetch(`${srv!.base}/api/validations`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      strategyId: strat.id,
      symbols: ['SPY'],
      startDate: '2022-01-03',
      endDate: '2025-12-31',
    }),
  });
  assert.equal(blockedVal.status, 422, 'Validation on synthetic/quarantined SPY must be blocked with 422');

  // With explicit allowDemoData: true, backtest succeeds and labels provenance clearly
  const demoBt = await fetch(`${srv!.base}/api/backtests`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      strategyId: strat.id,
      symbols: ['SPY'],
      startDate: '2023-01-03',
      endDate: '2025-12-31',
      initialCapital: 25000,
      allowDemoData: true,
    }),
  });
  assert.equal(demoBt.status, 201);
  const demoBody = (await demoBt.json()) as any;
  assert.equal(demoBody.isDemoRun, true);
  assert.equal(demoBody.provenanceClass, 'SYNTHETIC');
  assert.ok(demoBody.provenanceWarning.length > 0);

  // GET /api/backtests/:id and CSV trades export carry provenance label
  const detailRes = await fetch(`${srv!.base}/api/backtests/${demoBody.id}`);
  assert.equal(detailRes.status, 200);
  const detail = (await detailRes.json()) as any;
  assert.equal(detail.provenanceClass, 'SYNTHETIC');
  assert.equal(detail.isDemoRun, true);

  const tradesCsvRes = await fetch(`${srv!.base}/api/backtests/${demoBody.id}/trades?format=csv`);
  assert.equal(tradesCsvRes.status, 200);
  assert.equal(tradesCsvRes.headers.get('x-data-provenance'), 'SYNTHETIC');
  const tradesCsv = await tradesCsvRes.text();
  assert.match(tradesCsv, /provenance_class=SYNTHETIC/);
});

test('S02.4: Additive provenance migration supports --dry-run, creates backup, classifies ambiguous rows as UNKNOWN+quarantined', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratlab-s02-mig-'));
  const dbPath = path.join(dir, 'legacy.db');
  try {
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE datasets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        adjustment TEXT NOT NULL,
        provider TEXT NOT NULL,
        start_date TEXT,
        end_date TEXT,
        bar_count INTEGER NOT NULL DEFAULT 0,
        missing_bars INTEGER NOT NULL DEFAULT 0,
        duplicate_bars INTEGER NOT NULL DEFAULT 0,
        warnings_json TEXT NOT NULL DEFAULT '[]',
        last_updated TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(symbol, timeframe, adjustment)
      );
      CREATE TABLE price_bars (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        adjustment TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        volume INTEGER NOT NULL
      );
      CREATE TABLE backtest_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        strategy_id INTEGER NOT NULL,
        strategy_version_id INTEGER NOT NULL,
        symbols_json TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        initial_capital REAL NOT NULL,
        commission_per_share REAL NOT NULL,
        slippage_bps REAL NOT NULL,
        same_bar_resolution TEXT NOT NULL,
        seed INTEGER NOT NULL,
        reproducibility_hash TEXT NOT NULL,
        spec_yaml_snapshot TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        result_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'completed',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE optimization_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, strategy_id INTEGER);
      CREATE TABLE validation_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, strategy_id INTEGER);
    `);

    db.prepare(
      `INSERT INTO datasets (symbol, timeframe, adjustment, provider, bar_count) VALUES (?, '1d', 'forward', ?, 1)`
    ).run('SPY', 'Local Cache (Moomoo Ready)');
    db.prepare(
      `INSERT INTO datasets (symbol, timeframe, adjustment, provider, bar_count) VALUES (?, '1d', 'forward', ?, 1)`
    ).run('QQQ', 'Moomoo Cache');
    db.prepare(
      `INSERT INTO datasets (symbol, timeframe, adjustment, provider, bar_count) VALUES (?, '1d', 'forward', ?, 1)`
    ).run('SOXL', 'Moomoo Cache (Seed)');
    db.prepare(
      `INSERT INTO price_bars (symbol, timeframe, adjustment, timestamp, open, high, low, close, volume) VALUES ('SPY','1d','forward','2025-01-02',500,505,498,503,1000)`
    ).run();
    db.prepare(
      `INSERT INTO backtest_runs (strategy_id, strategy_version_id, symbols_json, start_date, end_date, initial_capital, commission_per_share, slippage_bps, same_bar_resolution, seed, reproducibility_hash, spec_yaml_snapshot, metrics_json, result_json)
       VALUES (1, 1, '["SPY"]', '2025-01-01', '2025-12-31', 25000, 0.005, 5, 'stop_first', 42, 'abc123', 'yaml', '{}', '{}')`
    ).run();
    db.close();

    // 1) Dry run must NOT modify legacy.db
    const dryOut = execFileSync(
      process.execPath,
      ['scripts/migrate_provenance.ts', '--db', dbPath, '--dry-run'],
      { encoding: 'utf8' }
    );
    const dryReport = JSON.parse(dryOut);
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.summary.unknownDatasets, 2);
    assert.equal(dryReport.summary.syntheticDatasets, 1);
    assert.equal(dryReport.summary.realDatasets, 0, 'Never relabel ambiguous legacy rows as REAL');
    assert.equal(dryReport.summary.affectedBacktestRuns, 1);

    // Verify legacy DB still lacks provenance_class after dry-run
    const checkDry = new Database(dbPath, { readonly: true });
    const dryCols = (checkDry.prepare(`PRAGMA table_info(datasets)`).all() as Array<{ name: string }>).map((c) => c.name);
    checkDry.close();
    assert.ok(!dryCols.includes('provenance_class'), 'Dry run must not mutate DB');

    // 2) Live migration creates backup file and quarantines ambiguous + synthetic rows
    const liveOut = execFileSync(
      process.execPath,
      ['scripts/migrate_provenance.ts', '--db', dbPath],
      { encoding: 'utf8' }
    );
    const liveReport = JSON.parse(liveOut);
    assert.equal(liveReport.dryRun, false);
    assert.ok(liveReport.backupPath && fs.existsSync(liveReport.backupPath), 'Backup file must exist before migration');

    const checkLive = new Database(dbPath, { readonly: true });
    const dsRows = checkLive.prepare(`SELECT symbol, provenance_class, is_quarantined, content_digest FROM datasets ORDER BY symbol`).all() as any[];
    const btRows = checkLive.prepare(`SELECT provenance_class, provenance_warning FROM backtest_runs`).all() as any[];
    checkLive.close();

    const bySym = Object.fromEntries(dsRows.map((r) => [r.symbol, r]));
    assert.equal(bySym.SPY.provenance_class, 'UNKNOWN');
    assert.equal(bySym.SPY.is_quarantined, 1);
    assert.match(String(bySym.SPY.content_digest || ''), /^[a-f0-9]{64}$/);
    assert.equal(bySym.QQQ.provenance_class, 'UNKNOWN');
    assert.equal(bySym.QQQ.is_quarantined, 1);
    assert.equal(bySym.SOXL.provenance_class, 'SYNTHETIC');
    assert.equal(bySym.SOXL.is_quarantined, 1);
    assert.equal(btRows[0].provenance_class, 'UNKNOWN');
    assert.ok(btRows[0].provenance_warning.length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
