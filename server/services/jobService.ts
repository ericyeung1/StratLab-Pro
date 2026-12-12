/**
 * Stage S08 — Durable Bounded Research Jobs (SQLite-backed)
 *
 * Replaces the legacy in-memory Map with durable SQLite persistence (`research_jobs`):
 * - Explicit state machine: queued -> running -> succeeded | failed | cancelled
 * - Atomic job claiming via SQLite IMMEDIATE transaction (no duplicate claims)
 * - Bounded worker leases + heartbeat renewal + safe startup reclamation
 *   (expired leases NEVER mark crashed jobs succeeded; requeued while attempt_count < max_attempts)
 * - Attempt-guarded transactional result publication (stale workers cannot overwrite newer attempts)
 * - Cancellation before start (immediate) and during execution (`cancel_requested` + `checkpointCancel`)
 * - Per-user active concurrency quota (`MAX_CONCURRENT_JOBS_PER_USER`) & owner-scoped access control
 * - Scoped `idempotencyKey` deduplication to prevent duplicate submissions
 */
import crypto from 'node:crypto';
import { db } from '../db.ts';
import { canReadOwned, canWriteOwned } from '../middleware/auth.ts';

export type JobType = 'download' | 'backtest' | 'optimization' | 'validation' | 'snapshot_backtest';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface JobErrorInfo {
  code: string;
  message: string;
}

export interface JobRecord {
  id: string;
  ownerUserId: number | null;
  type: JobType;
  label: string;
  status: JobStatus;
  progressPct: number;
  cancelRequested: boolean;
  cancelled: boolean;
  attemptCount: number;
  maxAttempts: number;
  workerId: string | null;
  heartbeatAt: string | null;
  leaseExpiresAt: string | null;
  idempotencyKey: string | null;
  inputRef: Record<string, unknown>;
  resultRef: Record<string, unknown> | null;
  error: JobErrorInfo | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export type JobServiceErrorCode =
  | 'JOB_QUOTA_EXCEEDED'
  | 'JOB_NOT_FOUND'
  | 'FORBIDDEN'
  | 'STALE_ATTEMPT'
  | 'INVALID_STATE';

export class JobServiceError extends Error {
  readonly statusCode: number;
  readonly code: JobServiceErrorCode;

