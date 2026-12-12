/**
 * Stage S05 / S06 — Smart Money Transfer, Cutover Fence & Rehearsal CLI
 *
 * Usage:
 *   npx tsx scripts/smart_money_transfer.ts export --db data/swing_lab.db --out smart_money_export.json
 *   npx tsx scripts/smart_money_transfer.ts checkpoint --db data/swing_lab.db [--out checkpoint.json]
 *   npx tsx scripts/smart_money_transfer.ts import --db dest.db --in smart_money_export.json [--dry-run]
 *   npx tsx scripts/smart_money_transfer.ts reconcile --source data/swing_lab.db --dest dest.db
 *   npx tsx scripts/smart_money_transfer.ts reverse-delta --db data/swing_lab.db --in dest_delta.json [--dry-run]
 *   npx tsx scripts/smart_money_transfer.ts stop-and-drain [--url http://127.0.0.1:3000] [--reason "cutover"]
 *   npx tsx scripts/smart_money_transfer.ts set-readonly [--url http://127.0.0.1:3000 | --db data/swing_lab.db] [--checkpoint-digest <sha>] [--reason "cutover"]
 *   npx tsx scripts/smart_money_transfer.ts release-readonly [--url http://127.0.0.1:3000 | --db data/swing_lab.db] [--reason "rollback"]
 *   npx tsx scripts/smart_money_transfer.ts rehearse-cutover --source data/swing_lab.db [--workdir /tmp/rehearsal]
 *
 * Auth note: HTTP admin commands read STRATLAB_ADMIN_TOKEN from the environment and NEVER print secrets.
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CollectorController } from '../src/modules/smart-money/collectorControl.ts';
import { createSqliteCollectorStateStore, ensureSmartMoneyTransferSchema } from '../src/modules/smart-money/storage.ts';
import {
  exportSmartMoneyBundle,
  importReverseDelta,
  importSmartMoneyBundle,
  reconcileSmartMoneyStores,
} from '../src/modules/smart-money/transfer.ts';

function getArg(args: string[], flag: string, fallback?: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return fallback;
  return args[idx + 1];
}

function getDbArg(args: string[], fallback = 'data/swing_lab.db'): string {
  return path.resolve(
    process.cwd(),
    getArg(args, '--db') ?? getArg(args, '--source') ?? getArg(args, '--target') ?? fallback
  );
}

function checkIntegrity(db: Database.Database): string {
  const row = db.pragma('integrity_check', { simple: true });
  return String(row ?? 'unknown');
}

async function main() {
  const [, , cmd, ...args] = process.argv;
  const dryRun = args.includes('--dry-run');

  if (cmd === 'export') {
    const dbPath = getDbArg(args);
    const outPath = getArg(args, '--out');
    const db = new Database(dbPath, { readonly: true });
    try {
      const bundle = exportSmartMoneyBundle(db, {
        collectorState: (getArg(args, '--collector-state', 'unknown') as any) ?? 'unknown',
      });
      const json = JSON.stringify(bundle, null, 2);
      if (outPath) {
        fs.writeFileSync(path.resolve(process.cwd(), outPath), json, 'utf8');
        console.log(
          JSON.stringify(
            {
              ok: true,
              outPath,
              counts: bundle.counts,
              digests: bundle.digests,
            },
            null,
            2
          )
        );
      } else {
        console.log(json);
      }
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === 'checkpoint') {
    const dbPath = getDbArg(args);
    const outPath = getArg(args, '--out');
    const db = new Database(dbPath, { readonly: true });
    try {
      const integrity = checkIntegrity(db);
      if (integrity !== 'ok') {
        throw new Error(`SQLite integrity_check failed: ${integrity}`);
      }
      const bundle = exportSmartMoneyBundle(db, {
        collectorState: (getArg(args, '--collector-state', 'stopped') as any) ?? 'stopped',
      });
      if (outPath) {
        fs.writeFileSync(path.resolve(process.cwd(), outPath), JSON.stringify(bundle, null, 2), 'utf8');
      }
      console.log(
        JSON.stringify(
          {
            ok: true,
            capturedAt: bundle.exportedAt,
            integrityCheck: integrity,
            schemaVersion: bundle.schemaVersion,
            algorithmVersion: bundle.algorithmVersion,
            collectorState: bundle.collectorState,
            counts: bundle.counts,
            digests: bundle.digests,
            ...(outPath ? { outPath } : {}),
          },
          null,
          2
        )
      );
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === 'import') {
    const dbPath = getDbArg(args);
    const inPath = getArg(args, '--in');
    if (!inPath) throw new Error('Missing required --in <bundle.json> argument.');
    const bundle = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), inPath), 'utf8'));
    const db = new Database(dbPath);
    try {
      ensureSmartMoneyTransferSchema(db);
      const report = importSmartMoneyBundle(db, bundle, { dryRun });
      console.log(JSON.stringify(report, null, 2));
      if (report.rejected.length > 0) process.exitCode = 2;
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === 'reconcile') {
    const srcPath = path.resolve(process.cwd(), getArg(args, '--source', 'data/swing_lab.db')!);
    const dstPath = getArg(args, '--dest');
    if (!dstPath) throw new Error('Missing required --dest <dest.db> argument.');
    const srcDb = new Database(srcPath, { readonly: true });
    const dstDb = new Database(path.resolve(process.cwd(), dstPath), { readonly: true });
    try {
      const report = reconcileSmartMoneyStores(srcDb, dstDb);
      console.log(JSON.stringify(report, null, 2));
      if (!report.matched) process.exitCode = 1;
    } finally {
      srcDb.close();
      dstDb.close();
    }
    return;
  }

  if (cmd === 'reverse-delta') {
    const dbPath = getDbArg(args);
    const inPath = getArg(args, '--in') ?? getArg(args, '--delta');
    if (!inPath) throw new Error('Missing required --in <delta.json> argument.');
    const delta = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), inPath), 'utf8'));
    const db = new Database(dbPath);
    try {
      const report = importReverseDelta(db, delta, { dryRun });
      console.log(JSON.stringify(report, null, 2));
      if (report.rejected.length > 0) process.exitCode = 2;
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === 'stop-and-drain') {
    const baseUrl = (getArg(args, '--url', process.env.STRATLAB_URL || 'http://127.0.0.1:3000')!).replace(/\/$/, '');
    const reason = getArg(args, '--reason', 'cli cutover stop-and-drain')!;
    const token = (process.env.STRATLAB_ADMIN_TOKEN || '').trim();
    if (!token) {
      throw new Error('STRATLAB_ADMIN_TOKEN env var is required for stop-and-drain.');
    }
    const res = await fetch(`${baseUrl}/api/smart-money/admin/collector/stop`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason }),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`stop-and-drain failed (${res.status}): ${JSON.stringify(payload)}`);
    }
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (cmd === 'set-readonly') {
    const dbArg = getArg(args, '--db');
    const reason = getArg(args, '--reason', 'cutover ownership transferred to Terminal')!;
    const checkpointDigest = getArg(args, '--checkpoint-digest') ?? null;

    if (dbArg) {
      const dbPath = path.resolve(process.cwd(), dbArg);
      const db = new Database(dbPath);
      try {
        const store = createSqliteCollectorStateStore(db);
        const controller = new CollectorController(store);
        const status = await controller.setReadOnly(reason, checkpointDigest);
        console.log(JSON.stringify({ ok: true, mode: 'direct-db', ...status }, null, 2));
      } finally {
        db.close();
      }
      return;
    }

    const baseUrl = (getArg(args, '--url', process.env.STRATLAB_URL || 'http://127.0.0.1:3000')!).replace(/\/$/, '');
    const token = (process.env.STRATLAB_ADMIN_TOKEN || '').trim();
    if (!token) {
      throw new Error('STRATLAB_ADMIN_TOKEN env var is required for HTTP set-readonly (or pass --db <path>).');
    }
    const res = await fetch(`${baseUrl}/api/smart-money/admin/cutover/readonly`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason, checkpointDigest }),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`set-readonly failed (${res.status}): ${JSON.stringify(payload)}`);
    }
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (cmd === 'release-readonly') {
    const dbArg = getArg(args, '--db');
    const reason = getArg(args, '--reason', 'rollback release')!;

    if (dbArg) {
      const dbPath = path.resolve(process.cwd(), dbArg);
      const db = new Database(dbPath);
      try {
        const store = createSqliteCollectorStateStore(db);
        const controller = new CollectorController(store);
        const status = controller.releaseReadOnly();
        console.log(JSON.stringify({ ok: true, mode: 'direct-db', reason, ...status }, null, 2));
      } finally {
        db.close();
      }
      return;
    }

    const baseUrl = (getArg(args, '--url', process.env.STRATLAB_URL || 'http://127.0.0.1:3000')!).replace(/\/$/, '');
    const token = (process.env.STRATLAB_ADMIN_TOKEN || '').trim();
    if (!token) {
      throw new Error('STRATLAB_ADMIN_TOKEN env var is required for HTTP release-readonly (or pass --db <path>).');
    }
    const res = await fetch(`${baseUrl}/api/smart-money/admin/cutover/release`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason }),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`release-readonly failed (${res.status}): ${JSON.stringify(payload)}`);
    }
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (cmd === 'rehearse-cutover') {
    const srcPath = path.resolve(process.cwd(), getArg(args, '--source', 'data/swing_lab.db')!);
    const explicitWorkdir = getArg(args, '--workdir');
    const workDir = explicitWorkdir
      ? path.resolve(process.cwd(), explicitWorkdir)
      : fs.mkdtempSync(path.join(os.tmpdir(), 'stratlab_cutover_rehearsal_'));
    fs.mkdirSync(workDir, { recursive: true });

    const sourceBackupPath = path.join(workDir, 'source_backup.db');
    const fakeTerminalPath = path.join(workDir, 'fake_terminal.db');
    const checkpointOutPath = path.join(workDir, 'checkpoint_export.json');
    const reverseDeltaOutPath = path.join(workDir, 'reverse_delta_export.json');

    // 1. Read-only snapshot of production source using SQLite online backup API (never mutates --source!)
    const srcReadOnly = new Database(srcPath, { readonly: true });
    let preSourceDigest: string;
    try {
      const preExport = exportSmartMoneyBundle(srcReadOnly, { collectorState: 'running' });
      preSourceDigest = preExport.digests.overall;
      await srcReadOnly.backup(sourceBackupPath);
    } finally {
      srcReadOnly.close();
    }

    const backupDb = new Database(sourceBackupPath);
    const termDb = new Database(fakeTerminalPath);
    try {
      // 2. Verify restored backup integrity
      const integrity = checkIntegrity(backupDb);
      const backupVerified = integrity === 'ok';
      if (!backupVerified) {
        throw new Error(`Backup integrity check failed: ${integrity}`);
      }

      // 3. Capture checkpoint & engage durable read-only fence on the backup copy
      const checkpointBundle = exportSmartMoneyBundle(backupDb, { collectorState: 'stopped' });
      fs.writeFileSync(checkpointOutPath, JSON.stringify(checkpointBundle, null, 2), 'utf8');

      const fenceStore = createSqliteCollectorStateStore(backupDb);
      const fenceCtrl = new CollectorController(fenceStore);
      await fenceCtrl.setReadOnly('S06 isolated cutover rehearsal', checkpointBundle.digests.overall);

      // Re-instantiate fresh CollectorController to prove restart durability
      const restartedCtrl = new CollectorController(createSqliteCollectorStateStore(backupDb));
      const restartedStatus = restartedCtrl.getStatus();
      const sourceReadOnlyAfterFence =
        restartedStatus.readOnly === true &&
        restartedStatus.state === 'stopped' &&
        restartedStatus.writerOwner === 'terminal' &&
        restartedStatus.checkpointDigest === checkpointBundle.digests.overall;

      // 4. Dry-run import, real import, and duplicate idempotency check into isolated fake Terminal DB
      ensureSmartMoneyTransferSchema(termDb);
      const dryRunReport = importSmartMoneyBundle(termDb, checkpointBundle, { dryRun: true });
      const applyReport = importSmartMoneyBundle(termDb, checkpointBundle, { dryRun: false });
      const duplicateReport = importSmartMoneyBundle(termDb, checkpointBundle, { dryRun: false });

      // 5. Reconcile source backup vs fake Terminal DB
      const reconciliation = reconcileSmartMoneyStores(backupDb, termDb);

      // 6. Simulate post-cutover Terminal write (rev+1 wallet update + new signal with explicit available_at)
      //    while keeping any legacy available_at = NULL rows untouched
      const firstWallet = termDb
        .prepare(`SELECT id, revision, notes FROM smart_money_wallets ORDER BY id ASC LIMIT 1`)
        .get() as { id: number; revision: number; notes: string } | undefined;

      const simulatedAt = new Date().toISOString();
      if (firstWallet) {
        termDb
          .prepare(
            `UPDATE smart_money_wallets
             SET notes = ?, revision = ?, last_checked_at = ?
             WHERE id = ?`
          )
          .run(
            `${firstWallet.notes || ''} [rehearsal-terminal-rev-${(firstWallet.revision ?? 1) + 1}]`.trim(),
            (firstWallet.revision ?? 1) + 1,
            simulatedAt,
            firstWallet.id
          );
      }
      termDb
        .prepare(
          `INSERT INTO smart_money_signals (
            signal_key, chain, symbol, wallet_id, wallet_label, action, direction,
            notional_usd, reference_price, confidence_score, rationale, tx_hash,
            detected_at, available_at, revision, owner_user_id
          ) VALUES (?, 'HYPERLIQUID', 'BTC-USD', ?, ?, 'FOLLOW LONG', 'long', 750000, 95000, 81, ?, '', ?, ?, 1, NULL)`
        )
        .run(
          'rehearsal-post-cutover-terminal-signal',
          firstWallet?.id ?? null,
          'Rehearsal Terminal Whale',
          'Simulated post-cutover Terminal signal for reverse-delta rollback verification',
          simulatedAt,
          simulatedAt
        );

      // 7. Export reverse-delta from fake Terminal, dry-run & apply to source backup, and verify reconciliation
      const reverseBundle = exportSmartMoneyBundle(termDb, { collectorState: 'stopped' });
      fs.writeFileSync(reverseDeltaOutPath, JSON.stringify(reverseBundle, null, 2), 'utf8');

      const reverseDryRun = importReverseDelta(backupDb, reverseBundle, { dryRun: true });
      const reverseApply = importReverseDelta(backupDb, reverseBundle, { dryRun: false });
      const reverseReconcile = reconcileSmartMoneyStores(backupDb, termDb);

      // 8. Verify production source DB was untouched
      const srcPostCheck = new Database(srcPath, { readonly: true });
      let productionModified = false;
      try {
        const postExport = exportSmartMoneyBundle(srcPostCheck, { collectorState: 'running' });
        productionModified = postExport.digests.overall !== preSourceDigest;
      } finally {
        srcPostCheck.close();
      }

      const ok =
        backupVerified &&
        !productionModified &&
        sourceReadOnlyAfterFence &&
        applyReport.rejected.length === 0 &&
        duplicateReport.totals.inserted === 0 &&
        reconciliation.matched &&
        reconciliation.orphans.source.length === 0 &&
        reconciliation.orphans.destination.length === 0 &&
        reconciliation.keyViolations.length === 0 &&
        reverseApply.rejected.length === 0 &&
        reverseReconcile.matched;

      const report = {
        ok,
        productionModified,
        workDir,
        backupVerified,
        integrityCheck: integrity,
        sourceReadOnlyAfterFence,
        checkpoint: {
          capturedAt: checkpointBundle.exportedAt,
          counts: checkpointBundle.counts,
          digests: checkpointBundle.digests,
        },
        importDryRun: dryRunReport.totals,
        importApply: applyReport.totals,
        duplicateImportInserted: duplicateReport.totals.inserted,
        duplicateImportSkipped: duplicateReport.totals.skipped,
        reconciliation: {
          matched: reconciliation.matched,
          tables: reconciliation.tables,
          orphans: reconciliation.orphans,
          keyViolations: reconciliation.keyViolations,
          diffCount: reconciliation.diffs.length,
        },
        reverseDelta: {
          dryRun: reverseDryRun.totals,
          inserted: reverseApply.totals.inserted,
          updated: reverseApply.totals.updated,
          skippedSame: reverseApply.totals.skippedSame,
          skippedStale: reverseApply.totals.skippedStale,
          rejected: reverseApply.totals.rejected,
          reconciledAfterRollback: reverseReconcile.matched,
          verified: reverseReconcile.matched && reverseApply.rejected.length === 0,
        },
      };

      console.log(JSON.stringify(report, null, 2));
      if (!ok) process.exitCode = 1;
    } finally {
      backupDb.close();
      termDb.close();
    }
    return;
  }

  console.error(
    'Usage: npx tsx scripts/smart_money_transfer.ts <export|checkpoint|import|reconcile|reverse-delta|stop-and-drain|set-readonly|release-readonly|rehearse-cutover> [options]'
  );
  process.exit(1);
}

main().catch((err) => {
  console.error('[smart_money_transfer] Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
