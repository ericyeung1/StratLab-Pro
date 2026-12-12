/**
 * Portable Crypto & Memecoin Smart Money Module — Collector Stop-and-Drain & Cutover Fence Controller
 *
 * Enforces the Stage S05/S06 sole-writer & read-only source invariants during and after cutover:
 * - Tracks in-flight collector tasks (`wallets/refresh-all`, `signals/detect`, `history/sync`).
 * - `stopAndDrain()` blocks new collector writes immediately (HTTP 409 COLLECTOR_STOPPED)
 *   and waits until all in-flight collector writes complete so a clean checkpoint can be exported.
 * - `setReadOnly()` engages the persistent post-cutover read-only fence (`writerOwner = 'terminal'`,
 *   HTTP 409 SOURCE_READ_ONLY across ALL operational writes including wallet CRUD).
 * - Optional durable `CollectorStateStore` persists fence state across process restarts.
 */

export type CollectorState = 'running' | 'draining' | 'stopped';
export type WriterOwner = 'stratlab' | 'terminal';

export interface PersistedCollectorState {
  state: CollectorState;
  readOnly: boolean;
  writerOwner: WriterOwner;
  checkpointDigest: string | null;
  checkpointAt: string | null;
  stoppedAt: string | null;
  stopReason: string | null;
}

export interface CollectorStateStore {
  load(): PersistedCollectorState | null;
  save(state: PersistedCollectorState): void;
}

export interface CollectorStatus {
  state: CollectorState;
  readOnly: boolean;
  writerOwner: WriterOwner;
  checkpointDigest: string | null;
  checkpointAt: string | null;
  inFlightCount: number;
  stoppedAt: string | null;
  stopReason: string | null;
  lastCompletedAt: string | null;
  totalCompletedRuns: number;
}

export class CollectorStoppedError extends Error {
  readonly code: 'COLLECTOR_STOPPED' | 'SOURCE_READ_ONLY';
  readonly statusCode = 409;

  constructor(
    message = 'Smart Money collector is stopped/draining for transfer cutover. Reads remain available.',
    code: 'COLLECTOR_STOPPED' | 'SOURCE_READ_ONLY' = 'COLLECTOR_STOPPED'
  ) {
    super(message);
    this.name = 'CollectorStoppedError';
    this.code = code;
  }
}

export class SourceReadOnlyError extends CollectorStoppedError {
  constructor(
    message = 'Smart Money source tables are read-only after operational ownership cutover to Terminal.'
  ) {
    super(message, 'SOURCE_READ_ONLY');
    this.name = 'SourceReadOnlyError';
  }
}

export class CollectorController {
  private state: CollectorState = 'running';
  private readOnly = false;
  private writerOwner: WriterOwner = 'stratlab';
  private checkpointDigest: string | null = null;
  private checkpointAt: string | null = null;
  private inFlightCount = 0;
  private stoppedAt: string | null = null;
  private stopReason: string | null = null;
  private lastCompletedAt: string | null = null;
  private totalCompletedRuns = 0;
  private drainWaiters: Array<() => void> = [];
  private readonly store?: CollectorStateStore;

  constructor(store?: CollectorStateStore) {
    this.store = store;
    if (store) {
      const saved = store.load();
      if (saved) {
        // Never resume in transient 'draining' across a restart; treat as 'stopped'
        this.state = saved.state === 'draining' ? 'stopped' : saved.state;
        this.readOnly = Boolean(saved.readOnly);
        this.writerOwner = saved.writerOwner === 'terminal' ? 'terminal' : 'stratlab';
        this.checkpointDigest = saved.checkpointDigest ?? null;
        this.checkpointAt = saved.checkpointAt ?? null;
        this.stoppedAt = saved.stoppedAt ?? null;
        this.stopReason = saved.stopReason ?? null;
        if (this.readOnly) {
          this.state = 'stopped';
        }
      }
    }
  }

