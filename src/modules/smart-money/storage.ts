/**
 * Portable Crypto & Memecoin Smart Money Module — Storage Adapters
 * Includes:
 * 1) InMemorySmartMoneyStorage (zero database required — works out-of-the-box anywhere)
 * 2) createSqliteSmartMoneyStorage(db) (drop-in adapter for better-sqlite3 databases)
 */
import type {
  CreateWalletInput,
  DetectedLiveSignal,
  SavedLiveSignal,
  SmartMoneyHistoryPoint,
  SmartMoneyHistoryRecord,
  SmartMoneyStorageAdapter,
  UpdateWalletInput,
  WalletChain,
  WalletLiveSnapshot,
  WatchedWalletRecord,
} from './types.ts';
import { buildExplorerUrl } from './services.ts';
import type { CollectorStateStore, PersistedCollectorState } from './collectorControl.ts';

export const DEFAULT_SEED_WALLETS: CreateWalletInput[] = [
  {
    label: 'Binance Cold Reserve (BTC)',
    chain: 'BTC',
    address: '34xp4vRoCGJym3xR7yCVPFHoCNxv4Twseo',
    category: 'Exchange Reserve',
    notes: 'Largest public BTC cold wallet. Outflows generally reduce immediate spot sell supply.',
  },
  {
    label: 'Bitfinex Cold Reserve (BTC)',
    chain: 'BTC',
    address: 'bc1qgdjqv0av3q56jvd82tkdjpy7gdp9ut8tlqmgrpmv24sq90ecnvqqjwvw97',
    category: 'Exchange Reserve',
    notes: 'Major institutional BTC whale reserve watched for macro accumulation.',
  },
  {
    label: 'Ethereum Beacon Deposit Contract',
    chain: 'ETH',
    address: '0x00000000219ab540356cBB839Cbe05303d7705Fa',
    category: 'Fund / Treasury',
    notes: 'ETH staking inflows lock liquid supply off exchanges.',
  },
  {
    label: 'Binance 14 Hot Wallet (ETH)',
    chain: 'ETH',
    address: '0x28C6c06298d514Db089934071355E5743bf21d60',
    category: 'Exchange Reserve',
    notes: 'High-velocity ETH & ERC-20 exchange inflow/outflow indicator.',
  },
  {
    label: 'Hyperliquid HLP Liquidity Vault',
    chain: 'HYPERLIQUID',
    address: '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
    category: 'Market Maker',
    notes: 'Live Hyperliquid protocol vault open perp exposure & PnL.',
  },
  {
    label: 'Solana Whale / Exchange Hot Vault',
    chain: 'SOL',
    address: '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9',
    category: 'Exchange Reserve',
    notes: 'Large Solana mainnet liquidity hub for SOL & ecosystem flow.',
  },
  {
    label: 'Base Bridge Escrow (L2 Inflows)',
    chain: 'BASE',
    address: '0x4200000000000000000000000000000000000010',
    category: 'Fund / Treasury',
    notes: 'Canonical Base L2 bridge hub reflecting on-chain capital entering Base.',
  },
  {
    label: 'Arbitrum One Sequencer / Treasury',
    chain: 'ARB',
    address: '0xF3FC178157fb3c87548bAA86F9d24BA38E649B58',
    category: 'Fund / Treasury',
    notes: 'Major Arbitrum L2 treasury & liquidity monitor.',
  },
  {
    label: 'Binance Hot Vault (BSC)',
    chain: 'BSC',
    address: '0x8894E0a0c962CB723c1976a4421c95949bE2D4E3',
    category: 'Exchange Reserve',
    notes: 'High-volume BNB Smart Chain exchange reserve tracker.',
  },
];

/**
 * Zero-dependency In-Memory storage adapter — ideal when dropping this module
 * into a fresh prototype, Next.js app, or serverless function before wiring a DB.
 */
export class InMemorySmartMoneyStorage implements SmartMoneyStorageAdapter {
  private nextWalletId = 1;
  private nextSignalId = 1;
  private wallets: WatchedWalletRecord[] = [];
  private signals = new Map<string, SavedLiveSignal>();
  private history = new Map<string, Map<string, SmartMoneyHistoryRecord>>();

  constructor(seedDefaults = true) {
    if (seedDefaults) {
      for (const w of DEFAULT_SEED_WALLETS) {
        this.createWallet(w);
      }
    }
  }

