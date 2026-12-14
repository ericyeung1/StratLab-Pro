import express, { type Response } from 'express';
import { z } from 'zod';
import { db, writeAuditLog } from '../db.ts';
import {
  PROMPT_VERSION,
  getProviderStatuses,
  getProviderStatusesWithLiveModels,
  generateAIChatResponse,
  type AIProviderId,
} from '../aiService.ts';
import { LiterouteError } from '../literouteClient.ts';
import { connectMoomoo, disconnectMoomoo, getMoomooStatus } from '../moomooService.ts';
import {
  canReadOwned,
  canWriteOwned,
  rateLimit,
  requireAdmin,
  requireAuth,
  type AuthedRequest,
} from '../middleware/auth.ts';
import { parseAndValidateStrategy } from '../../src/quant/strategySchema.ts';

function buildResearchContext(
  user: { id: number; username: string; role: string } | undefined,
  strategyId?: number
): { ok: true; context: string } | { ok: false; status: number; error: string } {
  const settings = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;
  const allSymbols = db
    .prepare(`SELECT symbol, bar_count, start_date, end_date, warnings_json, owner_user_id FROM datasets WHERE timeframe='1d' AND adjustment='forward'`)
    .all() as any[];
  const symbols = allSymbols.filter((s) => canReadOwned(user, s.owner_user_id));

  let strat: any = null;
  if (strategyId) {
    strat = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as any;
    if (!strat) {
      return { ok: false, status: 404, error: 'Strategy not found.' };
    }
    if (!canReadOwned(user, strat.owner_user_id)) {
      return { ok: false, status: 403, error: 'Forbidden: you do not have access to this strategy.' };
    }
  } else {
    const candidates = db
      .prepare(`SELECT * FROM strategies WHERE is_archived = 0 ORDER BY updated_at DESC LIMIT 25`)
      .all() as any[];
    strat = candidates.find((s) => canReadOwned(user, s.owner_user_id)) ?? null;
  }

  const latestVer = strat
    ? (db
        .prepare(`SELECT spec_yaml FROM strategy_versions WHERE strategy_id = ? ORDER BY version_number DESC LIMIT 1`)
        .get(strat.id) as any)
    : null;

  const latestBt = strat
    ? (db
        .prepare(`SELECT metrics_json, start_date, end_date, symbols_json, owner_user_id FROM backtest_runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 5`)
        .all(strat.id) as any[]).find((r) => canReadOwned(user, r.owner_user_id)) ?? null
    : null;

  const latestVal = strat
    ? (db
        .prepare(`SELECT verdict, mode, holdout_unlocked, result_json, owner_user_id FROM validation_runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 5`)
        .all(strat.id) as any[]).find((r) => canReadOwned(user, r.owner_user_id)) ?? null
    : null;

  const parts: string[] = [
    `User Risk Defaults: Capital=$${settings?.default_initial_capital || 25000}, Risk/Trade=${settings?.default_risk_per_trade_pct || 1}%, Comm=$${settings?.default_commission_per_share || 0.005}/sh, Slippage=${settings?.default_slippage_bps || 5} bps. Live trading is DISABLED.`,
    `Cached Daily Symbols: ${symbols.map((s) => `${s.symbol} (${s.bar_count} bars, ${s.start_date}..${s.end_date})`).join('; ')}`,
  ];
  if (strat && latestVer) {
    parts.push(`Active Strategy (${strat.name}, status=${strat.status}):\n${latestVer.spec_yaml}`);
  }
  if (latestBt) {
    parts.push(
      `Latest Deterministic Backtest (${latestBt.start_date}..${latestBt.end_date}, ${latestBt.symbols_json}): ${latestBt.metrics_json}`
    );
  }
  if (latestVal) {
    const vr = JSON.parse(latestVal.result_json);
    parts.push(
      `Latest Walk-Forward Validation (${latestVal.mode}, verdict=${latestVal.verdict}): IS Avg Sharpe=${vr.inSampleAggregate?.avgSharpe}, OOS Avg Sharpe=${vr.outOfSampleAggregate?.avgSharpe}, OOS Trades=${vr.outOfSampleAggregate?.totalTrades}, OOS MaxDD=${vr.outOfSampleAggregate?.maxDrawdownPct}%`
    );
  }
  return { ok: true, context: parts.join('\n\n') };
}

