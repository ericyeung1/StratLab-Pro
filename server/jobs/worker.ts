/**
 * Stage S08 — Standalone Durable Research Job Worker (runs outside the HTTP event loop)
 *
 * Usage:
 *   npm run worker
 *   WORKER_ID=worker-1 WORKER_MAX_CONCURRENCY=2 npx tsx server/jobs/worker.ts
 */
import 'dotenv/config';
import os from 'node:os';
import { db, initializeSchema } from '../db.ts';
import { claimNextJob, reclaimExpiredLeases } from '../services/jobService.ts';
import { executeClaimedJob } from './executor.ts';

function readBoundedInt(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

async function runWorkerLoop(): Promise<void> {
  initializeSchema();

  const workerId = (process.env.WORKER_ID || `worker-${os.hostname()}-${process.pid}`).slice(0, 80);
  const pollMs = readBoundedInt('WORKER_POLL_MS', 250, 40, 10_000);
  const leaseMs = readBoundedInt('WORKER_LEASE_MS', 30_000, 1_000, 300_000);
  const reclaimIntervalMs = readBoundedInt('WORKER_RECLAIM_INTERVAL_MS', 2_000, 150, 60_000);
  const maxConcurrency = readBoundedInt('WORKER_MAX_CONCURRENCY', 2, 1, 8);

  let shuttingDown = false;
  let activeTasks = 0;
  let drainResolvers: Array<() => void> = [];

  // Startup crash recovery: reclaim any expired leases left by prior killed workers
  const startupReclaimed = reclaimExpiredLeases();
  if (
    startupReclaimed.requeued.length > 0 ||
    startupReclaimed.failed.length > 0 ||
    startupReclaimed.cancelled.length > 0
  ) {
    console.log(
      `[Worker ${workerId}] Reclaimed expired leases on startup: requeued=${startupReclaimed.requeued.length}, failed=${startupReclaimed.failed.length}, cancelled=${startupReclaimed.cancelled.length}`
    );
  }

  const reclaimTimer = setInterval(() => {
    if (shuttingDown) return;
    try {
      reclaimExpiredLeases();
    } catch (err) {
      console.error(`[Worker ${workerId}] Lease reclamation error:`, err instanceof Error ? err.message : err);
    }
  }, reclaimIntervalMs);
  reclaimTimer.unref?.();

  const poll = () => {
    if (shuttingDown) return;
    while (!shuttingDown && activeTasks < maxConcurrency) {
      let claimed;
      try {
        claimed = claimNextJob(workerId, leaseMs);
      } catch (err) {
        console.error(`[Worker ${workerId}] Claim error:`, err instanceof Error ? err.message : err);
        break;
      }
      if (!claimed) break;

      activeTasks += 1;
      void executeClaimedJob(claimed, workerId, leaseMs).finally(() => {
        activeTasks = Math.max(0, activeTasks - 1);
        if (activeTasks === 0 && drainResolvers.length > 0) {
          const list = drainResolvers.splice(0, drainResolvers.length);
          for (const resolve of list) resolve();
        }
        if (!shuttingDown) {
          setImmediate(poll);
        }
      });
    }
  };

  const pollTimer = setInterval(poll, pollMs);
  poll();

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(pollTimer);
    clearInterval(reclaimTimer);
    console.log(`[Worker ${workerId}] Received ${signal}; draining ${activeTasks} active job(s)...`);

    if (activeTasks > 0) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 4_500);
        timeout.unref?.();
        drainResolvers.push(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }

    try {
      db.close();
    } catch {
      // ignore close errors
    }
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  console.log(
    `[Worker ${workerId}] Ready (maxConcurrency=${maxConcurrency}, leaseMs=${leaseMs}, pollMs=${pollMs})`
  );
}

runWorkerLoop().catch((err) => {
  console.error('[Worker] Fatal startup error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