  listWallets(): WatchedWalletRecord[] {
    return [...this.wallets].sort((a, b) => (b.lastUsdValue ?? 0) - (a.lastUsdValue ?? 0) || a.id - b.id);
  }

  getWallet(id: number): WatchedWalletRecord | null {
    return this.wallets.find((w) => w.id === id) ?? null;
  }

  createWallet(input: CreateWalletInput): WatchedWalletRecord {
    const dup = this.wallets.find(
      (w) => w.chain === input.chain && w.address.toLowerCase() === input.address.toLowerCase()
    );
    if (dup) {
      throw new Error('UNIQUE constraint failed: wallet address already exists for that chain.');
    }
    const nowIso = new Date().toISOString();
    const rec: WatchedWalletRecord = {
      id: this.nextWalletId++,
      label: input.label,
      chain: input.chain,
      address: input.address,
      category: input.category,
      notes: input.notes,
      lastNativeBalance: null,
      prevNativeBalance: null,
      lastUsdValue: null,
      prevUsdValue: null,
      hyperliquidEquityUsd: null,
      openPerpCount: 0,
      netFlowLabel: 'Unchecked',
      provider: '',
      lastCheckedAt: null,
      explorerUrl: buildExplorerUrl(input.chain, input.address),
      availableAt: nowIso,
      revision: 1,
      ownerUserId: input.ownerUserId ?? null,
    };
    this.wallets.push(rec);
    return rec;
  }

  updateWallet(id: number, input: UpdateWalletInput): WatchedWalletRecord | null {
    const w = this.wallets.find((x) => x.id === id);
    if (!w) return null;
    if (input.label !== undefined) w.label = input.label;
    if (input.category !== undefined) w.category = input.category;
    if (input.notes !== undefined) w.notes = input.notes;
    w.revision = (w.revision ?? 1) + 1;
    w.availableAt = new Date().toISOString();
    return { ...w };
  }

  deleteWallet(id: number): boolean {
    const idx = this.wallets.findIndex((x) => x.id === id);
    if (idx === -1) return false;
    this.wallets.splice(idx, 1);
    return true;
  }

  saveWalletSnapshot(id: number, snap: WalletLiveSnapshot): WatchedWalletRecord | null {
    const w = this.wallets.find((x) => x.id === id);
    if (!w) return null;
    w.prevNativeBalance = w.lastNativeBalance ?? snap.nativeBalance;
    w.lastNativeBalance = snap.nativeBalance;
    w.prevUsdValue = w.lastUsdValue ?? snap.usdValue;
    w.lastUsdValue = snap.usdValue;
    w.hyperliquidEquityUsd = snap.hyperliquidEquityUsd;
    w.openPerpCount = snap.openPerpCount;
    w.netFlowLabel = snap.netFlowLabel;
    w.provider = snap.provider;
    w.lastCheckedAt = snap.checkedAt;
    w.availableAt = new Date().toISOString();
    w.revision = (w.revision ?? 1) + 1;
    return { ...w };
  }

