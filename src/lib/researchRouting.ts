/**
 * Stage S07 — Canonical Research URL Routing, Legacy Bookmark Adapters & Safe Terminal Handoff
 *
 * - Classifies every original page (StratLab research vs Terminal live operational ownership)
 * - Persists strategyId, backtestId (runId), dataset symbol, and snapshotId in browser URLs
 * - Preserves legacy bookmarks (/smart-money, /#/smart-money, /scanner, /screener, /live-charts, ?s=&tf=&t=)
 * - Enforces strict open-redirect & XSS validation on returnTo and Terminal deep-link URLs
 */
import type { PageId } from '../components/AppShell';

export interface PageClassification {
  id: PageId;
  liveOwner: 'stratlab' | 'terminal';
  researchKeptInStratLab: boolean;
  canonicalPath: string;
  summary: string;
}

export const PAGE_CLASSIFICATIONS: Record<PageId, PageClassification> = {
  dashboard: {
    id: 'dashboard',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research',
    summary: 'Research overview, provenance status, recent runs, and Terminal workspace links',
  },
  scanner: {
    id: 'scanner',
    liveOwner: 'terminal',
    researchKeptInStratLab: true,
    canonicalPath: '/research/blotter',
    summary: 'Live screening delegated to Terminal; Paper Research Blotter & Correlation Matrix kept in StratLab',
  },
  'smart-money': {
    id: 'smart-money',
    liveOwner: 'terminal',
    researchKeptInStratLab: true,
    canonicalPath: '/research/smart-money',
    summary: 'Live Smart Money monitoring moved to Terminal; immutable point-in-time Snapshot Research kept in StratLab',
  },
  'market-data': {
    id: 'market-data',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/datasets',
    summary: 'Research dataset inspection, provenance quarantine, coverage/gap checks, and research OHLCV charts',
  },
  strategies: {
    id: 'strategies',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/strategies',
    summary: 'Versioned declarative YAML strategies and visual rule builder',
  },
  backtest: {
    id: 'backtest',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/backtests',
    summary: 'Deterministic event-driven backtester, equity/drawdown charts, and trade ledger',
  },
  portfolio: {
    id: 'portfolio',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/portfolio',
    summary: 'Multi-strategy portfolio combiner and correlation analysis',
  },
  optimization: {
    id: 'optimization',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/optimization',
    summary: '2D parameter sweep heatmaps and neighborhood stability analysis',
  },
  validation: {
    id: 'validation',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/validation',
    summary: 'Walk-forward validation, holdout gating, cost stress, and Monte Carlo reshuffling',
  },
  risk: {
    id: 'risk',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/risk',
    summary: 'Position sizing, portfolio heat, and tail-risk stress simulator',
  },
  journal: {
    id: 'journal',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/journal',
    summary: 'Research and paper trade journal with tag/strategy attribution',
  },
  ai: {
    id: 'ai',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/ai',
    summary: 'Draft-only AI strategy assistant backed by Literoute / OmniRoute',
  },
  settings: {
    id: 'settings',
    liveOwner: 'stratlab',
    researchKeptInStratLab: true,
    canonicalPath: '/research/settings',
    summary: 'Workspace risk defaults, auth controls, and database backups',
  },
};

export interface WorkspaceRouteState {
  page: PageId;
  strategyId: number | null;
  backtestId: number | null;
  symbol: string | null;
  snapshotId: number | null;
  scannerTab: 'scanner' | 'blotter' | 'correlation';
  timeframe: string | null;
  atEpochSec: number | null;
  signalId: string | null;
}

const VALID_TIMEFRAMES = new Set(['1m', '5m', '15m', '1h', '4h', '1d']);
const VALID_SYMBOL_RE = /^[A-Z0-9][A-Z0-9.-]{0,19}$/;

const ALLOWED_RETURN_PREFIXES = [
  '/research',
  '/dashboard',
  '/smart-money',
  '/scanner',
  '/screener',
  '/market-data',
  '/datasets',
  '/strategies',
  '/backtest',
  '/backtests',
  '/portfolio',
  '/optimization',
  '/validation',
  '/risk',
  '/journal',
  '/ai',
  '/settings',
];

function parsePositiveInt(raw: string | null | undefined): number | null {
  if (!raw) return null;
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Contract invariant: chart bridge timestamps are epoch SECONDS (reject milliseconds >= 1e10).
 */
export function parseEpochSeconds(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n <= 0 || n >= 10_000_000_000) return null;
  return n;
}

