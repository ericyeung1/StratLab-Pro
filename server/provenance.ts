import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { OHLCVBar } from '../src/quant/types.ts';

export type ProvenanceClass = 'REAL' | 'SYNTHETIC' | 'UNKNOWN';

export interface DatasetProvenanceMeta {
  provenanceClass: ProvenanceClass;
  provider: string;
  retrievedAt: string | null;
  contentDigest: string;
  transformVersion: string;
  isQuarantined: boolean;
  sessionScope: string;
  sourceArtifact: string;
}

export function computeBarsContentDigest(bars: OHLCVBar[]): string {
  const hash = crypto.createHash('sha256');
  for (const b of bars) {
    hash.update(
      `${b.timestamp}|${Number(b.open)}|${Number(b.high)}|${Number(b.low)}|${Number(b.close)}|${Number(b.volume)}\n`
    );
  }
  return hash.digest('hex');
}

/**
 * Conservatively classify legacy dataset provider strings WITHOUT relabelling
 * ambiguous rows as REAL. Only explicit synthetic/seed strings are marked SYNTHETIC;
 * all ambiguous historical labels become UNKNOWN and are quarantined until re-ingested
 * with verifiable provenance.
 */
export function classifyLegacyProvider(provider: string | null | undefined): {
  provenanceClass: ProvenanceClass;
  isQuarantined: number;
  reason: string;
} {
  const raw = String(provider || '').trim();
  const lower = raw.toLowerCase();

  if (
    lower.includes('synthetic') ||
    lower.includes('seed') ||
    lower.includes('demo') ||
    lower.includes('fallback') ||
    lower.includes('simulated')
  ) {
    return {
      provenanceClass: 'SYNTHETIC',
      isQuarantined: 1,
      reason: `Provider "${raw}" indicates generated/seeded synthetic bars.`,
    };
  }

  return {
    provenanceClass: 'UNKNOWN',
    isQuarantined: 1,
    reason: `Legacy dataset provider "${raw || '(empty)'}" lacks verified ingestion digest and retrieval timestamp; quarantined as UNKNOWN.`,
  };
}

export interface ProvenanceMigrationReport {
  dbPath: string;
  dryRun: boolean;
  backupPath: string | null;
  generatedAt: string;
  summary: {
    totalDatasets: number;
    realDatasets: number;
    syntheticDatasets: number;
    unknownDatasets: number;
    quarantinedDatasets: number;
    totalBacktestRuns: number;
    affectedBacktestRuns: number;
    totalOptimizationRuns: number;
    totalValidationRuns: number;
  };
  datasets: Array<{
    id: number;
    symbol: string;
    timeframe: string;
    adjustment: string;
    provider: string;
    barCount: number;
    previousProvenance: string | null;
    assignedProvenance: ProvenanceClass;
    isQuarantined: boolean;
    contentDigest: string;
    reason: string;
  }>;
  affectedRuns: Array<{
    id: number;
    symbols: string[];
    reproducibilityHash: string;
    assignedProvenance: ProvenanceClass;
    warning: string;
  }>;
}

