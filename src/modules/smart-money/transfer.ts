/**
 * Portable Crypto & Memecoin Smart Money Module — Transfer, Reconciliation & Reverse-Delta Tooling
 *
 * Implements the Stage S05 Data Migration Protocol:
 * 1. `exportSmartMoneyBundle(db, options)` — deterministic JSON export with canonical SHA-256 digests
 * 2. `importSmartMoneyBundle(db, bundle, options)` — dry-run + idempotent upsert preserving IDs,
 *    `available_at` (NULL stays NULL), `revision`, and `owner_user_id`, with explicit rejected records
 * 3. `reconcileSmartMoneyStores(sourceDb, destDb)` — entity/date/tenant counts, key uniqueness,
 *    orphan wallet checks, canonical SHA-256 digests, and per-key diffs
 * 4. `importReverseDelta(targetDb, deltaBundle, options)` — revision-guarded rollback/reverse sync
 *    that never overwrites higher revisions and never invents historical `available_at` timestamps
 */
import crypto from 'node:crypto';
import type { CollectorState } from './collectorControl.ts';
import { SIGNAL_ALGORITHM_VERSION } from './signals.ts';
import { ensureSmartMoneyTransferSchema, type SqliteLikeDatabase } from './storage.ts';

const VALID_WALLET_CHAINS = new Set(['BTC', 'ETH', 'BASE', 'ARB', 'BSC', 'SOL', 'HYPERLIQUID']);
const VALID_DIRECTIONS = new Set(['long', 'short']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ExportWalletRow {
  id?: number;
  label: string;
  chain: string;
  address: string;
  category: string;
  notes: string;
  last_native_balance: number | null;
  prev_native_balance: number | null;
  last_usd_value: number | null;
  prev_usd_value: number | null;
  hyperliquid_equity_usd: number | null;
  open_perp_count: number;
  net_flow_label: string;
  provider: string;
  last_checked_at: string | null;
  created_at: string;
  available_at: string | null;
  revision: number;
  owner_user_id: number | null;
}

export interface ExportSignalRow {
  id?: number;
  signal_key: string;
  chain: string;
  symbol: string;
  wallet_id: number | null;
  wallet_label: string;
  action: string;
  direction: string;
  notional_usd: number;
  reference_price: number;
  confidence_score: number;
  rationale: string;
  tx_hash: string;
  detected_at: string;
  available_at: string | null;
  revision: number;
  owner_user_id: number | null;
}

export interface ExportHistoryRow {
  id?: number;
  symbol: string;
  date: string;
  funding_apr_pct: number | null;
  top_trader_ls: number | null;
  crowd_ls: number | null;
  taker_buy_pct: number | null;
  stablecoin_supply_usd: number | null;
  stablecoin_7d_flow_usd: number | null;
  source: string;
  updated_at: string;
  available_at: string | null;
  revision: number;
  owner_user_id: number | null;
}

export interface SmartMoneyTransferBundle {
  schemaVersion: '1.0';
  algorithmVersion: string;
  exportedAt: string;
  collectorState: CollectorState | 'unknown';
  counts: {
    wallets: number;
    signals: number;
    history: number;
  };
  digests: {
    wallets: string;
    signals: string;
    history: string;
    overall: string;
  };
  tables: {
    wallets: ExportWalletRow[];
    signals: ExportSignalRow[];
    history: ExportHistoryRow[];
  };
}

export interface RejectedTransferRow {
  table: 'wallets' | 'signals' | 'history';
  key: string;
  reason: string;
  row: unknown;
}

export interface ImportTransferReport {
  dryRun: boolean;
  totals: {
    inserted: number;
    updated: number;
    skipped: number;
    rejected: number;
  };
  byTable: {
    wallets: { inserted: number; updated: number; skipped: number; rejected: number };
    signals: { inserted: number; updated: number; skipped: number; rejected: number };
    history: { inserted: number; updated: number; skipped: number; rejected: number };
  };
  rejected: RejectedTransferRow[];
  digestsAfter: {
    wallets: string;
    signals: string;
    history: string;
    overall: string;
  };
}

export interface ReverseDeltaReport {
  dryRun: boolean;
  totals: {
    inserted: number;
    updated: number;
    skippedSame: number;
    skippedStale: number;
    rejected: number;
  };
  byTable: {
    wallets: { inserted: number; updated: number; skippedSame: number; skippedStale: number; rejected: number };
    signals: { inserted: number; updated: number; skippedSame: number; skippedStale: number; rejected: number };
    history: { inserted: number; updated: number; skippedSame: number; skippedStale: number; rejected: number };
  };
  rejected: RejectedTransferRow[];
}

export interface TableReconciliationSummary {
  sourceCount: number;
  destCount: number;
  countMatch: boolean;
  sourceDigest: string;
  destDigest: string;
  digestMatch: boolean;
  byTenant: {
    source: Record<string, number>;
    destination: Record<string, number>;
  };
  byDate?: {
    source: Record<string, number>;
    destination: Record<string, number>;
  };
}

export interface ReconciliationReport {
  matched: boolean;
  checkedAt: string;
  tables: {
    wallets: TableReconciliationSummary;
    signals: TableReconciliationSummary;
    history: TableReconciliationSummary;
  };
  orphans: {
    source: Array<{ signal_key: string; wallet_id: number }>;
    destination: Array<{ signal_key: string; wallet_id: number }>;
  };
  keyViolations: Array<{ side: 'source' | 'destination'; table: string; key: string; count: number }>;
  diffs: Array<{ table: 'wallets' | 'signals' | 'history'; key: string; status: 'missing_in_dest' | 'extra_in_dest' | 'content_mismatch' }>;
}

function sha256(input: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function walletKey(row: Pick<ExportWalletRow, 'chain' | 'address'>): string {
  return `${String(row.chain).toUpperCase()}:${String(row.address).toLowerCase()}`;
}

function historyKey(row: Pick<ExportHistoryRow, 'symbol' | 'date'>): string {
  return `${String(row.symbol).toUpperCase()}:${String(row.date)}`;
}

function canonicalWallet(r: ExportWalletRow) {
  return {
    label: String(r.label),
    chain: String(r.chain).toUpperCase(),
    address: String(r.address),
    category: String(r.category || 'Whale'),
    notes: String(r.notes || ''),
    last_native_balance: r.last_native_balance ?? null,
    prev_native_balance: r.prev_native_balance ?? null,
    last_usd_value: r.last_usd_value ?? null,
    prev_usd_value: r.prev_usd_value ?? null,
    hyperliquid_equity_usd: r.hyperliquid_equity_usd ?? null,
    open_perp_count: Number(r.open_perp_count || 0),
    net_flow_label: String(r.net_flow_label || 'Unchecked'),
    provider: String(r.provider || ''),
    last_checked_at: r.last_checked_at ?? null,
    available_at: r.available_at ?? null,
    revision: Number(r.revision ?? 1),
    owner_user_id: r.owner_user_id ?? null,
  };
}

function canonicalSignal(r: ExportSignalRow) {
  return {
    signal_key: String(r.signal_key),
    chain: String(r.chain),
    symbol: String(r.symbol),
    wallet_id: r.wallet_id ?? null,
    wallet_label: String(r.wallet_label || ''),
    action: String(r.action),
    direction: String(r.direction || 'long'),
    notional_usd: Number(r.notional_usd || 0),
    reference_price: Number(r.reference_price || 0),
    confidence_score: Number(r.confidence_score || 50),
    rationale: String(r.rationale || ''),
    tx_hash: String(r.tx_hash || ''),
    detected_at: String(r.detected_at || ''),
    available_at: r.available_at ?? null,
    revision: Number(r.revision ?? 1),
    owner_user_id: r.owner_user_id ?? null,
  };
}

function canonicalHistory(r: ExportHistoryRow) {
  return {
    symbol: String(r.symbol).toUpperCase(),
    date: String(r.date),
    funding_apr_pct: r.funding_apr_pct ?? null,
    top_trader_ls: r.top_trader_ls ?? null,
    crowd_ls: r.crowd_ls ?? null,
    taker_buy_pct: r.taker_buy_pct ?? null,
    stablecoin_supply_usd: r.stablecoin_supply_usd ?? null,
    stablecoin_7d_flow_usd: r.stablecoin_7d_flow_usd ?? null,
    source: String(r.source || 'live_sync'),
    available_at: r.available_at ?? null,
    revision: Number(r.revision ?? 1),
    owner_user_id: r.owner_user_id ?? null,
  };
}

export function computeSmartMoneyBundleDigests(tables: {
  wallets: ExportWalletRow[];
  signals: ExportSignalRow[];
  history: ExportHistoryRow[];
}) {
  const normW = [...tables.wallets]
    .sort((a, b) => walletKey(a).localeCompare(walletKey(b)))
    .map(canonicalWallet);
  const normS = [...tables.signals]
    .sort((a, b) => String(a.signal_key).localeCompare(String(b.signal_key)))
    .map(canonicalSignal);
  const normH = [...tables.history]
    .sort((a, b) => historyKey(a).localeCompare(historyKey(b)))
    .map(canonicalHistory);

  const wallets = sha256(normW);
  const signals = sha256(normS);
  const history = sha256(normH);
  const overall = sha256({ wallets, signals, history });
  return { wallets, signals, history, overall };
}

const computeDigestsFromTables = computeSmartMoneyBundleDigests;

function readAllTables(db: SqliteLikeDatabase): {
  wallets: ExportWalletRow[];
  signals: ExportSignalRow[];
  history: ExportHistoryRow[];
} {
  ensureSmartMoneyTransferSchema(db);
  const wallets = db
    .prepare(`SELECT * FROM smart_money_wallets ORDER BY chain ASC, address ASC, id ASC`)
    .all() as ExportWalletRow[];
  const signals = db
    .prepare(`SELECT * FROM smart_money_signals ORDER BY signal_key ASC, id ASC`)
    .all() as ExportSignalRow[];
  const history = db
    .prepare(`SELECT * FROM smart_money_history ORDER BY symbol ASC, date ASC, id ASC`)
    .all() as ExportHistoryRow[];
  return { wallets, signals, history };
}

export function exportSmartMoneyBundle(
  db: SqliteLikeDatabase,
  options: { collectorState?: CollectorState | 'unknown' } = {}
): SmartMoneyTransferBundle {
  const tables = readAllTables(db);
  const digests = computeDigestsFromTables(tables);
  return {
    schemaVersion: '1.0',
    algorithmVersion: SIGNAL_ALGORITHM_VERSION,
    exportedAt: new Date().toISOString(),
    collectorState: options.collectorState ?? 'unknown',
    counts: {
      wallets: tables.wallets.length,
      signals: tables.signals.length,
      history: tables.history.length,
    },
    digests,
    tables,
  };
}

function validateWalletRow(raw: any): { ok: true; row: ExportWalletRow } | { ok: false; reason: string; key: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'Wallet row must be an object', key: 'unknown' };
  const chain = String(raw.chain || '').toUpperCase();
  const address = String(raw.address || '').trim();
  const label = String(raw.label || '').trim();
  const key = `${chain}:${address}`;
  if (!VALID_WALLET_CHAINS.has(chain)) return { ok: false, reason: `Unsupported wallet chain "${chain}"`, key };
  if (address.length < 16) return { ok: false, reason: 'Missing or invalid wallet address', key };
  if (label.length < 1) return { ok: false, reason: 'Missing wallet label', key };
  return {
    ok: true,
    row: {
      id: typeof raw.id === 'number' && Number.isInteger(raw.id) && raw.id > 0 ? raw.id : undefined,
      label,
      chain,
      address,
      category: String(raw.category || 'Whale'),
      notes: String(raw.notes || ''),
      last_native_balance: raw.last_native_balance ?? null,
      prev_native_balance: raw.prev_native_balance ?? null,
      last_usd_value: raw.last_usd_value ?? null,
      prev_usd_value: raw.prev_usd_value ?? null,
      hyperliquid_equity_usd: raw.hyperliquid_equity_usd ?? null,
      open_perp_count: Number(raw.open_perp_count || 0),
      net_flow_label: String(raw.net_flow_label || 'Unchecked'),
      provider: String(raw.provider || ''),
      last_checked_at: raw.last_checked_at ?? null,
      created_at: typeof raw.created_at === 'string' && raw.created_at ? raw.created_at : new Date().toISOString(),
      // NEVER invent available_at — preserve null verbatim
      available_at: raw.available_at ?? null,
      revision: Math.max(1, Number.isFinite(Number(raw.revision)) ? Math.round(Number(raw.revision)) : 1),
      owner_user_id: raw.owner_user_id ?? null,
    },
  };
}

function validateSignalRow(raw: any): { ok: true; row: ExportSignalRow } | { ok: false; reason: string; key: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'Signal row must be an object', key: 'unknown' };
  const signalKey = String(raw.signal_key || '').trim();
  const chain = String(raw.chain || '').trim();
  const symbol = String(raw.symbol || '').trim();
  const action = String(raw.action || '').trim();
  const direction = String(raw.direction || 'long').toLowerCase();
  if (!signalKey) return { ok: false, reason: 'Missing signal_key', key: '(empty)' };
  if (!chain || !symbol) return { ok: false, reason: 'Missing chain or symbol', key: signalKey };
  if (!action) return { ok: false, reason: 'Missing signal action', key: signalKey };
  if (!VALID_DIRECTIONS.has(direction)) {
    return { ok: false, reason: `Invalid signal direction "${direction}"`, key: signalKey };
  }
  return {
    ok: true,
    row: {
      id: typeof raw.id === 'number' && Number.isInteger(raw.id) && raw.id > 0 ? raw.id : undefined,
      signal_key: signalKey,
      chain,
      symbol,
      wallet_id: raw.wallet_id ?? null,
      wallet_label: String(raw.wallet_label || ''),
      action,
      direction,
      notional_usd: Number(raw.notional_usd || 0),
      reference_price: Number(raw.reference_price || 0),
      confidence_score: Number(raw.confidence_score || 50),
      rationale: String(raw.rationale || ''),
      tx_hash: String(raw.tx_hash || ''),
      detected_at: typeof raw.detected_at === 'string' && raw.detected_at ? raw.detected_at : new Date().toISOString(),
      available_at: raw.available_at ?? null,
      revision: Math.max(1, Number.isFinite(Number(raw.revision)) ? Math.round(Number(raw.revision)) : 1),
      owner_user_id: raw.owner_user_id ?? null,
    },
  };
}

