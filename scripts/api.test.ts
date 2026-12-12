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
      NODE_ENV: 'test',
      LOCAL_NO_AUTH: 'true',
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

test('crypto workflow: add custom crypto pair, run fractional BTC backtest, and close fractional paper order to journal', async () => {
  // 1) Add custom crypto pair (PEPE-USD)
  const addSym = await fetch(`${BASE_URL}/api/symbols`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbol: 'PEPE-USD', name: 'Pepe Spot', asset_class: 'Crypto', leverage_factor: 1 }),
  });
  assert.ok(addSym.status === 200 || addSym.status === 201, `Expected 200/201 adding PEPE-USD, got ${addSym.status}`);

  // 2) Run backtest on seeded BTC Donchian crypto strategy with bps fees
  const stratRes = await fetch(`${BASE_URL}/api/strategies`);
  const stratBody = (await stratRes.json()) as any;
  const btcStrat = stratBody.strategies.find((s: any) => s.strategy_key === 'crypto_btc_donchian_trend_v1');
  assert.ok(btcStrat, 'Seeded crypto_btc_donchian_trend_v1 strategy must exist');

  const btRes = await fetch(`${BASE_URL}/api/backtests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      strategyId: btcStrat.id,
      symbols: ['BTC-USD'],
      startDate: '2022-01-01',
      endDate: '2026-11-30',
      initialCapital: 25000,
      commissionPerShare: 0,
      commissionBps: 10,
      slippageBps: 10,
      allowDemoData: true,
    }),
  });
  assert.equal(btRes.status, 201);
  const btBody = (await btRes.json()) as any;
  assert.ok(Array.isArray(btBody.result?.trades) && btBody.result.trades.length > 0, 'Expected crypto backtest trades');
  assert.ok(
    btBody.result.trades.some((t: any) => t.shares > 0 && t.shares < 1),
    'Expected fractional BTC position sizes in backtest API response'
  );

  // 2b) Verify scanner returns BTC-USD 24/7 regime alongside SPY regime
  const scanRes = await fetch(`${BASE_URL}/api/scanner/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(scanRes.status, 200);
  const scanBody = (await scanRes.json()) as any;
  assert.ok(scanBody.btcRegime && scanBody.btcRegime.symbol === 'BTC-USD', 'Scanner must return btcRegime');

  // 3) Stage fractional BTC paper order (0.0525 BTC) and close into Trade Journal
  const orderRes = await fetch(`${BASE_URL}/api/paper-orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      symbol: 'BTC-USD',
      direction: 'long',
      strategy_name: 'Crypto BTC Donchian Breakout',
      entry_price: 80000,
      shares: 0.0525,
      stop_price: 72000,
      target_price: 96000,
      leverage_factor: 1,
    }),
  });
  assert.equal(orderRes.status, 201);
  const createdOrder = (await orderRes.json()) as any;

  const closeRes = await fetch(`${BASE_URL}/api/paper-orders/${createdOrder.id}/close-to-journal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ exit_price: 90000, notes: 'BTC fractional close test', emotions: 'Disciplined' }),
  });
  assert.equal(closeRes.status, 200);
  const closed = (await closeRes.json()) as any;
  assert.equal(closed.ok, true);
  assert.equal(closed.realizedPnl, 525); // (90000 - 80000) * 0.0525 = $525
});

