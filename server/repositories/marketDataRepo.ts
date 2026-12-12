import { db } from '../db.ts';
import type { AdjustmentType, Timeframe } from '../../src/quant/types.ts';

export function listActiveSymbolsWithDatasets(): any[] {
  return db
    .prepare(
      `SELECT s.*, d.start_date, d.end_date, d.bar_count, d.missing_bars, d.duplicate_bars, d.warnings_json, d.last_updated, d.provider,
              d.provenance_class, d.is_quarantined, d.retrieved_at, d.content_digest
       FROM symbols s
       LEFT JOIN datasets d ON d.symbol = s.symbol AND d.timeframe = '1d' AND d.adjustment = 'forward'
       WHERE s.is_deleted = 0
       ORDER BY s.symbol ASC`
    )
    .all() as any[];
}

export function listAllEarnings(): Array<{
  symbol: string;
  earnings_date: string;
  timing: string;
  notes: string;
}> {
  return db.prepare(`SELECT symbol, earnings_date, timing, notes FROM earnings_calendar`).all() as Array<{
    symbol: string;
    earnings_date: string;
    timing: string;
    notes: string;
  }>;
}

export function upsertSymbol(
  symbol: string,
  name: string,
  assetClass: string,
  exchange: string,
  leverageFactor: number
): void {
  db.prepare(
    `INSERT INTO symbols (symbol, name, asset_class, exchange, leverage_factor, is_deleted)
     VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(symbol) DO UPDATE SET name = excluded.name, asset_class = excluded.asset_class, exchange = excluded.exchange, leverage_factor = excluded.leverage_factor, is_deleted = 0, updated_at = datetime('now')`
  ).run(symbol, name, assetClass, exchange, leverageFactor);
}

export function ensureSymbolExists(symbol: string, name: string, assetClass: string, exchange: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO symbols (symbol, name, asset_class, exchange, leverage_factor) VALUES (?, ?, ?, ?, 1)`
  ).run(symbol, name, assetClass, exchange);
}

export function softDeleteSymbol(symbol: string): void {
  db.prepare(`UPDATE symbols SET is_deleted = 1, updated_at = datetime('now') WHERE symbol = ?`).run(symbol);
}

export function getDataset(symbol: string, timeframe: Timeframe, adjustment: AdjustmentType): any {
  return db
    .prepare(`SELECT * FROM datasets WHERE symbol = ? AND timeframe = ? AND adjustment = ?`)
    .get(symbol, timeframe, adjustment);
}

export function listDatasetsBySymbol(symbol: string): any[] {
  return db
    .prepare(`SELECT * FROM datasets WHERE symbol = ? ORDER BY timeframe, adjustment`)
    .all(symbol) as any[];
}

export function listCorporateActionsBySymbol(symbol: string): any[] {
  return db
    .prepare(`SELECT * FROM corporate_actions WHERE symbol = ? ORDER BY action_date DESC`)
    .all(symbol) as any[];
}