function getColumnNames(db: Database.Database, table: string): string[] {
  const exists = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`)
    .get(table);
  if (!exists) return [];
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
}

export function runProvenanceMigration(
  dbPath: string,
  options: { dryRun?: boolean; backupDir?: string } = {}
): ProvenanceMigrationReport {
  const dryRun = Boolean(options.dryRun);
  const absPath = path.resolve(dbPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Database file not found: ${absPath}`);
  }

  let backupPath: string | null = null;
  if (!dryRun) {
    const bDir = options.backupDir
      ? path.resolve(options.backupDir)
      : path.join(path.dirname(absPath), 'backups');
    if (!fs.existsSync(bDir)) {
      fs.mkdirSync(bDir, { recursive: true });
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = path.join(bDir, `${path.basename(absPath, '.db')}_pre_s02_${stamp}.db`);
    fs.copyFileSync(absPath, backupPath);
  }

  const db = new Database(absPath, { readonly: dryRun });
  try {
    const dsCols = getColumnNames(db, 'datasets');
    const hasProvCol = dsCols.includes('provenance_class');

    const rawDatasets = db
      .prepare(
        `SELECT id, symbol, timeframe, adjustment, provider, bar_count, last_updated${
          hasProvCol ? ', provenance_class, is_quarantined, content_digest, retrieved_at' : ''
        } FROM datasets ORDER BY symbol, timeframe, adjustment`
      )
      .all() as any[];

    const datasetPlan: ProvenanceMigrationReport['datasets'] = [];
    const dsClassByKey = new Map<string, ProvenanceClass>();

    for (const d of rawDatasets) {
      const bars = db
        .prepare(
          `SELECT timestamp, open, high, low, close, volume
           FROM price_bars
           WHERE symbol = ? AND timeframe = ? AND adjustment = ?
           ORDER BY timestamp ASC`
        )
        .all(d.symbol, d.timeframe, d.adjustment) as OHLCVBar[];

      const digest = d.content_digest && /^[a-f0-9]{64}$/.test(d.content_digest)
        ? String(d.content_digest)
        : computeBarsContentDigest(bars);

      let assigned: ProvenanceClass;
      let quarantined: number;
      let reason: string;

      if (
        hasProvCol &&
        d.provenance_class === 'REAL' &&
        d.content_digest &&
        /^[a-f0-9]{64}$/.test(d.content_digest) &&
        d.retrieved_at
      ) {
        assigned = 'REAL';
        quarantined = Number(d.is_quarantined ?? 0);
        reason = 'Already verified REAL dataset with recorded digest and retrieval timestamp.';
      } else {
        const cls = classifyLegacyProvider(d.provider);
        assigned = cls.provenanceClass;
        quarantined = cls.isQuarantined;
        reason = cls.reason;
      }

      dsClassByKey.set(`${String(d.symbol).toUpperCase()}|${d.timeframe}|${d.adjustment}`, assigned);
      datasetPlan.push({
        id: Number(d.id),
        symbol: String(d.symbol),
        timeframe: String(d.timeframe),
        adjustment: String(d.adjustment),
        provider: String(d.provider || ''),
        barCount: Number(d.bar_count || bars.length),
        previousProvenance: hasProvCol ? (d.provenance_class ?? null) : null,
        assignedProvenance: assigned,
        isQuarantined: Boolean(quarantined),
        contentDigest: digest,
        reason,
      });
    }

    const btExists = getColumnNames(db, 'backtest_runs').length > 0;
    const rawRuns = btExists
      ? (db.prepare(`SELECT id, symbols_json, reproducibility_hash FROM backtest_runs ORDER BY id ASC`).all() as any[])
      : [];

    const affectedRuns: ProvenanceMigrationReport['affectedRuns'] = [];
    for (const r of rawRuns) {
      let symbols: string[] = [];
      try {
        symbols = JSON.parse(r.symbols_json || '[]');
      } catch {
        symbols = [];
      }
      const classes = symbols.map(
        (sym) => dsClassByKey.get(`${String(sym).toUpperCase()}|1d|forward`) ?? 'UNKNOWN'
      );
      const hasSynthetic = classes.includes('SYNTHETIC');
      const hasUnknown = classes.includes('UNKNOWN') || classes.length === 0;
      const runProv: ProvenanceClass = hasSynthetic
        ? 'SYNTHETIC'
        : hasUnknown
        ? 'UNKNOWN'
        : 'REAL';

      if (runProv !== 'REAL') {
        affectedRuns.push({
          id: Number(r.id),
          symbols,
          reproducibilityHash: String(r.reproducibility_hash || ''),
          assignedProvenance: runProv,
          warning:
            runProv === 'SYNTHETIC'
              ? `Backtest relied on SYNTHETIC/demo dataset(s): ${symbols.join(', ')}. Not valid for live deployment.`
              : `Backtest relied on legacy UNKNOWN/quarantined dataset(s): ${symbols.join(', ')}. Re-ingest real market data and re-run.`,
        });
      }
    }

    const optExists = getColumnNames(db, 'optimization_runs').length > 0;
    const valExists = getColumnNames(db, 'validation_runs').length > 0;
    const totalOptimizationRuns = optExists
      ? (db.prepare(`SELECT COUNT(*) as c FROM optimization_runs`).get() as { c: number }).c
      : 0;
    const totalValidationRuns = valExists
      ? (db.prepare(`SELECT COUNT(*) as c FROM validation_runs`).get() as { c: number }).c
      : 0;

    if (!dryRun) {
      const ensureColumn = (table: string, col: string, ddl: string) => {
        const cols = getColumnNames(db, table);
        if (cols.length > 0 && !cols.includes(col)) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
        }
      };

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

      const updDs = db.prepare(`
        UPDATE datasets
        SET provenance_class = ?,
            is_quarantined = ?,
            content_digest = ?,
            transform_version = COALESCE(NULLIF(transform_version, ''), '1.0')
        WHERE id = ?
      `);

      const updBt = btExists
        ? db.prepare(`
            UPDATE backtest_runs
            SET provenance_class = ?,
                is_demo_run = ?,
                provenance_warning = ?
            WHERE id = ?
          `)
        : null;

      const tx = db.transaction(() => {
        for (const d of datasetPlan) {
          updDs.run(d.assignedProvenance, d.isQuarantined ? 1 : 0, d.contentDigest, d.id);
        }
        if (updBt) {
          for (const ar of affectedRuns) {
            updBt.run(ar.assignedProvenance, ar.assignedProvenance === 'SYNTHETIC' ? 1 : 0, ar.warning, ar.id);
          }
        }
      });
      tx();
    }

    return {
      dbPath: absPath,
      dryRun,
      backupPath,
      generatedAt: new Date().toISOString(),
      summary: {
        totalDatasets: datasetPlan.length,
        realDatasets: datasetPlan.filter((d) => d.assignedProvenance === 'REAL').length,
        syntheticDatasets: datasetPlan.filter((d) => d.assignedProvenance === 'SYNTHETIC').length,
        unknownDatasets: datasetPlan.filter((d) => d.assignedProvenance === 'UNKNOWN').length,
        quarantinedDatasets: datasetPlan.filter((d) => d.isQuarantined).length,
        totalBacktestRuns: rawRuns.length,
        affectedBacktestRuns: affectedRuns.length,
        totalOptimizationRuns,
        totalValidationRuns,
      },
      datasets: datasetPlan,
      affectedRuns,
    };
  } finally {
    db.close();
  }
}