const AIChatInputSchema = z.object({
  threadId: z.number().int().positive().optional(),
  provider: z.enum(['omniroute', 'literoute', 'gemini', 'grok', 'openrouter']).default('omniroute'),
  model: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .regex(/^[A-Za-z0-9._:/-]+$/, 'Model ID contains unsupported characters')
    .default('research-assistant'),
  temperature: z.number().min(0).max(1.5).default(0.3),
  message: z.string().trim().min(1).max(6000),
  strategyId: z.number().int().positive().optional(),
  draftStrategyMode: z.boolean().optional().default(false),
});

async function handleAIChat(req: AuthedRequest, res: Response, forceDraftMode: boolean): Promise<void> {
  const parsed = AIChatInputSchema.safeParse({
    ...req.body,
    draftStrategyMode: forceDraftMode || req.body?.draftStrategyMode,
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid AI prompt' });
    return;
  }

  const d = parsed.data;
  const ctxRes = buildResearchContext(req.user, d.strategyId);
  if (!ctxRes.ok) {
    res.status(ctxRes.status).json({ error: ctxRes.error });
    return;
  }

  let threadId = d.threadId;
  if (!threadId) {
    const title = d.message.slice(0, 64) + (d.message.length > 64 ? '…' : '');
    const tIns = db
      .prepare(`INSERT INTO ai_threads (title, provider, model, strategy_id, owner_user_id) VALUES (?, ?, ?, ?, ?)`)
      .run(title, d.provider, d.model, d.strategyId ?? null, req.user!.id);
    threadId = Number(tIns.lastInsertRowid);
  } else {
    const existingThread = db.prepare(`SELECT owner_user_id FROM ai_threads WHERE id = ?`).get(threadId) as any;
    if (!existingThread) {
      res.status(404).json({ error: 'Thread not found.' });
      return;
    }
    if (!canWriteOwned(req.user, existingThread.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this AI thread.' });
      return;
    }
    db.prepare(`UPDATE ai_threads SET provider = ?, model = ?, updated_at = datetime('now') WHERE id = ?`).run(
      d.provider,
      d.model,
      threadId
    );
  }

  db.prepare(`INSERT INTO ai_messages (thread_id, role, content) VALUES (?, 'user', ?)`).run(threadId, d.message);

  const history = db
    .prepare(`SELECT role, content FROM ai_messages WHERE thread_id = ? ORDER BY id DESC LIMIT 12`)
    .all(threadId)
    .reverse() as Array<{ role: 'user' | 'assistant'; content: string }>;

  try {
    const aiResp = await generateAIChatResponse({
      provider: d.provider as AIProviderId,
      model: d.model,
      temperature: d.temperature,
      messages: history,
      contextSummary: ctxRes.context,
      draftStrategyMode: d.draftStrategyMode,
      userAttribution: { id: req.user!.id, role: req.user!.role },
    });

    const msgIns = db
      .prepare(
        `INSERT INTO ai_messages (
          thread_id, role, content, extracted_yaml, provider, model,
          prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms,
          prompt_version, gateway_request_id
        ) VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        threadId,
        aiResp.content,
        aiResp.extractedYaml,
        aiResp.provider,
        aiResp.model,
        aiResp.promptTokens,
        aiResp.completionTokens,
        aiResp.estimatedCostUsd,
        aiResp.latencyMs,
        aiResp.promptVersion ?? PROMPT_VERSION,
        aiResp.gatewayRequestId ?? null
      );

    db.prepare(
      `INSERT INTO ai_usage (thread_id, provider, model, prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      threadId,
      aiResp.provider,
      aiResp.model,
      aiResp.promptTokens,
      aiResp.completionTokens,
      aiResp.estimatedCostUsd,
      aiResp.latencyMs
    );

    const yamlValidation = aiResp.extractedYaml ? parseAndValidateStrategy(aiResp.extractedYaml) : null;

    res.json({
      threadId,
      messageId: Number(msgIns.lastInsertRowid),
      response: aiResp,
      yamlValidation,
      draftOnly: true,
    });
  } catch (err) {
    if (err instanceof LiterouteError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        gatewayRequestId: err.gatewayRequestId,
        threadId,
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'AI provider request failed.';
    res.status(502).json({ error: message, threadId });
  }
}

async function handleAIChatStream(req: AuthedRequest, res: Response): Promise<void> {
  const parsed = AIChatInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid AI prompt' });
    return;
  }

  const d = parsed.data;
  const ctxRes = buildResearchContext(req.user, d.strategyId);
  if (!ctxRes.ok) {
    res.status(ctxRes.status).json({ error: ctxRes.error });
    return;
  }

  let threadId = d.threadId;
  if (!threadId) {
    const title = d.message.slice(0, 64) + (d.message.length > 64 ? '…' : '');
    const tIns = db
      .prepare(`INSERT INTO ai_threads (title, provider, model, strategy_id, owner_user_id) VALUES (?, ?, ?, ?, ?)`)
      .run(title, d.provider, d.model, d.strategyId ?? null, req.user!.id);
    threadId = Number(tIns.lastInsertRowid);
  } else {
    const existingThread = db.prepare(`SELECT owner_user_id FROM ai_threads WHERE id = ?`).get(threadId) as any;
    if (!existingThread) {
      res.status(404).json({ error: 'Thread not found.' });
      return;
    }
    if (!canWriteOwned(req.user, existingThread.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this AI thread.' });
      return;
    }
    db.prepare(`UPDATE ai_threads SET provider = ?, model = ?, updated_at = datetime('now') WHERE id = ?`).run(
      d.provider,
      d.model,
      threadId
    );
  }

  db.prepare(`INSERT INTO ai_messages (thread_id, role, content) VALUES (?, 'user', ?)`).run(threadId, d.message);

  const history = db
    .prepare(`SELECT role, content FROM ai_messages WHERE thread_id = ? ORDER BY id DESC LIMIT 12`)
    .all(threadId)
    .reverse() as Array<{ role: 'user' | 'assistant'; content: string }>;

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const aiResp = await generateAIChatResponse({
      provider: d.provider as AIProviderId,
      model: d.model,
      temperature: d.temperature,
      messages: history,
      contextSummary: ctxRes.context,
      draftStrategyMode: d.draftStrategyMode,
      userAttribution: { id: req.user!.id, role: req.user!.role },
      stream: d.provider === 'literoute',
      signal: abortController.signal,
      onDelta: (text) => sendEvent('delta', { text }),
    });

    const msgIns = db
      .prepare(
        `INSERT INTO ai_messages (
          thread_id, role, content, extracted_yaml, provider, model,
          prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms,
          prompt_version, gateway_request_id
        ) VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        threadId,
        aiResp.content,
        aiResp.extractedYaml,
        aiResp.provider,
        aiResp.model,
        aiResp.promptTokens,
        aiResp.completionTokens,
        aiResp.estimatedCostUsd,
        aiResp.latencyMs,
        aiResp.promptVersion ?? PROMPT_VERSION,
        aiResp.gatewayRequestId ?? null
      );

    db.prepare(
      `INSERT INTO ai_usage (thread_id, provider, model, prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      threadId,
      aiResp.provider,
      aiResp.model,
      aiResp.promptTokens,
      aiResp.completionTokens,
      aiResp.estimatedCostUsd,
      aiResp.latencyMs
    );

    const yamlValidation = aiResp.extractedYaml ? parseAndValidateStrategy(aiResp.extractedYaml) : null;

    sendEvent('done', {
      threadId,
      messageId: Number(msgIns.lastInsertRowid),
      response: aiResp,
      yamlValidation,
      draftOnly: true,
    });
    res.end();
  } catch (err) {
    if (!res.writableEnded) {
      if (err instanceof LiterouteError) {
        sendEvent('error', {
          error: err.message,
          code: err.code,
          statusCode: err.statusCode,
          gatewayRequestId: err.gatewayRequestId,
        });
      } else {
        sendEvent('error', { error: err instanceof Error ? err.message : 'AI streaming failed.' });
      }
      res.end();
    }
  }
}

const ALLOWED_WEBHOOK_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'hooks.slack.com',
  'api.telegram.org',
]);

function validateWebhookUrl(raw: string): { ok: true; url: URL } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Webhook URL is empty.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Webhook URL must be a valid HTTPS URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS webhook URLs are permitted.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    host.includes(':') ||
    host === 'localhost' ||
    !ALLOWED_WEBHOOK_HOSTS.has(host)
  ) {
    return {
      ok: false,
      error: 'Webhook host must be an official Discord (discord.com), Slack (hooks.slack.com), or Telegram (api.telegram.org) endpoint.',
    };
  }
  return { ok: true, url: parsed };
}

