import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { computeBarsContentDigest, importBarsFromTerminal } from '../../server/services/terminalBarsImporter.ts';

const FIXTURES_DIR = path.resolve(process.cwd(), 'test/fixtures/ecosystem');

test('E1 bars-export.json SHA-256 contentDigest matches ECOSYSTEM_CONTRACTS §7 & §10', async () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'bars-export.json'), 'utf8'));
  const digest = computeBarsContentDigest(fixture.bars);
  assert.equal(digest, fixture.contentDigest);
  assert.equal(digest, 'sha256:b0675fd1f80b31fcb9af769c007d80d0ffca331bca5a1c476c61a3b3210c2245');

  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/export/bars')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(fixture));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  process.env.ECO_IMPORT_BARS = '1';
  process.env.TERMINAL_BASE_URL = `http://127.0.0.1:${addr.port}`;
  process.env.TERMINAL_SERVICE_TOKEN = 'test-token';

  try {
    const imported = await importBarsFromTerminal({
      instrumentId: 'equity:xnas:AAPL',
      interval: '1d',
      from: '2026-12-10T00:00:00Z',
      to: '2026-12-12T00:00:00Z',
      appUserId: 'owner',
    });
    assert.equal(imported.bars.length, 2);
    assert.equal(imported.contentDigest, fixture.contentDigest);
  } finally {
    server.close();
  }
});
