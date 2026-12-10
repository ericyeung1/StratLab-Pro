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
  SmartMoneyStorageAdapter,
  UpdateWalletInput,
  WalletChain,
  WalletLiveSnapshot,
  WatchedWalletRecord,
} from './types.ts';
import { buildExplorerUrl } from './services.ts';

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
  private history = new Map<string, Map<string, SmartMoneyHistoryPoint>>();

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
    return { ...w };
  }

  listSignals(limit = 40): SavedLiveSignal[] {
    return Array.from(this.signals.values())
      .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt) || b.confidenceScore - a.confidenceScore)
      .slice(0, limit);
  }

  upsertSignals(incoming: DetectedLiveSignal[]): SavedLiveSignal[] {
    for (const s of incoming) {
      const existing = this.signals.get(s.signalKey);
      this.signals.set(s.signalKey, {
        ...s,
        id: existing ? existing.id : this.nextSignalId++,
      });
    }
    return this.listSignals(40);
  }

  loadHistory(symbol: string): SmartMoneyHistoryPoint[] {
    const map = this.history.get(symbol.toUpperCase());
    if (!map) return [];
    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  upsertHistory(symbol: string, points: SmartMoneyHistoryPoint[]): void {
    const key = symbol.toUpperCase();
    const map = this.history.get(key) ?? new Map<string, SmartMoneyHistoryPoint>();
    for (const pt of points) {
      const prev = map.get(pt.date);
      map.set(pt.date, {
        date: pt.date,
        fundingAprPct: pt.fundingAprPct ?? prev?.fundingAprPct ?? null,
        topTraderLs: pt.topTraderLs ?? prev?.topTraderLs ?? null,
        crowdLs: pt.crowdLs ?? prev?.crowdLs ?? null,
        takerBuyPct: pt.takerBuyPct ?? prev?.takerBuyPct ?? null,
        stablecoinSupplyUsd: pt.stablecoinSupplyUsd ?? prev?.stablecoinSupplyUsd ?? null,
        stablecoin7dFlowUsd: pt.stablecoin7dFlowUsd ?? prev?.stablecoin7dFlowUsd ?? null,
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
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  };
  transaction<T>(fn: () => T): () => T;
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
  };
}

export function createSqliteSmartMoneyStorage(db: SqliteLikeDatabase): SmartMoneyStorageAdapter {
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
      const ins = db
        .prepare(
          `INSERT INTO smart_money_wallets (label, chain, address, category, notes)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(input.label, input.chain, input.address, input.category, input.notes);
      const id = Number(ins.lastInsertRowid);
      const row = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
      return serializeSqliteWalletRow(row);
    },

    updateWallet(id: number, input: UpdateWalletInput): WatchedWalletRecord | null {
      const existing = db.prepare(`SELECT * FROM smart_money_wallets WHERE id = ?`).get(id) as any;
      if (!existing) return null;
      db.prepare(
        `UPDATE smart_money_wallets SET label = ?, category = ?, notes = ? WHERE id = ?`
      ).run(input.label ?? existing.label, input.category ?? existing.category, input.notes ?? existing.notes, id);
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
             last_checked_at = ?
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
      const upsert = db.prepare(`
        INSERT INTO smart_money_signals (
          signal_key, chain, symbol, wallet_id, wallet_label, action, direction,
          notional_usd, reference_price, confidence_score, rationale, tx_hash, detected_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(signal_key) DO UPDATE SET
          notional_usd = excluded.notional_usd,
          reference_price = excluded.reference_price,
          confidence_score = excluded.confidence_score,
          rationale = excluded.rationale,
          detected_at = excluded.detected_at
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
            s.detectedAt
          );
        }
      });
      tx();
      return this.listSignals(40) as SavedLiveSignal[];
    },

    loadHistory(symbol: string): SmartMoneyHistoryPoint[] {
      const rows = db
        .prepare(
          `SELECT date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct, stablecoin_supply_usd, stablecoin_7d_flow_usd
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
      }));
    },

    upsertHistory(symbol: string, points: SmartMoneyHistoryPoint[], sourceLabel: string): void {
      const upsert = db.prepare(`
        INSERT INTO smart_money_history (
          symbol, date, funding_apr_pct, top_trader_ls, crowd_ls, taker_buy_pct,
          stablecoin_supply_usd, stablecoin_7d_flow_usd, source, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(symbol, date) DO UPDATE SET
          funding_apr_pct = COALESCE(excluded.funding_apr_pct, smart_money_history.funding_apr_pct),
          top_trader_ls = COALESCE(excluded.top_trader_ls, smart_money_history.top_trader_ls),
          crowd_ls = COALESCE(excluded.crowd_ls, smart_money_history.crowd_ls),
          taker_buy_pct = COALESCE(excluded.taker_buy_pct, smart_money_history.taker_buy_pct),
          stablecoin_supply_usd = COALESCE(excluded.stablecoin_supply_usd, smart_money_history.stablecoin_supply_usd),
          stablecoin_7d_flow_usd = COALESCE(excluded.stablecoin_7d_flow_usd, smart_money_history.stablecoin_7d_flow_usd),
          source = excluded.source,
          updated_at = datetime('now')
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
            sourceLabel
          );
        }
      });
      tx();
    },
  };
}