function maskWebhookUrl(raw: string): string {
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const tail = u.pathname.length > 12 ? `${u.pathname.slice(0, 12)}...${u.pathname.slice(-4)}` : u.pathname;
    return `${u.origin}${tail}`;
  } catch {
    return '';
  }
}

async function dispatchWebhookMessage(
  rawUrl: string,
  markdownSummary: string
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const check = validateWebhookUrl(rawUrl);
  if (!check.ok) return { ok: false, error: check.error };
  const host = check.url.hostname.toLowerCase();
  const payload =
    host === 'discord.com' || host === 'discordapp.com'
      ? { content: markdownSummary.slice(0, 1950) }
      : { text: markdownSummary.slice(0, 3500) };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(check.url.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { ok: false, status: resp.status, error: `Webhook provider returned HTTP ${resp.status}.` };
    }
    return { ok: true, status: resp.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach webhook endpoint.' };
  } finally {
    clearTimeout(timer);
  }
}

export function createAiAndAdminRouter(): express.Router {
  const router = express.Router();

  // AI ASSISTANT
  router.get('/ai/providers', requireAuth, async (_req, res) => {
    res.json({ providers: await getProviderStatusesWithLiveModels() });
  });

  router.post('/ai/omniroute/test', requireAuth, rateLimit('ai_probe', 20, 60_000), async (_req, res) => {
    const probe = { ok: false, configured: false, url: null, models: [], error: 'OmniRoute retired' };
    res.json(probe);
  });

  router.get('/ai/threads', requireAuth, (req: AuthedRequest, res) => {
    const threads = (
      db
        .prepare(
          `SELECT t.*, (SELECT COUNT(*) FROM ai_messages m WHERE m.thread_id = t.id) as message_count
           FROM ai_threads t ORDER BY t.updated_at DESC LIMIT 80`
        )
        .all() as any[]
    )
      .filter((t) => canReadOwned(req.user, t.owner_user_id))
      .slice(0, 40);
    res.json({ threads });
  });

  router.get('/ai/threads/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const thread = db.prepare(`SELECT * FROM ai_threads WHERE id = ?`).get(id) as any;
    if (!thread) {
      res.status(404).json({ error: 'Thread not found.' });
      return;
    }
    if (!canReadOwned(req.user, thread.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this AI thread.' });
      return;
    }
    const messages = db
      .prepare(`SELECT * FROM ai_messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC`)
      .all(id);
    res.json({ thread, messages });
  });

  router.delete('/ai/threads/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const thread = db.prepare(`SELECT id, owner_user_id FROM ai_threads WHERE id = ?`).get(id) as any;
    if (!thread) {
      res.status(404).json({ error: 'Thread not found.' });
      return;
    }
    if (!canWriteOwned(req.user, thread.owner_user_id)) {
      res.status(403).json({ error: 'Forbidden: you do not have permission to delete this AI thread.' });
      return;
    }
    db.prepare(`DELETE FROM ai_threads WHERE id = ?`).run(id);
    res.json({ ok: true });
  });

  router.post('/ai/chat', requireAuth, rateLimit('ai', 25, 60_000), (req: AuthedRequest, res) => {
    void handleAIChat(req, res, false);
  });

  router.post('/ai/chat/stream', requireAuth, rateLimit('ai', 25, 60_000), (req: AuthedRequest, res) => {
    void handleAIChatStream(req, res);
  });

  router.post('/ai/strategy-draft', requireAuth, rateLimit('ai', 20, 60_000), (req: AuthedRequest, res) => {
    void handleAIChat(req, res, true);
  });

  // MOOMOO CONNECTION & QUOTA
  router.get('/moomoo/status', requireAuth, async (_req, res) => {
    res.json(await getMoomooStatus());
  });

  router.post('/moomoo/connect', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const schema = z.object({
      authMode: z.enum(['oauth_pkce', 'opend_gateway']).default('oauth_pkce'),
      opendHost: z.string().default('127.0.0.1'),
      opendPort: z.number().int().min(1024).max(65535).default(11111),
      accountLabel: z.string().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Moomoo connection configuration.' });
      return;
    }
    const result = await connectMoomoo(req.user!.username, parsed.data);
    res.json(result);
  });

  router.post('/moomoo/disconnect', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const status = await disconnectMoomoo(req.user!.username);
    res.json({ status });
  });

  router.get('/moomoo/quota', requireAuth, async (_req, res) => {
    const st = await getMoomooStatus();
    res.json({
      used: st.quotaUsed,
      limit: st.quotaLimit,
      remaining: st.quotaRemaining,
      note: 'Cached bars in local SQLite/Parquet are reused automatically and do not consume K-line quota.',
    });
  });

  // SETTINGS, WEBHOOKS, BACKUP / RESTORE & AUDIT LOGS
  router.get('/settings', requireAuth, async (_req, res) => {
    const settings = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;
    const moomoo = await getMoomooStatus();
    const usageSummary = db
      .prepare(
        `SELECT COUNT(*) as calls, COALESCE(SUM(prompt_tokens + completion_tokens), 0) as total_tokens,
                COALESCE(SUM(estimated_cost_usd), 0) as total_cost_usd
         FROM ai_usage`
      )
      .get();
    res.json({
      settings: {
        ...settings,
        webhook_url: undefined,
        webhook_configured: Boolean(settings.webhook_url),
        webhook_url_masked: maskWebhookUrl(settings.webhook_url || ''),
        webhook_enabled: Boolean(settings.webhook_enabled),
        earnings_blackout_days: Number(settings.earnings_blackout_days ?? 5),
        live_trading_enabled: false,
        single_user_mode: Boolean(settings.single_user_mode),
        approvalCriteria: JSON.parse(settings.approval_criteria_json || '{}'),
      },
      moomoo,
      aiProviders: getProviderStatuses(),
      aiUsage: usageSummary,
    });
  });

  router.put('/settings', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const schema = z.object({
      default_initial_capital: z.number().min(1000).max(50_000_000).optional(),
      default_commission_per_share: z.number().min(0).max(1).optional(),
      default_slippage_bps: z.number().min(0).max(200).optional(),
      default_risk_per_trade_pct: z.number().min(0.1).max(10).optional(),
      timezone: z.string().min(2).max(60).optional(),
      data_dir: z.string().min(1).max(160).optional(),
      backup_dir: z.string().min(1).max(160).optional(),
      single_user_mode: z.boolean().optional(),
      earnings_blackout_days: z.number().int().min(0).max(30).optional(),
      webhook_enabled: z.boolean().optional(),
      webhook_url: z.string().max(400).optional(),
      clear_webhook_url: z.boolean().optional(),
      approvalCriteria: z
        .object({
          minTrades: z.number().int().min(5).max(500),
          minOosExpectancyR: z.number().min(-1).max(5),
          maxDrawdownPct: z.number().min(2).max(80),
          minProfitFactor: z.number().min(0.5).max(5),
          minSharpe: z.number().min(-1).max(5),
        })
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings' });
      return;
    }
    const d = parsed.data;
    const existing = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;

    let nextWebhookUrl = existing?.webhook_url || '';
    if (d.clear_webhook_url) {
      nextWebhookUrl = '';
    } else if (d.webhook_url && d.webhook_url.trim()) {
      const check = validateWebhookUrl(d.webhook_url);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      nextWebhookUrl = check.url.toString();
    }

    const nextCapital = d.default_initial_capital ?? Number(existing?.default_initial_capital ?? 25000);
    const nextComm = d.default_commission_per_share ?? Number(existing?.default_commission_per_share ?? 0.005);
    const nextSlip = d.default_slippage_bps ?? Number(existing?.default_slippage_bps ?? 5);
    const nextRisk = d.default_risk_per_trade_pct ?? Number(existing?.default_risk_per_trade_pct ?? 1.0);
    const nextTz = d.timezone ?? String(existing?.timezone ?? 'America/New_York');
    const nextDataDir = d.data_dir ?? String(existing?.data_dir ?? './data');
    const nextBackupDir = d.backup_dir ?? String(existing?.backup_dir ?? './data/backups');
    const nextSingleUser =
      d.single_user_mode !== undefined ? (d.single_user_mode ? 1 : 0) : Number(existing?.single_user_mode ?? 1);

    db.prepare(`
      UPDATE settings SET
        default_initial_capital = ?,
        default_commission_per_share = ?,
        default_slippage_bps = ?,
        default_risk_per_trade_pct = ?,
        timezone = ?,
        data_dir = ?,
        backup_dir = ?,
        single_user_mode = ?,
        live_trading_enabled = 0,
        earnings_blackout_days = ?,
        webhook_url = ?,
        webhook_enabled = ?,
        approval_criteria_json = ?,
        updated_at = datetime('now')
      WHERE id = 1
    `).run(
      nextCapital,
      nextComm,
      nextSlip,
      nextRisk,
      nextTz,
      nextDataDir,
      nextBackupDir,
      nextSingleUser,
      d.earnings_blackout_days ?? Number(existing?.earnings_blackout_days ?? 5),
      nextWebhookUrl,
      d.webhook_enabled !== undefined ? (d.webhook_enabled ? 1 : 0) : Number(existing?.webhook_enabled ?? 0),
      d.approvalCriteria ? JSON.stringify(d.approvalCriteria) : existing.approval_criteria_json
    );

    writeAuditLog(req.user!.username, 'settings.update', 'settings', {
      timezone: nextTz,
      single_user_mode: Boolean(nextSingleUser),
      earnings_blackout_days: d.earnings_blackout_days ?? existing?.earnings_blackout_days,
      webhook_configured: Boolean(nextWebhookUrl),
    });
    res.json({ ok: true });
  });

  router.post('/alerts/webhook/test', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const row = db.prepare(`SELECT webhook_url FROM settings WHERE id = 1`).get() as { webhook_url?: string } | undefined;
    const targetUrl =
      typeof req.body?.webhook_url === 'string' && req.body.webhook_url.trim()
        ? req.body.webhook_url.trim()
        : row?.webhook_url || '';

    const message = `**ApexSwing Lab — Test EOD Alert**\nWorkspace connection verified (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC). Live order execution remains locked OFF.`;
    const result = await dispatchWebhookMessage(targetUrl, message);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    writeAuditLog(req.user!.username, 'alerts.webhook_test', 'settings', { status: result.status });
    res.json({ ok: true, message: 'Test alert delivered successfully.' });
  });

  router.post('/alerts/webhook/send-scan', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const schema = z.object({
      spyRegimeLabel: z.string().max(120).optional(),
      signals: z
        .array(
          z.object({
            symbol: z.string().max(16),
            strategyName: z.string().max(120),
            signalType: z.enum(['ENTRY', 'WATCH', 'EXIT', 'NEUTRAL']),
            lastClose: z.number(),
            suggestedStop: z.number(),
            rsRating: z.number().nullable().optional(),
            earningsRisk: z.boolean().optional(),
          })
        )
        .max(200),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid scanner alert payload.' });
      return;
    }

    const entries = parsed.data.signals.filter((s) => s.signalType === 'ENTRY');
    const exits = parsed.data.signals.filter((s) => s.signalType === 'EXIT');
    const watches = parsed.data.signals.filter((s) => s.signalType === 'WATCH').slice(0, 5);

    const lines: string[] = [
      `**ApexSwing Lab — Daily EOD Briefing (${new Date().toISOString().slice(0, 10)})**`,
      parsed.data.spyRegimeLabel ? `Market Regime (SPY): ${parsed.data.spyRegimeLabel}` : '',
      `Summary: ${entries.length} ENTRY · ${watches.length} WATCH · ${exits.length} EXIT`,
      '',
    ].filter(Boolean);

    if (entries.length > 0) {
      lines.push('**Fresh Entries:**');
      for (const e of entries.slice(0, 8)) {
        const rsTxt = e.rsRating ? ` | RS ${e.rsRating}` : '';
        const earnTxt = e.earningsRisk ? ' | EARNINGS BLACKOUT' : '';
        lines.push(
          `- ${e.symbol} @ $${e.lastClose.toFixed(2)} (Stop $${e.suggestedStop.toFixed(2)}${rsTxt}${earnTxt}) — ${e.strategyName}`
        );
      }
    }
    if (exits.length > 0) {
      lines.push('', '**Exit Alerts:**');
      for (const ex of exits.slice(0, 6)) {
        lines.push(`- ${ex.symbol} @ $${ex.lastClose.toFixed(2)} — ${ex.strategyName}`);
      }
    }

    const briefing = lines.join('\n');
    const row = db.prepare(`SELECT webhook_url, webhook_enabled FROM settings WHERE id = 1`).get() as any;
    if (!row?.webhook_url || !row?.webhook_enabled) {
      res.json({
        ok: true,
        delivered: false,
        briefing,
        message: 'Briefing generated. Configure & enable a Discord/Slack/Telegram webhook in Settings to push automatically.',
      });
      return;
    }

    const dispatch = await dispatchWebhookMessage(row.webhook_url, briefing);
    if (!dispatch.ok) {
      res.status(400).json({ error: dispatch.error, briefing });
      return;
    }
    writeAuditLog(req.user!.username, 'alerts.webhook_scan', 'scanner', { entries: entries.length, exits: exits.length });
    res.json({ ok: true, delivered: true, briefing, message: 'EOD Scanner briefing pushed to webhook.' });
  });

  router.get('/backup/export', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const settingsRaw = db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as any;
    const safeSettings = settingsRaw ? { ...settingsRaw, webhook_url: '' } : null;
    const payload = {
      exportedAt: new Date().toISOString(),
      version: '1.1',
      settings: safeSettings,
      symbols: db.prepare(`SELECT * FROM symbols WHERE is_deleted = 0`).all(),
      earnings_calendar: db.prepare(`SELECT * FROM earnings_calendar`).all(),
      strategies: db.prepare(`SELECT * FROM strategies`).all(),
      strategy_versions: db.prepare(`SELECT * FROM strategy_versions`).all(),
      journal_trades: db.prepare(`SELECT * FROM journal_trades WHERE is_deleted = 0`).all(),
      paper_orders: db.prepare(`SELECT * FROM paper_orders`).all(),
    };
    writeAuditLog(req.user!.username, 'backup.export', 'database', {});
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="apexswing_lab_backup.json"');
    res.json(payload);
  });

  router.post('/backup/restore', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || !Array.isArray(body.strategies)) {
      res.status(400).json({ error: 'Invalid backup JSON payload.' });
      return;
    }

    let restoredStrategies = 0;
    let restoredSymbols = 0;
    let restoredEarnings = 0;
    let restoredPaperOrders = 0;
    let restoredJournals = 0;

    const tx = db.transaction(() => {
      if (Array.isArray(body.symbols)) {
        const insSym = db.prepare(
          `INSERT OR IGNORE INTO symbols (symbol, name, asset_class, exchange, leverage_factor, default_timeframe)
           VALUES (?, ?, ?, ?, ?, ?)`
        );
        for (const s of body.symbols) {
          if (!s?.symbol || !/^[A-Z0-9.-]{1,16}$/.test(String(s.symbol).toUpperCase())) continue;
          const r = insSym.run(
            String(s.symbol).toUpperCase(),
            String(s.name || s.symbol),
            String(s.asset_class || 'Equity'),
            String(s.exchange || 'US'),
            Number(s.leverage_factor) || 1,
            String(s.default_timeframe || '1d')
          );
          if (r.changes > 0) restoredSymbols++;
        }
      }

      if (Array.isArray(body.earnings_calendar)) {
        const insEarn = db.prepare(
          `INSERT OR REPLACE INTO earnings_calendar (symbol, earnings_date, timing, notes, updated_at)
           VALUES (?, ?, ?, ?, datetime('now'))`
        );
        for (const e of body.earnings_calendar) {
          if (!e?.symbol || !/^\d{4}-\d{2}-\d{2}$/.test(String(e.earnings_date || ''))) continue;
          insEarn.run(
            String(e.symbol).toUpperCase(),
            String(e.earnings_date),
            ['BMO', 'AMC', 'TBD'].includes(e.timing) ? e.timing : 'AMC',
            String(e.notes || '').slice(0, 240)
          );
          restoredEarnings++;
        }
      }

      if (Array.isArray(body.strategies) && Array.isArray(body.strategy_versions)) {
        const versionsByStrat = new Map<number, any[]>();
        for (const v of body.strategy_versions) {
          const list = versionsByStrat.get(Number(v.strategy_id)) ?? [];
          list.push(v);
          versionsByStrat.set(Number(v.strategy_id), list);
        }

        for (const st of body.strategies) {
          if (!st?.strategy_key || !st?.name) continue;
          const exists = db.prepare(`SELECT id FROM strategies WHERE strategy_key = ?`).get(String(st.strategy_key));
          if (exists) continue;
          const vers = (versionsByStrat.get(Number(st.id)) ?? []).sort(
            (a, b) => Number(a.version_number) - Number(b.version_number)
          );
          if (vers.length === 0) continue;
          const latestParsed = parseAndValidateStrategy(String(vers[vers.length - 1].spec_yaml || ''));
          if (!latestParsed.valid || !latestParsed.spec) continue;

          const insSt = db
            .prepare(
              `INSERT INTO strategies (strategy_key, name, thesis, status, universe_json, timeframe, current_version)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              String(st.strategy_key),
              String(st.name),
              String(st.thesis || ''),
              String(st.status || 'Draft'),
              JSON.stringify(latestParsed.spec.universe),
              latestParsed.spec.timeframe,
              vers.length
            );
          const newStratId = Number(insSt.lastInsertRowid);
          const insVer = db.prepare(
            `INSERT INTO strategy_versions (strategy_id, version_number, spec_yaml, spec_json, change_notes)
             VALUES (?, ?, ?, ?, ?)`
          );
          vers.forEach((v, idx) => {
            const vp = parseAndValidateStrategy(String(v.spec_yaml || ''));
            if (vp.valid && vp.spec) {
              insVer.run(newStratId, idx + 1, String(v.spec_yaml), JSON.stringify(vp.spec), String(v.change_notes || 'Restored from backup'));
            }
          });
          restoredStrategies++;
        }
      }

      if (Array.isArray(body.paper_orders)) {
        const insPo = db.prepare(
          `INSERT INTO paper_orders (symbol, direction, strategy_name, entry_date, entry_price, current_price, shares, stop_price, target_price, leverage_factor, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const po of body.paper_orders) {
          if (!po?.symbol || !po?.entry_date) continue;
          const dup = db
            .prepare(`SELECT id FROM paper_orders WHERE symbol = ? AND entry_date = ? AND entry_price = ?`)
            .get(String(po.symbol), String(po.entry_date), Number(po.entry_price));
          if (dup) continue;
          insPo.run(
            String(po.symbol).toUpperCase(),
            po.direction === 'short' ? 'short' : 'long',
            String(po.strategy_name || 'Restored Setup'),
            String(po.entry_date),
            Number(po.entry_price) || 1,
            Number(po.current_price) || Number(po.entry_price) || 1,
            Math.max(0.000001, Number(po.shares) || 1),
            Number(po.stop_price) || 1,
            po.target_price !== null && po.target_price !== undefined ? Number(po.target_price) : null,
            Number(po.leverage_factor) || 1,
            po.status === 'CLOSED' ? 'CLOSED' : 'OPEN'
          );
          restoredPaperOrders++;
        }
      }

      if (Array.isArray(body.journal_trades)) {
        const ins = db.prepare(`
          INSERT INTO journal_trades (
            symbol, direction, entry_time, exit_time, planned_entry, actual_entry,
            planned_exit, actual_exit, planned_qty, actual_qty, stop_price, target_price,
            strategy_name, setup_tag, notes, emotions, mistakes_json, realized_pnl, r_multiple
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const t of body.journal_trades) {
          if (!t?.symbol || !t?.entry_time) continue;
          const dup = db
            .prepare(`SELECT id FROM journal_trades WHERE symbol = ? AND entry_time = ? AND actual_entry = ? AND is_deleted = 0`)
            .get(String(t.symbol), String(t.entry_time), Number(t.actual_entry) || 1);
          if (dup) continue;
          ins.run(
            String(t.symbol).toUpperCase(),
            t.direction === 'short' ? 'short' : 'long',
            String(t.entry_time),
            t.exit_time ?? null,
            Number(t.planned_entry) || 1,
            Number(t.actual_entry) || 1,
            t.planned_exit ?? null,
            t.actual_exit ?? null,
            Number(t.planned_qty) || 1,
            Number(t.actual_qty) || 1,
            Number(t.stop_price) || 1,
            t.target_price ?? null,
            String(t.strategy_name || ''),
            String(t.setup_tag || ''),
            String(t.notes || ''),
            String(t.emotions || 'Calm'),
            typeof t.mistakes_json === 'string' ? t.mistakes_json : '[]',
            Number(t.realized_pnl) || 0,
            Number(t.r_multiple) || 0
          );
          restoredJournals++;
        }
      }
    });
    tx();

    writeAuditLog(req.user!.username, 'backup.restore', 'database', {
      restoredStrategies,
      restoredSymbols,
      restoredEarnings,
      restoredPaperOrders,
      restoredJournals,
    });
    res.json({
      ok: true,
      restoredStrategies,
      restoredSymbols,
      restoredEarnings,
      restoredPaperOrders,
      restoredJournals,
    });
  });

  router.get('/audit-logs', requireAuth, requireAdmin, (_req, res) => {
    const logs = db.prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT 40`).all();
    res.json({ logs });
  });

  return router;
}