  private persist(): void {
    if (!this.store) return;
    this.store.save({
      state: this.state,
      readOnly: this.readOnly,
      writerOwner: this.writerOwner,
      checkpointDigest: this.checkpointDigest,
      checkpointAt: this.checkpointAt,
      stoppedAt: this.stoppedAt,
      stopReason: this.stopReason,
    });
  }

  getStatus(): CollectorStatus {
    return {
      state: this.state,
      readOnly: this.readOnly,
      writerOwner: this.writerOwner,
      checkpointDigest: this.checkpointDigest,
      checkpointAt: this.checkpointAt,
      inFlightCount: this.inFlightCount,
      stoppedAt: this.stoppedAt,
      stopReason: this.stopReason,
      lastCompletedAt: this.lastCompletedAt,
      totalCompletedRuns: this.totalCompletedRuns,
    };
  }

  isReadOnly(): boolean {
    return this.readOnly;
  }

  isAcceptingWrites(): boolean {
    return this.state === 'running' && !this.readOnly;
  }

  assertWritable(): void {
    if (this.readOnly) {
      throw new SourceReadOnlyError();
    }
    if (this.state !== 'running') {
      throw new CollectorStoppedError();
    }
  }

  async runTask<T>(task: () => Promise<T>): Promise<T> {
    this.assertWritable();
    this.inFlightCount += 1;
    try {
      const result = await task();
      this.totalCompletedRuns += 1;
      this.lastCompletedAt = new Date().toISOString();
      return result;
    } finally {
      this.inFlightCount = Math.max(0, this.inFlightCount - 1);
      if (this.inFlightCount === 0 && this.drainWaiters.length > 0) {
        const waiters = this.drainWaiters.splice(0, this.drainWaiters.length);
        for (const resolve of waiters) resolve();
      }
    }
  }

  async stopAndDrain(reason = 'manual stop-and-drain', timeoutMs = 15_000): Promise<CollectorStatus> {
    if (this.state === 'stopped') {
      if (reason && !this.stopReason) {
        this.stopReason = reason;
        this.persist();
      }
      return this.getStatus();
    }
    this.state = 'draining';
    this.stopReason = reason;
    this.persist();

    if (this.inFlightCount > 0) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, Math.max(100, timeoutMs));
        this.drainWaiters.push(done);
      });
    }

    this.state = 'stopped';
    this.stoppedAt = new Date().toISOString();
    this.persist();
    return this.getStatus();
  }

  /**
   * Stage S06 cutover ownership fence: stops and drains collectors, marks source tables
   * read-only (`writerOwner = 'terminal'`), records checkpoint digest, and persists across restarts.
   */
  async setReadOnly(
    reason = 'cutover ownership transferred to Terminal',
    checkpointDigest?: string | null,
    timeoutMs = 15_000
  ): Promise<CollectorStatus> {
    await this.stopAndDrain(reason, timeoutMs);
    this.readOnly = true;
    this.writerOwner = 'terminal';
    this.stopReason = reason;
    if (checkpointDigest && checkpointDigest.trim()) {
      this.checkpointDigest = checkpointDigest.trim();
      this.checkpointAt = new Date().toISOString();
    }
    this.persist();
    return this.getStatus();
  }

  /**
   * Rollback release after reverse-delta reconciliation completes.
   */
  releaseReadOnly(): CollectorStatus {
    this.readOnly = false;
    this.writerOwner = 'stratlab';
    this.state = 'running';
    this.stoppedAt = null;
    this.stopReason = null;
    this.persist();
    return this.getStatus();
  }

  start(): CollectorStatus {
    if (this.readOnly) {
      throw new SourceReadOnlyError(
        'Cannot start collector while source read-only cutover fence is active. Complete reverse-delta rollback and call releaseReadOnly first.'
      );
    }
    this.state = 'running';
    this.stoppedAt = null;
    this.stopReason = null;
    this.persist();
    return this.getStatus();
  }
}