  listSignals(limit = 40): SavedLiveSignal[] {
    return Array.from(this.signals.values())
      .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt) || b.confidenceScore - a.confidenceScore)
      .slice(0, limit);
  }

  upsertSignals(incoming: DetectedLiveSignal[]): SavedLiveSignal[] {
    const nowIso = new Date().toISOString();
    for (const s of incoming) {
      const existing = this.signals.get(s.signalKey);
      this.signals.set(s.signalKey, {
        ...s,
        id: existing ? existing.id : this.nextSignalId++,
        availableAt: s.availableAt ?? nowIso,
        revision: existing ? (existing.revision ?? 1) + 1 : s.revision ?? 1,
        ownerUserId: s.ownerUserId ?? existing?.ownerUserId ?? null,
      });
    }
    return this.listSignals(40);
  }

  loadHistory(symbol: string): SmartMoneyHistoryPoint[] {
    const map = this.history.get(symbol.toUpperCase());
    if (!map) return [];
    return Array.from(map.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(({ symbol: _s, source: _src, ...pt }) => pt);
  }

  listAllHistory(symbol?: string, limit = 500): SmartMoneyHistoryRecord[] {
    const all: SmartMoneyHistoryRecord[] = [];
    if (symbol) {
      const map = this.history.get(symbol.toUpperCase());
      if (map) all.push(...map.values());
    } else {
      for (const map of this.history.values()) {
        all.push(...map.values());
      }
    }
    return all
      .sort((a, b) => a.symbol.localeCompare(b.symbol) || a.date.localeCompare(b.date))
      .slice(0, limit);
  }

  upsertHistory(symbol: string, points: SmartMoneyHistoryPoint[], sourceLabel = 'live_sync'): void {
    const key = symbol.toUpperCase();
    const map = this.history.get(key) ?? new Map<string, SmartMoneyHistoryRecord>();
    const nowIso = new Date().toISOString();
    for (const pt of points) {
      const prev = map.get(pt.date);
      map.set(pt.date, {
        symbol: key,
        source: sourceLabel,
        date: pt.date,
        fundingAprPct: pt.fundingAprPct ?? prev?.fundingAprPct ?? null,
        topTraderLs: pt.topTraderLs ?? prev?.topTraderLs ?? null,
        crowdLs: pt.crowdLs ?? prev?.crowdLs ?? null,
        takerBuyPct: pt.takerBuyPct ?? prev?.takerBuyPct ?? null,
        stablecoinSupplyUsd: pt.stablecoinSupplyUsd ?? prev?.stablecoinSupplyUsd ?? null,
        stablecoin7dFlowUsd: pt.stablecoin7dFlowUsd ?? prev?.stablecoin7dFlowUsd ?? null,
        availableAt: pt.availableAt ?? nowIso,
        revision: prev ? (prev.revision ?? 1) + 1 : pt.revision ?? 1,
        ownerUserId: pt.ownerUserId ?? prev?.ownerUserId ?? null,
      });
    }
    this.history.set(key, map);
  }
}

/**
 * Minimal duck-typed better-sqlite3 Database interface so this file does not
 * require better-sqlite3 as a hard import when moving to PostgreSQL/MongoDB.
 */
export interface SqliteLikeDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  };
  transaction<T>(fn: () => T): () => T;
}

const TRANSFER_TABLES = [
  'smart_money_wallets',
  'smart_money_signals',
  'smart_money_history',
] as const;

/**
 * Stage S05 additive schema migration for Smart Money tables.
 * Adds `available_at` (nullable TEXT), `revision` (INTEGER NOT NULL DEFAULT 1),
 * and `owner_user_id` (nullable INTEGER).
 *
 * CRITICAL INVARIANT: Legacy rows keep `available_at = NULL` and `owner_user_id = NULL`.
 * Historical availability timestamps are NEVER invented from event/migration times.
 */
export function ensureSmartMoneyTransferSchema(db: SqliteLikeDatabase): void {
  db.exec(`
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
  `);

  for (const table of TRANSFER_TABLES) {
    const info = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!Array.isArray(info) || info.length === 0) continue;
    const cols = new Set(info.map((c) => c.name));
    if (!cols.has('available_at')) {
      db.prepare(`ALTER TABLE ${table} ADD COLUMN available_at TEXT`).run();
    }
    if (!cols.has('revision')) {
      db.prepare(`ALTER TABLE ${table} ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`).run();
    }
    if (!cols.has('owner_user_id')) {
      db.prepare(`ALTER TABLE ${table} ADD COLUMN owner_user_id INTEGER`).run();
    }
  }
}

function serializeSqliteWalletRow(row: any): WatchedWalletRecord {
  const chain = row.chain as WalletChain;
  return {
    id: Number(row.id),
    label: String(row.label),
    chain,
    address: String(row.address),
    category: row.category,
    notes: String(row.notes || ''),
    lastNativeBalance: row.last_native_balance ?? null,
    prevNativeBalance: row.prev_native_balance ?? null,
    lastUsdValue: row.last_usd_value ?? null,
    prevUsdValue: row.prev_usd_value ?? null,
    hyperliquidEquityUsd: row.hyperliquid_equity_usd ?? null,
    openPerpCount: Number(row.open_perp_count || 0),
    netFlowLabel: String(row.net_flow_label || 'Unchecked'),
    provider: String(row.provider || ''),
    lastCheckedAt: row.last_checked_at || null,
    explorerUrl: buildExplorerUrl(chain, String(row.address)),
    availableAt: row.available_at ?? null,
    revision: row.revision !== undefined && row.revision !== null ? Number(row.revision) : 1,
    ownerUserId: row.owner_user_id ?? null,
  };
}

