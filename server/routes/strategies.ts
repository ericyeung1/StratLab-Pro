import express from 'express';
import { writeAuditLog } from '../db.ts';
import { canReadOwned, canWriteOwned, requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import {
  addStrategyVersion,
  archiveStrategy,
  createStrategyWithInitialVersion,
  getLatestPassingValidation,
  getLatestStrategyVersion,
  getLatestValidationRun,
  getStrategyById,
  getStrategyByKey,
  listStrategiesWithLatest,
  listStrategyVersions,
  markStrategyValidated,
  updateStrategyMetadata,
} from '../repositories/strategyRepo.ts';
import { parseAndValidateStrategy } from '../../src/quant/strategySchema.ts';

export function createStrategiesRouter(): express.Router {
  const router = express.Router();

  router.post('/validate-yaml', requireAuth, (req, res) => {
    const rawYaml = String(req.body?.specYaml || '');
    res.json(parseAndValidateStrategy(rawYaml));
  });

  router.get('/', requireAuth, (req: AuthedRequest, res) => {
    const includeArchived = req.query.includeArchived === 'true';
    const rows = listStrategiesWithLatest(includeArchived)
      .filter((r) => canReadOwned(req.user, r.owner_user_id))
      .map((r: any) => ({
        ...r,
        universe: JSON.parse(r.universe_json || '[]'),
      }));
    res.json({ strategies: rows });
  });

  router.get('/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const strategy = getStrategyById(id);
    if (!strategy) {
      res.status(404).json({ error: 'Strategy not found.' });
      return;
    }
    if (!canReadOwned(req.user, strategy.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this strategy.' });
      return;
    }
    const versions = listStrategyVersions(id);
    res.json({
      strategy: { ...strategy, universe: JSON.parse(strategy.universe_json || '[]') },
      versions,
    });
  });

  router.post('/', requireAuth, (req: AuthedRequest, res) => {
    const rawYaml = String(req.body?.specYaml || '');
    const statusInput = String(req.body?.status || 'Draft');
    const changeNotes = String(req.body?.changeNotes || 'Initial draft').slice(0, 300);

    const parsed = parseAndValidateStrategy(rawYaml);
    if (!parsed.valid || !parsed.spec) {
      res.status(400).json({ error: 'Strategy YAML failed schema validation.', errors: parsed.errors });
      return;
    }

    const safeStatus = ['Draft', 'Backtested', 'Paper Trading', 'Rejected'].includes(statusInput)
      ? statusInput
      : 'Draft';

    let key = parsed.spec.strategy_id;
    if (getStrategyByKey(key)) {
      key = `${key}_${Date.now().toString().slice(-4)}`;
    }

    const { strategyId, versionId } = createStrategyWithInitialVersion({
      key,
      name: parsed.spec.name,
      thesis: parsed.spec.thesis || '',
      status: safeStatus,
      universeJson: JSON.stringify(parsed.spec.universe),
      timeframe: parsed.spec.timeframe,
      ownerUserId: req.user!.id,
      rawYaml,
      specJson: JSON.stringify(parsed.spec),
      changeNotes,
      createdBy: req.user!.username,
    });

    writeAuditLog(req.user!.username, 'strategies.create', String(strategyId), { key, name: parsed.spec.name });

    res.status(201).json({
      id: strategyId,
      versionId,
      strategyKey: key,
      status: safeStatus,
    });
  });

  router.put('/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = getStrategyById(id);
    if (!existing) {
      res.status(404).json({ error: 'Strategy not found.' });
      return;
    }
    if (!canWriteOwned(req.user, existing.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to modify this strategy.' });
      return;
    }

    const nextStatus = req.body?.status ? String(req.body.status) : existing.status;
    if (nextStatus === 'Validated' && existing.status !== 'Validated') {
      if (!getLatestPassingValidation(id)) {
        res.status(400).json({
          error:
            'Approval gate blocked: Strategy cannot be marked Validated until a Walk-Forward Validation run passes all minimum criteria.',
        });
        return;
      }
    }

    const isArchived = req.body?.is_archived !== undefined ? (req.body.is_archived ? 1 : 0) : existing.is_archived;
    const thesis = req.body?.thesis !== undefined ? String(req.body.thesis) : existing.thesis;
    const name = req.body?.name !== undefined ? String(req.body.name) : existing.name;

    updateStrategyMetadata(id, name, thesis, nextStatus, isArchived);
    writeAuditLog(req.user!.username, 'strategies.update', String(id), { status: nextStatus, isArchived });
    res.json({ ok: true, id, status: nextStatus });
  });

  router.post('/:id/versions', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = getStrategyById(id);
    if (!existing) {
      res.status(404).json({ error: 'Strategy not found.' });
      return;
    }
    if (!canWriteOwned(req.user, existing.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to version this strategy.' });
      return;
    }

    const rawYaml = String(req.body?.specYaml || '');
    const changeNotes = String(req.body?.changeNotes || 'Updated YAML specification').slice(0, 300);
    const parsed = parseAndValidateStrategy(rawYaml);
    if (!parsed.valid || !parsed.spec) {
      res.status(400).json({ error: 'Strategy YAML failed schema validation.', errors: parsed.errors });
      return;
    }

    const nextVer = Number(existing.current_version) + 1;
    const versionId = addStrategyVersion({
      strategyId: id,
      versionNumber: nextVer,
      rawYaml,
      specJson: JSON.stringify(parsed.spec),
      changeNotes,
      createdBy: req.user!.username,
      name: parsed.spec.name,
      thesis: parsed.spec.thesis || existing.thesis,
      universeJson: JSON.stringify(parsed.spec.universe),
      timeframe: parsed.spec.timeframe,
    });

    writeAuditLog(req.user!.username, 'strategies.new_version', String(id), { version: nextVer });
    res.status(201).json({ versionId, versionNumber: nextVer });
  });

  router.post('/:id/duplicate', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = getStrategyById(id);
    if (!existing) {
      res.status(404).json({ error: 'Strategy not found.' });
      return;
    }
    if (!canReadOwned(req.user, existing.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to duplicate this strategy.' });
      return;
    }
    const latestVer = getLatestStrategyVersion(id);
    const newKey = `${existing.strategy_key}_copy_${Date.now().toString().slice(-4)}`;
    const newName = `${existing.name} (Copy)`;
    const updatedYaml = String(latestVer.spec_yaml)
      .replace(/^strategy_id:.*$/m, `strategy_id: ${newKey}`)
      .replace(/^name:.*$/m, `name: ${newName}`);

    const { strategyId } = createStrategyWithInitialVersion({
      key: newKey,
      name: newName,
      thesis: existing.thesis,
      status: 'Draft',
      universeJson: existing.universe_json,
      timeframe: existing.timeframe,
      ownerUserId: req.user!.id,
      rawYaml: updatedYaml,
      specJson: latestVer.spec_json,
      changeNotes: `Duplicated from ${existing.name}`,
      createdBy: req.user!.username,
    });

    res.status(201).json({ id: strategyId, name: newName });
  });

  router.delete('/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = getStrategyById(id);
    if (!existing) {
      res.status(404).json({ error: 'Strategy not found.' });
      return;
    }
    if (!canWriteOwned(req.user, existing.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to archive this strategy.' });
      return;
    }
    archiveStrategy(id);
    writeAuditLog(req.user!.username, 'strategies.archive', String(id), {});
    res.json({ ok: true });
  });

  router.post('/:id/approve-validation', requireAuth, (req: AuthedRequest, res) => {
    const strategyId = Number(req.params.id);
    const strategyRow = getStrategyById(strategyId);
    if (!strategyRow) {
      res.status(404).json({ error: 'Strategy not found.' });
      return;
    }
    if (!canWriteOwned(req.user, strategyRow.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to approve this strategy.' });
      return;
    }
    const latest = getLatestValidationRun(strategyId);
    if (!latest || !latest.can_mark_validated) {
      res.status(400).json({
        error:
          'Approval Gate failed: latest walk-forward validation run did not meet all required criteria. Strategy cannot be marked Validated.',
      });
      return;
    }
    markStrategyValidated(strategyId);
    writeAuditLog(req.user!.username, 'strategies.validated', String(strategyId), { validationRunId: latest.id });
    res.json({ ok: true, status: 'Validated' });
  });

  return router;
}