function validateHistoryRow(raw: any): { ok: true; row: ExportHistoryRow } | { ok: false; reason: string; key: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'History row must be an object', key: 'unknown' };
  const symbol = String(raw.symbol || '').trim().toUpperCase();
  const date = String(raw.date || '').trim();
  const key = `${symbol}:${date}`;
  if (!symbol) return { ok: false, reason: 'Missing history symbol', key };
  if (!ISO_DATE_RE.test(date)) return { ok: false, reason: `Invalid history date "${date}" (expected YYYY-MM-DD)`, key };
  return {
    ok: true,
    row: {
      id: typeof raw.id === 'number' && Number.isInteger(raw.id) && raw.id > 0 ? raw.id : undefined,
      symbol,
      date,
      funding_apr_pct: raw.funding_apr_pct ?? null,
      top_trader_ls: raw.top_trader_ls ?? null,
      crowd_ls: raw.crowd_ls ?? null,
      taker_buy_pct: raw.taker_buy_pct ?? null,
      stablecoin_supply_usd: raw.stablecoin_supply_usd ?? null,
      stablecoin_7d_flow_usd: raw.stablecoin_7d_flow_usd ?? null,
      source: String(raw.source || 'live_sync'),
      updated_at: typeof raw.updated_at === 'string' && raw.updated_at ? raw.updated_at : new Date().toISOString(),
      available_at: raw.available_at ?? null,
      revision: Math.max(1, Number.isFinite(Number(raw.revision)) ? Math.round(Number(raw.revision)) : 1),
      owner_user_id: raw.owner_user_id ?? null,
    },
  };
}

