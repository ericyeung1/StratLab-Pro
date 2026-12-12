import path from 'node:path';
import { runProvenanceMigration } from '../server/provenance.ts';

function main() {
  const args = process.argv.slice(2);
  let dbPath = path.resolve(process.cwd(), process.env.DATA_DIR || 'data', 'swing_lab.db');
  let dryRun = false;
  let backupDir: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db' && args[i + 1]) {
      dbPath = path.resolve(args[i + 1]);
      i++;
    } else if (args[i] === '--dry-run') {
      dryRun = true;
    } else if (args[i] === '--backup-dir' && args[i + 1]) {
      backupDir = path.resolve(args[i + 1]);
      i++;
    }
  }

  const report = runProvenanceMigration(dbPath, { dryRun, backupDir });
  console.log(JSON.stringify(report, null, 2));
}

main();
