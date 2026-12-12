/**
 * Stage S09 — Data Acquisition, Capabilities & Operational Cleanup Tests
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

test('S09: Package metadata, single lockfile, effective live-trading capability, injectable clock, and FastAPI cleanup', async () => {
  // S09.1: Package name, pinned Node engines, worker script, and single lockfile (npm)
  const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'stratlab-pro', 'package.json name must be stratlab-pro');
  assert.ok(pkg.engines?.node, 'package.json must pin engines.node');
  assert.ok(String(pkg.engines.node).includes('22'), `Expected Node 22 engine pin, got ${pkg.engines.node}`);
  assert.equal(typeof pkg.scripts?.worker, 'string', 'package.json must define a worker script');
  assert.equal(typeof pkg.scripts?.['test:all'], 'string', 'package.json must define test:all');
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'package-lock.json')), true, 'package-lock.json must exist');
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'bun.lock')), false, 'Stale bun.lock must be removed for single package manager');

  // S09.4: Obsolete FastAPI scripts and docs references removed
  const obsoletePs1 = [
    'scripts/install.ps1',
    'scripts/init_db.ps1',
    'scripts/run_backend.ps1',
    'scripts/run_frontend.ps1',
    'scripts/run_tests.ps1',
  ];
  for (const rel of obsoletePs1) {
    assert.equal(fs.existsSync(path.resolve(process.cwd(), rel)), false, `Obsolete script ${rel} must be removed`);
  }
  const readme = fs.readFileSync(path.resolve(process.cwd(), 'README.md'), 'utf8');
  assert.equal(/fastapi|uvicorn|alembic|pytest|backend\/app/i.test(readme), false, 'README.md must not reference non-existent FastAPI backend');
  const envExample = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8');
  assert.equal(/BACKEND_API_URL=http:\/\/localhost:8000/i.test(envExample), false, '.env.example must not reference obsolete FastAPI :8000 URL');

  // S09.3: No hard-coded 2025/2026 default end dates in runtime routes or research pages
  const noHardcodedEndDateFiles = [
    'server/routes/marketData.ts',
    'src/modules/smart-money/expressRouter.ts',
    'src/pages/BacktestPage.tsx',
    'src/pages/OptimizationPage.tsx',
    'src/pages/PortfolioPage.tsx',
    'src/pages/ValidationPage.tsx',
    'src/modules/smart-money/ui/SmartMoneyBacktestWidget.tsx',
  ];
  for (const rel of noHardcodedEndDateFiles) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.equal(
      /endDate.*['"]202[56]-\d{2}-\d{2}['"]/i.test(content),
      false,
      `Hard-coded default endDate found in ${rel}`
    );
  }

  // S09.2: Effective live-trading capability report ignores LIVE_TRADING_ENABLED=true env override
  const prevLive = process.env.LIVE_TRADING_ENABLED;
  process.env.LIVE_TRADING_ENABLED = 'true';
  const { createApp } = await import('../server/app.ts');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as any;
    assert.equal(health.liveTradingEnabled, false, '/api/health must NEVER echo LIVE_TRADING_ENABLED=true');
    assert.equal(health.capabilities?.liveTrading?.supported, false);
    assert.equal(health.capabilities?.liveTrading?.enabled, false);
    assert.equal(health.capabilities?.liveTrading?.envOverrideIgnored, true);

    const capRes = await fetch(`${baseUrl}/api/capabilities`);
    assert.equal(capRes.status, 200);
    const caps = (await capRes.json()) as any;
    assert.equal(caps.liveTradingEnabled, false);
    assert.equal(caps.capabilities?.liveTrading?.supported, false);
    assert.equal(caps.capabilities?.liveTrading?.enabled, false);
    assert.equal(caps.capabilities?.liveTrading?.envOverrideIgnored, true);
    assert.equal(typeof caps.engineVersion, 'string');
  } finally {
    if (prevLive === undefined) delete process.env.LIVE_TRADING_ENABLED;
    else process.env.LIVE_TRADING_ENABLED = prevLive;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
