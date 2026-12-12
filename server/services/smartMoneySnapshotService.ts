/**
 * Stage S06 — Immutable Historical Smart Money Snapshot Adapter
 *
 * Implements StratLab Pro's post-cutover historical Smart Money research contract:
 * - Imports immutable signal/observation snapshots from Terminal export bundles (`schemaVersion: "1.0"`).
 * - Verifies canonical SHA-256 digests (rejects tampered payloads with 400 DIGEST_MISMATCH).
 * - Refuses overwrites of existing `snapshot_key` (409 SNAPSHOT_IMMUTABLE).
 * - Enforces point-in-time filtering strictly on `available_at <= decisionTime` (never `eventTime`/`detected_at`)
 *   to eliminate hindsight and survivorship bias from retroactively revised wallet labels or backfilled history.
 * - Blocks unbiased validation claims (`422 SNAPSHOT_AVAILABILITY_UNKNOWN`) when rows lack `available_at`,
 *   unless caller explicitly opts into `allowIncompleteAvailability: true` (flagged `unbiasedValidationEligible: false`).
 * - Executes historical snapshot backtests with ZERO live network/API calls using the shared versioned
 *   `computeSmartScore` algorithm from `src/modules/smart-money/signals.ts` and local verified OHLCV bars.
 */
import crypto from 'node:crypto';
import { db, loadPriceBars } from '../db.ts';
import { canReadOwned } from '../middleware/auth.ts';
import { evaluateDatasetProvenance } from './provenanceGate.ts';
import { computeSmartScore, SIGNAL_ALGORITHM_VERSION } from '../../src/modules/smart-money/signals.ts';
import {
  computeSmartMoneyBundleDigests,
  type ExportHistoryRow,
  type ExportSignalRow,
  type ExportWalletRow,
  type SmartMoneyTransferBundle,
} from '../../src/modules/smart-money/transfer.ts';

export type SnapshotErrorCode =
  | 'INVALID_SNAPSHOT'
  | 'DIGEST_MISMATCH'
  | 'SNAPSHOT_IMMUTABLE'
  | 'SNAPSHOT_NOT_FOUND'
  | 'FORBIDDEN'
  | 'SNAPSHOT_AVAILABILITY_UNKNOWN'
  | 'SNAPSHOT_INCOMPLETE_COVERAGE'
  | 'TERMINAL_EXPORT_UNAUTHORIZED'
  | 'TERMINAL_UNAVAILABLE'
  | 'DATASET_PROVENANCE_BLOCKED'
  | 'INSUFFICIENT_DATA';

export class SnapshotError extends Error {
  readonly statusCode: number;
  readonly code: SnapshotErrorCode;