function serializeSqliteSignalRow(r: any): SavedLiveSignal {
  return {
    id: Number(r.id),
    signalKey: String(r.signal_key),
    chain: String(r.chain),
    symbol: String(r.symbol),
    walletId: r.wallet_id ?? null,
    walletLabel: String(r.wallet_label || ''),
    action: r.action,
    direction: r.direction,
    notionalUsd: Number(r.notional_usd || 0),
    referencePrice: Number(r.reference_price || 0),
    confidenceScore: Number(r.confidence_score || 50),
    rationale: String(r.rationale || ''),
    txHash: String(r.tx_hash || ''),
    detectedAt: String(r.detected_at || ''),
    availableAt: r.available_at ?? null,
    revision: r.revision !== undefined && r.revision !== null ? Number(r.revision) : 1,
    ownerUserId: r.owner_user_id ?? null,
  };
}

export function createSqliteSmartMoneyStorage(db: SqliteLikeDatabase): SmartMoneyStorageAdapter {
  ensureSmartMoneyTransferSchema(db);

  return {
    listWallets(): WatchedWalletRecord[] {
      const rows = db
        .prepare(`SELECT * FROM smart_money_wallets ORDER BY COALESCE(last_usd_value, 0) DESC, id ASC`)
        .all() as any[];
      return rows.map(serializeSqliteWalletRow);
    },

    getWallet(id: number): WatchedWalletRecord | null {
      const row = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
      return row ? serializeSqliteWalletRow(row) : null;
    },

    createWallet(input: CreateWalletInput): WatchedWalletRecord {
      const nowIso = new Date().toISOString();
      const ins = db
        .prepare(
          `INSERT INTO smart_money_wallets (label, chain, address, category, notes, available_at, revision, owner_user_id)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          input.label,
          input.chain,
          input.address,
          input.category,
          input.notes,
          nowIso,
          input.ownerUserId ?? null
        );
      const id = Number(ins.lastInsertRowid);
      const row = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
      return serializeSqliteWalletRow(row);
    },

    updateWallet(id: number, input: UpdateWalletInput): WatchedWalletRecord | null {
      const existing = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
      if (!existing) return null;
      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE smart_money_wallets
         SET label = ?, category = ?, notes = ?, available_at = ?, revision = COALESCE(revision, 1) + 1
         WHERE id = ?`
      ).run(
        input.label ?? existing.label,
        input.category ?? existing.category,
        input.notes ?? existing.notes,
        nowIso,
        id
      );
      const updated = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
      return updated ? serializeSqliteWalletRow(updated) : null;
    },

    deleteWallet(id: number): boolean {
      const info = db.prepare(`DELETE FROM smart_money_wallets WHERE id = ?`).run(id);
      return info.changes > 0;
    },

    saveWalletSnapshot(id: number, snap: WalletLiveSnapshot): WatchedWalletRecord | null {
      const existing = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
      if (!existing) return null;
      const prevNative =
        existing.last_native_balance !== null && existing.last_native_balance !== undefined
          ? existing.last_native_balance
          : snap.nativeBalance;
      const prevUsd =
        existing.last_usd_value !== null && existing.last_usd_value !== undefined
          ? existing.last_usd_value
          : snap.usdValue;
      const nowIso = new Date().toISOString();

      db.prepare(
        `UPDATE smart_money_wallets
         SET prev_native_balance = ?,
             last_native_balance = ?,
             prev_usd_value = ?,
             last_usd_value = ?,
             hyperliquid_equity_usd = ?,
             open_perp_count = ?,
             net_flow_label = ?,
             provider = ?,
             last_checked_at = ?,
             available_at = ?,
             revision = COALESCE(revision, 1) + 1
         WHERE id = ?`
      ).run(
        prevNative,
        snap.nativeBalance,
        prevUsd,
        snap.usdValue,
        snap.hyperliquidEquityUsd,
        snap.openPerpCount,
        snap.netFlowLabel,
        snap.provider,
        snap.checkedAt,
        nowIso,
        id
      );

      const refreshed = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
      return refreshed ? serializeSqliteWalletRow(refreshed) : null;
    },

    listSignals(limit = 40): SavedLiveSignal[] {
      const rows = db
        .prepare(`SELECT * FROM smart_money_signals ORDER BY detected_at DESC, confidence_score DESC LIMIT ?`)
        .all(limit) as any[];
      return rows.map(serializeSqliteSignalRow);
    },

    upsertSignals(signals: DetectedLiveSignal[]): SavedLiveSignal[] {
      const nowIso = new Date().toISOString();
      const upsert = db.prepare(`
        INSERT INTO smart_money_signals (
          signal_key, chain, symbol, wallet_id, wallet_label, action, direction,
          notional_usd, reference_price, confidence_score, rationale, tx_hash, detected_at,
          available_at, revision, owner_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(signal_key) DO UPDATE SET
          notional_usd = excluded.notional_usd,
          reference_price = excluded.reference_price,
          confidence_score = excluded.confidence_score,
          rationale = excluded.rationale,
          detected_at = excluded.detected_at,
          available_at = excluded.available_at,
          revision = COALESCE(smart_money_signals.revision, 1) + 1
      `);
      const tx = db.transaction(() => {
        for (const s of signals) {
          upsert.run(
            s.signalKey,
            s.chain,
            s.symbol,
            s.walletId,
            s.walletLabel,
            s.action,
            s.direction,
            s.notionalUsd,
            s.referencePrice,
            s.confidenceScore,
            s.rationale,
            s.txHash,
            s.detectedAt,
            s.availableAt ?? nowIso,
            s.ownerUserId ?? null
          );
        }
      });
      tx();
      return this.listSignals(40) as SavedLiveSignal[];
    },

    loadHistory(symbol: string): SmartMoneyHistoryPoint[] {
      const rows = db
        .prepare(
          `SELECT date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct,
                  stablecoin_supply_usd, stablecoin_7d_flow_usd, available_at, revision, owner_user_id
           FROM smart_money_history WHERE symbol = ? ORDER BY date ASC`
        )
        .all(symbol.toUpperCase()) as any[];
      return rows.map((r) => ({
        date: r.date,
        fundingAprPct: r.funding_apr_pct ?? null,
        topTraderLs: r.top_trader_ls ?? null,
        crowdLs: r.crowd_ls ?? null,
        takerBuyPct: r.taker_buy_pct ?? null,
        stablecoinSupplyUsd: r.stablecoin_supply_usd ?? null,
        stablecoin7dFlowUsd: r.stablecoin_7d_flow_usd ?? null,
        availableAt: r.available_at ?? null,
        revision: r.revision !== undefined && r.revision !== null ? Number(r.revision) : 1,
        ownerUserId: r.owner_user_id ?? null,
      }));
    },

    listAllHistory(symbol?: string, limit = 500): SmartMoneyHistoryRecord[] {
      const rows = symbol
        ? (db
            .prepare(
              `SELECT symbol, date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct,
                      stablecoin_supply_usd, stablecoin_7d_flow_usd, source, available_at, revision, owner_user_id
               FROM smart_money_history WHERE symbol = ? ORDER BY date ASC LIMIT ?`
            )
            .all(symbol.toUpperCase(), limit) as any[])
        : (db
            .prepare(
              `SELECT symbol, date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct,
                      stablecoin_supply_usd, stablecoin_7d_flow_usd, source, available_at, revision, owner_user_id
               FROM smart_money_history ORDER BY symbol ASC, date ASC LIMIT ?`
            )
            .all(limit) as any[]);
      return rows.map((r) => ({
        symbol: String(r.symbol),
        source: String(r.source || ''),
        date: String(r.date),
        fundingAprPct: r.funding_apr_pct ?? null,
        topTraderLs: r.top_trader_ls ?? null,
        crowdLs: r.crowd_ls ?? null,
        takerBuyPct: r.taker_buy_pct ?? null,
        stablecoinSupplyUsd: r.stablecoin_supply_usd ?? null,
        stablecoin7dFlowUsd: r.stablecoin_7d_flow_usd ?? null,
        availableAt: r.available_at ?? null,
        revision: r.revision !== undefined && r.revision !== null ? Number(r.revision) : 1,
        ownerUserId: r.owner_user_id ?? null,
      }));
    },

    upsertHistory(symbol: string, points: SmartMoneyHistoryPoint[], sourceLabel: string): void {
      const nowIso = new Date().toISOString();
      const upsert = db.prepare(`
        INSERT INTO smart_money_history (
          symbol, date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct,
          stablecoin_supply_usd, stablecoin_7d_flow_usd, source, updated_at,
          available_at, revision, owner_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 1, ?)
        ON CONFLICT(symbol, date) DO UPDATE SET
          funding_apr_pct = COALESCE(excluded.funding_apr_pct, smart_money_history.funding_apr_pct),
          top_trader_ls = COALESCE(excluded.top_trader_ls, smart_money_history.top_trader_ls),
          crowd_ls = COALESCE(excluded.crowd_ls, smart_money_history.crowd_ls),
          taker_buy_pct = COALESCE(excluded.taker_buy_pct, smart_money_history.taker_buy_pct),
          stablecoin_supply_usd = COALESCE(excluded.stablecoin_supply_usd, smart_money_history.stablecoin_supply_usd),
          stablecoin_7d_flow_usd = COALESCE(excluded.stablecoin_7d_flow_usd, smart_money_history.stablecoin_7d_flow_usd),
          source = excluded.source,
          updated_at = datetime('now'),
          available_at = excluded.available_at,
          revision = COALESCE(smart_money_history.revision, 1) + 1
      `);
      const tx = db.transaction(() => {
        for (const pt of points) {
          upsert.run(
            symbol.toUpperCase(),
            pt.date,
            pt.fundingAprPct,
            pt.topTraderLs,
            pt.crowdLs,
            pt.takerBuyPct,
            pt.stablecoinSupplyUsd,
            pt.stablecoin7dFlowUsd,
            sourceLabel,
            pt.availableAt ?? nowIso,
            pt.ownerUserId ?? null
          );
        }
      });
      tx();
    },
  };
}