export function dateStringToEpochSeconds(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const ms = Date.parse(dateStr.includes('T') ? dateStr : `${dateStr}T00:00:00.000Z`);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor(ms / 1000);
}

export function sanitizeSymbol(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  return VALID_SYMBOL_RE.test(upper) ? upper : null;
}

/**
 * Strict open-redirect & XSS guard for returnTo paths.
 * Permits ONLY allowlisted app-relative paths starting with a single '/'.
 */
export function sanitizeReturnTo(raw: string | null | undefined, fallback = '/research'): string {
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return fallback;
  }
  const pathOnly = trimmed.split(/[?#]/)[0];
  if (pathOnly === '/') return '/';
  const allowed = ALLOWED_RETURN_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`)
  );
  return allowed ? trimmed : fallback;
}

/**
 * Builds a canonical Terminal workspace deep-link URL:
 *   <terminalBase>/workspace?instrumentId=...&tf=...&at=<unixSec>&signalId=...&returnTo=<safePath>
 * Returns null if Terminal base URL is unset or uses a non-http(s) scheme.
 */
export function buildTerminalWorkspaceUrl(
  terminalBaseUrl: string | null | undefined,
  params: {
    instrumentId?: string | null;
    tf?: string | null;
    atEpochSec?: number | null;
    signalId?: string | null;
    view?: 'workspace' | 'smart-money' | 'screener' | 'replay';
    returnTo?: string | null;
  } = {}
): string | null {
  const raw = (terminalBaseUrl || '').trim();
  if (!raw) return null;
  let base: URL;
  try {
    base = new URL(raw);
  } catch {
    return null;
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    return null;
  }

  const target = new URL('/workspace', base.origin);
  const sym = sanitizeSymbol(params.instrumentId);
  if (sym) target.searchParams.set('instrumentId', sym);
  if (params.tf && VALID_TIMEFRAMES.has(params.tf)) target.searchParams.set('tf', params.tf);
  if (
    typeof params.atEpochSec === 'number' &&
    Number.isSafeInteger(params.atEpochSec) &&
    params.atEpochSec > 0 &&
    params.atEpochSec < 10_000_000_000
  ) {
    target.searchParams.set('at', String(params.atEpochSec));
  }
  if (params.signalId && /^[A-Za-z0-9._:-]{1,128}$/.test(params.signalId)) {
    target.searchParams.set('signalId', params.signalId);
  }
  if (params.view && params.view !== 'workspace') {
    target.searchParams.set('view', params.view);
  }
  if (params.returnTo) {
    target.searchParams.set('returnTo', sanitizeReturnTo(params.returnTo));
  }
  return target.toString();
}

export function getConfiguredTerminalWebUrl(serverOverride?: string | null): string | null {
  const candidate = (
    serverOverride ||
    ((typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_TERMINAL_WEB_URL) as string | undefined) ||
    ''
  ).trim();
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

export function getDefaultResearchEndDate(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Parses both canonical `/research/...` URLs and legacy bookmarks (`/#/smart-money`, `/scanner`, `/screener`,
 * `/live-charts?s=SOXL&tf=1d&t=1704067200`, `/backtest?runId=12`, `/strategies?strategyId=5`).
 */
export function parseWorkspaceUrl(
  pathname: string,
  search = '',
  hash = ''
): WorkspaceRouteState {
  // Normalize hash bookmarks like "#/smart-money?symbol=BTC-USD"
  let effectivePath = pathname || '/';
  let effectiveSearch = search || '';
  if ((effectivePath === '/' || effectivePath === '') && hash.startsWith('#/')) {
    const hashBody = hash.slice(1);
    const qIdx = hashBody.indexOf('?');
    if (qIdx >= 0) {
      effectivePath = hashBody.slice(0, qIdx);
      effectiveSearch = effectiveSearch || hashBody.slice(qIdx);
    } else {
      effectivePath = hashBody;
    }
  }

  const query = new URLSearchParams(effectiveSearch.startsWith('?') ? effectiveSearch.slice(1) : effectiveSearch);
  const segs = effectivePath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  const symbolFromQuery = sanitizeSymbol(query.get('symbol') || query.get('instrumentId') || query.get('s'));
  const strategyIdFromQuery = parsePositiveInt(query.get('strategyId'));
  const backtestIdFromQuery = parsePositiveInt(query.get('runId') || query.get('backtestId'));
  const snapshotIdFromQuery = parsePositiveInt(query.get('snapshotId'));
  const rawTf = query.get('tf');
  const timeframe = rawTf && VALID_TIMEFRAMES.has(rawTf) ? rawTf : null;
  const atEpochSec = parseEpochSeconds(query.get('at') || query.get('t'));
  const rawSignalId = query.get('signalId');
  const signalId = rawSignalId && /^[A-Za-z0-9._:-]{1,128}$/.test(rawSignalId) ? rawSignalId : null;

  const base: WorkspaceRouteState = {
    page: 'dashboard',
    strategyId: strategyIdFromQuery,
    backtestId: backtestIdFromQuery,
    symbol: symbolFromQuery,
    snapshotId: snapshotIdFromQuery,
    scannerTab: query.get('tab') === 'correlation' ? 'correlation' : query.get('tab') === 'scanner' ? 'scanner' : 'blotter',
    timeframe,
    atEpochSec,
    signalId,
  };

  // Canonical `/research/...` prefix
  const routeSegs = segs[0] === 'research' ? segs.slice(1) : segs;
  const head = (routeSegs[0] || query.get('page') || '').toLowerCase();

  switch (head) {
    case '':
    case 'dashboard':
      return { ...base, page: 'dashboard' };
    case 'strategies':
    case 'strategy':
      return {
        ...base,
        page: 'strategies',
        strategyId: parsePositiveInt(routeSegs[1]) ?? base.strategyId,
      };
    case 'backtests':
    case 'backtest':
      return {
        ...base,
        page: 'backtest',
        backtestId: parsePositiveInt(routeSegs[1]) ?? base.backtestId,
      };
    case 'datasets':
    case 'dataset':
    case 'market-data':
    case 'live-charts':
    case 'charts':
      return {
        ...base,
        page: 'market-data',
        symbol: sanitizeSymbol(routeSegs[1]) ?? base.symbol,
      };
    case 'smart-money':
      if (routeSegs[1] === 'snapshots') {
        return {
          ...base,
          page: 'smart-money',
          snapshotId: parsePositiveInt(routeSegs[2]) ?? base.snapshotId,
        };
      }
      return { ...base, page: 'smart-money' };
    case 'blotter':
      return { ...base, page: 'scanner', scannerTab: 'blotter' };
    case 'scanner':
    case 'screener':
      return {
        ...base,
        page: 'scanner',
        scannerTab: query.get('tab') === 'blotter' ? 'blotter' : query.get('tab') === 'correlation' ? 'correlation' : 'scanner',
      };
    case 'portfolio':
      return { ...base, page: 'portfolio' };
    case 'optimization':
      return { ...base, page: 'optimization' };
    case 'validation':
      return { ...base, page: 'validation' };
    case 'risk':
      return { ...base, page: 'risk' };
    case 'journal':
      return { ...base, page: 'journal' };
    case 'ai':
      return { ...base, page: 'ai' };
    case 'settings':
      return { ...base, page: 'settings' };
    default:
      return base;
  }
}

export function buildWorkspaceUrl(state: Partial<WorkspaceRouteState> & { page: PageId }): string {
  switch (state.page) {
    case 'dashboard':
      return '/research';
    case 'strategies':
      return state.strategyId ? `/research/strategies/${state.strategyId}` : '/research/strategies';
    case 'backtest':
      return state.backtestId ? `/research/backtests/${state.backtestId}` : '/research/backtests';
    case 'market-data':
      return state.symbol ? `/research/datasets/${encodeURIComponent(state.symbol)}` : '/research/datasets';
    case 'smart-money':
      return state.snapshotId
        ? `/research/smart-money/snapshots/${state.snapshotId}`
        : '/research/smart-money';
    case 'scanner':
      if (state.scannerTab === 'correlation') return '/research/blotter?tab=correlation';
      if (state.scannerTab === 'scanner') return '/research/blotter?tab=scanner';
      return '/research/blotter';
    case 'portfolio':
      return '/research/portfolio';
    case 'optimization':
      return '/research/optimization';
    case 'validation':
      return '/research/validation';
    case 'risk':
      return '/research/risk';
    case 'journal':
      return '/research/journal';
    case 'ai':
      return '/research/ai';
    case 'settings':
      return '/research/settings';
  }
}