  constructor(statusCode: number, code: SnapshotErrorCode, message: string) {
    super(message);
    this.name = 'SnapshotError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface SnapshotRecordMeta {
  id: number;
  snapshot_key: string;
  source_system: string;
  schema_version: string;
  algorithm_version: string;
  source_digest: string;
  date_start: string | null;
  date_end: string | null;
  wallet_count: number;
  signal_count: number;
  history_count: number;
  missing_availability_count: number;
  has_unknown_availability: number;
  gap_metadata_json: string;
  owner_user_id: number | null;
  imported_at: string;
}

export interface PointInTimeSnapshotView {
  decisionTime: string;
  wallets: ExportWalletRow[];
  signals: ExportSignalRow[];
  history: ExportHistoryRow[];
  excludedFutureAvailability: number;
  excludedUnknownAvailability: number;
  availabilityIntegrity: 'COMPLETE' | 'INCOMPLETE';
}

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Strictly filters an immutable Smart Money bundle to observations whose
 * `available_at <= decisionTime`.
 *
 * Rows with `available_at === null` are excluded from point-in-time evaluation
 * and counted under `excludedUnknownAvailability`. Rows with `available_at > decisionTime`
 * are excluded even if their `date`, `created_at`, or `detected_at` precedes `decisionTime`.
 */
export function filterSnapshotAtDecisionTime(
  bundle: Pick<SmartMoneyTransferBundle, 'tables'>,
  decisionTimeIso: string
): PointInTimeSnapshotView {
  const decisionMs = parseTimestampMs(decisionTimeIso);
  if (decisionMs === null) {
    throw new SnapshotError(400, 'INVALID_SNAPSHOT', `Invalid decisionTime ISO timestamp: "${decisionTimeIso}"`);
  }

  let excludedFutureAvailability = 0;
  let excludedUnknownAvailability = 0;

  const filterRows = <T extends { available_at?: string | null }>(rows: T[]): T[] => {
    const out: T[] = [];
    for (const r of rows) {
      const availMs = parseTimestampMs(r.available_at);
      if (availMs === null) {
        excludedUnknownAvailability += 1;
        continue;
      }
      if (availMs > decisionMs) {
        excludedFutureAvailability += 1;
        continue;
      }
      out.push(r);
    }
    return out;
  };

  const wallets = filterRows(bundle.tables.wallets ?? []);
  const signals = filterRows(bundle.tables.signals ?? []);
  const history = filterRows(bundle.tables.history ?? []);

  return {
    decisionTime: new Date(decisionMs).toISOString(),
    wallets,
    signals,
    history,
    excludedFutureAvailability,
    excludedUnknownAvailability,
    availabilityIntegrity: excludedUnknownAvailability === 0 ? 'COMPLETE' : 'INCOMPLETE',
  };
}

export interface ImportSnapshotInput {
  snapshotKey: string;
  sourceSystem?: string;
  bundle: Partial<SmartMoneyTransferBundle> & {
    tables?: {
      wallets?: ExportWalletRow[];
      signals?: ExportSignalRow[];
      history?: ExportHistoryRow[];
    };
  };
}

export function importImmutableSnapshot(
  input: ImportSnapshotInput,
  ownerUserId: number
): SnapshotRecordMeta {
  const snapshotKey = String(input.snapshotKey || '').trim();
  if (!/^[A-Za-z0-9._:-]{3,96}$/.test(snapshotKey)) {
    throw new SnapshotError(
      400,
      'INVALID_SNAPSHOT',
      'snapshotKey must be 3-96 characters of letters, numbers, dots, dashes, colons, or underscores.'
    );
  }

  const existing = db
    .prepare(`SELECT id FROM smart_money_snapshots WHERE snapshot_key = ?`)
    .get(snapshotKey);
  if (existing) {
    throw new SnapshotError(
      409,
      'SNAPSHOT_IMMUTABLE',
      `Snapshot "${snapshotKey}" already exists. Research snapshots are immutable and cannot be overwritten.`
    );
  }

  const bundle = input.bundle;
  if (!bundle || !bundle.tables || typeof bundle.tables !== 'object') {
    throw new SnapshotError(400, 'INVALID_SNAPSHOT', 'Snapshot bundle must contain tables (wallets, signals, history).');
  }

  const wallets = Array.isArray(bundle.tables.wallets) ? bundle.tables.wallets : [];
  const signals = Array.isArray(bundle.tables.signals) ? bundle.tables.signals : [];
  const history = Array.isArray(bundle.tables.history) ? bundle.tables.history : [];

  const computedDigests = computeSmartMoneyBundleDigests({ wallets, signals, history });
  const providedOverall = bundle.digests?.overall;
  if (typeof providedOverall === 'string' && providedOverall.trim()) {
    if (providedOverall.trim().toLowerCase() !== computedDigests.overall.toLowerCase()) {
      throw new SnapshotError(
        400,
        'DIGEST_MISMATCH',
        `Snapshot digest verification failed (expected ${computedDigests.overall.slice(0, 12)}..., got ${providedOverall.slice(0, 12)}...).`
      );
    }
  }

  const missingAvailabilityCount =
    wallets.filter((w) => parseTimestampMs(w.available_at) === null).length +
    signals.filter((s) => parseTimestampMs(s.available_at) === null).length +
    history.filter((h) => parseTimestampMs(h.available_at) === null).length;

  const dates = history
    .map((h) => String(h.date || '').slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const dateStart = dates.length > 0 ? dates[0] : null;
  const dateEnd = dates.length > 0 ? dates[dates.length - 1] : null;

  const maxRevision = Math.max(
    1,
    ...wallets.map((w) => Number(w.revision ?? 1)),
    ...signals.map((s) => Number(s.revision ?? 1)),
    ...history.map((h) => Number(h.revision ?? 1))
  );

  // Detect multi-day gaps per symbol in history
  const symbols = Array.from(new Set(history.map((h) => String(h.symbol || '').toUpperCase()).filter(Boolean))).sort();
  const dateGaps: Array<{ symbol: string; from: string; to: string; missingDays: number }> = [];
  for (const sym of symbols) {
    const symDates = history
      .filter((h) => String(h.symbol || '').toUpperCase() === sym)
      .map((h) => h.date)
      .sort();
    for (let i = 1; i < symDates.length; i++) {
      const prevMs = Date.parse(`${symDates[i - 1]}T00:00:00Z`);
      const curMs = Date.parse(`${symDates[i]}T00:00:00Z`);
      const diffDays = Math.round((curMs - prevMs) / 86_400_000);
      if (diffDays > 1) {
        dateGaps.push({ symbol: sym, from: symDates[i - 1], to: symDates[i], missingDays: diffDays - 1 });
      }
    }
  }

  const normalizedBundle: SmartMoneyTransferBundle = {
    schemaVersion: '1.0',
    algorithmVersion: String(bundle.algorithmVersion || SIGNAL_ALGORITHM_VERSION),
    exportedAt: String(bundle.exportedAt || new Date().toISOString()),
    collectorState: bundle.collectorState ?? 'stopped',
    counts: {
      wallets: wallets.length,
      signals: signals.length,
      history: history.length,
    },
    digests: computedDigests,
    tables: { wallets, signals, history },
  };

  const gapMetadata = {
    symbols,
    maxRevision,
    dateGapCount: dateGaps.length,
    dateGaps: dateGaps.slice(0, 50),
    tableDigests: computedDigests,
  };

  const ins = db
    .prepare(
      `INSERT INTO smart_money_snapshots (
        snapshot_key, source_system, schema_version, algorithm_version, source_digest,
        date_start, date_end, wallet_count, signal_count, history_count,
        missing_availability_count, has_unknown_availability, gap_metadata_json,
        payload_json, owner_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      snapshotKey,
      String(input.sourceSystem || 'terminal').slice(0, 48),
      normalizedBundle.schemaVersion,
      normalizedBundle.algorithmVersion,
      computedDigests.overall,
      dateStart,
      dateEnd,
      wallets.length,
      signals.length,
      history.length,
      missingAvailabilityCount,
      missingAvailabilityCount > 0 ? 1 : 0,
      JSON.stringify(gapMetadata),
      JSON.stringify(normalizedBundle),
      ownerUserId
    );

  return db
    .prepare(
      `SELECT id, snapshot_key, source_system, schema_version, algorithm_version, source_digest,
              date_start, date_end, wallet_count, signal_count, history_count,
              missing_availability_count, has_unknown_availability, gap_metadata_json,
              owner_user_id, imported_at
       FROM smart_money_snapshots WHERE id = ?`
    )
    .get(Number(ins.lastInsertRowid)) as SnapshotRecordMeta;
}

export function listSnapshotsForUser(user: { id: number; role: string } | undefined): SnapshotRecordMeta[] {
  const rows = db
    .prepare(
      `SELECT id, snapshot_key, source_system, schema_version, algorithm_version, source_digest,
              date_start, date_end, wallet_count, signal_count, history_count,
              missing_availability_count, has_unknown_availability, gap_metadata_json,
              owner_user_id, imported_at
       FROM smart_money_snapshots ORDER BY imported_at DESC, id DESC LIMIT 100`
    )
    .all() as SnapshotRecordMeta[];
  return rows.filter((r) => canReadOwned(user, r.owner_user_id));
}

export function getSnapshotWithPayload(
  snapshotId: number,
  user: { id: number; role: string } | undefined
): { meta: SnapshotRecordMeta; bundle: SmartMoneyTransferBundle } {
  const row = db
    .prepare(`SELECT * FROM smart_money_snapshots WHERE id = ?`)
    .get(snapshotId) as (SnapshotRecordMeta & { payload_json: string }) | undefined;
  if (!row) {
    throw new SnapshotError(404, 'SNAPSHOT_NOT_FOUND', `Snapshot ${snapshotId} not found.`);
  }
  if (!canReadOwned(user, row.owner_user_id)) {
    throw new SnapshotError(403, 'FORBIDDEN', 'Forbidden: you do not have access to this research snapshot.');
  }
  const { payload_json, ...meta } = row;
  const bundle = JSON.parse(payload_json) as SmartMoneyTransferBundle;
  return { meta, bundle };
}

const ALLOWED_TERMINAL_EXPORT_PATHS = new Set([
  '/api/smart-money/export',
  '/api/exports/smart-money',
]);

function redactToken(text: string, token: string): string {
  let out = String(text || '');
  if (token && token.length >= 6) {
    out = out.split(token).join('[REDACTED]');
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]').slice(0, 240);
}

/**
 * Imports an immutable Smart Money snapshot directly from the server-configured
 * Terminal authenticated export endpoint (`TERMINAL_BASE_URL` + `TERMINAL_EXPORT_TOKEN`).
 * Never accepts arbitrary user-supplied URLs.
 */
export async function importSnapshotFromTerminal(
  input: { snapshotKey: string; exportPath?: string },
  ownerUserId: number
): Promise<SnapshotRecordMeta> {
  const rawBase = (process.env.TERMINAL_BASE_URL || '').trim();
  const exportToken = (process.env.TERMINAL_EXPORT_TOKEN || '').trim();
  if (!rawBase || !exportToken) {
    throw new SnapshotError(
      503,
      'TERMINAL_UNAVAILABLE',
      'Terminal export integration is not configured on the server (TERMINAL_BASE_URL and TERMINAL_EXPORT_TOKEN are required).'
    );
  }

  let parsedBase: URL;
  try {
    parsedBase = new URL(rawBase);
  } catch {
    throw new SnapshotError(503, 'TERMINAL_UNAVAILABLE', 'Configured TERMINAL_BASE_URL is invalid.');
  }
  if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
    throw new SnapshotError(503, 'TERMINAL_UNAVAILABLE', 'Configured TERMINAL_BASE_URL must use http or https.');
  }

  const exportPath = (input.exportPath || '/api/smart-money/export').trim();
  if (!ALLOWED_TERMINAL_EXPORT_PATHS.has(exportPath)) {
    throw new SnapshotError(
      400,
      'INVALID_SNAPSHOT',
      `Export path "${exportPath}" is not in the Terminal export allowlist.`
    );
  }

  const targetUrl = `${parsedBase.origin}${exportPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  let resp: Response;
  try {
    resp = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${exportToken}`,
        'X-App-Id': 'stratlab-pro',
      },
    });
  } catch (err) {
    throw new SnapshotError(
      503,
      'TERMINAL_UNAVAILABLE',
      `Unable to reach Terminal export endpoint (${redactToken(err instanceof Error ? err.message : 'network error', exportToken)}).`
    );
  } finally {
    clearTimeout(timer);
  }

  if (resp.status === 401 || resp.status === 403) {
    const bodyText = await resp.text().catch(() => '');
    throw new SnapshotError(
      401,
      'TERMINAL_EXPORT_UNAUTHORIZED',
      `Terminal rejected snapshot export authorization (HTTP ${resp.status}): ${redactToken(bodyText, exportToken) || 'unauthorized'}`
    );
  }

  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    throw new SnapshotError(
      503,
      'TERMINAL_UNAVAILABLE',
      `Terminal export endpoint returned HTTP ${resp.status}: ${redactToken(bodyText, exportToken)}`
    );
  }

  const bundle = (await resp.json().catch(() => null)) as SmartMoneyTransferBundle | null;
  if (!bundle || typeof bundle !== 'object' || !bundle.tables) {
    throw new SnapshotError(400, 'INVALID_SNAPSHOT', 'Terminal export payload is malformed or missing tables.');
  }

  return importImmutableSnapshot(
    {
      snapshotKey: input.snapshotKey,
      sourceSystem: 'terminal',
      bundle,
    },
    ownerUserId
  );
}

export interface SnapshotBacktestParams {
  symbol: string;
  initialCapital?: number;
  minScoreToEnter?: number;
  exitScoreThreshold?: number;
  feeBps?: number;
  slippageBps?: number;
  allowIncompleteAvailability?: boolean;
  allowIncompleteCoverage?: boolean;
  allowDemoData?: boolean;
}

export interface SnapshotBacktestTrade {
  entryDate: string;
  exitDate: string;
  entryPrice: number;
  exitPrice: number;
  returnPct: number;
  netPnl: number;
  entryScore: number;
  exitReason: string;
}

export interface SnapshotBacktestResult {
  snapshotId: number;
  snapshotKey: string;
  sourceDigest: string;
  algorithmVersion: string;
  symbol: string;
  networkCallsAttempted: 0;
  unbiasedValidationEligible: boolean;
  coverageStatus: 'COMPLETE' | 'INCOMPLETE_GAPS' | 'UNKNOWN_AVAILABILITY';
  availabilityWarning: string | null;
  provenanceClass: string;
  isDemoRun: boolean;
  reproducibilityHash: string;
  coverage: {
    dateStart: string | null;
    dateEnd: string | null;
    dateGapCount: number;
    maxRevision: number;
  };
  pointInTimeAudit: {
    barsEvaluated: number;
    excludedFutureObservations: number;
    excludedUnknownAvailability: number;
  };
  metrics: {
    initialCapital: number;
    finalEquity: number;
    totalReturnPct: number;
    maxDrawdownPct: number;
    totalTrades: number;
    winRatePct: number;
  };
  trades: SnapshotBacktestTrade[];
}

/**
 * Deterministic, zero-network historical backtest executed strictly against an
 * immutable Smart Money snapshot + locally stored price bars.
 *
 * At each daily bar `t`, decisionTime = `${bar.timestamp}T23:59:59.999Z`.
 * Only snapshot observations with `available_at <= decisionTime` are visible,
 * and signals fill at the NEXT bar's open (`t + 1`) with slippage and fees.
 */
export function runHistoricalSnapshotBacktest(
  snapshotId: number,
  params: SnapshotBacktestParams,
  user: { id: number; username?: string; role: string } | undefined
): SnapshotBacktestResult {
  const { meta, bundle } = getSnapshotWithPayload(snapshotId, user);

  if (meta.has_unknown_availability && !params.allowIncompleteAvailability) {
    throw new SnapshotError(
      422,
      'SNAPSHOT_AVAILABILITY_UNKNOWN',
      `Snapshot "${meta.snapshot_key}" has ${meta.missing_availability_count} row(s) with unknown available_at timestamps and cannot support unbiased validation claims. Pass allowIncompleteAvailability: true to run an explicitly caveated exploratory test.`
    );
  }

  const symbol = String(params.symbol || '').trim().toUpperCase();
  if (!symbol) {
    throw new SnapshotError(400, 'INVALID_SNAPSHOT', 'symbol is required for historical snapshot backtest.');
  }

  let gapMeta: { dateGapCount?: number; maxRevision?: number; dateGaps?: Array<{ symbol: string; from: string; to: string; missingDays: number }> } = {};
  try {
    gapMeta = JSON.parse(meta.gap_metadata_json || '{}');
  } catch {
    gapMeta = {};
  }
  const symbolGaps = (gapMeta.dateGaps ?? []).filter((g) => String(g.symbol || '').toUpperCase() === symbol);
  const effectiveGapCount = symbolGaps.length > 0 ? symbolGaps.length : Number(gapMeta.dateGapCount ?? 0);
  const allowGaps = Boolean(params.allowIncompleteCoverage || params.allowIncompleteAvailability);

  if (effectiveGapCount > 0 && !allowGaps) {
    throw new SnapshotError(
      422,
      'SNAPSHOT_INCOMPLETE_COVERAGE',
      `Snapshot "${meta.snapshot_key}" has ${effectiveGapCount} date coverage gap(s) for ${symbol} and cannot support unbiased validation claims. Pass allowIncompleteCoverage: true to run an explicitly caveated exploratory test.`
    );
  }

  // Enforce S02 market-data provenance policy on the local OHLCV bars (zero live network fetch)
  const provCheck = evaluateDatasetProvenance([symbol], '1d', 'forward', Boolean(params.allowDemoData));
  if (!provCheck.ok) {
    throw new SnapshotError(422, 'DATASET_PROVENANCE_BLOCKED', provCheck.error || 'Price dataset provenance blocked.');
  }

  const bars = loadPriceBars(symbol, '1d', 'forward');
  if (bars.length < 5) {
    throw new SnapshotError(
      400,
      'INSUFFICIENT_DATA',
      `Not enough local price bars cached for ${symbol} (need >= 5 bars; historical snapshot engine never performs live API lookups).`
    );
  }

  const initialCapital = Math.max(1000, Number(params.initialCapital ?? 25_000));
  const minScoreToEnter = Number(params.minScoreToEnter ?? 15);
  const exitScoreThreshold = Number(params.exitScoreThreshold ?? 0);
  const feeBps = Math.max(0, Math.min(200, Number(params.feeBps ?? 10)));
  const slippageBps = Math.max(0, Math.min(200, Number(params.slippageBps ?? 10)));
  const oneWayCost = (feeBps + slippageBps) / 10_000;

  // Index snapshot history rows for this symbol (strictly from immutable snapshot — NEVER live SQL tables)
  const symHistory = (bundle.tables.history ?? []).filter((h) => String(h.symbol || '').toUpperCase() === symbol);

  let equity = initialCapital;
  let peakEquity = initialCapital;
  let maxDrawdownPct = 0;
  let openPos: { entryDate: string; entryPrice: number; entryScore: number; qty: number } | null = null;
  let excludedFutureTotal = 0;
  let excludedUnknownTotal = 0;
  const trades: SnapshotBacktestTrade[] = [];

  // Map date -> matching history rows (note: rows still checked against available_at <= decisionTime)
  const historyByDate = new Map<string, ExportHistoryRow[]>();
  for (const h of symHistory) {
    const list = historyByDate.get(h.date) ?? [];
    list.push(h);
    historyByDate.set(h.date, list);
  }

  for (let i = 1; i < bars.length - 1; i++) {
    const bar = bars[i];
    const prevBar = bars[i - 1];
    const nextBar = bars[i + 1];
    const decisionMs = Date.parse(`${bar.timestamp.slice(0, 10)}T23:59:59.999Z`);

    const rawCandidates = historyByDate.get(bar.timestamp.slice(0, 10)) ?? [];
    let latestAllowed: ExportHistoryRow | null = null;
    for (const cand of rawCandidates) {
      const availMs = parseTimestampMs(cand.available_at);
      if (availMs === null) {
        excludedUnknownTotal += 1;
        continue;
      }
      if (availMs > decisionMs) {
        excludedFutureTotal += 1;
        continue;
      }
      if (!latestAllowed || Number(cand.revision ?? 1) >= Number(latestAllowed.revision ?? 1)) {
        latestAllowed = cand;
      }
    }

    if (!latestAllowed) continue;

    const change24hPct = prevBar.close > 0 ? ((bar.close - prevBar.close) / prevBar.close) * 100 : 0;
    const scored = computeSmartScore({
      change24hPct,
      fundingAprPct: Number(latestAllowed.funding_apr_pct ?? 0),
      basisPremiumBps: 0,
      topPosRatio: latestAllowed.top_trader_ls,
      globalRatio: latestAllowed.crowd_ls,
      takerBuyPct1h: latestAllowed.taker_buy_pct,
    });

    // Execute transitions strictly at NEXT bar's open (zero look-ahead)
    if (!openPos && scored.score >= minScoreToEnter) {
      const fillEntry = nextBar.open * (1 + oneWayCost);
      const qty = equity / fillEntry;
      openPos = {
        entryDate: nextBar.timestamp,
        entryPrice: fillEntry,
        entryScore: scored.score,
        qty,
      };
    } else if (openPos && scored.score <= exitScoreThreshold) {
      const fillExit = nextBar.open * (1 - oneWayCost);
      const netPnl = (fillExit - openPos.entryPrice) * openPos.qty;
      const returnPct = ((fillExit - openPos.entryPrice) / openPos.entryPrice) * 100;
      equity += netPnl;
      peakEquity = Math.max(peakEquity, equity);
      const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
      maxDrawdownPct = Math.max(maxDrawdownPct, dd);

      trades.push({
        entryDate: openPos.entryDate,
        exitDate: nextBar.timestamp,
        entryPrice: Number(openPos.entryPrice.toFixed(4)),
        exitPrice: Number(fillExit.toFixed(4)),
        returnPct: Number(returnPct.toFixed(2)),
        netPnl: Number(netPnl.toFixed(2)),
        entryScore: openPos.entryScore,
        exitReason: `Smart score ${scored.score} <= ${exitScoreThreshold}`,
      });
      openPos = null;
    }
  }

  // Close any open position at final bar close
  if (openPos) {
    const lastBar = bars[bars.length - 1];
    const fillExit = lastBar.close * (1 - oneWayCost);
    const netPnl = (fillExit - openPos.entryPrice) * openPos.qty;
    const returnPct = ((fillExit - openPos.entryPrice) / openPos.entryPrice) * 100;
    equity += netPnl;
    peakEquity = Math.max(peakEquity, equity);
    const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    maxDrawdownPct = Math.max(maxDrawdownPct, dd);

    trades.push({
      entryDate: openPos.entryDate,
      exitDate: lastBar.timestamp,
      entryPrice: Number(openPos.entryPrice.toFixed(4)),
      exitPrice: Number(fillExit.toFixed(4)),
      returnPct: Number(returnPct.toFixed(2)),
      netPnl: Number(netPnl.toFixed(2)),
      entryScore: openPos.entryScore,
      exitReason: 'End of snapshot window',
    });
  }

  const wins = trades.filter((t) => t.netPnl > 0).length;
  const totalReturnPct = ((equity - initialCapital) / initialCapital) * 100;

  const reproducibilityHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        snapshotKey: meta.snapshot_key,
        sourceDigest: meta.source_digest,
        algorithmVersion: meta.algorithm_version,
        symbol,
        initialCapital,
        minScoreToEnter,
        exitScoreThreshold,
        feeBps,
        slippageBps,
        trades,
      })
    )
    .digest('hex');

  const warnings: string[] = [];
  if (meta.has_unknown_availability) {
    warnings.push(
      `Snapshot contains ${meta.missing_availability_count} observation(s) with unknown available_at timestamps; excluded from point-in-time evaluation.`
    );
  }
  if (effectiveGapCount > 0) {
    warnings.push(
      `Snapshot contains ${effectiveGapCount} date coverage gap(s); result is NOT eligible for unbiased validation claims.`
    );
  }
  if (provCheck.isDemoRun) {
    warnings.push(provCheck.provenanceWarning || 'Ran on demo/synthetic price bars.');
  }

  const coverageStatus: SnapshotBacktestResult['coverageStatus'] = meta.has_unknown_availability
    ? 'UNKNOWN_AVAILABILITY'
    : effectiveGapCount > 0
    ? 'INCOMPLETE_GAPS'
    : 'COMPLETE';
  const unbiasedValidationEligible =
    !meta.has_unknown_availability && effectiveGapCount === 0 && !provCheck.isDemoRun;
  const availabilityWarning = warnings.length > 0 ? warnings.join(' ') : null;

  return {
    snapshotId: meta.id,
    snapshotKey: meta.snapshot_key,
    sourceDigest: meta.source_digest,
    algorithmVersion: meta.algorithm_version,
    symbol,
    networkCallsAttempted: 0,
    unbiasedValidationEligible,
    coverageStatus,
    availabilityWarning,
    provenanceClass: provCheck.provenanceClass,
    isDemoRun: provCheck.isDemoRun,
    reproducibilityHash,
    coverage: {
      dateStart: meta.date_start,
      dateEnd: meta.date_end,
      dateGapCount: effectiveGapCount,
      maxRevision: Number(gapMeta.maxRevision ?? 1),
    },
    pointInTimeAudit: {
      barsEvaluated: bars.length,
      excludedFutureObservations: excludedFutureTotal,
      excludedUnknownAvailability: excludedUnknownTotal,
    },
    metrics: {
      initialCapital,
      finalEquity: Number(equity.toFixed(2)),
      totalReturnPct: Number(totalReturnPct.toFixed(2)),
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
      totalTrades: trades.length,
      winRatePct: trades.length > 0 ? Number(((wins / trades.length) * 100).toFixed(1)) : 0,
    },
    trades,
  };
}