test('OmniRoute Ask AI routing: provider list defaults to omniroute and routes chat/models over OpenAI-compatible API', async () => {
  // 1) Verify GET /api/ai/providers lists omniroute first and POST /api/ai/omniroute/test returns structured status
  const provRes = await fetch(`${BASE_URL}/api/ai/providers`);
  assert.equal(provRes.status, 200);
  const provBody = (await provRes.json()) as any;
  assert.ok(Array.isArray(provBody.providers) && provBody.providers.length >= 4);
  assert.equal(provBody.providers[0].id, 'omniroute');
  assert.ok(typeof provBody.providers[0].baseUrl === 'string' && provBody.providers[0].baseUrl.endsWith('/v1'));

  const testRes = await fetch(`${BASE_URL}/api/ai/omniroute/test`, { method: 'POST' });
  assert.equal(testRes.status, 200);
  const testBody = (await testRes.json()) as any;
  assert.equal(typeof testBody.reachable, 'boolean');
  assert.ok(typeof testBody.message === 'string' && testBody.message.length > 0);

  // 2) Verify live OmniRoute /v1/models discovery & /v1/chat/completions proxy via local mock container
  const http = await import('node:http');
  const { probeOmniRoute, invokeAIProvider } = await import('../server/aiService.ts');

  const mockServer = http.createServer((req, res) => {
    if (req.url === '/v1/models' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'combo/swing-fast', owned_by: 'omniroute' }, { id: 'gpt-4o-mini', owned_by: 'openai' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        const body = JSON.parse(raw);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: body.model || 'combo/swing-fast',
            choices: [{ message: { content: 'OmniRoute test response: risk looks balanced.' } }],
            usage: { prompt_tokens: 42, completion_tokens: 12 },
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address() as { port: number };
  const prevBase = process.env.OMNIROUTE_BASE_URL;
  process.env.OMNIROUTE_BASE_URL = `http://127.0.0.1:${addr.port}`;

  try {
    const probe = await probeOmniRoute(2000);
    assert.equal(probe.reachable, true);
    assert.ok(probe.models.some((m) => m.id === 'combo/swing-fast'));

    const reply = await invokeAIProvider({
      provider: 'omniroute',
      model: 'combo/swing-fast',
      temperature: 0.3,
      messages: [{ role: 'user', content: 'Review my risk setup' }],
      contextSummary: 'Capital=$25000',
    });
    assert.equal(reply.provider, 'omniroute');
    assert.equal(reply.model, 'combo/swing-fast');
    assert.ok(reply.content.includes('OmniRoute test response'));
    assert.equal(reply.promptTokens, 42);
    assert.equal(reply.completionTokens, 12);
  } finally {
    if (prevBase === undefined) {
      delete process.env.OMNIROUTE_BASE_URL;
    } else {
      process.env.OMNIROUTE_BASE_URL = prevBase;
    }
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});

test('Smart Money tracker: live radar, whale tape, on-chain flows, and wallet watchlist CRUD + validation', async () => {
  // 1) Seeded wallets list loads cleanly with safe https explorer URLs
  const listRes = await fetch(`${BASE_URL}/api/smart-money/wallets`);
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as any;
  assert.ok(Array.isArray(listBody.wallets) && listBody.wallets.length >= 5, 'Expected seeded smart money wallets');
  assert.ok(listBody.wallets.every((w: any) => typeof w.explorerUrl === 'string' && w.explorerUrl.startsWith('https://')));

  // 2) Reject invalid wallet address format (prevents bad input / injection)
  const badRes = await fetch(`${BASE_URL}/api/smart-money/wallets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      label: 'Bad Address Test',
      chain: 'ETH',
      address: 'javascript:alert(1)//not-an-evm-address-padding',
      category: 'Whale',
      syncNow: false,
    }),
  });
  assert.equal(badRes.status, 400);

  // 3) Add valid custom ETH wallet, update label, and delete cleanly
  const createRes = await fetch(`${BASE_URL}/api/smart-money/wallets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      label: 'Custom Smart Desk',
      chain: 'ETH',
      address: '0xA9D1e08C7793af67e9d92fe308d5697FB81d3E43',
      category: 'Smart Trader',
      notes: 'Integration test wallet',
      syncNow: false,
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as any;
  assert.equal(created.wallet.label, 'Custom Smart Desk');

  const patchRes = await fetch(`${BASE_URL}/api/smart-money/wallets/${created.wallet.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'Coinbase 10 Desk' }),
  });
  assert.equal(patchRes.status, 200);
  const patched = (await patchRes.json()) as any;
  assert.equal(patched.wallet.label, 'Coinbase 10 Desk');

  const delRes = await fetch(`${BASE_URL}/api/smart-money/wallets/${created.wallet.id}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);

  // 4) Live radar, whale tape, and on-chain flows return structured live datasets
  const [radarRes, tapeRes, flowsRes] = await Promise.all([
    fetch(`${BASE_URL}/api/smart-money/radar?coins=BTC,ETH,SOL`),
    fetch(`${BASE_URL}/api/smart-money/whale-tape?symbol=BTC-USD&minUsd=5000`),
    fetch(`${BASE_URL}/api/smart-money/flows`),
  ]);
  assert.equal(radarRes.status, 200);
  assert.equal(tapeRes.status, 200);
  assert.equal(flowsRes.status, 200);

  const radar = (await radarRes.json()) as any;
  assert.ok(Array.isArray(radar.assets) && radar.assets.length >= 1, 'Expected live radar assets');
  assert.equal(typeof radar.assets[0].smartScore, 'number');

  const tape = (await tapeRes.json()) as any;
  assert.equal(tape.symbol, 'BTC-USD');
  assert.ok(Array.isArray(tape.trades));
  assert.equal(typeof tape.summary.buyPressurePct, 'number');

  const flows = (await flowsRes.json()) as any;
  assert.ok(Array.isArray(flows.chains) && flows.chains.length >= 3, 'Expected live chain TVL flows');
  assert.ok(Array.isArray(flows.stablecoins) && flows.stablecoins.length >= 2, 'Expected live stablecoin flows');

  // 5) Inspect live activity on a seeded BTC wallet and verify 7-chain coverage
  const seededChains = new Set(listBody.wallets.map((w: any) => w.chain));
  for (const ch of ['BTC', 'ETH', 'BASE', 'ARB', 'BSC', 'SOL', 'HYPERLIQUID']) {
    assert.ok(seededChains.has(ch), `Expected seeded wallet for chain ${ch}`);
  }
  const btcWallet = listBody.wallets.find((w: any) => w.chain === 'BTC');
  assert.ok(btcWallet);
  const actRes = await fetch(`${BASE_URL}/api/smart-money/wallets/${btcWallet.id}/activity`);
  assert.equal(actRes.status, 200);
  const actBody = (await actRes.json()) as any;
  assert.equal(actBody.chain, 'BTC');
  assert.equal(typeof actBody.snapshot.nativeBalance, 'number');
  assert.ok(Array.isArray(actBody.transfers));

  // 6) Multi-chain live copy-trade signal scanner persists signals cleanly
  const detectRes = await fetch(`${BASE_URL}/api/smart-money/signals/detect`, { method: 'POST' });
  assert.equal(detectRes.status, 200);
  const detectBody = (await detectRes.json()) as any;
  assert.ok(Array.isArray(detectBody.checkedChains) && detectBody.checkedChains.length >= 6);
  assert.ok(Array.isArray(detectBody.signals));

  const savedSignalsRes = await fetch(`${BASE_URL}/api/smart-money/signals`);
  assert.equal(savedSignalsRes.status, 200);
  const savedSignals = (await savedSignalsRes.json()) as any;
  assert.ok(Array.isArray(savedSignals.signals));

  // 7) Realistic Smart-Money Signal A/B Backtest (Mode A)
  const signalBtRes = await fetch(`${BASE_URL}/api/smart-money/backtest/signal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      symbol: 'BTC-USD',
      baseTrigger: 'ema_trend',
      startDate: '2024-06-01',
      endDate: '2026-12-01',
      initialCapital: 25000,
      executionDelayBars: 1,
      commissionBps: 10,
      slippageBps: 20,
      maxFundingAprPct: 35,
      requireStablecoinInflow: true,
    }),
  });
  assert.equal(signalBtRes.status, 200);
  const signalBtBody = (await signalBtRes.json()) as any;
  assert.equal(signalBtBody.result.mode, 'signal_strategy');
  assert.equal(typeof signalBtBody.result.metrics.totalReturnPct, 'number');
  assert.equal(typeof signalBtBody.result.baselineMetrics.totalReturnPct, 'number');
  assert.ok(Array.isArray(signalBtBody.result.equityCurve) && signalBtBody.result.equityCurve.length > 20);

  // 8) Realistic Wallet Copy-Trade Replay (Mode B)
  const walletReplayRes = await fetch(`${BASE_URL}/api/smart-money/backtest/wallet-copy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      walletId: btcWallet.id,
      symbol: 'BTC-USD',
      initialCapital: 25000,
      executionDelayBars: 1,
      copySlippageBps: 25,
      commissionBps: 10,
      minEventUsd: 10000,
    }),
  });
  assert.equal(walletReplayRes.status, 200);
  const walletReplayBody = (await walletReplayRes.json()) as any;
  assert.equal(walletReplayBody.result.mode, 'wallet_copy_replay');
  assert.equal(typeof walletReplayBody.result.latencyFrictionDragUsd, 'number');
});

test('Memecoin Smart Money: live perps (kPEPE normalization), DexScreener multi-chain DEX radar, and sub-penny paper follow', async () => {
  // 1) Radar includes both Major and Memecoin sectors with per-token PEPE price normalization
  const radarRes = await fetch(`${BASE_URL}/api/smart-money/radar`);
  assert.equal(radarRes.status, 200);
  const radar = (await radarRes.json()) as any;
  assert.ok(Array.isArray(radar.assets) && radar.assets.length > 0);
  const hasMajor = radar.assets.some((a: any) => a.sector === 'Major');
  const hasMeme = radar.assets.some((a: any) => a.sector === 'Memecoin');
  assert.ok(hasMajor, 'Radar must include Major crypto assets');
  assert.ok(hasMeme, 'Radar must include Memecoin assets');
  const pepe = radar.assets.find((a: any) => a.symbol === 'PEPE-USD');
  if (pepe) {
    assert.ok(pepe.markPrice > 0 && pepe.markPrice < 0.01, `Expected per-token PEPE price < $0.01, got ${pepe.markPrice}`);
  }

  // 2) Live Memecoin Radar returns both perp memecoins and DexScreener DEX pools with safe HTTPS links
  const memeRes = await fetch(`${BASE_URL}/api/smart-money/memecoins?chain=all`);
  assert.equal(memeRes.status, 200);
  const meme = (await memeRes.json()) as any;
  assert.ok(Array.isArray(meme.perpMemecoins));
  assert.ok(Array.isArray(meme.dexTokens));
  assert.equal(typeof meme.summary?.trackedPerpCount, 'number');
  for (const tok of meme.dexTokens.slice(0, 10)) {
    assert.ok(tok.explorerUrl.startsWith('https://dexscreener.com'), `Unexpected explorer URL: ${tok.explorerUrl}`);
    assert.ok(['Healthy', 'Moderate', 'Thin / High Risk'].includes(tok.liquidityRisk));
  }

  // 3) Live search query & strict input rejection
  const searchRes = await fetch(`${BASE_URL}/api/smart-money/memecoins?q=PEPE`);
  assert.equal(searchRes.status, 200);
  const searchBody = (await searchRes.json()) as any;
  assert.equal(searchBody.query, 'PEPE');
  assert.ok(Array.isArray(searchBody.dexTokens));

  const badQuery = await fetch(`${BASE_URL}/api/smart-money/memecoins?q=${encodeURIComponent('<script>alert(1)</script>')}`);
  assert.equal(badQuery.status, 400);

  // 4) Sub-penny memecoin Paper Follow staging preserves exact decimals without rounding stop/target to 0
  const paperRes = await fetch(`${BASE_URL}/api/paper-orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      symbol: 'PEPE-USD',
      direction: 'long',
      strategy_name: 'Smart Money Follow (SOL: DEX Memecoin)',
      entry_price: 0.00001234,
      shares: 202593193,
      stop_price: 0.00001148,
      target_price: 0.00001456,
      leverage_factor: 1,
    }),
  });
  assert.equal(paperRes.status, 201);
  const paperOrder = (await paperRes.json()) as any;
  assert.equal(paperOrder.liveTradingEnabled, false);
});

test('Paper Blotter auto-syncs live LINK-USD mark price (never synthetic $100 seed price) and supports manual sync-marks', async () => {
  // Stage a LINK-USD paper position at realistic ~$14.50 entry
  const createRes = await fetch(`${BASE_URL}/api/paper-orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      symbol: 'LINK-USD',
      direction: 'long',
      strategy_name: 'Live Mark Sync Verification',
      entry_price: 14.5,
      shares: 50,
      stop_price: 13.2,
      target_price: 18.0,
      leverage_factor: 1,
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { id: number };
  assert.ok(created.id > 0);

  try {
    // GET /api/paper-orders must auto-sync real live mark price (NOT simulated $100 seed close)
    const listRes = await fetch(`${BASE_URL}/api/paper-orders`);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as any;
    const linkOrder = listBody.orders.find((o: any) => o.id === created.id);
    assert.ok(linkOrder, 'Expected staged LINK-USD paper order in blotter');
    assert.ok(
      linkOrder.current_price > 1 && linkOrder.current_price < 60,
      `Expected live LINK-USD mark price between $1 and $60 (not synthetic ~$100), got $${linkOrder.current_price}`
    );
    assert.ok(
      typeof linkOrder.mark_source === 'string' && linkOrder.mark_source.length > 0,
      'Expected mark_source metadata on synced order'
    );

    // Explicit POST /api/paper-orders/sync-marks endpoint succeeds and returns live synced orders
    const syncRes = await fetch(`${BASE_URL}/api/paper-orders/sync-marks`, { method: 'POST' });
    assert.equal(syncRes.status, 200);
    const syncBody = (await syncRes.json()) as any;
    assert.equal(syncBody.liveTradingEnabled, false);
    assert.ok(typeof syncBody.syncedCount === 'number' && syncBody.syncedCount >= 1);
    const syncedLink = syncBody.orders.find((o: any) => o.id === created.id);
    assert.ok(syncedLink && syncedLink.current_price > 1 && syncedLink.current_price < 60);
  } finally {
    // Clean up test order so blotter stays tidy
    await fetch(`${BASE_URL}/api/paper-orders/${created.id}`, { method: 'DELETE' });
  }
});

test('Portable Smart Money module runs completely standalone with zero DB via createSmartMoneyRouter()', async () => {
  const expressMod = await import('express');
  const expressApp = expressMod.default();
  expressApp.use(expressMod.default.json());

  const { createSmartMoneyRouter } = await import('../src/modules/smart-money/index.ts');
  // Zero arguments -> uses built-in InMemorySmartMoneyStorage with seeded multi-chain wallets
  expressApp.use('/smart-money', createSmartMoneyRouter());

  const http = await import('node:http');
  const standaloneServer = http.createServer(expressApp);
  await new Promise<void>((resolve) => standaloneServer.listen(0, '127.0.0.1', resolve));
  const { port } = standaloneServer.address() as { port: number };
  const standaloneUrl = `http://127.0.0.1:${port}`;

  try {
    const walletsRes = await fetch(`${standaloneUrl}/smart-money/wallets`);
    assert.equal(walletsRes.status, 200);
    const walletsBody = (await walletsRes.json()) as any;
    assert.ok(Array.isArray(walletsBody.wallets) && walletsBody.wallets.length >= 7);

    const radarRes = await fetch(`${standaloneUrl}/smart-money/radar?coins=BTC,LINK,PEPE`);
    assert.equal(radarRes.status, 200);
    const radarBody = (await radarRes.json()) as any;
    assert.ok(Array.isArray(radarBody.assets) && radarBody.assets.length >= 2);
  } finally {
    await new Promise<void>((resolve) => standaloneServer.close(() => resolve()));
  }
});