function insertWallet(db: SqliteLikeDatabase, row: ExportWalletRow): void {
  const idTaken =
    row.id !== undefined &&
    Boolean(db.prepare(`SELECT 1 FROM smart_money_wallets WHERE id = ?`).get(row.id));
  if (row.id !== undefined && !idTaken) {
    db.prepare(
      `INSERT INTO smart_money_wallets (
        id, label, chain, address, category, notes, last_native_balance, prev_native_balance,
        last_usd_value, prev_usd_value, hyperliquid_equity_usd, open_perp_count,
        net_flow_label, provider, last_checked_at, created_at, available_at, revision, owner_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.id,
      row.label,
      row.chain,
      row.address,
      row.category,
      row.notes,
      row.last_native_balance,
      row.prev_native_balance,
      row.last_usd_value,
      row.prev_usd_value,
      row.hyperliquid_equity_usd,
      row.open_perp_count,
      row.net_flow_label,
      row.provider,
      row.last_checked_at,
      row.created_at,
      row.available_at,
      row.revision,
      row.owner_user_id
    );
  } else {
    db.prepare(
      `INSERT INTO smart_money_wallets (
        label, chain, address, category, notes, last_native_balance, prev_native_balance,
        last_usd_value, prev_usd_value, hyperliquid_equity_usd, open_perp_count,
        net_flow_label, provider, last_checked_at, created_at, available_at, revision, owner_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.label,
      row.chain,
      row.address,
      row.category,
      row.notes,
      row.last_native_balance,
      row.prev_native_balance,
      row.last_usd_value,
      row.prev_usd_value,
      row.hyperliquid_equity_usd,
      row.open_perp_count,
      row.net_flow_label,
      row.provider,
      row.last_checked_at,
      row.created_at,
      row.available_at,
      row.revision,
      row.owner_user_id
    );
  }
}

function updateWalletByKey(db: SqliteLikeDatabase, row: ExportWalletRow): void {
  db.prepare(
    `UPDATE smart_money_wallets
     SET label = ?, category = ?, notes = ?, last_native_balance = ?, prev_native_balance = ?,
         last_usd_value = ?, prev_usd_value = ?, hyperliquid_equity_usd = ?, open_perp_count = ?,
         net_flow_label = ?, provider = ?, last_checked_at = ?, available_at = ?, revision = ?, owner_user_id = ?
     WHERE chain = ? AND lower(address) = lower(?)`
  ).run(
    row.label,
    row.category,
    row.notes,
    row.last_native_balance,
    row.prev_native_balance,
    row.last_usd_value,
    row.prev_usd_value,
    row.hyperliquid_equity_usd,
    row.open_perp_count,
    row.net_flow_label,
    row.provider,
    row.last_checked_at,
    row.available_at,
    row.revision,
    row.owner_user_id,
    row.chain,
    row.address
  );
}

function insertSignal(db: SqliteLikeDatabase, row: ExportSignalRow): void {
  const idTaken =
    row.id !== undefined &&
    Boolean(db.prepare(`SELECT 1 FROM smart_money_signals WHERE id = ?`).get(row.id));
  if (row.id !== undefined && !idTaken) {
    db.prepare(
      `INSERT INTO smart_money_signals (
        id, signal_key, chain, symbol, wallet_id, wallet_label, action, direction,
        notional_usd, reference_price, confidence_score, rationale, tx_hash, detected_at,
        available_at, revision, owner_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.id,
      row.signal_key,
      row.chain,
      row.symbol,
      row.wallet_id,
      row.wallet_label,
      row.action,
      row.direction,
      row.notional_usd,
      row.reference_price,
      row.confidence_score,
      row.rationale,
      row.tx_hash,
      row.detected_at,
      row.available_at,
      row.revision,
      row.owner_user_id
    );
  } else {
    db.prepare(
      `INSERT INTO smart_money_signals (
        signal_key, chain, symbol, wallet_id, wallet_label, action, direction,
        notional_usd, reference_price, confidence_score, rationale, tx_hash, detected_at,
        available_at, revision, owner_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.signal_key,
      row.chain,
      row.symbol,
      row.wallet_id,
      row.wallet_label,
      row.action,
      row.direction,
      row.notional_usd,
      row.reference_price,
      row.confidence_score,
      row.rationale,
      row.tx_hash,
      row.detected_at,
      row.available_at,
      row.revision,
      row.owner_user_id
    );
  }
}

function updateSignalByKey(db: SqliteLikeDatabase, row: ExportSignalRow): void {
  db.prepare(
    `UPDATE smart_money_signals
     SET chain = ?, symbol = ?, wallet_id = ?, wallet_label = ?, action = ?, direction = ?,
         notional_usd = ?, reference_price = ?, confidence_score = ?, rationale = ?, tx_hash = ?,
         detected_at = ?, available_at = ?, revision = ?, owner_user_id = ?
     WHERE signal_key = ?`
  ).run(
    row.chain,
    row.symbol,
    row.wallet_id,
    row.wallet_label,
    row.action,
    row.direction,
    row.notional_usd,
    row.reference_price,
    row.confidence_score,
    row.rationale,
    row.tx_hash,
    row.detected_at,
    row.available_at,
    row.revision,
    row.owner_user_id,
    row.signal_key
  );
}

function insertHistory(db: SqliteLikeDatabase, row: ExportHistoryRow): void {
  const idTaken =
    row.id !== undefined &&
    Boolean(db.prepare(`SELECT 1 FROM smart_money_history WHERE id = ?`).get(row.id));
  if (row.id !== undefined && !idTaken) {
    db.prepare(
      `INSERT INTO smart_money_history (
        id, symbol, date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct,
        stablecoin_supply_usd, stablecoin_7d_flow_usd, source, updated_at,
        available_at, revision, owner_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.id,
      row.symbol,
      row.date,
      row.funding_apr_pct,
      row.top_trader_ls,
      row.crowd_ls,
      row.taker_buy_pct,
      row.stablecoin_supply_usd,
      row.stablecoin_7d_flow_usd,
      row.source,
      row.updated_at,
      row.available_at,
      row.revision,
      row.owner_user_id
    );
  } else {
    db.prepare(
      `INSERT INTO smart_money_history (
        symbol, date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct,
        stablecoin_supply_usd, stablecoin_7d_flow_usd, source, updated_at,
        available_at, revision, owner_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.symbol,
      row.date,
      row.funding_apr_pct,
      row.top_trader_ls,
      row.crowd_ls,
      row.taker_buy_pct,
      row.stablecoin_supply_usd,
      row.stablecoin_7d_flow_usd,
      row.source,
      row.updated_at,
      row.available_at,
      row.revision,
      row.owner_user_id
    );
  }
}

function updateHistoryByKey(db: SqliteLikeDatabase, row: ExportHistoryRow): void {
  db.prepare(
    `UPDATE smart_money_history
     SET funding_apr_pct = ?, top_trader_ls = ?, crowd_ls = ?, taker_buy_pct = ?,
         stablecoin_supply_usd = ?, stablecoin_7d_flow_usd = ?, source = ?, updated_at = ?,
         available_at = ?, revision = ?, owner_user_id = ?
     WHERE symbol = ? AND date = ?`
  ).run(
    row.funding_apr_pct,
    row.top_trader_ls,
    row.crowd_ls,
    row.taker_buy_pct,
    row.stablecoin_supply_usd,
    row.stablecoin_7d_flow_usd,
    row.source,
    row.updated_at,
    row.available_at,
    row.revision,
    row.owner_user_id,
    row.symbol,
    row.date
  );
}

export function importSmartMoneyBundle(
  db: SqliteLikeDatabase,
  bundle: Partial<SmartMoneyTransferBundle> & { tables?: { wallets?: unknown[]; signals?: unknown[]; history?: unknown[] } },
  options: { dryRun?: boolean } = {}
): ImportTransferReport {
  const dryRun = Boolean(options.dryRun);
  ensureSmartMoneyTransferSchema(db);

  const existing = readAllTables(db);
  const existingWallets = new Map(existing.wallets.map((w) => [walletKey(w), w]));
  const existingSignals = new Map(existing.signals.map((s) => [s.signal_key, s]));
  const existingHistory = new Map(existing.history.map((h) => [historyKey(h), h]));

  const rejected: RejectedTransferRow[] = [];
  const byTable = {
    wallets: { inserted: 0, updated: 0, skipped: 0, rejected: 0 },
    signals: { inserted: 0, updated: 0, skipped: 0, rejected: 0 },
    history: { inserted: 0, updated: 0, skipped: 0, rejected: 0 },
  };

  const apply = () => {
    for (const raw of bundle.tables?.wallets ?? []) {
      const v = validateWalletRow(raw);
      if (!v.ok) {
        byTable.wallets.rejected += 1;
        rejected.push({ table: 'wallets', key: v.key, reason: v.reason, row: raw });
        continue;
      }
      const key = walletKey(v.row);
      const cur = existingWallets.get(key);
      if (!cur) {
        byTable.wallets.inserted += 1;
        if (!dryRun) insertWallet(db, v.row);
        existingWallets.set(key, v.row);
      } else if (sha256(canonicalWallet(cur)) === sha256(canonicalWallet(v.row))) {
        byTable.wallets.skipped += 1;
      } else {
        byTable.wallets.updated += 1;
        if (!dryRun) updateWalletByKey(db, v.row);
        existingWallets.set(key, v.row);
      }
    }

    for (const raw of bundle.tables?.signals ?? []) {
      const v = validateSignalRow(raw);
      if (!v.ok) {
        byTable.signals.rejected += 1;
        rejected.push({ table: 'signals', key: v.key, reason: v.reason, row: raw });
        continue;
      }
      const cur = existingSignals.get(v.row.signal_key);
      if (!cur) {
        byTable.signals.inserted += 1;
        if (!dryRun) insertSignal(db, v.row);
        existingSignals.set(v.row.signal_key, v.row);
      } else if (sha256(canonicalSignal(cur)) === sha256(canonicalSignal(v.row))) {
        byTable.signals.skipped += 1;
      } else {
        byTable.signals.updated += 1;
        if (!dryRun) updateSignalByKey(db, v.row);
        existingSignals.set(v.row.signal_key, v.row);
      }
    }

    for (const raw of bundle.tables?.history ?? []) {
      const v = validateHistoryRow(raw);
      if (!v.ok) {
        byTable.history.rejected += 1;
        rejected.push({ table: 'history', key: v.key, reason: v.reason, row: raw });
        continue;
      }
      const key = historyKey(v.row);
      const cur = existingHistory.get(key);
      if (!cur) {
        byTable.history.inserted += 1;
        if (!dryRun) insertHistory(db, v.row);
        existingHistory.set(key, v.row);
      } else if (sha256(canonicalHistory(cur)) === sha256(canonicalHistory(v.row))) {
        byTable.history.skipped += 1;
      } else {
        byTable.history.updated += 1;
        if (!dryRun) updateHistoryByKey(db, v.row);
        existingHistory.set(key, v.row);
      }
    }
  };

  if (dryRun) {
    apply();
  } else {
    db.transaction(apply)();
  }

  const afterTables = readAllTables(db);
  return {
    dryRun,
    totals: {
      inserted: byTable.wallets.inserted + byTable.signals.inserted + byTable.history.inserted,
      updated: byTable.wallets.updated + byTable.signals.updated + byTable.history.updated,
      skipped: byTable.wallets.skipped + byTable.signals.skipped + byTable.history.skipped,
      rejected: rejected.length,
    },
    byTable,
    rejected,
    digestsAfter: computeDigestsFromTables(afterTables),
  };
}

export function importReverseDelta(
  targetDb: SqliteLikeDatabase,
  deltaBundle: Partial<SmartMoneyTransferBundle> & { tables?: { wallets?: unknown[]; signals?: unknown[]; history?: unknown[] } },
  options: { dryRun?: boolean } = {}
): ReverseDeltaReport {
  const dryRun = Boolean(options.dryRun);
  ensureSmartMoneyTransferSchema(targetDb);

  const existing = readAllTables(targetDb);
  const existingWallets = new Map(existing.wallets.map((w) => [walletKey(w), w]));
  const existingSignals = new Map(existing.signals.map((s) => [s.signal_key, s]));
  const existingHistory = new Map(existing.history.map((h) => [historyKey(h), h]));

  const rejected: RejectedTransferRow[] = [];
  const byTable = {
    wallets: { inserted: 0, updated: 0, skippedSame: 0, skippedStale: 0, rejected: 0 },
    signals: { inserted: 0, updated: 0, skippedSame: 0, skippedStale: 0, rejected: 0 },
    history: { inserted: 0, updated: 0, skippedSame: 0, skippedStale: 0, rejected: 0 },
  };

  const apply = () => {
    for (const raw of deltaBundle.tables?.wallets ?? []) {
      const v = validateWalletRow(raw);
      if (!v.ok) {
        byTable.wallets.rejected += 1;
        rejected.push({ table: 'wallets', key: v.key, reason: v.reason, row: raw });
        continue;
      }
      const key = walletKey(v.row);
      const cur = existingWallets.get(key);
      if (!cur) {
        byTable.wallets.inserted += 1;
        if (!dryRun) insertWallet(targetDb, v.row);
        existingWallets.set(key, v.row);
      } else if (v.row.revision > Number(cur.revision ?? 1)) {
        byTable.wallets.updated += 1;
        if (!dryRun) updateWalletByKey(targetDb, v.row);
        existingWallets.set(key, v.row);
      } else if (sha256(canonicalWallet(cur)) === sha256(canonicalWallet(v.row))) {
        byTable.wallets.skippedSame += 1;
      } else {
        byTable.wallets.skippedStale += 1;
      }
    }

    for (const raw of deltaBundle.tables?.signals ?? []) {
      const v = validateSignalRow(raw);
      if (!v.ok) {
        byTable.signals.rejected += 1;
        rejected.push({ table: 'signals', key: v.key, reason: v.reason, row: raw });
        continue;
      }
      const cur = existingSignals.get(v.row.signal_key);
      if (!cur) {
        byTable.signals.inserted += 1;
        if (!dryRun) insertSignal(targetDb, v.row);
        existingSignals.set(v.row.signal_key, v.row);
      } else if (v.row.revision > Number(cur.revision ?? 1)) {
        byTable.signals.updated += 1;
        if (!dryRun) updateSignalByKey(targetDb, v.row);
        existingSignals.set(v.row.signal_key, v.row);
      } else if (sha256(canonicalSignal(cur)) === sha256(canonicalSignal(v.row))) {
        byTable.signals.skippedSame += 1;
      } else {
        byTable.signals.skippedStale += 1;
      }
    }

    for (const raw of deltaBundle.tables?.history ?? []) {
      const v = validateHistoryRow(raw);
      if (!v.ok) {
        byTable.history.rejected += 1;
        rejected.push({ table: 'history', key: v.key, reason: v.reason, row: raw });
        continue;
      }
      const key = historyKey(v.row);
      const cur = existingHistory.get(key);
      if (!cur) {
        byTable.history.inserted += 1;
        if (!dryRun) insertHistory(targetDb, v.row);
        existingHistory.set(key, v.row);
      } else if (v.row.revision > Number(cur.revision ?? 1)) {
        byTable.history.updated += 1;
        if (!dryRun) updateHistoryByKey(targetDb, v.row);
        existingHistory.set(key, v.row);
      } else if (sha256(canonicalHistory(cur)) === sha256(canonicalHistory(v.row))) {
        byTable.history.skippedSame += 1;
      } else {
        byTable.history.skippedStale += 1;
      }
    }
  };

  if (dryRun) {
    apply();
  } else {
    targetDb.transaction(apply)();
  }

  return {
    dryRun,
    totals: {
      inserted: byTable.wallets.inserted + byTable.signals.inserted + byTable.history.inserted,
      updated: byTable.wallets.updated + byTable.signals.updated + byTable.history.updated,
      skippedSame: byTable.wallets.skippedSame + byTable.signals.skippedSame + byTable.history.skippedSame,
      skippedStale: byTable.wallets.skippedStale + byTable.signals.skippedStale + byTable.history.skippedStale,
      rejected: rejected.length,
    },
    byTable,
    rejected,
  };
}

function groupByTenant<T extends { owner_user_id: number | null }>(rows: T[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) {
    const k = r.owner_user_id === null || r.owner_user_id === undefined ? 'unassigned' : String(r.owner_user_id);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

function groupByDate<T>(rows: T[], getDate: (r: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) {
    const d = getDate(r) || 'unknown';
    counts[d] = (counts[d] ?? 0) + 1;
  }
  return counts;
}

function findOrphans(wallets: ExportWalletRow[], signals: ExportSignalRow[]) {
  const walletIds = new Set(wallets.map((w) => w.id).filter((id): id is number => typeof id === 'number'));
  const orphans: Array<{ signal_key: string; wallet_id: number }> = [];
  for (const s of signals) {
    if (s.wallet_id !== null && s.wallet_id !== undefined && !walletIds.has(s.wallet_id)) {
      orphans.push({ signal_key: s.signal_key, wallet_id: s.wallet_id });
    }
  }
  return orphans;
}

function checkKeyUniqueness<T>(
  side: 'source' | 'destination',
  table: string,
  rows: T[],
  keyFn: (r: T) => string
) {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const k = keyFn(r);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const violations: Array<{ side: 'source' | 'destination'; table: string; key: string; count: number }> = [];
  for (const [key, count] of counts.entries()) {
    if (count > 1) violations.push({ side, table, key, count });
  }
  return violations;
}

function diffByKey<T>(
  table: 'wallets' | 'signals' | 'history',
  srcRows: T[],
  dstRows: T[],
  keyFn: (r: T) => string,
  canonFn: (r: T) => unknown
) {
  const srcMap = new Map(srcRows.map((r) => [keyFn(r), sha256(canonFn(r))]));
  const dstMap = new Map(dstRows.map((r) => [keyFn(r), sha256(canonFn(r))]));
  const diffs: ReconciliationReport['diffs'] = [];
  for (const [k, sHash] of srcMap.entries()) {
    const dHash = dstMap.get(k);
    if (!dHash) diffs.push({ table, key: k, status: 'missing_in_dest' });
    else if (dHash !== sHash) diffs.push({ table, key: k, status: 'content_mismatch' });
  }
  for (const k of dstMap.keys()) {
    if (!srcMap.has(k)) diffs.push({ table, key: k, status: 'extra_in_dest' });
  }
  return diffs;
}

export function reconcileSmartMoneyStores(
  sourceDb: SqliteLikeDatabase,
  destDb: SqliteLikeDatabase
): ReconciliationReport {
  const src = readAllTables(sourceDb);
  const dst = readAllTables(destDb);
  const srcDigests = computeDigestsFromTables(src);
  const dstDigests = computeDigestsFromTables(dst);

  const orphans = {
    source: findOrphans(src.wallets, src.signals),
    destination: findOrphans(dst.wallets, dst.signals),
  };

  const keyViolations = [
    ...checkKeyUniqueness('source', 'wallets', src.wallets, walletKey),
    ...checkKeyUniqueness('destination', 'wallets', dst.wallets, walletKey),
    ...checkKeyUniqueness('source', 'signals', src.signals, (s) => s.signal_key),
    ...checkKeyUniqueness('destination', 'signals', dst.signals, (s) => s.signal_key),
    ...checkKeyUniqueness('source', 'history', src.history, historyKey),
    ...checkKeyUniqueness('destination', 'history', dst.history, historyKey),
  ];

  const diffs = [
    ...diffByKey('wallets', src.wallets, dst.wallets, walletKey, canonicalWallet),
    ...diffByKey('signals', src.signals, dst.signals, (s) => s.signal_key, canonicalSignal),
    ...diffByKey('history', src.history, dst.history, historyKey, canonicalHistory),
  ];

  const tables: ReconciliationReport['tables'] = {
    wallets: {
      sourceCount: src.wallets.length,
      destCount: dst.wallets.length,
      countMatch: src.wallets.length === dst.wallets.length,
      sourceDigest: srcDigests.wallets,
      destDigest: dstDigests.wallets,
      digestMatch: srcDigests.wallets === dstDigests.wallets,
      byTenant: {
        source: groupByTenant(src.wallets),
        destination: groupByTenant(dst.wallets),
      },
    },
    signals: {
      sourceCount: src.signals.length,
      destCount: dst.signals.length,
      countMatch: src.signals.length === dst.signals.length,
      sourceDigest: srcDigests.signals,
      destDigest: dstDigests.signals,
      digestMatch: srcDigests.signals === dstDigests.signals,
      byTenant: {
        source: groupByTenant(src.signals),
        destination: groupByTenant(dst.signals),
      },
      byDate: {
        source: groupByDate(src.signals, (s) => String(s.detected_at || '').slice(0, 10)),
        destination: groupByDate(dst.signals, (s) => String(s.detected_at || '').slice(0, 10)),
      },
    },
    history: {
      sourceCount: src.history.length,
      destCount: dst.history.length,
      countMatch: src.history.length === dst.history.length,
      sourceDigest: srcDigests.history,
      destDigest: dstDigests.history,
      digestMatch: srcDigests.history === dstDigests.history,
      byTenant: {
        source: groupByTenant(src.history),
        destination: groupByTenant(dst.history),
      },
      byDate: {
        source: groupByDate(src.history, (h) => h.date),
        destination: groupByDate(dst.history, (h) => h.date),
      },
    },
  };

  const matched =
    tables.wallets.countMatch &&
    tables.wallets.digestMatch &&
    tables.signals.countMatch &&
    tables.signals.digestMatch &&
    tables.history.countMatch &&
    tables.history.digestMatch &&
    orphans.source.length === 0 &&
    orphans.destination.length === 0 &&
    keyViolations.length === 0 &&
    diffs.length === 0;

  return {
    matched,
    checkedAt: new Date().toISOString(),
    tables,
    orphans,
    keyViolations,
    diffs,
  };
}
