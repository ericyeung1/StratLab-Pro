/**
 * Stage S08 — Durable Bounded Research Jobs Tests
 *
 * Verifies every S08 requirement from docs/MIGRATION_PLAN.md:
 *  S08.1 Durable SQLite persistence (`research_jobs` table) across state machine queued -> running -> succeeded/failed/cancelled
 *  S08.2 Atomic claiming (`claimNextJob`): two workers racing on 1 queued job yield strictly ONE winner
 *  S08.3 Stale lease reclamation on crash/restart (`reclaimExpiredLeases`): crashed job is NEVER marked succeeded;
 *        requeued while attempt_count < max_attempts, and marked failed once max_attempts exhausted
 *  S08.4 Attempt-guarded result publication (`publishJobResult`): stale worker from attempt 1 CANNOT overwrite attempt 2
 *  S08.5 Cancellation before start (queued -> cancelled immediately) & during execution (`cancel_requested` + `checkpointCancel`)
 *  S08.6 Owner scoping on HTTP routes (`GET /api/jobs`, `GET /api/jobs/:id`, `POST /api/jobs/:id/cancel` -> 403 cross-user)
 *        and per-user active job quota (`429 JOB_QUOTA_EXCEEDED`)
 *  S08.7 Idempotent submission deduplication via scoped `idempotencyKey`
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

async function httpJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

test('S08: Durable SQLite research jobs, atomic claim, lease reclamation, attempt guard, cancel, quotas & ownership', async () => {
  const prevNoAuth = process.env.LOCAL_NO_AUTH;
  const prevQuota = process.env.MAX_CONCURRENT_JOBS_PER_USER;
  delete process.env.LOCAL_NO_AUTH;
  process.env.MAX_CONCURRENT_JOBS_PER_USER = '2';

  const { createApp } = await import('../server/app.ts');
  const { db, hashPassword } = await import('../server/db.ts');
  const { issueSession } = await import('../server/middleware/auth.ts');
  const jobSvc: any = await import('../server/services/jobService.ts');

  assert.equal(typeof jobSvc.enqueueJob, 'function', 'enqueueJob must be exported');
  assert.equal(typeof jobSvc.claimNextJob, 'function', 'claimNextJob must be exported');
  assert.equal(typeof jobSvc.reclaimExpiredLeases, 'function', 'reclaimExpiredLeases must be exported');
  assert.equal(typeof jobSvc.publishJobResult, 'function', 'publishJobResult must be exported');
  assert.equal(typeof jobSvc.checkpointCancel, 'function', 'checkpointCancel must be exported');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const suffix = Date.now();
  let u1Id = 0;
  let u2Id = 0;
  const createdJobIds: string[] = [];

  try {
    const { hash: h1, salt: s1 } = hashPassword('S08UserOne1!');
    const { hash: h2, salt: s2 } = hashPassword('S08UserTwo2!');
    u1Id = Number(
      db
        .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'analyst')`)
        .run(`s08_u1_${suffix}`, h1, s1).lastInsertRowid
    );
    u2Id = Number(
      db
        .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'analyst')`)
        .run(`s08_u2_${suffix}`, h2, s2).lastInsertRowid
    );
    const u1Token = issueSession(u1Id).token;
    const u2Token = issueSession(u2Id).token;

    // Drain any pre-existing queued jobs cleanly so atomic claim test targets our test job
    db.prepare(`DELETE FROM research_jobs WHERE status = 'queued'`).run();

    // --- S08.1 + S08.7: Enqueue via HTTP + Idempotent deduplication ---
    const idemKey = `s08-idem-${suffix}`;
    const enq1 = await httpJson(
      baseUrl,
      'POST',
      '/api/jobs',
      {
        type: 'backtest',
        label: 'S08 Durable Test Backtest',
        idempotencyKey: idemKey,
        inputRef: { strategyId: 1, symbols: ['SPY'] },
        maxAttempts: 2,
      },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(enq1.status, 201, `Expected 201, got ${enq1.status}: ${JSON.stringify(enq1.data)}`);
    assert.equal(enq1.data.job.status, 'queued');
    assert.equal(enq1.data.deduplicated, false);
    const job1Id = enq1.data.job.id;
    createdJobIds.push(job1Id);

    // Repeating same idempotencyKey for same user returns existing job (no duplicate)
    const enqDup = await httpJson(
      baseUrl,
      'POST',
      '/api/jobs',
      {
        type: 'backtest',
        label: 'S08 Durable Test Backtest',
        idempotencyKey: idemKey,
        inputRef: { strategyId: 1, symbols: ['SPY'] },
      },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(enqDup.status, 200);
    assert.equal(enqDup.data.deduplicated, true);
    assert.equal(enqDup.data.job.id, job1Id);

    // Confirm durable SQLite row exists
    const rawRow = db.prepare(`SELECT * FROM research_jobs WHERE id = ?`).get(job1Id) as any;
    assert.ok(rawRow, 'Job must be persisted in SQLite research_jobs table');
    assert.equal(rawRow.status, 'queued');
    assert.equal(rawRow.owner_user_id, u1Id);

    // --- S08.6a: Owner scoping on GET /api/jobs, GET /api/jobs/:id, POST /api/jobs/:id/cancel ---
    const crossRead = await httpJson(baseUrl, 'GET', `/api/jobs/${job1Id}`, undefined, {
      Authorization: `Bearer ${u2Token}`,
    });
    assert.equal(crossRead.status, 403);

    const crossCancel = await httpJson(baseUrl, 'POST', `/api/jobs/${job1Id}/cancel`, {}, {
      Authorization: `Bearer ${u2Token}`,
    });
    assert.equal(crossCancel.status, 403);

    const u2List = await httpJson(baseUrl, 'GET', '/api/jobs', undefined, {
      Authorization: `Bearer ${u2Token}`,
    });
    assert.equal(u2List.status, 200);
    assert.equal(
      (u2List.data.jobs || []).some((j: any) => j.id === job1Id),
      false,
      'User 2 must not see User 1 jobs in GET /api/jobs'
    );

    // --- S08.2: Atomic claiming — two concurrent claim calls yield strictly ONE winner ---
    const claimA = jobSvc.claimNextJob('worker-A', 5_000, '2026-06-01T10:00:00.000Z');
    const claimB = jobSvc.claimNextJob('worker-B', 5_000, '2026-06-01T10:00:00.000Z');
    assert.ok(claimA && claimA.id === job1Id, 'Worker A must claim the queued job');
    assert.equal(claimA.attemptCount, 1);
    assert.equal(claimA.status, 'running');
    assert.equal(claimB, null, 'Worker B must NOT claim an already-claimed job');

    // --- S08.3 + S08.4: Simulated crash -> stale lease reclaimed -> attempt 2 wins, stale attempt 1 rejected ---
    // Advance clock past worker-A's 5s lease (simulating worker crash / server restart)
    const reclaimed1 = jobSvc.reclaimExpiredLeases('2026-06-01T10:00:10.000Z');
    assert.ok(reclaimed1.requeued.includes(job1Id), 'Expired lease with remaining attempts must be requeued');
    const afterReclaim = jobSvc.getJobById(job1Id, { id: u1Id, role: 'analyst' });
    assert.equal(afterReclaim.status, 'queued', 'Crashed job must NEVER be marked succeeded');

    // Worker B claims attempt 2
    const claim2 = jobSvc.claimNextJob('worker-B', 5_000, '2026-06-01T10:00:11.000Z');
    assert.ok(claim2 && claim2.id === job1Id);
    assert.equal(claim2.attemptCount, 2);

    // Stale Worker A wakes up and tries to publish result for attempt 1 -> MUST BE REJECTED!
    assert.throws(
      () => jobSvc.publishJobResult(job1Id, 1, { runId: 999, stale: true }, '2026-06-01T10:00:12.000Z'),
      (err: any) => err?.code === 'STALE_ATTEMPT',
      'Stale attempt 1 must not be allowed to publish results'
    );

    // Worker B publishes attempt 2 cleanly
    const finished = jobSvc.publishJobResult(job1Id, 2, { runId: 42, hash: 'abc123' }, '2026-06-01T10:00:13.000Z');
    assert.equal(finished.status, 'succeeded');
    assert.equal(finished.progressPct, 100);
    assert.deepEqual(finished.resultRef, { runId: 42, hash: 'abc123' });

    // Stale Worker A tries to overwrite completed attempt 2 -> STILL REJECTED!
    assert.throws(
      () => jobSvc.publishJobResult(job1Id, 1, { runId: 999 }, '2026-06-01T10:00:14.000Z'),
      (err: any) => err?.code === 'STALE_ATTEMPT'
    );

    // --- S08.3b: Max attempts exhausted -> expired lease transitions to FAILED ---
    const maxJob = jobSvc.enqueueJob({
      type: 'validation',
      label: 'Crash loop job',
      ownerUserId: u1Id,
      maxAttempts: 1,
    }).job;
    createdJobIds.push(maxJob.id);
    const maxClaim = jobSvc.claimNextJob('worker-crash', 1_000, '2026-06-01T11:00:00.000Z');
    assert.equal(maxClaim?.id, maxJob.id);
    const reclaimedMax = jobSvc.reclaimExpiredLeases('2026-06-01T11:00:05.000Z');
    assert.ok(reclaimedMax.failed.includes(maxJob.id));
    const maxAfter = jobSvc.getJobById(maxJob.id, { id: u1Id, role: 'analyst' });
    assert.equal(maxAfter.status, 'failed');

    // --- S08.5a: Cancel before start (queued -> cancelled immediately) ---
    const qJob = jobSvc.enqueueJob({ type: 'optimization', label: 'Cancel before start', ownerUserId: u1Id }).job;
    createdJobIds.push(qJob.id);
    const cancelQueued = await httpJson(baseUrl, 'POST', `/api/jobs/${qJob.id}/cancel`, {}, {
      Authorization: `Bearer ${u1Token}`,
    });
    assert.equal(cancelQueued.status, 200);
    assert.equal(cancelQueued.data.job.status, 'cancelled');

    // --- S08.5b: Cancel during execution -> safe checkpoint transitions running -> cancelled ---
    const runJob = jobSvc.enqueueJob({ type: 'optimization', label: 'Cancel mid-run', ownerUserId: u1Id }).job;
    createdJobIds.push(runJob.id);
    const claimedRun = jobSvc.claimNextJob('worker-C', 30_000);
    assert.equal(claimedRun?.id, runJob.id);

    const reqCancel = await httpJson(baseUrl, 'POST', `/api/jobs/${runJob.id}/cancel`, {}, {
      Authorization: `Bearer ${u1Token}`,
    });
    assert.equal(reqCancel.status, 200);
    assert.equal(reqCancel.data.job.cancelRequested, true);

    const wasCancelled = jobSvc.checkpointCancel(runJob.id, claimedRun.attemptCount);
    assert.equal(wasCancelled, true);
    const afterCancel = jobSvc.getJobById(runJob.id, { id: u1Id, role: 'analyst' });
    assert.equal(afterCancel.status, 'cancelled');

    // --- S08.6b: Per-user active job quota (MAX_CONCURRENT_JOBS_PER_USER=2 -> 3rd returns 429) ---
    const jA = await httpJson(
      baseUrl,
      'POST',
      '/api/jobs',
      { type: 'backtest', label: 'Quota Job 1' },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(jA.status, 201);
    createdJobIds.push(jA.data.job.id);

    const jB = await httpJson(
      baseUrl,
      'POST',
      '/api/jobs',
      { type: 'backtest', label: 'Quota Job 2' },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(jB.status, 201);
    createdJobIds.push(jB.data.job.id);

    const jC = await httpJson(
      baseUrl,
      'POST',
      '/api/jobs',
      { type: 'backtest', label: 'Quota Job 3 (exceeds limit)' },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(jC.status, 429);
    assert.equal(jC.data.code, 'JOB_QUOTA_EXCEEDED');

    // User 2 still has their own independent quota!
    const u2Job = await httpJson(
      baseUrl,
      'POST',
      '/api/jobs',
      { type: 'backtest', label: 'User 2 Job 1' },
      { Authorization: `Bearer ${u2Token}` }
    );
    assert.equal(u2Job.status, 201);
    createdJobIds.push(u2Job.data.job.id);
  } finally {
    for (const id of createdJobIds) {
      try {
        db.prepare(`DELETE FROM research_jobs WHERE id = ?`).run(id);
      } catch {
        // table may not exist on failing-first run
      }
    }
    if (u1Id || u2Id) db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(u1Id, u2Id);
    if (prevNoAuth === undefined) delete process.env.LOCAL_NO_AUTH;
    else process.env.LOCAL_NO_AUTH = prevNoAuth;
    if (prevQuota === undefined) delete process.env.MAX_CONCURRENT_JOBS_PER_USER;
    else process.env.MAX_CONCURRENT_JOBS_PER_USER = prevQuota;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('S08.worker: Out-of-loop worker execution, SIGKILL + restart lease recovery, duplicate claim race, mid-run cancel & SSE stream auth', async () => {
  const { spawn } = await import('node:child_process');
  const fs = await import('node:fs');
  const path = await import('node:path');

  assert.equal(
    fs.existsSync(path.resolve(process.cwd(), 'server/jobs/worker.ts')),
    true,
    'Out-of-loop worker entrypoint server/jobs/worker.ts must exist'
  );

  const prevNoAuth = process.env.LOCAL_NO_AUTH;
  delete process.env.LOCAL_NO_AUTH;

  const { createApp } = await import('../server/app.ts');
  const { db, hashPassword, ensureSeeded } = await import('../server/db.ts');
  const { issueSession } = await import('../server/middleware/auth.ts');

  ensureSeeded();
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const suffix = Date.now();
  let u1Id = 0;
  let u2Id = 0;
  const createdJobIds: string[] = [];
  const spawnedProcs: Array<ReturnType<typeof spawn>> = [];

  const spawnWorker = (workerId: string, extraEnv: Record<string, string> = {}) => {
    const proc = spawn(process.execPath, ['--import', 'tsx', 'server/jobs/worker.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        WORKER_ID: workerId,
        WORKER_POLL_MS: '80',
        WORKER_LEASE_MS: '1500',
        WORKER_RECLAIM_INTERVAL_MS: '200',
        WORKER_MAX_CONCURRENCY: '1',
        ...extraEnv,
      },
      stdio: 'ignore',
    });
    spawnedProcs.push(proc);
    return proc;
  };

  const waitForJob = async (
    jobId: string,
    token: string,
    predicate: (job: any) => boolean,
    timeoutMs = 10_000
  ) => {
    const deadline = Date.now() + timeoutMs;
    let last: any = null;
    while (Date.now() < deadline) {
      const r = await httpJson(baseUrl, 'GET', `/api/jobs/${jobId}`, undefined, {
        Authorization: `Bearer ${token}`,
      });
      if (r.status === 200) {
        last = r.data.job;
        if (predicate(last)) return last;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error(`Timed out waiting for job ${jobId}; last=${JSON.stringify(last)}`);
  };

  try {
    const { hash: h1, salt: s1 } = hashPassword('S08WorkerUser1!');
    const { hash: h2, salt: s2 } = hashPassword('S08WorkerUser2!');
    u1Id = Number(
      db
        .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'analyst')`)
        .run(`s08w_u1_${suffix}`, h1, s1).lastInsertRowid
    );
    u2Id = Number(
      db
        .prepare(`INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'analyst')`)
        .run(`s08w_u2_${suffix}`, h2, s2).lastInsertRowid
    );
    const u1Token = issueSession(u1Id).token;
    const u2Token = issueSession(u2Id).token;

    // Clear stale queued jobs before multi-process tests
    db.prepare(`DELETE FROM research_jobs WHERE status = 'queued'`).run();

    // 1. Real out-of-process worker executes a backtest job + concurrent duplicate-claim race (2 workers vs 1 job)
    const strat = db.prepare(`SELECT id FROM strategies WHERE is_archived = 0 ORDER BY id ASC LIMIT 1`).get() as {
      id: number;
    };
    const raceEnq = await httpJson(
      baseUrl,
      'POST',
      '/api/jobs',
      {
        type: 'backtest',
        label: 'S08 Out-Of-Loop Backtest Race',
        inputRef: {
          strategyId: strat.id,
          symbols: ['SOXL', 'QQQ'],
          startDate: '2021-01-04',
          endDate: '2025-12-31',
          initialCapital: 25000,
          allowDemoData: true,
        },
        maxAttempts: 2,
      },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(raceEnq.status, 201);
    const raceJobId = raceEnq.data.job.id;
    createdJobIds.push(raceJobId);

    // Spawn TWO competing worker processes simultaneously
    const wRace1 = spawnWorker(`race-w1-${suffix}`);
    const wRace2 = spawnWorker(`race-w2-${suffix}`);

    const finishedRace = await waitForJob(raceJobId, u1Token, (j) => j.status === 'succeeded', 12_000);
    assert.equal(finishedRace.attemptCount, 1, 'Strictly one competing worker may claim the job');
    assert.equal(finishedRace.status, 'succeeded');
    assert.ok(finishedRace.resultRef?.runId, 'Worker must persist backtest run and return runId');
    assert.ok(finishedRace.resultRef?.reproducibilityHash, 'Worker must return reproducibilityHash');

    // Cleanly stop race workers before kill-and-restart test
    wRace1.kill('SIGTERM');
    wRace2.kill('SIGTERM');
    await new Promise((res) => setTimeout(res, 250));

    // 2. Real SIGKILL mid-run + restart recovery test
    const killEnq = await httpJson(
      baseUrl,
      'POST',
      '/api/jobs',
      {
        type: 'backtest',
        label: 'S08 SIGKILL Recovery Job',
        inputRef: {
          strategyId: strat.id,
          symbols: ['SOXL'],
          startDate: '2021-01-04',
          endDate: '2025-12-31',
          initialCapital: 25000,
          allowDemoData: true,
          checkpointDelayMs: 600,
        },
        maxAttempts: 2,
      },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(killEnq.status, 201);
    const killJobId = killEnq.data.job.id;
    createdJobIds.push(killJobId);

    // Start Worker 1 with short lease and kill it with SIGKILL as soon as it transitions to running
    const wKill1 = spawnWorker(`kill-w1-${suffix}`, { WORKER_LEASE_MS: '1200' });
    const runningBeforeKill = await waitForJob(killJobId, u1Token, (j) => j.status === 'running', 8_000);
    assert.equal(runningBeforeKill.attemptCount, 1);
    wKill1.kill('SIGKILL');
    await new Promise((res) => setTimeout(res, 200));

    // Confirm crashed job is NOT marked succeeded
    const afterCrash = await httpJson(baseUrl, 'GET', `/api/jobs/${killJobId}`, undefined, {
      Authorization: `Bearer ${u1Token}`,
    });
    assert.notEqual(afterCrash.data.job.status, 'succeeded', 'Killed job must NEVER be marked succeeded');

    // Wait for lease to expire, then start replacement Worker 2 -> must reclaim lease & complete attempt 2
    await new Promise((res) => setTimeout(res, 1400));
    const wKill2 = spawnWorker(`kill-w2-${suffix}`, { WORKER_LEASE_MS: '5000' });
    const recoveredJob = await waitForJob(killJobId, u1Token, (j) => j.status === 'succeeded', 12_000);
    assert.equal(recoveredJob.attemptCount, 2, 'Restarted worker must reclaim expired lease on attempt 2');
    assert.equal(recoveredJob.workerId, `kill-w2-${suffix}`);

    // 3. Real mid-run cancellation via HTTP POST /api/jobs/:id/cancel
    const cancelEnq = await httpJson(
      baseUrl,
      'POST',
      '/api/jobs',
      {
        type: 'backtest',
        label: 'S08 Mid-Run Cancel Job',
        inputRef: {
          strategyId: strat.id,
          symbols: ['SOXL', 'QQQ'],
          startDate: '2021-01-04',
          endDate: '2025-12-31',
          initialCapital: 25000,
          allowDemoData: true,
          checkpointDelayMs: 900,
        },
        maxAttempts: 2,
      },
      { Authorization: `Bearer ${u1Token}` }
    );
    assert.equal(cancelEnq.status, 201);
    const cancelJobId = cancelEnq.data.job.id;
    createdJobIds.push(cancelJobId);

    await waitForJob(cancelJobId, u1Token, (j) => j.status === 'running', 8_000);
    const cancelRes = await httpJson(baseUrl, 'POST', `/api/jobs/${cancelJobId}/cancel`, {}, {
      Authorization: `Bearer ${u1Token}`,
    });
    assert.equal(cancelRes.status, 200);
    const cancelledJob = await waitForJob(cancelJobId, u1Token, (j) => j.status === 'cancelled', 8_000);
    assert.equal(cancelledJob.status, 'cancelled');

    // 4. SSE progress stream enforces auth (401 absent, 403 cross-user) and streams terminal event for owner
    const noAuthStream = await fetch(`${baseUrl}/api/jobs/${recoveredJob.id}/stream`);
    assert.equal(noAuthStream.status, 401);
    const crossStream = await fetch(`${baseUrl}/api/jobs/${recoveredJob.id}/stream`, {
      headers: { Authorization: `Bearer ${u2Token}` },
    });
    assert.equal(crossStream.status, 403);
    const ownerStream = await fetch(`${baseUrl}/api/jobs/${recoveredJob.id}/stream`, {
      headers: { Authorization: `Bearer ${u1Token}` },
    });
    assert.equal(ownerStream.status, 200);
    assert.ok(String(ownerStream.headers.get('content-type') || '').includes('text/event-stream'));
    const sseText = await ownerStream.text();
    assert.ok(sseText.includes(recoveredJob.id) && sseText.includes('succeeded'));

    wKill2.kill('SIGTERM');
  } finally {
    for (const p of spawnedProcs) {
      try {
        p.kill('SIGKILL');
      } catch {
        // already exited
      }
    }
    for (const id of createdJobIds) {
      try {
        const row = db.prepare(`SELECT result_ref_json FROM research_jobs WHERE id = ?`).get(id) as any;
        const ref = row?.result_ref_json ? JSON.parse(row.result_ref_json) : null;
        if (ref?.runId) {
          db.prepare(`DELETE FROM backtest_trades WHERE backtest_run_id = ?`).run(ref.runId);
          db.prepare(`DELETE FROM backtest_runs WHERE id = ?`).run(ref.runId);
        }
        db.prepare(`DELETE FROM research_jobs WHERE id = ?`).run(id);
      } catch {
        // ignore cleanup errors
      }
    }
    if (u1Id || u2Id) db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(u1Id, u2Id);
    if (prevNoAuth === undefined) delete process.env.LOCAL_NO_AUTH;
    else process.env.LOCAL_NO_AUTH = prevNoAuth;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
