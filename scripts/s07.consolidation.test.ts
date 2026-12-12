/**
 * Stage S07 — Page Consolidation, URL Routing Persistence, Legacy Bookmarks & Safe Terminal Handoff Tests
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('S07: Route classification, canonical URL persistence, legacy bookmarks, and safe open-redirect Terminal links', async () => {
  const routing: any = await import('../src/lib/researchRouting.ts');

  // S07.1: All original 13 pages are explicitly classified with ownership
  const requiredPages = [
    'dashboard',
    'scanner',
    'smart-money',
    'market-data',
    'strategies',
    'backtest',
    'portfolio',
    'optimization',
    'validation',
    'risk',
    'journal',
    'ai',
    'settings',
  ];
  assert.ok(routing.PAGE_CLASSIFICATIONS, 'PAGE_CLASSIFICATIONS must be exported');
  for (const p of requiredPages) {
    assert.ok(routing.PAGE_CLASSIFICATIONS[p], `Missing classification for page "${p}"`);
  }
  assert.equal(routing.PAGE_CLASSIFICATIONS['smart-money'].liveOwner, 'terminal');
  assert.equal(routing.PAGE_CLASSIFICATIONS['smart-money'].researchKeptInStratLab, true);
  assert.equal(routing.PAGE_CLASSIFICATIONS['scanner'].liveOwner, 'terminal');
  assert.equal(routing.PAGE_CLASSIFICATIONS['market-data'].liveOwner, 'stratlab');
  assert.equal(routing.PAGE_CLASSIFICATIONS['backtest'].liveOwner, 'stratlab');

  // S07.2: Canonical StratLab URL parsing & serialization preserves strategy/run/dataset/snapshot IDs
  const stratRoute = routing.parseWorkspaceUrl('/research/strategies/42', '');
  assert.equal(stratRoute.page, 'strategies');
  assert.equal(stratRoute.strategyId, 42);
  assert.equal(routing.buildWorkspaceUrl(stratRoute), '/research/strategies/42');

  const btRoute = routing.parseWorkspaceUrl('/research/backtests/99', '');
  assert.equal(btRoute.page, 'backtest');
  assert.equal(btRoute.backtestId, 99);
  assert.equal(routing.buildWorkspaceUrl(btRoute), '/research/backtests/99');

  const dsRoute = routing.parseWorkspaceUrl('/research/datasets/BTC-USD', '');
  assert.equal(dsRoute.page, 'market-data');
  assert.equal(dsRoute.symbol, 'BTC-USD');
  assert.equal(routing.buildWorkspaceUrl(dsRoute), '/research/datasets/BTC-USD');

  const snapRoute = routing.parseWorkspaceUrl('/research/smart-money/snapshots/7', '');
  assert.equal(snapRoute.page, 'smart-money');
  assert.equal(snapRoute.snapshotId, 7);
  assert.equal(routing.buildWorkspaceUrl(snapRoute), '/research/smart-money/snapshots/7');

  // S07.3: Legacy bookmarks & hash URLs resolve cleanly without breaking saved links
  assert.equal(routing.parseWorkspaceUrl('/smart-money', '').page, 'smart-money');
  assert.equal(routing.parseWorkspaceUrl('/', '', '#/smart-money').page, 'smart-money');
  assert.equal(routing.parseWorkspaceUrl('/scanner', '').page, 'scanner');
  assert.equal(routing.parseWorkspaceUrl('/screener', '').page, 'scanner');
  assert.equal(routing.parseWorkspaceUrl('/live-charts', '?s=SOXL&tf=1d&t=1704067200').page, 'market-data');
  assert.equal(routing.parseWorkspaceUrl('/live-charts', '?s=SOXL&tf=1d&t=1704067200').symbol, 'SOXL');
  assert.equal(routing.parseWorkspaceUrl('/live-charts', '?s=SOXL&tf=1d&t=1704067200').atEpochSec, 1704067200);
  // Millisecond timestamp in ?t= MUST be rejected (contract specifies epoch SECONDS)
  assert.equal(routing.parseWorkspaceUrl('/live-charts', '?s=SOXL&tf=1d&t=1704067200000').atEpochSec, null);

  assert.equal(routing.parseWorkspaceUrl('/backtest', '?runId=12').backtestId, 12);
  assert.equal(routing.parseWorkspaceUrl('/strategies', '?strategyId=5').strategyId, 5);

  // S07.4: Open-redirect protection on returnTo & Terminal deep-link builder
  assert.equal(routing.sanitizeReturnTo('/research/backtests/99'), '/research/backtests/99');
  assert.equal(routing.sanitizeReturnTo('/research/smart-money'), '/research/smart-money');
  assert.equal(routing.sanitizeReturnTo('https://evil.example/phish'), '/research');
  assert.equal(routing.sanitizeReturnTo('//evil.example/phish'), '/research');
  assert.equal(routing.sanitizeReturnTo('javascript:alert(1)'), '/research');
  assert.equal(routing.sanitizeReturnTo('/\\evil.example'), '/research');
  assert.equal(routing.sanitizeReturnTo('/unknown-arbitrary-path'), '/research');

  // Terminal unavailable (empty base URL) -> returns null gracefully (never crashes local research)
  assert.equal(
    routing.buildTerminalWorkspaceUrl('', { instrumentId: 'BTC-USD', tf: '1d' }),
    null
  );
  // Dangerous base URLs rejected
  assert.equal(
    routing.buildTerminalWorkspaceUrl('javascript:alert(1)', { instrumentId: 'BTC-USD' }),
    null
  );
  // Valid Terminal canonical handoff URL
  const termUrl = routing.buildTerminalWorkspaceUrl('https://terminal.local:4000', {
    instrumentId: 'BTC-USD',
    tf: '1d',
    atEpochSec: 1704067200,
    signalId: 'sig-123',
    returnTo: '/research/backtests/99',
  });
  assert.ok(termUrl, 'Valid Terminal URL must build');
  const parsedTerm = new URL(termUrl);
  assert.equal(parsedTerm.pathname, '/workspace');
  assert.equal(parsedTerm.searchParams.get('instrumentId'), 'BTC-USD');
  assert.equal(parsedTerm.searchParams.get('tf'), '1d');
  assert.equal(parsedTerm.searchParams.get('at'), '1704067200');
  assert.equal(parsedTerm.searchParams.get('signalId'), 'sig-123');
  assert.equal(parsedTerm.searchParams.get('returnTo'), '/research/backtests/99');

  // S07.5: SmartMoneyPage replaces live SmartMoneyWidget with Terminal handoff + immutable snapshot research
  const smPageSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/SmartMoneyPage.tsx'), 'utf8');
  assert.equal(
    smPageSrc.includes('SmartMoneyWidget'),
    false,
    'SmartMoneyPage must no longer mount the live operational SmartMoneyWidget after cutover'
  );
  assert.ok(
    smPageSrc.includes('/api/smart-money/snapshots'),
    'SmartMoneyPage must use StratLab immutable historical snapshots API'
  );
});
