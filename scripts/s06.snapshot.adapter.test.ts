/**
 * Stage S06 — Cutover Ownership, Historical Smart Money Snapshot Adapter & Loop-Safe Proxy Tests
 *
 * Tests EVERY Stage S06 requirement from docs/MIGRATION_PLAN.md:
 *  S06.1 Immutable snapshot import (digest, coverage, revisions), tampered digest 400, duplicate import 409
 *  S06.2 Point-in-time leakage prevention (`available_at <= decisionTime`) + proof backtests NEVER read live tables/rankings
 *  S06.3 Incomplete coverage (date gaps -> 422 SNAPSHOT_INCOMPLETE_COVERAGE) & unknown availability (NULL -> 422 SNAPSHOT_AVAILABILITY_UNKNOWN)
 *  S06.4 Server restart persistence: read-only source fence & immutable snapshots survive full app restart
 *  S06.5 Authenticated fake Terminal export, unauthorized export access (401 on both sides + 403 cross-user),
 *        and Terminal DOWN while historical research runs (`networkCallsAttempted === 0`)
 *  S06.6 Allowlisted deprecation proxy to Terminal + 3-layer proxy loop prevention (409 cycle conflict, 410 retired inbound proxy, 508 loop detected)
 *  S06.7 Full isolated cutover rehearsal + reverse-delta rollback via CLI (`rehearse-cutover`) without mutating source DB
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeSmartMoneyBundleDigests, type SmartMoneyTransferBundle } from '../src/modules/smart-money/transfer.ts';
import { SIGNAL_ALGORITHM_VERSION } from '../src/modules/smart-money/signals.ts';
import type { OHLCVBar } from '../src/quant/types.ts';

async function httpJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: any; headers: Headers }> {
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
  return { status: res.status, data, headers: res.headers };
}

function makeTestBundle(opts: {
  includeUnknownAvailability?: boolean;
  includeDateGap?: boolean;
} = {}): SmartMoneyTransferBundle {
  const wallets = [
    {
      id: 101,
      label: 'Alpha Whale 1',
      chain: 'ETH',
      address: '0x1111111111111111111111111111111111111111',
      category: 'Whale',
      notes: 'Known early',
      last_native_balance: 500,
      prev_native_balance: 400,
      last_usd_value: 1_500_000,
      prev_usd_value: 1_200_000,
      hyperliquid_equity_usd: null,
      open_perp_count: 1,
      net_flow_label: 'Accumulating',
      provider: 'terminal',
      last_checked_at: '2026-01-10T00:00:00.000Z',
      created_at: '2026-01-01T00:00:00.000Z',
      available_at: '2026-01-10T00:00:00.000Z',
      revision: 1,
      owner_user_id: null,
    },
    {
      id: 102,
      label: 'Revised Late-Label Whale',
      chain: 'SOL',
      address: 'So11111111111111111111111111111111111111112',
      category: 'Fund',
      notes: 'Discovered retroactively in March 2026',
      last_native_balance: 9000,
      prev_native_balance: 8000,
      last_usd_value: 2_000_000,
      prev_usd_value: 1_700_000,
      hyperliquid_equity_usd: null,
      open_perp_count: 2,
      net_flow_label: 'Accumulating',
      provider: 'terminal',
      last_checked_at: '2026-01-05T00:00:00.000Z',
      created_at: '2026-01-01T00:00:00.000Z',
      // Retroactively discovered AFTER Jan 2026 -> MUST NOT leak into Jan 2026 decisions!
      available_at: '2026-03-01T00:00:00.000Z',
      revision: 2,
      owner_user_id: null,
    },
  ];

  const signals = [
    {
      id: 201,
      signal_key: 'sig-early-btc',
      chain: 'HYPERLIQUID',
      symbol: 'BTC-USD',
      wallet_id: 101,
      wallet_label: 'Alpha Whale 1',
      action: 'FOLLOW LONG',
      direction: 'long',
      notional_usd: 1_200_000,
      reference_price: 92000,
      confidence_score: 82,
      rationale: 'Point-in-time available signal',
      tx_hash: '',
      detected_at: '2026-01-12T12:00:00.000Z',
      available_at: '2026-01-12T12:05:00.000Z',
      revision: 1,
      owner_user_id: null,
    },
    {
      id: 202,
      signal_key: 'sig-backfilled-late',
      chain: 'HYPERLIQUID',
      symbol: 'BTC-USD',
      wallet_id: 102,
      wallet_label: 'Revised Late-Label Whale',
      action: 'FOLLOW LONG',
      direction: 'long',
      notional_usd: 5_000_000,
      reference_price: 91000,
      confidence_score: 95,
      rationale: 'Event happened Jan 11, but only backfilled Feb 20!',
      tx_hash: '',
      detected_at: '2026-01-11T10:00:00.000Z',
      available_at: '2026-02-20T00:00:00.000Z',
      revision: 2,
      owner_user_id: null,
    },
  ];

  const history: SmartMoneyTransferBundle['tables']['history'] = [];
  for (let i = 0; i < 35; i++) {
    // Optionally skip 3 days in the middle to simulate an incomplete coverage gap
    if (opts.includeDateGap && i >= 18 && i <= 20) continue;
    const dt = new Date(Date.UTC(2026, 0, 1 + i));
    const dateStr = dt.toISOString().slice(0, 10);
    const bullish = (i >= 5 && i <= 14) || i >= 26;
    history.push({
      id: 300 + i,
      symbol: 'S06TEST-USD',
      date: dateStr,
      funding_apr_pct: bullish ? -10 : 42,
      top_trader_ls: bullish ? 1.55 : 0.78,
      crowd_ls: bullish ? 1.02 : 1.65,
      taker_buy_pct: bullish ? 61 : 41,
      stablecoin_supply_usd: 180_000_000_000,
      stablecoin_7d_flow_usd: bullish ? 1_200_000_000 : -600_000_000,
      source: 'terminal_export',
      updated_at: `${dateStr}T23:55:00.000Z`,
      available_at:
        opts.includeUnknownAvailability && i === 12
          ? null
          : i === 10
          ? '2026-02-28T00:00:00.000Z'
          : `${dateStr}T23:50:00.000Z`,
      revision: i === 10 ? 2 : 1,
      owner_user_id: null,
    });
  }

  const tables = { wallets, signals, history };
  const digests = computeSmartMoneyBundleDigests(tables);

  return {
    schemaVersion: '1.0',
    algorithmVersion: SIGNAL_ALGORITHM_VERSION,
    exportedAt: '2026-03-05T00:00:00.000Z',
    collectorState: 'stopped',
    counts: {
      wallets: wallets.length,
      signals: signals.length,
      history: history.length,
    },
    digests,
    tables,
  };
}

function makeRealPriceBars(): OHLCVBar[] {
  const bars: OHLCVBar[] = [];
  let px = 100;
  for (let i = 0; i < 40; i++) {
    const dt = new Date(Date.UTC(2026, 0, 1 + i));
    const dateStr = dt.toISOString().slice(0, 10);
    const drift = i >= 5 && i <= 15 ? 2.2 : i >= 16 && i <= 25 ? -1.8 : 1.5;
    const open = Number(px.toFixed(2));
    const close = Number(Math.max(20, px + drift).toFixed(2));
    const high = Number((Math.max(open, close) + 1.2).toFixed(2));
    const low = Number((Math.min(open, close) - 1.1).toFixed(2));
    bars.push({ timestamp: dateStr, open, high, low, close, volume: 250_000 + i * 5000 });
    px = close;
  }
  return bars;
}

function startFakeTerminalServer(opts: {
  exportToken: string;
  serviceToken: string;
  bundle: SmartMoneyTransferBundle;
}) {
  const state = {
    exportHits: 0,
    proxyHits: 0,
    lastProxyHeaders: null as http.IncomingHttpHeaders | null,
    lastProxyPath: '',
    loopBackTargetUrl: null as string | null,
  };

  const server = http.createServer(async (req, res) => {
    const urlPath = req.url || '/';

    if (urlPath.startsWith('/api/smart-money/export')) {
      state.exportHits += 1;
      if (req.headers.authorization !== `Bearer ${opts.exportToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized Terminal export request' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(opts.bundle));
      return;
    }

    if (urlPath.startsWith('/api/smart-money/')) {
      state.proxyHits += 1;
      state.lastProxyHeaders = req.headers;
      state.lastProxyPath = urlPath;

      // Simulate a misconfigured Terminal forwarding back into StratLab (loop test)
      if (state.loopBackTargetUrl) {
        const loopRes = await fetch(`${state.loopBackTargetUrl}${urlPath}`, {
          method: 'GET',
          headers: {
            Authorization: String(req.headers['x-test-stratlab-auth'] || ''),
            'X-StratLab-Proxy-Hop': String(req.headers['x-stratlab-proxy-hop'] || ''),
          },
        });
        const body = await loopRes.text();
        res.writeHead(loopRes.status, { 'Content-Type': 'application/json' });
        res.end(body);
        return;
      }

      if (req.headers.authorization !== `Bearer ${opts.serviceToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid Terminal service token' }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          servedBy: 'fake-terminal',
          path: urlPath,
          userSubject: req.headers['x-user-subject'] || null,
          assets: [{ symbol: 'BTC-USD', smartScore: 42 }],
        })
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found on fake Terminal' }));
  });

  return { server, state };
}

test('S06: Historical snapshot adapter, gap/availability blocking, live-table isolation, restart fence, Terminal down, unauthorized export & loop-safe proxy', async () => {
  const prevEnv = {
    LOCAL_NO_AUTH: process.env.LOCAL_NO_AUTH,
    TERMINAL_READ_TOKEN: process.env.TERMINAL_READ_TOKEN,
    TERMINAL_BASE_URL: process.env.TERMINAL_BASE_URL,
    TERMINAL_EXPORT_TOKEN: process.env.TERMINAL_EXPORT_TOKEN,
    TERMINAL_SERVICE_TOKEN: process.env.TERMINAL_SERVICE_TOKEN,
    SMART_MONEY_PROXY_TO_TERMINAL: process.env.SMART_MONEY_PROXY_TO_TERMINAL,
    TERMINAL_READ_PROXY_DISABLED: process.env.TERMINAL_READ_PROXY_DISABLED,
  };
  delete process.env.LOCAL_NO_AUTH;
  delete process.env.SMART_MONEY_PROXY_TO_TERMINAL;
  delete process.env.TERMINAL_READ_PROXY_DISABLED;

  const { createApp } = await import('../server/app.ts');
  const { db, hashPassword, storePriceBars } = await import('../server/db.ts');
  const { issueSession } = await import('../server/middleware/auth.ts');
  const snapSvc: any = await import('../server/services/smartMoneySnapshotService.ts');

  const cleanBundle = makeTestBundle();
  const exportSecret = 'term_export_secret_s06_do_not_leak';
  const serviceSecret = 'term_svc_secret_s06_do_not_leak';
  const readBridgeSecret = 'stratlab_read_bridge_secret_s06';

  const fakeTerminal = startFakeTerminalServer({
    exportToken: exportSecret,
    serviceToken: serviceSecret,
    bundle: cleanBundle,
  });
  await new Promise<void>((resolve) => fakeTerminal.server.listen(0, '127.0.0.1', resolve));
  const termPort = (fakeTerminal.server.address() as { port: number }).port;
  const termBaseUrl = `http://127.0.0.1:${termPort}`;

  let appServer: http.Server | null = null;
  const startAppInstance = async () => {
    const app = createApp();
    const srv = http.createServer(app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = (srv.address() as { port: number }).port;
    return { srv, baseUrl: `http://127.0.0.1:${port}` };
  };

  const suffix = Date.now();
  const testSymbol = 'S06TEST-USD';
  let adminId = 0;
  let u1Id = 0;
  let u2Id = 0;
  const createdSnapKeys: string[] = [];

  try {
    const inst1 = await startAppInstance();
    appServer = inst1.srv;
    let baseUrl = inst1.baseUrl;

    const { hash: ha, salt: sa } = hashPassword('S06AdminPass1!');
    const { hash: h1, salt: s1 } = hashPassword('S06Analyst1!');
    const { hash: h2, salt: s2 } = hashPassword('S06Analyst2!');
    adminId = Number(
      db
        .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'admin')`)
        .run(`s06_admin_${suffix}`, ha, sa).lastInsertRowid
    );
    u1Id = Number(
      db
        .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'analyst')`)
        .run(`s06_u1_${suffix}`, h1, s1).lastInsertRowid
    );
    u2Id = Number(
      db
        .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'analyst')`)
        .run(`s06_u2_${suffix}`, h2, s2).lastInsertRowid
    );
    const adminToken = issueSession(adminId).token;
    const u1Token = issueSession(u1Id).token;
    const u2Token = issueSession(u2Id).token;

    // Ensure cutover state starts clean (running, not read-only)
    try {
      db.prepare(`DELETE FROM smart_money_cutover_state`).run();
    } catch {
      // table created once S06 durable fence is implemented
    }

    // Seed local REAL price bars for S06TEST-USD
    storePriceBars(testSymbol, '1d', 'forward', makeRealPriceBars(), 'Binance Spot (Verified Test)', u1Id, {
      provenanceClass: 'REAL',
      isQuarantined: false,
      retrievedAt: '2026-03-05T00:00:00.000Z',
      sourceArtifact: 's06_test_fixture',
    });

    // --- S06.1: Tampered digest (400), valid import (201), duplicate import (409) ---
    const tamperedBundle = structuredClone(cleanBundle);
    tamperedBundle.digests.overall = '0000000000000000000000000000000000000000000000000000000000000000';
    const tamperedRes = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/snapshots/import',
      { snapshotKey: `s06_tampered_${suffix}`, sourceSystem: 'terminal', bundle: tamperedBundle },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(tamperedRes.status, 400);
    assert.equal(tamperedRes.data.code, 'DIGEST_MISMATCH');

    const snapKey = `s06_clean_${suffix}`;
    createdSnapKeys.push(snapKey);
    const impRes = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/snapshots/import',
      { snapshotKey: snapKey, sourceSystem: 'terminal', bundle: cleanBundle },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(impRes.status, 201);
    assert.equal(impRes.data.snapshot.source_digest, cleanBundle.digests.overall);
    const cleanSnapId = impRes.data.snapshot.id;

    // Duplicate import rejected cleanly (immutability!)
    const dupRes = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/snapshots/import',
      { snapshotKey: snapKey, sourceSystem: 'terminal', bundle: cleanBundle },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.data.code, 'SNAPSHOT_IMMUTABLE');

    // --- S06.2: Point-in-time leakage prevention & live-table isolation ---
    const pit = snapSvc.filterSnapshotAtDecisionTime(cleanBundle, '2026-01-15T23:59:59.999Z');
    assert.equal(pit.wallets.length, 1);
    assert.equal(pit.wallets[0].id, 101);
    assert.equal(pit.signals.length, 1);
    assert.equal(pit.signals[0].signal_key, 'sig-early-btc');
    assert.equal(pit.history.some((h: any) => h.date === '2026-01-11'), false);
    assert.ok(pit.excludedFutureAvailability >= 3);

    // Run baseline snapshot backtest
    const btBaseline = await httpJson(
      baseUrl,
      'POST',
      `/api/smart-money/snapshots/${cleanSnapId}/backtest`,
      { symbol: testSymbol, initialCapital: 25000, minScoreToEnter: 15, exitScoreThreshold: 0 },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(btBaseline.status, 200);
    assert.equal(btBaseline.data.unbiasedValidationEligible, true);
    assert.ok(btBaseline.data.metrics.totalTrades >= 1);

    // Mutate live operational smart_money_history table with contradictory future/today values
    // and prove historical snapshot backtest NEVER reads live tables!
    db.prepare(
      `INSERT OR REPLACE INTO smart_money_history (symbol, date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct, source, available_at)
       VALUES (?, '2026-01-07', 999, 0.05, 5.0, 5, 'corrupted_live_table', '2026-01-07T00:00:00.000Z')`
    ).run(testSymbol);
    const btAfterLiveMutation = await httpJson(
      baseUrl,
      'POST',
      `/api/smart-money/snapshots/${cleanSnapId}/backtest`,
      { symbol: testSymbol, initialCapital: 25000, minScoreToEnter: 15, exitScoreThreshold: 0 },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(btAfterLiveMutation.status, 200);
    assert.equal(
      btAfterLiveMutation.data.reproducibilityHash,
      btBaseline.data.reproducibilityHash,
      'Snapshot backtest MUST NEVER read live smart_money_history tables or today rankings'
    );
    db.prepare(`DELETE FROM smart_money_history WHERE symbol = ?`).run(testSymbol);

    // --- S06.3: Unknown availability (NULL) AND incomplete coverage (date gaps) block unbiased claims ---
    const unknownKey = `s06_unknown_${suffix}`;
    createdSnapKeys.push(unknownKey);
    const unkImp = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/snapshots/import',
      { snapshotKey: unknownKey, sourceSystem: 'terminal', bundle: makeTestBundle({ includeUnknownAvailability: true }) },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(unkImp.status, 201);
    const unkBlocked = await httpJson(
      baseUrl,
      'POST',
      `/api/smart-money/snapshots/${unkImp.data.snapshot.id}/backtest`,
      { symbol: testSymbol },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(unkBlocked.status, 422);
    assert.equal(unkBlocked.data.code, 'SNAPSHOT_AVAILABILITY_UNKNOWN');

    const gapKey = `s06_gap_${suffix}`;
    createdSnapKeys.push(gapKey);
    const gapImp = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/snapshots/import',
      { snapshotKey: gapKey, sourceSystem: 'terminal', bundle: makeTestBundle({ includeDateGap: true }) },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(gapImp.status, 201);
    const gapBlocked = await httpJson(
      baseUrl,
      'POST',
      `/api/smart-money/snapshots/${gapImp.data.snapshot.id}/backtest`,
      { symbol: testSymbol },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(gapBlocked.status, 422, `Expected 422 for incomplete date coverage, got ${gapBlocked.status}`);
    assert.equal(gapBlocked.data.code, 'SNAPSHOT_INCOMPLETE_COVERAGE');

    const gapOptIn = await httpJson(
      baseUrl,
      'POST',
      `/api/smart-money/snapshots/${gapImp.data.snapshot.id}/backtest`,
      { symbol: testSymbol, allowIncompleteCoverage: true },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(gapOptIn.status, 200);
    assert.equal(gapOptIn.data.unbiasedValidationEligible, false);
    assert.ok(String(gapOptIn.data.availabilityWarning || '').toLowerCase().includes('gap'));

    // --- S06.5: Unauthorized export access (both StratLab export API & fake Terminal export) + Terminal DOWN test ---
    process.env.TERMINAL_READ_TOKEN = readBridgeSecret;
    process.env.TERMINAL_BASE_URL = termBaseUrl;

    // 5a: Unauthorized call to StratLab's Terminal export/read bridge -> 401
    const unauthBridgeNoTok = await httpJson(baseUrl, 'GET', '/api/smart-money/terminal-read/snapshot');
    assert.equal(unauthBridgeNoTok.status, 401);
    const unauthBridgeBadTok = await httpJson(baseUrl, 'GET', '/api/smart-money/terminal-read/snapshot', undefined, {
      Authorization: 'Bearer wrong-token',
    });
    assert.equal(unauthBridgeBadTok.status, 401);

    // 5b: Unauthorized call from StratLab to fake Terminal export (wrong export token) -> 401, no secret leaked
    process.env.TERMINAL_EXPORT_TOKEN = 'wrong_export_secret_xyz';
    const badTermImport = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/snapshots/import-from-terminal',
      { snapshotKey: `s06_unauth_term_${suffix}` },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(badTermImport.status, 401, `Expected 401 on unauthorized Terminal export, got ${badTermImport.status}`);
    assert.equal(badTermImport.data.code, 'TERMINAL_EXPORT_UNAUTHORIZED');
    assert.equal(JSON.stringify(badTermImport.data).includes('wrong_export_secret_xyz'), false);

    // 5c: Authorized import from fake Terminal succeeds
    process.env.TERMINAL_EXPORT_TOKEN = exportSecret;
    const termSnapKey = `s06_from_term_${suffix}`;
    createdSnapKeys.push(termSnapKey);
    const okTermImport = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/snapshots/import-from-terminal',
      { snapshotKey: termSnapKey },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(okTermImport.status, 201, `Expected 201, got ${okTermImport.status}: ${JSON.stringify(okTermImport.data)}`);
    assert.equal(okTermImport.data.snapshot.source_digest, cleanBundle.digests.overall);
    const termSnapId = okTermImport.data.snapshot.id;

    // Cross-user access to imported snapshot -> 403
    const crossRead = await httpJson(baseUrl, 'GET', `/api/smart-money/snapshots/${termSnapId}`, undefined, {
      Authorization: `Bearer ${u2Token}`,
    });
    assert.equal(crossRead.status, 403);

    // --- S06.6: Allowlisted deprecation proxy + 3-layer proxy loop prevention ---
    process.env.TERMINAL_SERVICE_TOKEN = serviceSecret;
    process.env.SMART_MONEY_PROXY_TO_TERMINAL = 'true';

    // 6a: Conflict guard — TERMINAL_READ_TOKEN still active and NOT disabled -> 409 PROXY_CYCLE_PREVENTED
    const cycleBlocked = await httpJson(baseUrl, 'GET', '/api/smart-money/radar', undefined, {
      Authorization: `Bearer ${u1Token}`,
    });
    assert.equal(cycleBlocked.status, 409, `Expected 409 cycle prevention, got ${cycleBlocked.status}`);
    assert.equal(cycleBlocked.data.code, 'PROXY_CYCLE_PREVENTED');

    // 6b: Eliminate prior Terminal->StratLab operational proxy first
    process.env.TERMINAL_READ_PROXY_DISABLED = 'true';
    const retiredInbound = await httpJson(baseUrl, 'GET', '/api/smart-money/terminal-read/health', undefined, {
      Authorization: `Bearer ${readBridgeSecret}`,
    });
    assert.equal(retiredInbound.status, 410);
    assert.equal(retiredInbound.data.code, 'TERMINAL_READ_PROXY_RETIRED');

    // 6c: Allowlisted live GET /radar proxies cleanly to fake Terminal with backend-derived user attribution
    fakeTerminal.state.proxyHits = 0;
    const proxiedRadar = await httpJson(baseUrl, 'GET', '/api/smart-money/radar', undefined, {
      Authorization: `Bearer ${u1Token}`,
      'X-User-Subject': 'spoofed:admin',
    });
    assert.equal(proxiedRadar.status, 200, `Expected 200 from allowlisted proxy, got ${proxiedRadar.status}: ${JSON.stringify(proxiedRadar.data)}`);
    assert.equal(proxiedRadar.data.servedBy, 'fake-terminal');
    assert.equal(proxiedRadar.data.userSubject, `user:${u1Id}:analyst`);
    assert.equal(fakeTerminal.state.proxyHits, 1);

    // 6d: Non-allowlisted admin path is NEVER proxied to Terminal
    fakeTerminal.state.proxyHits = 0;
    const localAdminStatus = await httpJson(baseUrl, 'GET', '/api/smart-money/admin/collector/status', undefined, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(localAdminStatus.status, 200);
    assert.equal(fakeTerminal.state.proxyHits, 0, 'Admin route must never proxy to Terminal');

    // 6e: Direct hop-header loop detection -> immediate 508 PROXY_LOOP_DETECTED (zero upstream hit)
    fakeTerminal.state.proxyHits = 0;
    const directLoop = await httpJson(baseUrl, 'GET', '/api/smart-money/radar', undefined, {
      Authorization: `Bearer ${u1Token}`,
      'X-StratLab-Proxy-Hop': 'stratlab-pro',
    });
    assert.equal(directLoop.status, 508);
    assert.equal(directLoop.data.code, 'PROXY_LOOP_DETECTED');
    assert.equal(fakeTerminal.state.proxyHits, 0);

    // 6f: Upstream bounce-back loop test (fake Terminal forwards back to StratLab) -> terminates cleanly with 508!
    fakeTerminal.state.loopBackTargetUrl = baseUrl;
    const bounceLoop = await httpJson(baseUrl, 'GET', '/api/smart-money/radar', undefined, {
      Authorization: `Bearer ${u1Token}`,
      'X-Test-StratLab-Auth': `Bearer ${u1Token}`,
    });
    assert.equal(bounceLoop.status, 508, `Expected 508 on bounce-back loop, got ${bounceLoop.status}`);
    assert.equal(bounceLoop.data.code, 'PROXY_LOOP_DETECTED');
    fakeTerminal.state.loopBackTargetUrl = null;

    // --- S06.4: Persistent read-only source fence across FULL APP RESTART ---
    // Turn off proxy so we test StratLab's own persistent read-only source fence directly
    delete process.env.SMART_MONEY_PROXY_TO_TERMINAL;
    const roRes = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/admin/cutover/readonly',
      { reason: 'S06 cutover test fence', checkpointDigest: cleanBundle.digests.overall },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.equal(roRes.status, 200, `Expected 200 on cutover readonly fence, got ${roRes.status}: ${JSON.stringify(roRes.data)}`);
    assert.equal(roRes.data.readOnly, true);
    assert.equal(roRes.data.writerOwner, 'terminal');
    assert.equal(roRes.data.state, 'stopped');

    // Shut down Server 1 and boot a brand-new createApp() Server 2 on the same SQLite DB (simulating restart!)
    appServer.closeAllConnections?.();
    await new Promise<void>((resolve) => appServer!.close(() => resolve()));
    const inst2 = await startAppInstance();
    appServer = inst2.srv;
    baseUrl = inst2.baseUrl;

    // Verify read-only fence survived restart!
    const statusAfterRestart = await httpJson(baseUrl, 'GET', '/api/smart-money/admin/collector/status', undefined, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(statusAfterRestart.status, 200);
    assert.equal(statusAfterRestart.data.readOnly, true, 'Read-only fence MUST persist across restart');
    assert.equal(statusAfterRestart.data.writerOwner, 'terminal');
    assert.equal(statusAfterRestart.data.checkpointDigest, cleanBundle.digests.overall);

    // Verify ALL operational writes are rejected (409 SOURCE_READ_ONLY) after restart!
    const blockedWalletAdd = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/wallets',
      {
        label: 'Blocked Post-Cutover Whale',
        chain: 'ETH',
        address: '0x2222222222222222222222222222222222222222',
      },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(blockedWalletAdd.status, 409);
    assert.equal(blockedWalletAdd.data.code, 'SOURCE_READ_ONLY');

    const blockedDetect = await httpJson(baseUrl, 'POST', '/api/smart-money/signals/detect', {}, {
      Authorization: `Bearer ${u1Token}`,
    });
    assert.equal(blockedDetect.status, 409);

    // --- S06.5d: Shut down fake Terminal completely -> historical snapshot research STILL WORKS after restart! ---
    fakeTerminal.server.closeAllConnections?.();
    await new Promise<void>((resolve) => fakeTerminal.server.close(() => resolve()));

    const origFetch = globalThis.fetch;
    let outboundCalls = 0;
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (!url.startsWith(baseUrl)) {
        outboundCalls += 1;
        throw new Error(`FORBIDDEN_LIVE_NETWORK_CALL: ${url}`);
      }
      return origFetch(input, init);
    }) as typeof fetch;

    let btTerminalDown: { status: number; data: any };
    let btCleanTerminalDown: { status: number; data: any };
    try {
      btTerminalDown = await httpJson(
        baseUrl,
        'POST',
        `/api/smart-money/snapshots/${termSnapId}/backtest`,
        { symbol: testSymbol, initialCapital: 25000, minScoreToEnter: 15, exitScoreThreshold: 0 },
        { Authorization: `Bearer ${u1Token}` }
      );
      btCleanTerminalDown = await httpJson(
        baseUrl,
        'POST',
        `/api/smart-money/snapshots/${cleanSnapId}/backtest`,
        { symbol: testSymbol, initialCapital: 25000, minScoreToEnter: 15, exitScoreThreshold: 0 },
        { Authorization: `Bearer ${u1Token}` }
      );
    } finally {
      globalThis.fetch = origFetch;
    }

    assert.equal(outboundCalls, 0, 'Historical snapshot backtest must make ZERO outbound network calls');
    assert.equal(btTerminalDown.status, 200);
    assert.equal(btTerminalDown.data.sourceDigest, btBaseline.data.sourceDigest);
    assert.deepEqual(btTerminalDown.data.metrics, btBaseline.data.metrics);
    assert.deepEqual(btTerminalDown.data.trades, btBaseline.data.trades);
    assert.equal(btTerminalDown.data.networkCallsAttempted, 0);
    assert.equal(btCleanTerminalDown.status, 200);
    assert.equal(btCleanTerminalDown.data.reproducibilityHash, btBaseline.data.reproducibilityHash);
    assert.equal(btCleanTerminalDown.data.networkCallsAttempted, 0);

    // Release read-only fence cleanly so DB is restored to pre-test operational state
    const relRes = await httpJson(
      baseUrl,
      'POST',
      '/api/smart-money/admin/cutover/release',
      { reason: 'test cleanup' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.equal(relRes.status, 200);
    assert.equal(relRes.data.readOnly, false);
  } finally {
    try {
      db.prepare(`DELETE FROM smart_money_cutover_state`).run();
    } catch {
      // ignore
    }
    for (const k of createdSnapKeys) {
      try {
        db.prepare(`DELETE FROM smart_money_snapshots WHERE snapshot_key = ?`).run(k);
      } catch {
        // ignore
      }
    }
    db.prepare(`DELETE FROM price_bars WHERE symbol = ?`).run(testSymbol);
    db.prepare(`DELETE FROM datasets WHERE symbol = ?`).run(testSymbol);
    if (adminId || u1Id || u2Id) {
      db.prepare(`DELETE FROM users WHERE id IN (?, ?, ?)`).run(adminId, u1Id, u2Id);
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (appServer) {
      appServer.closeAllConnections?.();
      await new Promise<void>((resolve) => appServer!.close(() => resolve()));
    }
    try {
      fakeTerminal.server.closeAllConnections?.();
      await new Promise<void>((resolve) => fakeTerminal.server.close(() => resolve()));
    } catch {
      // already closed in Terminal-down test
    }
  }
});

test('S06.7: Isolated cutover rehearsal CLI (backup, checkpoint, read-only fence, duplicate import idempotency, reconciliation & reverse-delta rollback)', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 's06_rehearsal_'));
  try {
    const out = execFileSync(
      'npx',
      ['tsx', 'scripts/smart_money_transfer.ts', 'rehearse-cutover', '--source', 'data/swing_lab.db', '--workdir', workDir],
      { encoding: 'utf8', cwd: process.cwd() }
    );
    const report = JSON.parse(out);
    assert.equal(report.ok, true);
    assert.equal(report.productionModified, false);
    assert.equal(report.backupVerified, true);
    assert.equal(report.sourceReadOnlyAfterFence, true);
    assert.equal(report.duplicateImportInserted, 0, 'Second import must be 100% idempotent (0 duplicates)');
    assert.equal(report.reconciliation.matched, true);
    assert.equal(report.reconciliation.orphans.source.length, 0);
    assert.equal(report.reconciliation.orphans.destination.length, 0);
    assert.equal(report.reconciliation.keyViolations.length, 0);
    assert.equal(report.reverseDelta.verified, true);
    assert.equal(report.reverseDelta.updated >= 1 || report.reverseDelta.inserted >= 1, true);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
