import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runBacktest } from '../src/quant/backtester.ts';
import { isCryptoSymbol, isCryptoUniverse } from '../src/quant/cryptoUtils.ts';
import { validateOHLCVBars } from '../src/quant/indicators.ts';
import { generateHistoricalBars } from '../src/quant/marketDataGenerator.ts';
import { EXAMPLE_STRATEGY_YAMLS, parseAndValidateStrategy } from '../src/quant/strategySchema.ts';
import type { AdjustmentType, OHLCVBar, Timeframe } from '../src/quant/types.ts';
import { computeBarsContentDigest, type ProvenanceClass } from './provenance.ts';

const DATA_DIR = path.resolve(process.cwd(), process.env.DATA_DIR || 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'swing_lab.db');
export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

export function initializeSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      external_subject TEXT UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      default_initial_capital REAL NOT NULL DEFAULT 25000,
      default_commission_per_share REAL NOT NULL DEFAULT 0.005,
      default_slippage_bps REAL NOT NULL DEFAULT 5,
      default_risk_per_trade_pct REAL NOT NULL DEFAULT 1.0,
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      data_dir TEXT NOT NULL DEFAULT './data',
      backup_dir TEXT NOT NULL DEFAULT './data/backups',
      live_trading_enabled INTEGER NOT NULL DEFAULT 0,
      single_user_mode INTEGER NOT NULL DEFAULT 1,
      approval_criteria_json TEXT NOT NULL DEFAULT '{"minTrades":20,"minOosExpectancyR":0.05,"maxDrawdownPct":25,"minProfitFactor":1.15,"minSharpe":0.5}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS symbols (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      asset_class TEXT NOT NULL DEFAULT 'ETF',
      exchange TEXT NOT NULL DEFAULT 'US',
      leverage_factor REAL NOT NULL DEFAULT 1,
      default_timeframe TEXT NOT NULL DEFAULT '1d',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS datasets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL DEFAULT '1d',
      adjustment TEXT NOT NULL DEFAULT 'forward',
      provider TEXT NOT NULL DEFAULT 'MoomooProvider (Cached)',
      start_date TEXT,
      end_date TEXT,
      bar_count INTEGER NOT NULL DEFAULT 0,
      missing_bars INTEGER NOT NULL DEFAULT 0,
      duplicate_bars INTEGER NOT NULL DEFAULT 0,
      warnings_json TEXT NOT NULL DEFAULT '[]',
      last_updated TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(symbol, timeframe, adjustment)
    );
    CREATE INDEX IF NOT EXISTS idx_datasets_symbol ON datasets(symbol, timeframe);

    CREATE TABLE IF NOT EXISTS price_bars (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL DEFAULT '1d',
      adjustment TEXT NOT NULL DEFAULT 'forward',
      timestamp TEXT NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume INTEGER NOT NULL,
      UNIQUE(symbol, timeframe, adjustment, timestamp)
    );
    CREATE INDEX IF NOT EXISTS idx_price_bars_lookup ON price_bars(symbol, timeframe, adjustment, timestamp);

    CREATE TABLE IF NOT EXISTS corporate_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      action_date TEXT NOT NULL,
      action_type TEXT NOT NULL,
      ratio REAL NOT NULL DEFAULT 1,
      cash_amount REAL NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS strategies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      strategy_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      thesis TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Draft',
      universe_json TEXT NOT NULL DEFAULT '[]',
      timeframe TEXT NOT NULL DEFAULT '1d',
      current_version INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_strategies_status ON strategies(status, is_archived);

    CREATE TABLE IF NOT EXISTS strategy_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      spec_yaml TEXT NOT NULL,
      spec_json TEXT NOT NULL,
      change_notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'local',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(strategy_id, version_number)
    );

    CREATE TABLE IF NOT EXISTS backtest_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      strategy_version_id INTEGER NOT NULL REFERENCES strategy_versions(id) ON DELETE CASCADE,
      symbols_json TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      initial_capital REAL NOT NULL,
      commission_per_share REAL NOT NULL,
      slippage_bps REAL NOT NULL,
      same_bar_resolution TEXT NOT NULL DEFAULT 'stop_first',
      seed INTEGER NOT NULL DEFAULT 42,
      reproducibility_hash TEXT NOT NULL,
      spec_yaml_snapshot TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_strategy ON backtest_runs(strategy_id, created_at);

    CREATE TABLE IF NOT EXISTS backtest_trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      backtest_run_id INTEGER NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL,
      signal_date TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      exit_date TEXT NOT NULL,
      entry_price REAL NOT NULL,
      exit_price REAL NOT NULL,
      shares REAL NOT NULL,
      stop_price REAL NOT NULL,
      gross_pnl REAL NOT NULL,
      commission REAL NOT NULL,
      slippage_cost REAL NOT NULL,
      net_pnl REAL NOT NULL,
      return_pct REAL NOT NULL,
      r_multiple REAL NOT NULL,
      holding_bars INTEGER NOT NULL,
      exit_reason TEXT NOT NULL,
      volatility_regime TEXT NOT NULL,
      market_regime TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_backtest_trades_run ON backtest_trades(backtest_run_id);

    CREATE TABLE IF NOT EXISTS optimization_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      strategy_version_id INTEGER NOT NULL REFERENCES strategy_versions(id) ON DELETE CASCADE,
      method TEXT NOT NULL DEFAULT 'grid',
      objective TEXT NOT NULL DEFAULT 'sharpe',
      param_x_name TEXT NOT NULL,
      param_y_name TEXT NOT NULL,
      config_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS optimization_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      optimization_run_id INTEGER NOT NULL REFERENCES optimization_runs(id) ON DELETE CASCADE,
      param_x_value REAL NOT NULL,
      param_y_value REAL NOT NULL,
      sharpe REAL NOT NULL,
      profit_factor REAL NOT NULL,
      net_pnl REAL NOT NULL,
      max_drawdown_pct REAL NOT NULL,
      trades INTEGER NOT NULL,
      neighborhood_score REAL NOT NULL,
      is_stable_region INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS validation_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      strategy_version_id INTEGER NOT NULL REFERENCES strategy_versions(id) ON DELETE CASCADE,
      mode TEXT NOT NULL DEFAULT 'rolling',
      holdout_pct REAL NOT NULL DEFAULT 20,
      holdout_unlocked INTEGER NOT NULL DEFAULT 0,
      verdict TEXT NOT NULL,
      can_mark_validated INTEGER NOT NULL DEFAULT 0,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS validation_windows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      validation_run_id INTEGER NOT NULL REFERENCES validation_runs(id) ON DELETE CASCADE,
      window_index INTEGER NOT NULL,
      train_start TEXT NOT NULL,
      train_end TEXT NOT NULL,
      test_start TEXT NOT NULL,
      test_end TEXT NOT NULL,
      is_return_pct REAL NOT NULL,
      is_sharpe REAL NOT NULL,
      oos_return_pct REAL NOT NULL,
      oos_sharpe REAL NOT NULL,
      oos_drawdown_pct REAL NOT NULL,
      oos_trades INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_threads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'omniroute',
      model TEXT NOT NULL DEFAULT 'auto',
      strategy_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ai_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id INTEGER NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      extracted_yaml TEXT,
      provider TEXT,
      model TEXT,
      prompt_tokens INTEGER DEFAULT 0,
      completion_tokens INTEGER DEFAULT 0,
      estimated_cost_usd REAL DEFAULT 0,
      latency_ms INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ai_messages_thread ON ai_messages(thread_id, created_at);

    CREATE TABLE IF NOT EXISTS ai_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id INTEGER REFERENCES ai_threads(id) ON DELETE SET NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS journal_trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'long',
      entry_time TEXT NOT NULL,
      exit_time TEXT,
      planned_entry REAL NOT NULL,
      actual_entry REAL NOT NULL,
      planned_exit REAL,
      actual_exit REAL,
      planned_qty REAL NOT NULL,
      actual_qty REAL NOT NULL,
      stop_price REAL NOT NULL,
      target_price REAL,
      strategy_name TEXT NOT NULL DEFAULT '',
      setup_tag TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      emotions TEXT NOT NULL DEFAULT 'Calm',
      mistakes_json TEXT NOT NULL DEFAULT '[]',
      realized_pnl REAL NOT NULL DEFAULT 0,
      r_multiple REAL NOT NULL DEFAULT 0,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS journal_attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      journal_trade_id INTEGER NOT NULL REFERENCES journal_trades(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      file_ref TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS paper_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'long',
      strategy_name TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      entry_price REAL NOT NULL,
      current_price REAL NOT NULL,
      shares REAL NOT NULL,
      stop_price REAL NOT NULL,
      target_price REAL,
      leverage_factor REAL NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'OPEN',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      resource TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);

    CREATE TABLE IF NOT EXISTS moomoo_connections (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      auth_mode TEXT NOT NULL DEFAULT 'oauth_pkce',
      connected INTEGER NOT NULL DEFAULT 0,
      account_label TEXT NOT NULL DEFAULT 'Paper Research Account',
      granted_scopes TEXT NOT NULL DEFAULT 'quote.history,quote.snapshot',
      token_expires_at TEXT,
      opend_host TEXT NOT NULL DEFAULT '127.0.0.1',
      opend_port INTEGER NOT NULL DEFAULT 11111,
      quota_used INTEGER NOT NULL DEFAULT 5,
      quota_limit INTEGER NOT NULL DEFAULT 1000,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS earnings_calendar (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL UNIQUE,
      earnings_date TEXT NOT NULL,
      timing TEXT NOT NULL DEFAULT 'AMC',
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS smart_money_wallets (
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
    CREATE INDEX IF NOT EXISTS idx_smart_wallets_chain ON smart_money_wallets(chain);

    CREATE TABLE IF NOT EXISTS smart_money_history (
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
    CREATE INDEX IF NOT EXISTS idx_smart_history_sym_date ON smart_money_history(symbol, date);

    CREATE TABLE IF NOT EXISTS smart_money_signals (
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
    CREATE INDEX IF NOT EXISTS idx_smart_signals_detected ON smart_money_signals(detected_at DESC);

    CREATE TABLE IF NOT EXISTS smart_money_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_key TEXT NOT NULL UNIQUE,
      source_system TEXT NOT NULL DEFAULT 'terminal',
      schema_version TEXT NOT NULL DEFAULT '1.0',
      algorithm_version TEXT NOT NULL DEFAULT '1.0.0',
      source_digest TEXT NOT NULL,
      date_start TEXT,
      date_end TEXT,
      wallet_count INTEGER NOT NULL DEFAULT 0,
      signal_count INTEGER NOT NULL DEFAULT 0,
      history_count INTEGER NOT NULL DEFAULT 0,
      missing_availability_count INTEGER NOT NULL DEFAULT 0,
      has_unknown_availability INTEGER NOT NULL DEFAULT 0,
      gap_metadata_json TEXT NOT NULL DEFAULT '{}',
      payload_json TEXT NOT NULL,
      owner_user_id INTEGER,
      imported_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sm_snapshots_owner ON smart_money_snapshots(owner_user_id, imported_at DESC);

    CREATE TABLE IF NOT EXISTS research_jobs (
      id TEXT PRIMARY KEY,
      owner_user_id INTEGER,
      type TEXT NOT NULL,
      label TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      progress_pct INTEGER NOT NULL DEFAULT 0,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      worker_id TEXT,
      heartbeat_at TEXT,
      lease_expires_at TEXT,
      idempotency_key TEXT,
      input_ref_json TEXT NOT NULL DEFAULT '{}',
      result_ref_json TEXT,
      error_json TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_research_jobs_status ON research_jobs(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_research_jobs_owner ON research_jobs(owner_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_research_jobs_lease ON research_jobs(status, lease_expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_research_jobs_idemp
      ON research_jobs(owner_user_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
  `);

  // Safe idempotent column migrations for existing local SQLite databases
  const ensureColumn = (table: string, col: string, ddl: string) => {
    const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes(col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
    }
  };
  ensureColumn('users', 'external_subject', 'TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_external_subject ON users(external_subject) WHERE external_subject IS NOT NULL`);

  ensureColumn('settings', 'webhook_url', `TEXT NOT NULL DEFAULT ''`);
  ensureColumn('settings', 'webhook_enabled', `INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('settings', 'earnings_blackout_days', `INTEGER NOT NULL DEFAULT 5`);

  // S01 additive object-level ownership columns (NULL = shared/seeded workspace record)
  for (const tbl of [
    'strategies',
    'backtest_runs',
    'optimization_runs',
    'validation_runs',
    'journal_trades',
    'paper_orders',
    'ai_threads',
    'datasets',
  ]) {
    ensureColumn(tbl, 'owner_user_id', 'INTEGER');
  }

  // S02 additive market data provenance & quarantine columns
  ensureColumn('datasets', 'provenance_class', `TEXT NOT NULL DEFAULT 'UNKNOWN'`);
  ensureColumn('datasets', 'retrieved_at', `TEXT`);
  ensureColumn('datasets', 'content_digest', `TEXT`);
  ensureColumn('datasets', 'transform_version', `TEXT NOT NULL DEFAULT '1.0'`);
  ensureColumn('datasets', 'is_quarantined', `INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('datasets', 'session_scope', `TEXT NOT NULL DEFAULT 'regular'`);
  ensureColumn('datasets', 'source_artifact', `TEXT NOT NULL DEFAULT ''`);

  for (const tbl of ['backtest_runs', 'optimization_runs', 'validation_runs']) {
    ensureColumn(tbl, 'provenance_class', `TEXT NOT NULL DEFAULT 'UNKNOWN'`);
    ensureColumn(tbl, 'is_demo_run', `INTEGER NOT NULL DEFAULT 0`);
    ensureColumn(tbl, 'provenance_warning', `TEXT NOT NULL DEFAULT ''`);
  }

  // S05 additive Smart Money point-in-time & revision columns (legacy available_at stays NULL)
  for (const tbl of ['smart_money_wallets', 'smart_money_signals', 'smart_money_history']) {
    ensureColumn(tbl, 'available_at', `TEXT`);
    ensureColumn(tbl, 'revision', `INTEGER NOT NULL DEFAULT 1`);
    ensureColumn(tbl, 'owner_user_id', `INTEGER`);
  }

  // S04 additive AI draft provenance columns (no private CoT or credentials stored)
  ensureColumn('ai_messages', 'prompt_version', `TEXT`);
  ensureColumn('ai_messages', 'gateway_request_id', `TEXT`);
}

let seeded = false;

export function initializeDatabase(): void {
  initializeSchema();
  ensureSeeded();
}

export function ensureSeeded(): void {
  if (seeded) return;
  seeded = true;
  try {
    seedInitialData();
  } catch (err) {
    seeded = false;
    throw err;
  }
}

export function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { hash: derived, salt: actualSalt };
}

export function verifyPassword(password: string, storedHash: string, storedSalt: string): boolean {
  const { hash } = hashPassword(password, storedSalt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function writeAuditLog(actor: string, action: string, resource: string, details: Record<string, unknown> = {}): void {
  db.prepare(
    `INSERT INTO audit_logs (actor, action, resource, details_json) VALUES (?, ?, ?, ?)`
  ).run(actor, action, resource, JSON.stringify(details));
}

export interface StorePriceBarsProvenance {
  provenanceClass?: ProvenanceClass;
  retrievedAt?: string | null;
  transformVersion?: string;
  isQuarantined?: boolean;
  sessionScope?: string;
  sourceArtifact?: string;
}

export function storePriceBars(
  symbol: string,
  timeframe: Timeframe,
  adjustment: AdjustmentType,
  bars: OHLCVBar[],
  provider: string,
  ownerUserId: number | null = null,
  provenance: StorePriceBarsProvenance = {}
): { contentDigest: string; provenanceClass: ProvenanceClass; retrievedAt: string } {
  const upper = symbol.toUpperCase();
  const insertBar = db.prepare(`
    INSERT OR REPLACE INTO price_bars (symbol, timeframe, adjustment, timestamp, open, high, low, close, volume)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction((rows: OHLCVBar[]) => {
    for (const b of rows) {
      insertBar.run(upper, timeframe, adjustment, b.timestamp, b.open, b.high, b.low, b.close, b.volume);
    }
  });
  tx(bars);

  const lowerProv = provider.toLowerCase();
  const resolvedClass: ProvenanceClass =
    provenance.provenanceClass ??
    (lowerProv.includes('synthetic') || lowerProv.includes('seed') || lowerProv.includes('demo')
      ? 'SYNTHETIC'
      : 'UNKNOWN');
  const isQuarantined =
    provenance.isQuarantined !== undefined
      ? provenance.isQuarantined
      : resolvedClass !== 'REAL';
  const retrievedAt = provenance.retrievedAt ?? new Date().toISOString();
  const contentDigest = computeBarsContentDigest(bars);
  const transformVersion = provenance.transformVersion ?? '1.0';
  const sessionScope = provenance.sessionScope ?? (isCryptoSymbol(upper) ? '24x7' : 'regular');
  const sourceArtifact = provenance.sourceArtifact ?? provider;

  const report = validateOHLCVBars(upper, timeframe, adjustment, bars);
  db.prepare(`
    INSERT INTO datasets (
      symbol, timeframe, adjustment, provider, start_date, end_date, bar_count,
      missing_bars, duplicate_bars, warnings_json, owner_user_id,
      provenance_class, retrieved_at, content_digest, transform_version,
      is_quarantined, session_scope, source_artifact, last_updated
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(symbol, timeframe, adjustment) DO UPDATE SET
      provider = excluded.provider,
      start_date = excluded.start_date,
      end_date = excluded.end_date,
      bar_count = excluded.bar_count,
      missing_bars = excluded.missing_bars,
      duplicate_bars = excluded.duplicate_bars,
      warnings_json = excluded.warnings_json,
      owner_user_id = COALESCE(excluded.owner_user_id, datasets.owner_user_id),
      provenance_class = excluded.provenance_class,
      retrieved_at = excluded.retrieved_at,
      content_digest = excluded.content_digest,
      transform_version = excluded.transform_version,
      is_quarantined = excluded.is_quarantined,
      session_scope = excluded.session_scope,
      source_artifact = excluded.source_artifact,
      last_updated = datetime('now')
  `).run(
    upper,
    timeframe,
    adjustment,
    provider,
    report.startDate,
    report.endDate,
    report.barCount,
    report.missingBars,
    report.duplicateBars,
    JSON.stringify(report.warnings),
    ownerUserId,
    resolvedClass,
    retrievedAt,
    contentDigest,
    transformVersion,
    isQuarantined ? 1 : 0,
    sessionScope,
    sourceArtifact
  );
  return { contentDigest, provenanceClass: resolvedClass, retrievedAt };
}

export function loadPriceBars(
  symbol: string,
  timeframe: Timeframe = '1d',
  adjustment: AdjustmentType = 'forward',
  startDate?: string,
  endDate?: string,
  options: { allowDemoGenerate?: boolean } = {}
): OHLCVBar[] {
  const upper = symbol.toUpperCase();
  let sql = `SELECT timestamp, open, high, low, close, volume FROM price_bars WHERE symbol = ? AND timeframe = ? AND adjustment = ?`;
  const params: unknown[] = [upper, timeframe, adjustment];
  if (startDate) {
    sql += ` AND timestamp >= ?`;
    params.push(startDate);
  }
  if (endDate) {
    sql += ` AND timestamp <= ?`;
    params.push(endDate.length === 10 ? `${endDate}T23:59:59` : endDate);
  }
  sql += ` ORDER BY timestamp ASC`;

  let rows = db.prepare(sql).all(...params) as OHLCVBar[];
  if (rows.length === 0 && options.allowDemoGenerate) {
    // Only populate synthetic demo bars when caller explicitly opts into demo generation
    const generated = generateHistoricalBars(upper, timeframe, '2019-01-02', '2026-12-01', adjustment);
    storePriceBars(upper, timeframe, adjustment, generated, 'SYNTHETIC (generated demo data)', null, {
      provenanceClass: 'SYNTHETIC',
      isQuarantined: true,
      sourceArtifact: 'marketDataGenerator:explicit_demo',
    });
    rows = db.prepare(sql).all(...params) as OHLCVBar[];
  }
  return rows;
}

function seedInitialData(): void {
  db.prepare(`INSERT OR IGNORE INTO settings (id) VALUES (1)`).run();
  db.prepare(`INSERT OR IGNORE INTO moomoo_connections (id) VALUES (1)`).run();

  const symbolCount = (db.prepare(`SELECT COUNT(*) as c FROM symbols`).get() as { c: number }).c;
  if (symbolCount === 0) {
    const defaults = [
      { symbol: 'SOXL', name: 'Direxion Daily Semiconductor Bull 3X', asset_class: 'Leveraged ETF', leverage: 3 },
      { symbol: 'SOXS', name: 'Direxion Daily Semiconductor Bear 3X', asset_class: 'Leveraged ETF', leverage: 3 },
      { symbol: 'QQQ', name: 'Invesco QQQ Trust (Nasdaq-100)', asset_class: 'Index ETF', leverage: 1 },
      { symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', asset_class: 'Index ETF', leverage: 1 },
      { symbol: 'TSLA', name: 'Tesla, Inc.', asset_class: 'Equity', leverage: 1 },
    ];
    const ins = db.prepare(
      `INSERT INTO symbols (symbol, name, asset_class, leverage_factor) VALUES (?, ?, ?, ?)`
    );
    for (const s of defaults) {
      ins.run(s.symbol, s.name, s.asset_class, s.leverage);
      const bars = generateHistoricalBars(s.symbol, '1d', '2019-01-02', '2026-12-01', 'forward');
      storePriceBars(s.symbol, '1d', 'forward', bars, 'SYNTHETIC (seeded demo data)', null, {
        provenanceClass: 'SYNTHETIC',
        isQuarantined: true,
        sourceArtifact: 'seedInitialData',
      });
    }

    db.prepare(
      `INSERT INTO corporate_actions (symbol, action_date, action_type, ratio, notes) VALUES (?, ?, ?, ?, ?)`
    ).run('SOXL', '2021-03-02', 'split', 15, '15-for-1 forward stock split');
    db.prepare(
      `INSERT INTO corporate_actions (symbol, action_date, action_type, ratio, notes) VALUES (?, ?, ?, ?, ?)`
    ).run('TSLA', '2022-08-25', 'split', 3, '3-for-1 forward stock split');
  }

  const FAMOUS_SYMBOL_METADATA: Record<
    string,
    { name: string; assetClass: string; leverage: number; exchange?: string }
  > = {
    NVDA: { name: 'NVIDIA Corporation', assetClass: 'Equity', leverage: 1 },
    AAPL: { name: 'Apple Inc.', assetClass: 'Equity', leverage: 1 },
    MSFT: { name: 'Microsoft Corporation', assetClass: 'Equity', leverage: 1 },
    IWM: { name: 'iShares Russell 2000 ETF', assetClass: 'ETF', leverage: 1 },
    SPY: { name: 'SPDR S&P 500 ETF Trust', assetClass: 'ETF', leverage: 1 },
    QQQ: { name: 'Invesco QQQ Trust', assetClass: 'ETF', leverage: 1 },
    TSLA: { name: 'Tesla Inc.', assetClass: 'Equity', leverage: 1 },
    SOXL: { name: 'Direxion Daily Semiconductor Bull 3X', assetClass: 'Leveraged ETF', leverage: 3 },
    'BTC-USD': { name: 'Bitcoin (Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'ETH-USD': { name: 'Ethereum (Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'SOL-USD': { name: 'Solana (Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'XRP-USD': { name: 'XRP (Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'DOGE-USD': { name: 'Dogecoin (Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'AVAX-USD': { name: 'Avalanche (Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'LINK-USD': { name: 'Chainlink (Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'SUI-USD': { name: 'Sui (Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'PEPE-USD': { name: 'Pepe (Memecoin Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'SHIB-USD': { name: 'Shiba Inu (Memecoin Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'WIF-USD': { name: 'dogwifhat (Memecoin Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'BONK-USD': { name: 'Bonk (Memecoin Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'FLOKI-USD': { name: 'Floki (Memecoin Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'POPCAT-USD': { name: 'Popcat (Memecoin Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'PENGU-USD': { name: 'Pudgy Penguins (Memecoin Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'TRUMP-USD': { name: 'Official Trump (Memecoin Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'FARTCOIN-USD': { name: 'Fartcoin (Memecoin Spot USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'BRETT-USD': { name: 'Brett (Base Memecoin USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
    'SPX-USD': { name: 'SPX6900 (Memecoin USD)', assetClass: 'Crypto', leverage: 1, exchange: 'CRYPTO' },
  };

  const hasEnoughBars = (sym: string, tf: Timeframe = '1d'): boolean => {
    const row = db
      .prepare(
        `SELECT COUNT(*) as c FROM (SELECT 1 FROM price_bars WHERE symbol = ? AND timeframe = ? AND adjustment = 'forward' LIMIT 30)`
      )
      .get(sym.toUpperCase(), tf) as { c: number };
    return row.c >= 30;
  };

  const ensureSymbolReady = (sym: string, tf: Timeframe = '1d') => {
    const existingSym = db.prepare(`SELECT id FROM symbols WHERE symbol = ?`).get(sym);
    if (!existingSym) {
      const cryptoFlag = isCryptoSymbol(sym);
      const meta = FAMOUS_SYMBOL_METADATA[sym] ?? {
        name: cryptoFlag ? `${sym} (Spot Crypto)` : `${sym} Equity`,
        assetClass: cryptoFlag ? 'Crypto' : 'Equity',
        leverage: 1,
        exchange: cryptoFlag ? 'CRYPTO' : 'US',
      };
      db.prepare(
        `INSERT INTO symbols (symbol, name, asset_class, exchange, leverage_factor) VALUES (?, ?, ?, ?, ?)`
      ).run(sym, meta.name, meta.assetClass, meta.exchange ?? (cryptoFlag ? 'CRYPTO' : 'US'), meta.leverage);
    }
    if (!hasEnoughBars(sym, '1d')) {
      const bars = generateHistoricalBars(sym, '1d', '2019-01-02', '2026-12-01', 'forward');
      storePriceBars(sym, '1d', 'forward', bars, 'SYNTHETIC (seeded demo data)', null, {
        provenanceClass: 'SYNTHETIC',
        isQuarantined: true,
        sourceArtifact: 'seedInitialData',
      });
    }
    if (tf !== '1d' && !hasEnoughBars(sym, tf)) {
      const bars = generateHistoricalBars(sym, tf, '2019-01-02', '2026-12-01', 'forward');
      storePriceBars(sym, tf, 'forward', bars, 'SYNTHETIC (seeded demo data)', null, {
        provenanceClass: 'SYNTHETIC',
        isQuarantined: true,
        sourceArtifact: 'seedInitialData',
      });
    }
  };

  const seedBaselineBacktest = (
    strategyId: number,
    versionId: number,
    specYaml: string,
    spec: NonNullable<ReturnType<typeof parseAndValidateStrategy>['spec']>
  ) => {
    const cryptoUniverse = isCryptoUniverse(spec.universe);
    const tf = spec.timeframe || '1d';
    const barsMap: Record<string, OHLCVBar[]> = {};
    for (const sym of spec.universe) {
      ensureSymbolReady(sym, tf);
      barsMap[sym] = loadPriceBars(sym, tf, 'forward');
    }
    const benchSym = cryptoUniverse ? 'BTC-USD' : 'SPY';
    ensureSymbolReady(benchSym, '1d');
    const benchBars = loadPriceBars(benchSym, '1d', 'forward');
    const startDate = tf === '1d' ? '2021-01-04' : spec.data_start;
    const endDate = '2026-11-30';
    const bt = runBacktest(
      {
        strategySpec: spec,
        symbols: spec.universe,
        startDate,
        endDate,
        initialCapital: 25000,
        commissionPerShare: spec.costs.commission_per_share,
        commissionBps: spec.costs.commission_bps,
        slippageBps: spec.costs.slippage_bps,
        sameBarResolution: 'stop_first',
        seed: 42,
        benchmarkBars: benchBars,
      },
      barsMap
    );
    const btRun = db
      .prepare(
        `INSERT INTO backtest_runs (
           strategy_id, strategy_version_id, symbols_json, start_date, end_date,
           initial_capital, commission_per_share, slippage_bps, same_bar_resolution,
           seed, reproducibility_hash, spec_yaml_snapshot, metrics_json, result_json,
           provenance_class, is_demo_run, provenance_warning
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNTHETIC', 1, ?)`
      )
      .run(
        strategyId,
        versionId,
        JSON.stringify(spec.universe),
        startDate,
        endDate,
        25000,
        spec.costs.commission_per_share,
        spec.costs.slippage_bps,
        'stop_first',
        42,
        bt.reproducibilityHash,
        specYaml,
        JSON.stringify(bt.metrics),
        JSON.stringify(bt),
        'Seeded demo run using SYNTHETIC market bars. Re-run on REAL market data before live research decisions.'
      );

    const btId = Number(btRun.lastInsertRowid);
    const insTrade = db.prepare(`
      INSERT INTO backtest_trades (
        backtest_run_id, symbol, direction, signal_date, entry_date, exit_date,
        entry_price, exit_price, shares, stop_price, gross_pnl, commission,
        slippage_cost, net_pnl, return_pct, r_multiple, holding_bars,
        exit_reason, volatility_regime, market_regime
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const tx = db.transaction(() => {
      for (const t of bt.trades) {
        insTrade.run(
          btId,
          t.symbol,
          t.direction,
          t.signalDate,
          t.entryDate,
          t.exitDate,
          t.entryPrice,
          t.exitPrice,
          t.shares,
          t.stopPrice,
          t.grossPnl,
          t.commission,
          t.slippageCost,
          t.netPnl,
          t.returnPct,
          t.rMultiple,
          t.holdingBars,
          t.exitReason,
          t.volatilityRegime,
          t.marketRegime
        );
      }
    });
    tx();
  };

  const FAMOUS_STRATEGY_IDS = new Set([
    'qullamaggie_breakout_v1',
    'minervini_vcp_v1',
    'connors_rsi2_v1',
    'turtle_system1_v1',
    'raschke_holy_grail_v1',
    'weinstein_stage2_v1',
    'oneil_canslim_rs_leader_v1',
    'ttm_volatility_squeeze_v1',
    'institutional_21ema_pullback_v1',
    'bb_panic_snapback_v1',
    'bear_regime_short_breakdown_v1',
    'crypto_btc_donchian_trend_v1',
    'crypto_4h_ema21_momentum_v1',
    'crypto_alt_rs_leader_v1',
    'crypto_oversold_flush_reversion_v1',
  ]);

  const SYNC_FLAGSHIP_BACKTESTS = new Set(['soxl_stoch_macd_v1', 'crypto_btc_donchian_trend_v1']);
  const deferredBacktests: Array<{
    strategyId: number;
    versionId: number;
    specYaml: string;
    spec: NonNullable<ReturnType<typeof parseAndValidateStrategy>['spec']>;
  }> = [];

  const stratCount = (db.prepare(`SELECT COUNT(*) as c FROM strategies`).get() as { c: number }).c;
  if (stratCount === 0) {
    for (const ex of EXAMPLE_STRATEGY_YAMLS) {
      const parsed = parseAndValidateStrategy(ex.yaml);
      if (!parsed.valid || !parsed.spec) continue;
      for (const sym of parsed.spec.universe) {
        ensureSymbolReady(sym);
      }
      const res = db
        .prepare(
          `INSERT INTO strategies (strategy_key, name, thesis, status, universe_json, timeframe, current_version)
           VALUES (?, ?, ?, ?, ?, ?, 1)`
        )
        .run(
          ex.id,
          ex.name,
          ex.thesis,
          ex.status,
          JSON.stringify(parsed.spec.universe),
          parsed.spec.timeframe
        );
      const strategyId = Number(res.lastInsertRowid);
      const verRes = db
        .prepare(
          `INSERT INTO strategy_versions (strategy_id, version_number, spec_yaml, spec_json, change_notes)
           VALUES (?, 1, ?, ?, ?)`
        )
        .run(strategyId, ex.yaml, JSON.stringify(parsed.spec), 'Initial seed specification');

      const versionId = Number(verRes.lastInsertRowid);
      if (SYNC_FLAGSHIP_BACKTESTS.has(ex.id)) {
        seedBaselineBacktest(strategyId, versionId, ex.yaml, parsed.spec);
      } else if (FAMOUS_STRATEGY_IDS.has(ex.id)) {
        deferredBacktests.push({ strategyId, versionId, specYaml: ex.yaml, spec: parsed.spec });
      }
    }
  }

  // Idempotently add newly introduced famous swing strategies to existing workspaces
  for (const famousId of FAMOUS_STRATEGY_IDS) {
    const ex = EXAMPLE_STRATEGY_YAMLS.find((e) => e.id === famousId);
    if (!ex) continue;
    const existing = db
      .prepare(`SELECT id FROM strategies WHERE strategy_key = ?`)
      .get(famousId) as { id: number } | undefined;
    if (existing) continue;

    const parsed = parseAndValidateStrategy(ex.yaml);
    if (!parsed.valid || !parsed.spec) continue;
    for (const sym of parsed.spec.universe) {
      ensureSymbolReady(sym);
    }

    const res = db
      .prepare(
        `INSERT INTO strategies (strategy_key, name, thesis, status, universe_json, timeframe, current_version)
         VALUES (?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        ex.id,
        ex.name,
        ex.thesis,
        ex.status,
        JSON.stringify(parsed.spec.universe),
        parsed.spec.timeframe
      );
    const strategyId = Number(res.lastInsertRowid);
    const verRes = db
      .prepare(
        `INSERT INTO strategy_versions (strategy_id, version_number, spec_yaml, spec_json, change_notes)
         VALUES (?, 1, ?, ?, ?)`
      )
      .run(strategyId, ex.yaml, JSON.stringify(parsed.spec), `Added famous swing strategy: ${ex.name}`);

    const versionId = Number(verRes.lastInsertRowid);
    if (SYNC_FLAGSHIP_BACKTESTS.has(ex.id)) {
      seedBaselineBacktest(strategyId, versionId, ex.yaml, parsed.spec);
    } else {
      deferredBacktests.push({ strategyId, versionId, specYaml: ex.yaml, spec: parsed.spec });
    }
  }

  // Run remaining baseline backtests incrementally across event-loop ticks so startup never stalls HTTP/Vite
  if (deferredBacktests.length > 0) {
    let idx = 0;
    const runNextDeferred = () => {
      if (idx >= deferredBacktests.length) return;
      const item = deferredBacktests[idx++];
      try {
        if (db.open) {
          const existingRun = db
            .prepare(`SELECT 1 FROM backtest_runs WHERE strategy_id = ? LIMIT 1`)
            .get(item.strategyId);
          if (!existingRun) {
            seedBaselineBacktest(item.strategyId, item.versionId, item.specYaml, item.spec);
          }
        }
      } catch (err) {
        console.error('Deferred baseline backtest seed warning:', err);
      }
      if (idx < deferredBacktests.length && db.open) {
        const timer = setTimeout(runNextDeferred, 120);
        timer.unref();
      }
    };
    const startTimer = setTimeout(runNextDeferred, 1500);
    startTimer.unref();
  }

  const paperCount = (db.prepare(`SELECT COUNT(*) as c FROM paper_orders`).get() as { c: number }).c;
  if (paperCount === 0) {
    const soxlBars = loadPriceBars('SOXL', '1d', 'forward');
    const qqqBars = loadPriceBars('QQQ', '1d', 'forward');
    const soxlLast = soxlBars[soxlBars.length - 1]?.close ?? 38.4;
    const qqqLast = qqqBars[qqqBars.length - 1]?.close ?? 512.0;

    const soxlEntry = Number((soxlLast * 0.96).toFixed(2));
    const soxlStop = Number((soxlLast * 0.88).toFixed(2));
    const soxlShares = Math.max(
      1,
      Math.min(Math.floor((25000 * 0.18) / soxlEntry), Math.floor(250 / Math.max(0.5, soxlEntry - soxlStop)))
    );

    db.prepare(
      `INSERT INTO paper_orders (symbol, direction, strategy_name, entry_date, entry_price, current_price, shares, stop_price, target_price, leverage_factor, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`
    ).run(
      'SOXL',
      'long',
      'SOXL Stoch RSI + MACD Swing',
      '2026-11-24',
      soxlEntry,
      soxlLast,
      soxlShares,
      soxlStop,
      Number((soxlLast * 1.12).toFixed(2)),
      3
    );

    const qqqEntry = Number((qqqLast * 0.985).toFixed(2));
    const qqqStop = Number((qqqLast * 0.945).toFixed(2));
    const qqqShares = Math.max(
      1,
      Math.min(Math.floor((25000 * 0.22) / qqqEntry), Math.floor(220 / Math.max(0.5, qqqEntry - qqqStop)))
    );

    db.prepare(
      `INSERT INTO paper_orders (symbol, direction, strategy_name, entry_date, entry_price, current_price, shares, stop_price, target_price, leverage_factor, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`
    ).run(
      'QQQ',
      'long',
      'QQQ Bollinger Oversold Reversion',
      '2026-11-27',
      qqqEntry,
      qqqLast,
      qqqShares,
      qqqStop,
      Number((qqqLast * 1.06).toFixed(2)),
      1
    );
  }

  const journalCount = (db.prepare(`SELECT COUNT(*) as c FROM journal_trades`).get() as { c: number }).c;
  if (journalCount === 0) {
    const sampleTrades = [
      {
        symbol: 'SOXL',
        direction: 'long',
        entry_time: '2026-10-14 09:35',
        exit_time: '2026-10-23 15:40',
        planned_entry: 31.2,
        actual_entry: 31.45,
        planned_exit: 35.8,
        actual_exit: 35.4,
        planned_qty: 80,
        actual_qty: 80,
        stop_price: 28.1,
        target_price: 36.0,
        strategy_name: 'SOXL Stoch RSI + MACD Swing',
        setup_tag: 'Stoch RSI Cross + EMA9',
        notes: 'Clean signal at prior close. Entered next open with slight gap slippage; took profit near resistance.',
        emotions: 'Disciplined',
        mistakes: ['Chased open slightly'],
        realized_pnl: 316.0,
        r_multiple: 1.18,
      },
      {
        symbol: 'QQQ',
        direction: 'long',
        entry_time: '2026-10-28 09:32',
        exit_time: '2026-11-05 14:15',
        planned_entry: 486.0,
        actual_entry: 486.2,
        planned_exit: 504.0,
        actual_exit: 505.4,
        planned_qty: 12,
        actual_qty: 12,
        stop_price: 468.0,
        target_price: 505.0,
        strategy_name: 'QQQ Bollinger Oversold Reversion',
        setup_tag: 'Lower BB + RSI < 36',
        notes: 'Followed plan completely; held through mild day-2 pullback without moving stop.',
        emotions: 'Calm',
        mistakes: [],
        realized_pnl: 230.4,
        r_multiple: 1.06,
      },
      {
        symbol: 'TSLA',
        direction: 'long',
        entry_time: '2026-11-09 09:36',
        exit_time: '2026-11-12 11:20',
        planned_entry: 258.0,
        actual_entry: 261.5,
        planned_exit: 285.0,
        actual_exit: 244.0,
        planned_qty: 15,
        actual_qty: 18,
        stop_price: 244.0,
        target_price: 285.0,
        strategy_name: 'TSLA Donchian Trend Breakout',
        setup_tag: '20d High Breakout',
        notes: 'Oversized by 3 shares and entered above planned breakout limit; stopped out cleanly at planned level.',
        emotions: 'FOMO',
        mistakes: ['Oversized position', 'Entered above limit'],
        realized_pnl: -315.0,
        r_multiple: -1.25,
      },
      {
        symbol: 'SOXL',
        direction: 'long',
        entry_time: '2026-11-18 09:31',
        exit_time: '2026-11-26 15:50',
        planned_entry: 34.0,
        actual_entry: 34.1,
        planned_exit: 38.5,
        actual_exit: 37.9,
        planned_qty: 75,
        actual_qty: 75,
        stop_price: 30.8,
        target_price: 38.5,
        strategy_name: 'SOXL Stoch RSI + MACD Swing',
        setup_tag: 'MACD Inflection',
        notes: 'Exited slightly early ahead of holiday shortened session per risk plan.',
        emotions: 'Calm',
        mistakes: ['Exited before target'],
        realized_pnl: 285.0,
        r_multiple: 1.15,
      },
    ];

    const insJ = db.prepare(`
      INSERT INTO journal_trades (
        symbol, direction, entry_time, exit_time, planned_entry, actual_entry,
        planned_exit, actual_exit, planned_qty, actual_qty, stop_price, target_price,
        strategy_name, setup_tag, notes, emotions, mistakes_json, realized_pnl, r_multiple
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const j of sampleTrades) {
      insJ.run(
        j.symbol,
        j.direction,
        j.entry_time,
        j.exit_time,
        j.planned_entry,
        j.actual_entry,
        j.planned_exit,
        j.actual_exit,
        j.planned_qty,
        j.actual_qty,
        j.stop_price,
        j.target_price,
        j.strategy_name,
        j.setup_tag,
        j.notes,
        j.emotions,
        JSON.stringify(j.mistakes),
        j.realized_pnl,
        j.r_multiple
      );
    }
  }

  // Idempotently seed upcoming earnings dates for tracked equities (Earnings Gap Guard)
  const earnCount = (db.prepare(`SELECT COUNT(*) as c FROM earnings_calendar`).get() as { c: number }).c;
  if (earnCount === 0) {
    const addDays = (offset: number): string => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + offset);
      return d.toISOString().slice(0, 10);
    };
    const defaultEarnings = [
      { symbol: 'NVDA', earnings_date: addDays(3), timing: 'AMC', notes: 'Quarterly earnings release — high overnight gap risk' },
      { symbol: 'TSLA', earnings_date: addDays(4), timing: 'AMC', notes: 'Quarterly earnings & delivery margin update' },
      { symbol: 'MSFT', earnings_date: addDays(12), timing: 'AMC', notes: 'Cloud & AI revenue guidance' },
      { symbol: 'AAPL', earnings_date: addDays(19), timing: 'AMC', notes: 'Quarterly hardware & services release' },
      { symbol: 'AMD', earnings_date: addDays(15), timing: 'AMC', notes: 'Data center & GPU outlook' },
      { symbol: 'META', earnings_date: addDays(22), timing: 'AMC', notes: 'Quarterly earnings release' },
      { symbol: 'AMZN', earnings_date: addDays(26), timing: 'AMC', notes: 'AWS & retail earnings' },
      { symbol: 'GOOGL', earnings_date: addDays(21), timing: 'AMC', notes: 'Search & Cloud earnings' },
    ];
    const insEarn = db.prepare(
      `INSERT OR IGNORE INTO earnings_calendar (symbol, earnings_date, timing, notes) VALUES (?, ?, ?, ?)`
    );
    for (const e of defaultEarnings) {
      insEarn.run(e.symbol, e.earnings_date, e.timing, e.notes);
    }
  }

  // Idempotently seed publicly verified smart-money / institutional / whale crypto wallets
  const walletCount = (db.prepare(`SELECT COUNT(*) as c FROM smart_money_wallets`).get() as { c: number }).c;
  if (walletCount === 0) {
    const defaultWallets = [
      {
        label: 'Bitfinex Cold Reserve',
        chain: 'BTC',
        address: 'bc1qgdjqv0av3q56jvd82tkdjpy7gdp9ut8tlqmgrpmv24sq90ecnvqqjwvw97',
        category: 'Exchange Reserve',
        notes: 'Major BTC cold storage reserve — net outflows signal spot withdrawal/accumulation.',
      },
      {
        label: 'Binance Cold BTC Vault',
        chain: 'BTC',
        address: '34xp4vRoCGJym3xR7yCVPFHoCNxv4Twseo',
        category: 'Exchange Reserve',
        notes: 'Largest public BTC exchange wallet — watched globally for exchange reserve shifts.',
      },
      {
        label: 'U.S. Gov Seized BTC Reserve',
        chain: 'BTC',
        address: 'bc1qazcm763858nkj2dj986etajv6wquslv8uxwczt',
        category: 'Fund / Treasury',
        notes: 'High-impact BTC treasury address watched closely by macro traders for supply shocks.',
      },
      {
        label: 'Vitalik Buterin (vitalik.eth)',
        chain: 'ETH',
        address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
        category: 'Whale',
        notes: 'Ethereum co-founder public wallet — tracks ETH & ERC-20 ecosystem transfers.',
      },
      {
        label: 'Binance 14 Hot Wallet',
        chain: 'ETH',
        address: '0x28C6c06298d514Db089934071355E5743bf21d60',
        category: 'Exchange Reserve',
        notes: 'Live ERC-20 stablecoin & altcoin inflow/outflow barometer on Ethereum mainnet.',
      },
      {
        label: 'Hyperliquid HLP Liquidity Vault',
        chain: 'HYPERLIQUID',
        address: '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
        category: 'Market Maker',
        notes: 'Hyperliquid Protocol market-making vault — tracks on-chain perp liquidity & equity.',
      },
      {
        label: 'Binance SOL Hot Wallet',
        chain: 'SOL',
        address: '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9',
        category: 'Exchange Reserve',
        notes: 'High-velocity Solana exchange hot wallet reflecting SOL liquidity demand.',
      },
    ];
    const insWallet = db.prepare(
      `INSERT OR IGNORE INTO smart_money_wallets (label, chain, address, category, notes) VALUES (?, ?, ?, ?, ?)`
    );
    for (const w of defaultWallets) {
      insWallet.run(w.label, w.chain, w.address, w.category, w.notes);
    }
  }

  // Idempotently add Base, Arbitrum, and BSC multi-chain smart-money wallets for existing workspaces
  const l2Wallets = [
    {
      label: 'Coinbase Base Hot Reserve',
      chain: 'BASE',
      address: '0x3304E22DDaa22bCdC5fCa2269b418046aE7b566A',
      category: 'Exchange Reserve',
      notes: 'Primary Coinbase liquidity hub on Base L2 — monitors Base ecosystem inflows.',
    },
    {
      label: 'Binance Arbitrum Hot Wallet',
      chain: 'ARB',
      address: '0xB38e8c17e38363aF6EbdCb3dAE12e0243582891D',
      category: 'Exchange Reserve',
      notes: 'Major Arbitrum L2 exchange liquidity wallet tracking ETH & DeFi rotation.',
    },
    {
      label: 'Binance BSC Hot Reserve',
      chain: 'BSC',
      address: '0x8894E0a0c962CB723c1976a4421c95949bE2D4E3',
      category: 'Exchange Reserve',
      notes: 'BNB Smart Chain whale liquidity barometer monitoring BNB & stablecoin flows.',
    },
  ];
  const insL2 = db.prepare(
    `INSERT OR IGNORE INTO smart_money_wallets (label, chain, address, category, notes) VALUES (?, ?, ?, ?, ?)`
  );
  for (const w of l2Wallets) {
    insL2.run(w.label, w.chain, w.address, w.category, w.notes);
  }
}