/**
 * Durable SQLite-backed persistence for the Stage S06 Smart Money cutover & read-only fence.
 * Survives server restarts so post-cutover operational tables stay read-only until explicit rollback.
 */
export function createSqliteCollectorStateStore(db: SqliteLikeDatabase): CollectorStateStore {
  db.exec(`
    CREATE TABLE IF NOT EXISTS smart_money_cutover_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      collector_state TEXT NOT NULL DEFAULT 'running',
      read_only INTEGER NOT NULL DEFAULT 0,
      writer_owner TEXT NOT NULL DEFAULT 'stratlab',
      checkpoint_digest TEXT,
      checkpoint_at TEXT,
      stopped_at TEXT,
      stop_reason TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  return {
    load(): PersistedCollectorState | null {
      const row = db
        .prepare(
          `SELECT collector_state, read_only, writer_owner, checkpoint_digest, checkpoint_at, stopped_at, stop_reason
           FROM smart_money_cutover_state WHERE id = 1`
        )
        .get() as any;
      if (!row) return null;
      return {
        state:
          row.collector_state === 'stopped' || row.collector_state === 'draining'
            ? row.collector_state
            : 'running',
        readOnly: Boolean(row.read_only),
        writerOwner: row.writer_owner === 'terminal' ? 'terminal' : 'stratlab',
        checkpointDigest: row.checkpoint_digest ?? null,
        checkpointAt: row.checkpoint_at ?? null,
        stoppedAt: row.stopped_at ?? null,
        stopReason: row.stop_reason ?? null,
      };
    },

    save(state: PersistedCollectorState): void {
      db.prepare(
        `INSERT INTO smart_money_cutover_state (
          id, collector_state, read_only, writer_owner, checkpoint_digest,
          checkpoint_at, stopped_at, stop_reason, updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(id) DO UPDATE SET
          collector_state = excluded.collector_state,
          read_only = excluded.read_only,
          writer_owner = excluded.writer_owner,
          checkpoint_digest = excluded.checkpoint_digest,
          checkpoint_at = excluded.checkpoint_at,
          stopped_at = excluded.stopped_at,
          stop_reason = excluded.stop_reason,
          updated_at = datetime('now')`
      ).run(
        state.state,
        state.readOnly ? 1 : 0,
        state.writerOwner,
        state.checkpointDigest,
        state.checkpointAt,
        state.stoppedAt,
        state.stopReason
      );
    },
  };
}

