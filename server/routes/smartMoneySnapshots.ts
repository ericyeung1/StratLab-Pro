import express from 'express';
import { z } from 'zod';
import { writeAuditLog } from '../db.ts';
import { rateLimit, requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import {
  SnapshotError,
  filterSnapshotAtDecisionTime,
  getSnapshotWithPayload,
  importImmutableSnapshot,
  importSnapshotFromTerminal,
  listSnapshotsForUser,
  runHistoricalSnapshotBacktest,
} from '../services/smartMoneySnapshotService.ts';

function handleSnapshotError(err: unknown, res: express.Response): void {
  if (err instanceof SnapshotError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Smart Money snapshot operation failed.';
  res.status(500).json({ error: msg });
}

export function createSmartMoneySnapshotsRouter(): express.Router {
  const router = express.Router();

  router.get('/', requireAuth, (req: AuthedRequest, res) => {
    const snapshots = listSnapshotsForUser(req.user);
    res.json({ snapshots });
  });

  router.get('/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid snapshot ID.' });
      return;
    }
    try {
      const { meta, bundle } = getSnapshotWithPayload(id, req.user);
      const atParam = typeof req.query.at === 'string' && req.query.at.trim() ? req.query.at.trim() : null;
      if (atParam) {
        const pointInTime = filterSnapshotAtDecisionTime(bundle, atParam);
        res.json({ snapshot: meta, pointInTime });
        return;
      }
      res.json({
        snapshot: meta,
        counts: bundle.counts,
        digests: bundle.digests,
      });
    } catch (err) {
      handleSnapshotError(err, res);
    }
  });

  router.post('/import', requireAuth, rateLimit('sm_snapshot_import', 20, 60_000), (req: AuthedRequest, res) => {
    const schema = z.object({
      snapshotKey: z.string().trim().min(3).max(96),
      sourceSystem: z.string().trim().max(48).optional().default('terminal'),
      bundle: z.object({
        schemaVersion: z.literal('1.0').optional(),
        algorithmVersion: z.string().max(40).optional(),
        exportedAt: z.string().max(64).optional(),
        collectorState: z.enum(['running', 'draining', 'stopped', 'unknown']).optional(),
        digests: z
          .object({
            wallets: z.string().optional(),
            signals: z.string().optional(),
            history: z.string().optional(),
            overall: z.string().optional(),
          })
          .optional(),
        tables: z.object({
          wallets: z.array(z.any()).optional().default([]),
          signals: z.array(z.any()).optional().default([]),
          history: z.array(z.any()).optional().default([]),
        }),
      }),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid snapshot import payload.' });
      return;
    }

    try {
      const snapshot = importImmutableSnapshot(parsed.data as any, req.user!.id);
      writeAuditLog(req.user!.username, 'smart_money.snapshot.import', snapshot.snapshot_key, {
        snapshotId: snapshot.id,
        sourceDigest: snapshot.source_digest,
        hasUnknownAvailability: Boolean(snapshot.has_unknown_availability),
      });
      res.status(201).json({ snapshot });
    } catch (err) {
      handleSnapshotError(err, res);
    }
  });

  router.post(
    '/import-from-terminal',
    requireAuth,
    rateLimit('sm_snapshot_term_import', 15, 60_000),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        snapshotKey: z.string().trim().min(3).max(96),
        exportPath: z.string().trim().max(80).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Terminal snapshot import request.' });
        return;
      }
      try {
        const snapshot = await importSnapshotFromTerminal(parsed.data, req.user!.id);
        writeAuditLog(req.user!.username, 'smart_money.snapshot.import_terminal', snapshot.snapshot_key, {
          snapshotId: snapshot.id,
          sourceDigest: snapshot.source_digest,
          hasUnknownAvailability: Boolean(snapshot.has_unknown_availability),
        });
        res.status(201).json({ snapshot });
      } catch (err) {
        handleSnapshotError(err, res);
      }
    }
  );

  router.post('/:id/backtest', requireAuth, rateLimit('sm_snapshot_bt', 25, 60_000), (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid snapshot ID.' });
      return;
    }

    const schema = z.object({
      symbol: z.string().trim().min(2).max(24),
      initialCapital: z.number().min(1000).max(50_000_000).optional(),
      minScoreToEnter: z.number().min(-100).max(100).optional(),
      exitScoreThreshold: z.number().min(-100).max(100).optional(),
      feeBps: z.number().min(0).max(200).optional(),
      slippageBps: z.number().min(0).max(200).optional(),
      allowIncompleteAvailability: z.boolean().optional().default(false),
      allowIncompleteCoverage: z.boolean().optional().default(false),
      allowDemoData: z.boolean().optional().default(false),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid snapshot backtest parameters.' });
      return;
    }

    try {
      const result = runHistoricalSnapshotBacktest(id, parsed.data, req.user);
      writeAuditLog(req.user!.username, 'smart_money.snapshot.backtest', String(id), {
        symbol: result.symbol,
        snapshotKey: result.snapshotKey,
        unbiasedValidationEligible: result.unbiasedValidationEligible,
        trades: result.metrics.totalTrades,
      });
      res.json(result);
    } catch (err) {
      handleSnapshotError(err, res);
    }
  });

  return router;
}