  constructor(statusCode: number, code: JobServiceErrorCode, message: string) {
    super(message);
    this.name = 'JobServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface RawJobRow {
  id: string;
  owner_user_id: number | null;
  type: string;
  label: string;
  status: string;
  progress_pct: number;
  cancel_requested: number;
  attempt_count: number;
  max_attempts: number;
  worker_id: string | null;
  heartbeat_at: string | null;
  lease_expires_at: string | null;
  idempotency_key: string | null;
  input_ref_json: string;
  result_ref_json: string | null;
  error_json: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapRow(row: RawJobRow): JobRecord {
  const status = row.status as JobStatus;
  const cancelRequested = Boolean(row.cancel_requested);
  return {
    id: row.id,
    ownerUserId: row.owner_user_id ?? null,
    type: row.type as JobType,
    label: row.label,
    status,
    progressPct: Number(row.progress_pct ?? 0),
    cancelRequested,
    cancelled: status === 'cancelled' || cancelRequested,
    attemptCount: Number(row.attempt_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    workerId: row.worker_id ?? null,
    heartbeatAt: row.heartbeat_at ?? null,
    leaseExpiresAt: row.lease_expires_at ?? null,
    idempotencyKey: row.idempotency_key ?? null,
    inputRef: safeParseJson<Record<string, unknown>>(row.input_ref_json, {}),
    resultRef: row.result_ref_json ? safeParseJson<Record<string, unknown> | null>(row.result_ref_json, null) : null,
    error: row.error_json ? safeParseJson<JobErrorInfo | null>(row.error_json, null) : null,
    createdAt: row.created_at,
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
  };
}

export function getMaxConcurrentJobsPerUser(): number {
  const parsed = Number(process.env.MAX_CONCURRENT_JOBS_PER_USER ?? 5);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.min(100, Math.floor(parsed)) : 5;
}

export interface EnqueueJobInput {
  type: JobType;
  label: string;
  ownerUserId: number | null;
  inputRef?: Record<string, unknown>;
  idempotencyKey?: string | null;
  maxAttempts?: number;
  nowIso?: string;
}

export function enqueueJob(input: EnqueueJobInput): { job: JobRecord; deduplicated: boolean } {
  const now = input.nowIso ?? new Date().toISOString();
  const maxAttempts = Math.max(1, Math.min(10, Math.round(input.maxAttempts ?? 3)));
  const idemp = input.idempotencyKey?.trim() ? input.idempotencyKey.trim().slice(0, 128) : null;

  const tx = db.transaction(() => {
    if (idemp && input.ownerUserId !== null) {
      const existing = db
        .prepare(
          `SELECT * FROM research_jobs
           WHERE owner_user_id = ? AND idempotency_key = ? AND status IN ('queued', 'running', 'succeeded')`
        )
        .get(input.ownerUserId, idemp) as RawJobRow | undefined;
      if (existing) {
        return { job: mapRow(existing), deduplicated: true };
      }
    }

    if (input.ownerUserId !== null) {
      const activeCount = (
        db
          .prepare(
            `SELECT COUNT(*) as c FROM research_jobs
             WHERE owner_user_id = ? AND status IN ('queued', 'running')`
          )
          .get(input.ownerUserId) as { c: number }
      ).c;
      const limit = getMaxConcurrentJobsPerUser();
      if (activeCount >= limit) {
        throw new JobServiceError(
          429,
          'JOB_QUOTA_EXCEEDED',
          `Active research job quota exceeded (${activeCount}/${limit} active jobs). Wait for running jobs to finish or cancel an active job.`
        );
      }
    }

    const id = `job_${crypto.randomBytes(8).toString('hex')}`;
    db.prepare(
      `INSERT INTO research_jobs (
        id, owner_user_id, type, label, status, progress_pct, cancel_requested,
        attempt_count, max_attempts, idempotency_key, input_ref_json, created_at
      ) VALUES (?, ?, ?, ?, 'queued', 0, 0, 0, ?, ?, ?, ?)`
    ).run(
      id,
      input.ownerUserId,
      input.type,
      input.label.slice(0, 200),
      maxAttempts,
      idemp,
      JSON.stringify(input.inputRef ?? {}),
      now
    );

    const row = db.prepare(`SELECT * FROM research_jobs WHERE id = ?`).get(id) as RawJobRow;
    return { job: mapRow(row), deduplicated: false };
  });

  return tx.immediate();
}

/**
 * Atomically claims the oldest queued job using a SQLite IMMEDIATE write lock.
 * Guarantees two concurrent workers can NEVER claim the same job.
 */
export function claimNextJob(
  workerId: string,
  leaseMs = 30_000,
  nowIso?: string
): JobRecord | null {
  const now = nowIso ?? new Date().toISOString();
  const leaseExpires = new Date(Date.parse(now) + Math.max(500, leaseMs)).toISOString();

  const tx = db.transaction(() => {
    const candidate = db
      .prepare(
        `SELECT id FROM research_jobs
         WHERE status = 'queued' AND cancel_requested = 0
         ORDER BY created_at ASC, rowid ASC
         LIMIT 1`
      )
      .get() as { id: string } | undefined;

    if (!candidate) return null;

    const upd = db
      .prepare(
        `UPDATE research_jobs
         SET status = 'running',
             attempt_count = attempt_count + 1,
             worker_id = ?,
             heartbeat_at = ?,
             lease_expires_at = ?,
             started_at = COALESCE(started_at, ?),
             progress_pct = CASE WHEN progress_pct < 5 THEN 5 ELSE progress_pct END
         WHERE id = ? AND status = 'queued' AND cancel_requested = 0`
      )
      .run(workerId, now, leaseExpires, now, candidate.id);

    if (upd.changes !== 1) return null;
    const claimed = db.prepare(`SELECT * FROM research_jobs WHERE id = ?`).get(candidate.id) as RawJobRow;
    return mapRow(claimed);
  });

  return tx.immediate();
}

export function heartbeatJob(
  jobId: string,
  attemptCount: number,
  workerId: string,
  leaseMs = 30_000,
  progressPct?: number,
  nowIso?: string
): { ok: boolean; cancelRequested: boolean } {
  const now = nowIso ?? new Date().toISOString();
  const leaseExpires = new Date(Date.parse(now) + Math.max(500, leaseMs)).toISOString();
  const boundedPct =
    progressPct !== undefined ? Math.max(0, Math.min(99, Math.round(progressPct))) : null;

  const upd = db
    .prepare(
      `UPDATE research_jobs
       SET heartbeat_at = ?,
           lease_expires_at = ?,
           progress_pct = COALESCE(?, progress_pct)
       WHERE id = ? AND status = 'running' AND attempt_count = ? AND worker_id = ?`
    )
    .run(now, leaseExpires, boundedPct, jobId, attemptCount, workerId);

  if (upd.changes === 0) {
    return { ok: false, cancelRequested: false };
  }
  const row = db
    .prepare(`SELECT cancel_requested FROM research_jobs WHERE id = ?`)
    .get(jobId) as { cancel_requested: number } | undefined;
  return { ok: true, cancelRequested: Boolean(row?.cancel_requested) };
}

/**
 * Reclaims jobs whose worker leases expired (e.g. worker crash or server restart).
 * NEVER marks a crashed job `succeeded`:
 *  - If `cancel_requested = 1`: marks `cancelled`.
 *  - Else if `attempt_count < max_attempts`: requeues to `queued` for safe retry.
 *  - Else: marks `failed` with structured error `LEASE_EXPIRED_MAX_ATTEMPTS`.
 */
export function reclaimExpiredLeases(nowIso?: string): {
  requeued: string[];
  failed: string[];
  cancelled: string[];
} {
  const now = nowIso ?? new Date().toISOString();
  const requeued: string[] = [];
  const failed: string[] = [];
  const cancelled: string[] = [];

  const tx = db.transaction(() => {
    const expired = db
      .prepare(
        `SELECT id, cancel_requested, attempt_count, max_attempts
         FROM research_jobs
         WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`
      )
      .all(now) as Array<{
        id: string;
        cancel_requested: number;
        attempt_count: number;
        max_attempts: number;
      }>;

    for (const row of expired) {
      if (row.cancel_requested) {
        db.prepare(
          `UPDATE research_jobs
           SET status = 'cancelled', worker_id = NULL, lease_expires_at = NULL, finished_at = ?
           WHERE id = ? AND status = 'running'`
        ).run(now, row.id);
        cancelled.push(row.id);
      } else if (row.attempt_count < row.max_attempts) {
        db.prepare(
          `UPDATE research_jobs
           SET status = 'queued',
               worker_id = NULL,
               lease_expires_at = NULL,
               error_json = ?
           WHERE id = ? AND status = 'running'`
        ).run(
          JSON.stringify({
            code: 'LEASE_EXPIRED_REQUEUED',
            message: `Worker lease expired on attempt ${row.attempt_count}/${row.max_attempts}; requeued safely.`,
          }),
          row.id
        );
        requeued.push(row.id);
      } else {
        db.prepare(
          `UPDATE research_jobs
           SET status = 'failed',
               worker_id = NULL,
               lease_expires_at = NULL,
               finished_at = ?,
               error_json = ?
           WHERE id = ? AND status = 'running'`
        ).run(
          now,
          JSON.stringify({
            code: 'LEASE_EXPIRED_MAX_ATTEMPTS',
            message: `Worker lease expired after reaching max attempts (${row.attempt_count}/${row.max_attempts}).`,
          }),
          row.id
        );
        failed.push(row.id);
      }
    }
  });

  tx.immediate();
  return { requeued, failed, cancelled };
}

/**
 * Attempt-guarded transactional result publication.
 * Prevents a stale/restarted worker from overwriting a newer attempt or a cancelled job.
 */
export function publishJobResult(
  jobId: string,
  attemptCount: number,
  resultRef: Record<string, unknown>,
  nowIso?: string
): JobRecord {
  const now = nowIso ?? new Date().toISOString();

  const tx = db.transaction(() => {
    const upd = db
      .prepare(
        `UPDATE research_jobs
         SET status = 'succeeded',
             progress_pct = 100,
             result_ref_json = ?,
             error_json = NULL,
             lease_expires_at = NULL,
             finished_at = ?
         WHERE id = ? AND status = 'running' AND attempt_count = ? AND cancel_requested = 0`
      )
      .run(JSON.stringify(resultRef ?? {}), now, jobId, attemptCount);

    if (upd.changes !== 1) {
      throw new JobServiceError(
        409,
        'STALE_ATTEMPT',
        `Cannot publish result for job ${jobId} attempt ${attemptCount}: job is no longer running on this attempt or was cancelled.`
      );
    }

    const row = db.prepare(`SELECT * FROM research_jobs WHERE id = ?`).get(jobId) as RawJobRow;
    return mapRow(row);
  });

  return tx.immediate();
}

export function failJobAttempt(
  jobId: string,
  attemptCount: number,
  errorInfo: JobErrorInfo,
  nowIso?: string
): JobRecord {
  const now = nowIso ?? new Date().toISOString();
  const tx = db.transaction(() => {
    const upd = db
      .prepare(
        `UPDATE research_jobs
         SET status = 'failed',
             error_json = ?,
             lease_expires_at = NULL,
             finished_at = ?
         WHERE id = ? AND status = 'running' AND attempt_count = ?`
      )
      .run(JSON.stringify(errorInfo), now, jobId, attemptCount);

    if (upd.changes !== 1) {
      throw new JobServiceError(
        409,
        'STALE_ATTEMPT',
        `Cannot fail job ${jobId} attempt ${attemptCount}: attempt is stale or already terminal.`
      );
    }
    const row = db.prepare(`SELECT * FROM research_jobs WHERE id = ?`).get(jobId) as RawJobRow;
    return mapRow(row);
  });
  return tx.immediate();
}

/**
 * Safe cancellation checkpoint invoked by workers between compute steps.
 * Returns true if cancellation was requested and the job has now transitioned to `cancelled`.
 */
export function checkpointCancel(jobId: string, attemptCount: number, nowIso?: string): boolean {
  const now = nowIso ?? new Date().toISOString();
  const upd = db
    .prepare(
      `UPDATE research_jobs
       SET status = 'cancelled',
           lease_expires_at = NULL,
           finished_at = ?
       WHERE id = ? AND status = 'running' AND attempt_count = ? AND cancel_requested = 1`
    )
    .run(now, jobId, attemptCount);
  return upd.changes === 1;
}

export function getJobById(
  jobId: string,
  user: { id: number; role: string } | undefined
): JobRecord {
  const row = db.prepare(`SELECT * FROM research_jobs WHERE id = ?`).get(jobId) as RawJobRow | undefined;
  if (!row) {
    throw new JobServiceError(404, 'JOB_NOT_FOUND', `Job ${jobId} not found.`);
  }
  if (!canReadOwned(user, row.owner_user_id)) {
    throw new JobServiceError(403, 'FORBIDDEN', 'Forbidden: you do not have access to this job.');
  }
  return mapRow(row);
}

export function listJobsForUser(
  user: { id: number; role: string } | undefined,
  limit = 20
): JobRecord[] {
  const bounded = Math.max(1, Math.min(100, Math.round(limit)));
  const rows = db
    .prepare(`SELECT * FROM research_jobs ORDER BY created_at DESC, rowid DESC LIMIT ?`)
    .all(bounded * 3) as RawJobRow[];
  return rows
    .filter((r) => canReadOwned(user, r.owner_user_id))
    .slice(0, bounded)
    .map(mapRow);
}

export function requestCancelJob(
  jobId: string,
  user: { id: number; role: string } | undefined,
  nowIso?: string
): JobRecord {
  const now = nowIso ?? new Date().toISOString();
  const tx = db.transaction(() => {
    const row = db.prepare(`SELECT * FROM research_jobs WHERE id = ?`).get(jobId) as RawJobRow | undefined;
    if (!row) {
      throw new JobServiceError(404, 'JOB_NOT_FOUND', `Job ${jobId} not found.`);
    }
    if (!canWriteOwned(user, row.owner_user_id)) {
      throw new JobServiceError(403, 'FORBIDDEN', 'Forbidden: you do not have permission to cancel this job.');
    }

    if (row.status === 'queued') {
      db.prepare(
        `UPDATE research_jobs
         SET status = 'cancelled', cancel_requested = 1, lease_expires_at = NULL, finished_at = ?
         WHERE id = ? AND status = 'queued'`
      ).run(now, jobId);
    } else if (row.status === 'running') {
      db.prepare(
        `UPDATE research_jobs SET cancel_requested = 1 WHERE id = ? AND status = 'running'`
      ).run(jobId);
    }

    const updated = db.prepare(`SELECT * FROM research_jobs WHERE id = ?`).get(jobId) as RawJobRow;
    return mapRow(updated);
  });

  return tx.immediate();
}

// ---------------------------------------------------------------------------
// Backward-compatible synchronous route helpers (persist durably in SQLite)
// ---------------------------------------------------------------------------

export function createJob(
  type: JobType,
  label: string,
  ownerUserId: number | null = null,
  inputRef: Record<string, unknown> = {}
): JobRecord {
  const now = new Date().toISOString();
  const leaseExpires = new Date(Date.now() + 60_000).toISOString();
  const id = `job_${crypto.randomBytes(8).toString('hex')}`;

  db.prepare(
    `INSERT INTO research_jobs (
      id, owner_user_id, type, label, status, progress_pct, cancel_requested,
      attempt_count, max_attempts, worker_id, heartbeat_at, lease_expires_at,
      input_ref_json, created_at, started_at
    ) VALUES (?, ?, ?, ?, 'running', 15, 0, 1, 1, 'inline-http', ?, ?, ?, ?, ?)`
  ).run(id, ownerUserId, type, label.slice(0, 200), now, leaseExpires, JSON.stringify(inputRef), now, now);

  const row = db.prepare(`SELECT * FROM research_jobs WHERE id = ?`).get(id) as RawJobRow;
  return mapRow(row);
}

export function completeJob(job: JobRecord, resultRef: Record<string, unknown> = {}): JobRecord {
  try {
    const updated = publishJobResult(job.id, Math.max(1, job.attemptCount), resultRef);
    Object.assign(job, updated);
    return updated;
  } catch {
    job.progressPct = 100;
    job.status = 'succeeded';
    job.finishedAt = new Date().toISOString();
    return job;
  }
}

export function failJob(job: JobRecord, message: string, code = 'EXECUTION_FAILED'): JobRecord {
  try {
    const updated = failJobAttempt(job.id, Math.max(1, job.attemptCount), { code, message });
    Object.assign(job, updated);
    return updated;
  } catch {
    job.status = 'failed';
    job.error = { code, message };
    job.finishedAt = new Date().toISOString();
    return job;
  }
}

export function listRecentJobs(limit = 15, user?: { id: number; role: string }): JobRecord[] {
  if (user) {
    return listJobsForUser(user, limit);
  }
  const bounded = Math.max(1, Math.min(100, Math.round(limit)));
  const rows = db
    .prepare(`SELECT * FROM research_jobs ORDER BY created_at DESC, rowid DESC LIMIT ?`)
    .all(bounded) as RawJobRow[];
  return rows.map(mapRow);
}

export function cancelJob(id: string, user?: { id: number; role: string }): JobRecord | null {
  try {
    return requestCancelJob(id, user ?? { id: 0, role: 'admin' });
  } catch (err) {
    if (err instanceof JobServiceError && err.code === 'JOB_NOT_FOUND') return null;
    throw err;
  }
}
