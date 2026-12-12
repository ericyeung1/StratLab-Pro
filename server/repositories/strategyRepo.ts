import { db } from '../db.ts';

export function listStrategiesWithLatest(includeArchived: boolean): any[] {
  return db
    .prepare(
      `SELECT s.*,
        (SELECT spec_yaml FROM strategy_versions v WHERE v.strategy_id = s.id ORDER BY v.version_number DESC LIMIT 1) as latest_yaml,
        (SELECT id FROM strategy_versions v WHERE v.strategy_id = s.id ORDER BY v.version_number DESC LIMIT 1) as latest_version_id
       FROM strategies s
       ${includeArchived ? '' : 'WHERE s.is_archived = 0'}
       ORDER BY s.updated_at DESC`
    )
    .all() as any[];
}

export function getStrategyById(id: number): any {
  return db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(id);
}

export function getStrategyByKey(key: string): any {
  return db.prepare(`SELECT id FROM strategies WHERE strategy_key = ?`).get(key);
}

export function listStrategyVersions(strategyId: number): any[] {
  return db
    .prepare(`SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC`)
    .all(strategyId);
}

export function getLatestStrategyVersion(strategyId: number): any {
  return db
    .prepare(`SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC LIMIT 1`)
    .get(strategyId);
}

export function getStrategyVersionById(versionId: number, strategyId: number): any {
  return db
    .prepare(`SELECT * FROM strategy_versions WHERE id = ? AND strategy_id = ?`)
    .get(versionId, strategyId);
}

export function getLatestPassingValidation(strategyId: number): any {
  return db
    .prepare(`SELECT id FROM validation_runs WHERE strategy_id = ? AND can_mark_validated = 1 ORDER BY created_at DESC LIMIT 1`)
    .get(strategyId);
}

export function getLatestValidationRun(strategyId: number): any {
  return db
    .prepare(`SELECT * FROM validation_runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get(strategyId);
}

export function createStrategyWithInitialVersion(params: {
  key: string;
  name: string;
  thesis: string;
  status: string;
  universeJson: string;
  timeframe: string;
  ownerUserId: number;
  rawYaml: string;
  specJson: string;
  changeNotes: string;
  createdBy: string;
}): { strategyId: number; versionId: number } {
  const tx = db.transaction(() => {
    const ins = db
      .prepare(
        `INSERT INTO strategies (strategy_key, name, thesis, status, universe_json, timeframe, current_version, owner_user_id)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        params.key,
        params.name,
        params.thesis,
        params.status,
        params.universeJson,
        params.timeframe,
        params.ownerUserId
      );
    const strategyId = Number(ins.lastInsertRowid);
    const ver = db
      .prepare(
        `INSERT INTO strategy_versions (strategy_id, version_number, spec_yaml, spec_json, change_notes, created_by)
         VALUES (?, 1, ?, ?, ?, ?)`
      )
      .run(strategyId, params.rawYaml, params.specJson, params.changeNotes, params.createdBy);
    return { strategyId, versionId: Number(ver.lastInsertRowid) };
  });
  return tx();
}

export function updateStrategyMetadata(
  id: number,
  name: string,
  thesis: string,
  status: string,
  isArchived: number
): void {
  db.prepare(
    `UPDATE strategies SET name = ?, thesis = ?, status = ?, is_archived = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(name, thesis, status, isArchived, id);
}

export function addStrategyVersion(params: {
  strategyId: number;
  versionNumber: number;
  rawYaml: string;
  specJson: string;
  changeNotes: string;
  createdBy: string;
  name: string;
  thesis: string;
  universeJson: string;
  timeframe: string;
}): number {
  const tx = db.transaction(() => {
    const ver = db
      .prepare(
        `INSERT INTO strategy_versions (strategy_id, version_number, spec_yaml, spec_json, change_notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.strategyId,
        params.versionNumber,
        params.rawYaml,
        params.specJson,
        params.changeNotes,
        params.createdBy
      );
    db.prepare(
      `UPDATE strategies
       SET name = ?, thesis = ?, universe_json = ?, timeframe = ?, current_version = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      params.name,
      params.thesis,
      params.universeJson,
      params.timeframe,
      params.versionNumber,
      params.strategyId
    );
    return Number(ver.lastInsertRowid);
  });
  return tx();
}

export function archiveStrategy(id: number): void {
  db.prepare(`UPDATE strategies SET is_archived = 1, updated_at = datetime('now') WHERE id = ?`).run(id);
}

export function markStrategyValidated(id: number): void {
  db.prepare(`UPDATE strategies SET status = 'Validated', updated_at = datetime('now') WHERE id = ?`).run(id);
}
