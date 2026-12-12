/**
 * Stage S05 — Smart Money Transfer Preparation Tests
 *
 * Verifies:
 *  S05.1 Pure signal logic separated from storage/HTTP/collectors + zero host-app imports across module
 *  S05.2 Additive available_at / revision / owner_user_id columns without inventing legacy timestamps
 *  S05.3 Collector stop-and-drain controls (admin-only, 409 sole-writer fence when stopped, reads stay 200)
 *  S05.4 Authenticated, allowlisted Terminal read API (503 unconfigured, 401 bad token, 405 writes, 200 reads)
 *  S05.5 Idempotent export/import, reconciliation report, malformed-row rejection, and reverse-delta importer
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';

async function httpJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

function createLegacySmartMoneyDb(): Database.Database {
  const mem = new Database(':memory:');
  mem.exec(`
    CREATE TABLE smart_money_wallets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      chain TEXT NOT NULL,
      address TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Whale',
      notes TEXT NOT NULL DEFAULT '',
      last_native_balance REAL,
      prev_native_balance REAL,
      last_usd_value REAL,
      prev_usd_value REAL,
      hyperliquid_equity_usd REAL,
      open_perp_count INTEGER NOT NULL DEFAULT 0,
      net_flow_label TEXT NOT NULL DEFAULT 'Unchecked',
      provider TEXT NOT NULL DEFAULT '',
      last_checked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(chain, address)
    );
    CREATE TABLE smart_money_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      date TEXT NOT NULL,
      funding_apr_pct REAL,
      top_trader_ls REAL,
      crowd_ls REAL,
      taker_buy_pct REAL,
      stablecoin_supply_usd REAL,
      stablecoin_7d_flow_usd REAL,
      source TEXT NOT NULL DEFAULT 'live_sync',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(symbol, date)
    );
    CREATE TABLE smart_money_signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      signal_key TEXT NOT NULL UNIQUE,
      chain TEXT NOT NULL,
      symbol TEXT NOT NULL,
      wallet_id INTEGER,
      wallet_label TEXT NOT NULL,
      action TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'long',
      notional_usd REAL NOT NULL DEFAULT 0,
      reference_price REAL NOT NULL DEFAULT 0,
      confidence_score INTEGER NOT NULL DEFAULT 50,
      rationale TEXT NOT NULL DEFAULT '',
      tx_hash TEXT NOT NULL DEFAULT '',
      detected_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return mem;
}

test('S05.1: pure signal logic is isolated in signals.ts with zero storage/HTTP/collector or host-app imports', async () => {
  const signalsPath = path.resolve(process.cwd(), 'src/modules/smart-money/signals.ts');
  assert.equal(fs.existsSync(signalsPath), true, 'src/modules/smart-money/signals.ts must exist');

  const signalsSrc = fs.readFileSync(signalsPath, 'utf8');
  assert.equal(/\bfrom\s+['"]express['"]/.test(signalsSrc), false, 'signals.ts must not import express');
  assert.equal(/\bfrom\s+['"]\.\/storage/.test(signalsSrc), false, 'signals.ts must not import storage');
  assert.equal(/\bfrom\s+['"]\.\/services/.test(signalsSrc), false, 'signals.ts must not import services/collectors');
  assert.equal(/\bfetch\s*\(/.test(signalsSrc), false, 'signals.ts must not make network calls');

  // Verify zero host-app imports across every file in src/modules/smart-money/*.ts
  const modDir = path.resolve(process.cwd(), 'src/modules/smart-money');
  const tsFiles = fs.readdirSync(modDir).filter((f) => f.endsWith('.ts'));
  for (const file of tsFiles) {
    const src = fs.readFileSync(path.join(modDir, file), 'utf8');
    assert.equal(
      /from\s+['"]\.\.\/\.\.\//.test(src),
      false,
      `${file} must remain portable with zero host-app imports`
    );
  }

  const signalsMod: any = await import('../src/modules/smart-money/signals.ts');
  assert.equal(typeof signalsMod.SIGNAL_ALGORITHM_VERSION, 'string');
  assert.equal(typeof signalsMod.computeSmartScore, 'function');
  assert.equal(typeof signalsMod.scoreDexMemecoin, 'function');
  assert.equal(typeof signalsMod.deriveRadarSignals, 'function');

  // Deterministic scoring checks
  const bullish = signalsMod.computeSmartScore({
    change24hPct: 4.5,
    fundingAprPct: -12,
    basisPremiumBps: 6,
    topPosRatio: 1.45,
    globalRatio: 1.05,
    takerBuyPct1h: 64,
  });
  assert.equal(bullish.label, 'Short Squeeze Setup');
  assert.ok(bullish.score >= 35, `Expected strong positive score, got ${bullish.score}`);

  const crowded = signalsMod.computeSmartScore({
    change24hPct: -1.5,
    fundingAprPct: 55,
    basisPremiumBps: -8,
    topPosRatio: 0.85,
    globalRatio: 1.7,
    takerBuyPct1h: 38,
  });
  assert.equal(crowded.label, 'Crowded Longs');
  assert.ok(crowded.score <= -20);

  // Memecoin DEX scoring check (thin liquidity guardrail vs healthy breakout)
  const thin = signalsMod.scoreDexMemecoin(
    {
      chainId: 'solana',
      dexId: 'raydium',
      pairAddress: 'pair1',
      baseToken: { address: 'tok1', symbol: 'TINY', name: 'Tiny Meme' },
      priceUsd: '0.0012',
      liquidity: { usd: 12000 },
      volume: { h1: 90000, h24: 250000 },
      txns: { h1: { buys: 80, sells: 10 }, m5: { buys: 15, sells: 2 } },
      priceChange: { m5: 5, h1: 20, h24: 40 },
    },
    0,
    Date.parse('2026-06-01T00:00:00Z')
  );
  assert.ok(thin);
  assert.equal(thin.signalLabel, 'THIN LIQUIDITY');
  assert.equal(thin.direction, 'neutral');

  const breakout = signalsMod.scoreDexMemecoin(
    {
      chainId: 'base',
      dexId: 'uniswap',
      pairAddress: 'pair2',
      baseToken: { address: 'tok2', symbol: 'BRETT', name: 'Brett' },
      priceUsd: '0.145',
      liquidity: { usd: 1_500_000 },
      volume: { h1: 320_000, h24: 4_500_000 },
      txns: { h1: { buys: 210, sells: 90 }, m5: { buys: 35, sells: 12 } },
      priceChange: { m5: 2.1, h1: 14.5, h24: 32.0 },
    },
    50,
    Date.parse('2026-06-01T00:00:00Z')
  );
  assert.ok(breakout);
  assert.equal(breakout.signalLabel, 'BUY · WHALE BREAKOUT');
  assert.equal(breakout.direction, 'long');
});

test('S05.2: additive available_at/revision/owner_user_id schema preserves NULL available_at on legacy rows and increments revision on updates', async () => {
  const storageMod: any = await import('../src/modules/smart-money/storage.ts');
  assert.equal(typeof storageMod.ensureSmartMoneyTransferSchema, 'function');

  const legacyDb = createLegacySmartMoneyDb();
  // Seed pre-S05 legacy rows BEFORE migration
  legacyDb
    .prepare(
      `INSERT INTO smart_money_wallets (label, chain, address, category, notes, last_checked_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run('Legacy Whale', 'ETH', '0x28C6c06298d514Db089934071355E5743bf21d60', 'Whale', 'pre-s05', '2026-01-10T00:00:00Z');
  legacyDb
    .prepare(
      `INSERT INTO smart_money_signals (
        signal_key, chain, symbol, wallet_id, wallet_label, action, direction,
        notional_usd, reference_price, confidence_score, rationale, tx_hash, detected_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run('legacy-sig-1', 'ETH', 'ETH-USD', 1, 'Legacy Whale', 'WHALE ACCUMULATION', 'long', 250000, 3200, 78, 'legacy', '0xabc', '2026-01-10T00:00:00Z');
  legacyDb
    .prepare(
      `INSERT INTO smart_money_history (symbol, date, funding_apr_pct, source)
       VALUES (?, ?, ?, ?)`
    )
    .run('BTC-USD', '2026-01-10', 11.2, 'legacy_sync');

  // Run additive migration
  storageMod.ensureSmartMoneyTransferSchema(legacyDb);

  // Legacy rows MUST keep available_at = NULL (NEVER invented!) and owner_user_id = NULL and revision = 1
  const legW = legacyDb.prepare(`SELECT available_at, revision, owner_user_id FROM smart_money_wallets WHERE id = 1`).get() as any;
  assert.equal(legW.available_at, null, 'Legacy wallet available_at must NOT be invented');
  assert.equal(legW.revision, 1);
  assert.equal(legW.owner_user_id, null);

  const legS = legacyDb.prepare(`SELECT available_at, revision, owner_user_id FROM smart_money_signals WHERE signal_key = 'legacy-sig-1'`).get() as any;
  assert.equal(legS.available_at, null, 'Legacy signal available_at must NOT be invented');
  assert.equal(legS.revision, 1);
  assert.equal(legS.owner_user_id, null);

  const legH = legacyDb.prepare(`SELECT available_at, revision, owner_user_id FROM smart_money_history WHERE symbol = 'BTC-USD' AND date = '2026-01-10'`).get() as any;
  assert.equal(legH.available_at, null, 'Legacy history available_at must NOT be invented');
  assert.equal(legH.revision, 1);
  assert.equal(legH.owner_user_id, null);

  // Newly created/updated rows via storage adapter MUST set real available_at and bump revision
  const adapter = storageMod.createSqliteSmartMoneyStorage(legacyDb);
  const created = adapter.createWallet({
    label: 'Fresh Desk',
    chain: 'BTC',
    address: '34xp4vRoCGJym3xR7yCVPFHoCNxv4Twseo',
    category: 'Whale',
    notes: 'post-s05',
  });
  assert.equal(created.revision, 1);
  assert.ok(typeof created.availableAt === 'string' && created.availableAt.includes('T'));

  const updated = adapter.updateWallet(created.id, { notes: 'updated notes' });
  assert.equal(updated.revision, 2);

  adapter.upsertSignals([
    {
      signalKey: 'fresh-sig-1',
      chain: 'BTC',
      symbol: 'BTC-USD',
      walletId: created.id,
      walletLabel: 'Fresh Desk',
      action: 'WHALE ACCUMULATION',
      direction: 'long',
      notionalUsd: 500000,
      referencePrice: 65000,
      confidenceScore: 82,
      rationale: 'fresh',
      txHash: 'tx1',
      detectedAt: '2026-06-01T10:00:00Z',
    },
  ]);
  const sig1 = adapter.listSignals(10).find((s: any) => s.signalKey === 'fresh-sig-1');
  assert.equal(sig1.revision, 1);
  assert.ok(typeof sig1.availableAt === 'string' && sig1.availableAt.includes('T'));

  // Updating the same signal increments revision
  adapter.upsertSignals([
    {
      signalKey: 'fresh-sig-1',
      chain: 'BTC',
      symbol: 'BTC-USD',
      walletId: created.id,
      walletLabel: 'Fresh Desk',
      action: 'WHALE ACCUMULATION',
      direction: 'long',
      notionalUsd: 620000,
      referencePrice: 65500,
      confidenceScore: 86,
      rationale: 'fresh updated',
      txHash: 'tx1',
      detectedAt: '2026-06-01T10:05:00Z',
    },
  ]);
  const sig2 = adapter.listSignals(10).find((s: any) => s.signalKey === 'fresh-sig-1');
  assert.equal(sig2.revision, 2);

  // History upsert sets available_at on new rows and bumps revision on conflict
  adapter.upsertHistory('BTC-USD', [
    {
      date: '2026-06-01',
      fundingAprPct: 8.5,
      topTraderLs: 1.32,
      crowdLs: 1.04,
      takerBuyPct: 58.2,
      stablecoinSupplyUsd: 160_000_000_000,
      stablecoin7dFlowUsd: 400_000_000,
    },
  ], 'test_sync');
  const h1 = legacyDb.prepare(`SELECT available_at, revision FROM smart_money_history WHERE symbol = 'BTC-USD' AND date = '2026-06-01'`).get() as any;
  assert.ok(typeof h1.available_at === 'string' && h1.available_at.includes('T'));
  assert.equal(h1.revision, 1);

  adapter.upsertHistory('BTC-USD', [
    {
      date: '2026-06-01',
      fundingAprPct: 9.1,
      topTraderLs: 1.35,
      crowdLs: 1.04,
      takerBuyPct: 59.0,
      stablecoinSupplyUsd: 160_000_000_000,
      stablecoin7dFlowUsd: 450_000_000,
    },
  ], 'test_sync');
  const h2 = legacyDb.prepare(`SELECT revision FROM smart_money_history WHERE symbol = 'BTC-USD' AND date = '2026-06-01'`).get() as any;
  assert.equal(h2.revision, 2);

  legacyDb.close();
});

test('S05.3 & S05.4: Collector stop-and-drain fence and authenticated allowlisted Terminal read API', async () => {
  const prevNoAuth = process.env.LOCAL_NO_AUTH;
  const prevTermToken = process.env.TERMINAL_READ_TOKEN;
  delete process.env.LOCAL_NO_AUTH;
  delete process.env.TERMINAL_READ_TOKEN;

  const { createApp } = await import('../server/app.ts');
  const { db, hashPassword } = await import('../server/db.ts');
  const { issueSession } = await import('../server/middleware/auth.ts');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Ensure an admin and non-admin user exist for auth tests
  let adminRow = db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).get() as { id: number } | undefined;
  if (!adminRow) {
    const { hash, salt } = hashPassword('AdminPass123!');
    const ins = db
      .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'admin')`)
      .run(`s05_admin_${Date.now()}`, hash, salt);
    adminRow = { id: Number(ins.lastInsertRowid) };
  }
  const { hash: uHash, salt: uSalt } = hashPassword('UserPass123!');
  const uIns = db
    .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'analyst')`)
    .run(`s05_analyst_${Date.now()}`, uHash, uSalt);
  const analystId = Number(uIns.lastInsertRowid);

  const adminToken = issueSession(adminRow.id).token;
  const analystToken = issueSession(analystId).token;

  try {
    // --- S05.4 Terminal Read API negative checks ---
    // 1) Unconfigured TERMINAL_READ_TOKEN -> 503
    const unconfigured = await httpJson(baseUrl, 'GET', '/api/smart-money/terminal-read/health');
    assert.equal(unconfigured.status, 503);

    // Configure Terminal read token
    const termSecret = 'term-read-secret-token-s05-test-value';
    process.env.TERMINAL_READ_TOKEN = termSecret;

    // 2) Missing/wrong/malformed token -> 401 (even if LOCAL_NO_AUTH=true!)
    process.env.LOCAL_NO_AUTH = 'true';
    const noTok = await httpJson(baseUrl, 'GET', '/api/smart-money/terminal-read/wallets');
    assert.equal(noTok.status, 401, 'Terminal read API must NEVER allow LOCAL_NO_AUTH bypass');
    delete process.env.LOCAL_NO_AUTH;

    const badTok = await httpJson(baseUrl, 'GET', '/api/smart-money/terminal-read/wallets', undefined, {
      Authorization: 'Bearer wrong-token',
    });
    assert.equal(badTok.status, 401);

    // 3) Write methods rejected with 405 on allowlisted read paths
    const postAttempt = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/terminal-read/wallets',
      { label: 'Hack' },
      { Authorization: `Bearer ${termSecret}` }
    );
    assert.equal(postAttempt.status, 405);

    // 4) Non-allowlisted path rejected with 404
    const unknownPath = await httpJson(baseUrl, 'GET', '/api/smart-money/terminal-read/users', undefined, {
      Authorization: `Bearer ${termSecret}`,
    });
    assert.equal(unknownPath.status, 404);

    // 5) Allowlisted GET endpoints succeed with schema metadata & zero secrets
    const health = await httpJson(baseUrl, 'GET', '/api/smart-money/terminal-read/health', undefined, {
      Authorization: `Bearer ${termSecret}`,
    });
    assert.equal(health.status, 200);
    assert.equal(health.data.readOnly, true);
    assert.ok(['running', 'draining', 'stopped'].includes(health.data.collectorState));

    const snap = await httpJson(baseUrl, 'GET', '/api/smart-money/terminal-read/snapshot', undefined, {
      Authorization: `Bearer ${termSecret}`,
    });
    assert.equal(snap.status, 200);
    assert.equal(snap.data.readOnly, true);
    assert.ok(Array.isArray(snap.data.wallets));
    assert.ok(Array.isArray(snap.data.signals));
    assert.ok(Array.isArray(snap.data.history));
    assert.equal(typeof snap.data.contentDigest, 'string');
    assert.equal(snap.data.contentDigest.length, 64);
    assert.equal('password_hash' in snap.data, false);
    assert.equal('users' in snap.data, false);

    // --- S05.3 Collector Stop-and-Drain Fence ---
    // Non-admin cannot stop collector -> 403
    const nonAdminStop = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/admin/collector/stop',
      {},
      { Authorization: `Bearer ${analystToken}` }
    );
    assert.equal(nonAdminStop.status, 403);

    // Admin stops and drains collector -> 200
    const adminStop = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/admin/collector/stop',
      { reason: 's05 cutover test' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.equal(adminStop.status, 200);
    assert.equal(adminStop.data.state, 'stopped');
    assert.equal(adminStop.data.inFlightCount, 0);
    assert.ok(typeof adminStop.data.stoppedAt === 'string');

    // Collector write endpoints rejected with 409 COLLECTOR_STOPPED while stopped
    for (const writePath of [
      '/api/smart-money/signals/detect',
      '/api/smart-money/wallets/refresh-all',
      '/api/smart-money/history/sync',
    ]) {
      const blocked = await httpJson(
        baseUrl,
        'POST',
        writePath,
        { symbol: 'BTC-USD' },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.equal(blocked.status, 409, `Expected 409 on ${writePath} while collector stopped`);
      assert.equal(blocked.data.code, 'COLLECTOR_STOPPED');
    }

    // Read endpoints remain available (200) while collector is stopped!
    const walletsRead = await httpJson(baseUrl, 'GET', '/api/smart-money/wallets', undefined, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(walletsRead.status, 200);
    assert.ok(Array.isArray(walletsRead.data.wallets));

    const signalsRead = await httpJson(baseUrl, 'GET', '/api/smart-money/signals', undefined, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(signalsRead.status, 200);

    // Admin restarts collector -> 200 state='running'
    const adminStart = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/admin/collector/start',
      {},
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.equal(adminStart.status, 200);
    assert.equal(adminStart.data.state, 'running');
  } finally {
    db.prepare(`DELETE FROM users WHERE id = ?`).run(analystId);
    if (prevNoAuth === undefined) delete process.env.LOCAL_NO_AUTH;
    else process.env.LOCAL_NO_AUTH = prevNoAuth;
    if (prevTermToken === undefined) delete process.env.TERMINAL_READ_TOKEN;
    else process.env.TERMINAL_READ_TOKEN = prevTermToken;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('S05.5: idempotent export/import, reconciliation report, explicit rejections, and reverse-delta importer', async () => {
  const storageMod: any = await import('../src/modules/smart-money/storage.ts');
  const transferMod: any = await import('../src/modules/smart-money/transfer.ts');

  const sourceDb = createLegacySmartMoneyDb();
  const destDb = createLegacySmartMoneyDb();
  storageMod.ensureSmartMoneyTransferSchema(sourceDb);
  storageMod.ensureSmartMoneyTransferSchema(destDb);

  // Seed sourceDb with a mix of legacy (available_at = NULL) and post-S05 (available_at != NULL, revision=2) rows
  sourceDb
    .prepare(
      `INSERT INTO smart_money_wallets (
        id, label, chain, address, category, notes, net_flow_label, provider, last_checked_at,
        created_at, available_at, revision, owner_user_id
      ) VALUES
        (1, 'Legacy BTC Cold', 'BTC', '34xp4vRoCGJym3xR7yCVPFHoCNxv4Twseo', 'Exchange Reserve', 'legacy', 'Unchecked', '', NULL, '2026-01-01 00:00:00', NULL, 1, NULL),
        (2, 'Desk ETH Whale', 'ETH', '0x28C6c06298d514Db089934071355E5743bf21d60', 'Whale', 'live', 'Accumulating', 'Blockscout', '2026-06-01T12:00:00Z', '2026-06-01 12:00:00', '2026-06-01T12:00:01Z', 2, 7)`
    )
    .run();

  sourceDb
    .prepare(
      `INSERT INTO smart_money_signals (
        id, signal_key, chain, symbol, wallet_id, wallet_label, action, direction,
        notional_usd, reference_price, confidence_score, rationale, tx_hash, detected_at,
        available_at, revision, owner_user_id
      ) VALUES
        (10, 'sig-legacy', 'BTC', 'BTC-USD', 1, 'Legacy BTC Cold', 'WHALE ACCUMULATION', 'long', 1000000, 62000, 80, 'legacy sig', 'tx0', '2026-01-02T00:00:00Z', NULL, 1, NULL),
        (11, 'sig-live', 'ETH', 'ETH-USD', 2, 'Desk ETH Whale', 'FOLLOW LONG', 'long', 450000, 3400, 88, 'live sig', 'tx1', '2026-06-01T12:00:00Z', '2026-06-01T12:00:02Z', 2, 7)`
    )
    .run();

  sourceDb
    .prepare(
      `INSERT INTO smart_money_history (
        id, symbol, date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct,
        stablecoin_supply_usd, stablecoin_7d_flow_usd, source, updated_at,
        available_at, revision, owner_user_id
      ) VALUES
        (100, 'BTC-USD', '2026-01-01', 10.5, 1.25, 1.05, 55.2, 150000000000, 200000000, 'legacy', '2026-01-02 00:00:00', NULL, 1, NULL),
        (101, 'BTC-USD', '2026-06-01', -6.2, 1.44, 0.98, 61.5, 165000000000, 520000000, 'live', '2026-06-01 12:00:00', '2026-06-01T12:00:05Z', 1, NULL)`
    )
    .run();

  // 1) Export bundle
  const bundle = transferMod.exportSmartMoneyBundle(sourceDb, { collectorState: 'stopped' });
  assert.equal(bundle.schemaVersion, '1.0');
  assert.equal(bundle.collectorState, 'stopped');
  assert.equal(bundle.counts.wallets, 2);
  assert.equal(bundle.counts.signals, 2);
  assert.equal(bundle.counts.history, 2);
  assert.equal(bundle.digests.overall.length, 64);

  // 2) Dry-run import leaves destination completely empty
  const dryReport = transferMod.importSmartMoneyBundle(destDb, bundle, { dryRun: true });
  assert.equal(dryReport.dryRun, true);
  assert.equal(dryReport.totals.inserted, 6);
  const destCountAfterDry = (destDb.prepare(`SELECT COUNT(*) as c FROM smart_money_wallets`).get() as any).c;
  assert.equal(destCountAfterDry, 0);

  // 3) Real import into destination
  const imp1 = transferMod.importSmartMoneyBundle(destDb, bundle, { dryRun: false });
  assert.equal(imp1.dryRun, false);
  assert.equal(imp1.totals.inserted, 6);
  assert.equal(imp1.rejected.length, 0);

  // Verify legacy available_at = NULL was preserved (NOT invented!) and owner_user_id preserved
  const destLegacyW = destDb.prepare(`SELECT id, available_at, revision, owner_user_id FROM smart_money_wallets WHERE id = 1`).get() as any;
  assert.equal(destLegacyW.available_at, null);
  assert.equal(destLegacyW.revision, 1);
  assert.equal(destLegacyW.owner_user_id, null);

  const destLiveW = destDb.prepare(`SELECT id, available_at, revision, owner_user_id FROM smart_money_wallets WHERE id = 2`).get() as any;
  assert.equal(destLiveW.available_at, '2026-06-01T12:00:01Z');
  assert.equal(destLiveW.revision, 2);
  assert.equal(destLiveW.owner_user_id, 7);

  // 4) Re-import is strictly idempotent
  const imp2 = transferMod.importSmartMoneyBundle(destDb, bundle, { dryRun: false });
  assert.equal(imp2.totals.inserted, 0);
  assert.equal(imp2.totals.updated, 0);
  assert.equal(imp2.totals.skipped, 6);

  // 5) Malformed rows are explicitly recorded in rejected[] (no silent drops)
  const badBundle = {
    ...bundle,
    tables: {
      wallets: [{ chain: 'INVALID_CHAIN', address: '' }],
      signals: [{ signal_key: '', chain: 'BTC', symbol: 'BTC-USD' }],
      history: [{ symbol: 'BTC-USD', date: 'not-a-date' }],
    },
  };
  const badImp = transferMod.importSmartMoneyBundle(destDb, badBundle, { dryRun: false });
  assert.equal(badImp.rejected.length, 3);
  assert.ok(badImp.rejected.every((r: any) => typeof r.reason === 'string' && r.reason.length > 0));

  // 6) Reconciliation matches identically
  const recMatch = transferMod.reconcileSmartMoneyStores(sourceDb, destDb);
  assert.equal(recMatch.matched, true);
  assert.equal(recMatch.orphans.destination.length, 0);
  assert.equal(recMatch.tables.wallets.digestMatch, true);
  assert.equal(recMatch.tables.signals.digestMatch, true);
  assert.equal(recMatch.tables.history.digestMatch, true);

  // 7) Reverse-delta importer: simulate Terminal destination writing a newer revision (rev=3) + brand-new signal,
  //    plus a stale record (rev=1 where source has rev=2)
  destDb
    .prepare(
      `UPDATE smart_money_wallets
       SET notes = 'terminal updated note', revision = 3, available_at = '2026-06-02T09:00:00Z'
       WHERE id = 2`
    )
    .run();
  destDb
    .prepare(
      `INSERT INTO smart_money_signals (
        signal_key, chain, symbol, wallet_id, wallet_label, action, direction,
        notional_usd, reference_price, confidence_score, rationale, tx_hash, detected_at,
        available_at, revision, owner_user_id
      ) VALUES (
        'sig-from-terminal', 'SOL', 'SOL-USD', 2, 'Desk ETH Whale', 'MEME WHALE BUY', 'long',
        180000, 175, 84, 'terminal live signal', 'tx99', '2026-06-02T09:05:00Z',
        '2026-06-02T09:05:01Z', 1, 7
      )`
    )
    .run();

  // Reconciliation now detects divergence
  const recDiverged = transferMod.reconcileSmartMoneyStores(sourceDb, destDb);
  assert.equal(recDiverged.matched, false);

  const destDelta = transferMod.exportSmartMoneyBundle(destDb, { collectorState: 'stopped' });
  // Inject a stale copy of sig-live (revision=1 < source's revision=2) to verify stale rows are NEVER overwritten
  const staleDelta = {
    ...destDelta,
    tables: {
      ...destDelta.tables,
      signals: destDelta.tables.signals.map((s: any) =>
        s.signal_key === 'sig-live' ? { ...s, rationale: 'STALE OVERWRITE ATTEMPT', revision: 1 } : s
      ),
    },
  };

  const revReport = transferMod.importReverseDelta(sourceDb, staleDelta, { dryRun: false });
  assert.equal(revReport.rejected.length, 0);
  assert.ok(revReport.totals.updated >= 1, 'Higher-revision wallet should update source');
  assert.ok(revReport.totals.inserted >= 1, 'New terminal signal should insert into source');
  assert.ok(revReport.totals.skippedStale >= 1, 'Stale lower-revision signal must be skipped');

  const srcWallet2 = sourceDb.prepare(`SELECT notes, revision FROM smart_money_wallets WHERE id = 2`).get() as any;
  assert.equal(srcWallet2.notes, 'terminal updated note');
  assert.equal(srcWallet2.revision, 3);

  const srcSigLive = sourceDb.prepare(`SELECT rationale, revision FROM smart_money_signals WHERE signal_key = 'sig-live'`).get() as any;
  assert.equal(srcSigLive.rationale, 'live sig', 'Stale revision must NOT overwrite newer source record');
  assert.equal(srcSigLive.revision, 2);

  const srcSigTerm = sourceDb.prepare(`SELECT signal_key, available_at FROM smart_money_signals WHERE signal_key = 'sig-from-terminal'`).get() as any;
  assert.equal(srcSigTerm.signal_key, 'sig-from-terminal');
  assert.equal(srcSigTerm.available_at, '2026-06-02T09:05:01Z');

  // After applying real reverse delta, source and dest reconcile identically!
  const recAfterReverse = transferMod.reconcileSmartMoneyStores(sourceDb, destDb);
  assert.equal(recAfterReverse.matched, true);

  sourceDb.close();
  destDb.close();
});
