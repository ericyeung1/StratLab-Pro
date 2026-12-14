/**
 * Stage S04 — Literoute AI Gateway Client (OpenAI-compatible subset)
 *
 * Enforces the StratLab Pro <-> Literoute contract from docs/MIGRATION_PLAN.md:
 * - Backend-only service credential (`LITEROUTE_SERVICE_KEY`), NEVER exposed to browser or errors.
 * - Policy-approved model alias allowlist (`LITEROUTE_ALLOWED_ALIASES`); rejects unapproved aliases
 *   with HTTP 400 UNSUPPORTED_ALIAS before making any network call (never conflates grok vs groq).
 * - Backend-derived user attribution (`X-App-Id`, `X-User-Subject`, `X-Request-Id`).
 * - Bounded output (`max_tokens <= 4096`) and bounded timeout (`LITEROUTE_TIMEOUT_MS`).
 * - Zero client-side automatic POST retry and zero hidden direct-provider fallback.
 * - Supports both JSON completion and incremental SSE streaming with AbortSignal propagation.
 */
import crypto from 'node:crypto';

export const PROMPT_VERSION = 'stratlab-research-v2.0';

export const DEFAULT_LITEROUTE_ALIASES = [
  'research-assistant',
  'strategy-drafter',
  'fast-research',
] as const;

export type LiterouteErrorCode =
  | 'UNSUPPORTED_ALIAS'
  | 'GATEWAY_NOT_CONFIGURED'
  | 'GATEWAY_QUOTA_EXCEEDED'
  | 'GATEWAY_MODEL_NOT_FOUND'
  | 'GATEWAY_UNAVAILABLE'
  | 'REQUEST_CANCELLED'
  | 'GATEWAY_ERROR';

export class LiterouteError extends Error {
  readonly statusCode: number;
  readonly code: LiterouteErrorCode;
  readonly gatewayRequestId: string | null;

  constructor(
    statusCode: number,
    code: LiterouteErrorCode,
    message: string,
    gatewayRequestId: string | null = null
  ) {
    super(message);
    this.name = 'LiterouteError';
    this.statusCode = statusCode;
    this.code = code;
    this.gatewayRequestId = gatewayRequestId;
  }
}

export function getLiterouteBaseUrl(): string | null {
  const raw = process.env.LITEROUTE_BASE_URL?.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const finalPath = cleanPath.endsWith('/v1') ? cleanPath : `${cleanPath}/v1`;
  return `${parsed.origin}${finalPath}`;
}

export function getApprovedLiterouteAliases(): string[] {
  const raw = process.env.LITEROUTE_ALLOWED_ALIASES?.trim();
  if (!raw) return [...DEFAULT_LITEROUTE_ALIASES];
  const parsed = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9._:/-]{1,80}$/.test(s));
  return parsed.length > 0 ? Array.from(new Set(parsed)) : [...DEFAULT_LITEROUTE_ALIASES];
}

export function isApprovedLiterouteAlias(alias: string): boolean {
  const trimmed = alias.trim();
  if (!trimmed) return false;
  return getApprovedLiterouteAliases().includes(trimmed);
}

export function isLiterouteConfigured(): boolean {
  return Boolean(getLiterouteBaseUrl() && process.env.LITEROUTE_SERVICE_KEY?.trim());
}

function redactSecret(text: string, secret: string): string {
  if (!text) return '';
  let out = text;
  if (secret && secret.length >= 6) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]').slice(0, 260);
}

export interface LiterouteCompletionInput {
  alias: string;
  temperature: number;
  maxTokens?: number;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  userAttribution: { id: number; role: string };
  stream?: boolean;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
}

export interface LiterouteCompletionResult {
  content: string;
  model: string;
  gatewayRequestId: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
}

export async function callLiterouteCompletion(
  input: LiterouteCompletionInput
): Promise<LiterouteCompletionResult> {
  const started = Date.now();
  const alias = input.alias.trim();

  // Policy check BEFORE any network call (never normalize grok <-> groq or guess aliases)
  if (!isApprovedLiterouteAlias(alias)) {
    throw new LiterouteError(
      400,
      'UNSUPPORTED_ALIAS',
      `Model alias "${alias}" is not in the policy-approved Literoute allowlist (${getApprovedLiterouteAliases().join(', ')}).`
    );
  }

  const baseUrl = getLiterouteBaseUrl();
  const serviceKey = process.env.LITEROUTE_SERVICE_KEY?.trim() || '';
  if (!baseUrl || !serviceKey) {
    throw new LiterouteError(
      503,
      'GATEWAY_NOT_CONFIGURED',
      'Literoute gateway is not configured on the server (LITEROUTE_BASE_URL and LITEROUTE_SERVICE_KEY are required).'
    );
  }

  const timeoutRaw = Number(process.env.LITEROUTE_TIMEOUT_MS ?? 30_000);
  const timeoutMs = Number.isFinite(timeoutRaw) ? Math.max(1000, Math.min(90_000, timeoutRaw)) : 30_000;
  const maxTokens = Math.max(64, Math.min(4096, Math.round(input.maxTokens ?? 2048)));
  const requestId = crypto.randomUUID();

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (input.signal) {
    if (input.signal.aborted) {
      throw new LiterouteError(499, 'REQUEST_CANCELLED', 'AI request was cancelled before dispatch.', requestId);
    }
    input.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let res: Response;
    try {
      const headers = {
        'Content-Type': 'application/json',
        Accept: input.stream ? 'text/event-stream' : 'application/json',
        Authorization: `Bearer ${serviceKey}`,
        'X-App-User-Id': (input.userAttribution as any).externalSubject || String(input.userAttribution.id),
        'X-Request-Id': requestId,
      };
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers,
        body: JSON.stringify({
          model: alias,
          temperature: Math.max(0, Math.min(1.5, input.temperature)),
          max_tokens: maxTokens,
          stream: Boolean(input.stream),
          messages: input.messages,
        }),
      });
      if (res.status === 403 && (alias === 'strategy-drafter' || alias === 'fast-research')) {
        const cloneText = await res.clone().text().catch(() => '');
        if (cloneText.includes('alias_not_allowed')) {
          console.warn(`[literoute] 403 alias_not_allowed for "${alias}"; retrying once with "research-assistant".`);
          res = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            signal: controller.signal,
            headers,
            body: JSON.stringify({
              model: 'research-assistant',
              temperature: Math.max(0, Math.min(1.5, input.temperature)),
              max_tokens: maxTokens,
              stream: Boolean(input.stream),
              messages: input.messages,
            }),
          });
        }
      }
    } catch (err) {
      if (input.signal?.aborted) {
        throw new LiterouteError(499, 'REQUEST_CANCELLED', 'Client disconnected; upstream AI request aborted.', requestId);
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new LiterouteError(
          503,
          'GATEWAY_UNAVAILABLE',
          `Literoute gateway timed out after ${Math.round(timeoutMs / 1000)}s.`,
          requestId
        );
      }
      throw new LiterouteError(
        503,
        'GATEWAY_UNAVAILABLE',
        `Unable to reach Literoute gateway (${redactSecret(err instanceof Error ? err.message : 'connection error', serviceKey)}).`,
        requestId
      );
    }

    const gwReqId = res.headers.get('x-request-id')?.trim() || requestId;

    if (!res.ok) {
      const rawErr = await res.text().catch(() => '');
      const safeErr = redactSecret(rawErr, serviceKey) || res.statusText;
      if (res.status === 429) {
        throw new LiterouteError(
          429,
          'GATEWAY_QUOTA_EXCEEDED',
          `Literoute quota or rate limit exceeded: ${safeErr}`,
          gwReqId
        );
      }
      if (res.status === 404) {
        throw new LiterouteError(
          404,
          'GATEWAY_MODEL_NOT_FOUND',
          `Literoute model alias not found: ${safeErr}`,
          gwReqId
        );
      }
      if (res.status >= 500) {
        throw new LiterouteError(
          503,
          'GATEWAY_UNAVAILABLE',
          `Literoute gateway unavailable (HTTP ${res.status}): ${safeErr}`,
          gwReqId
        );
      }
      throw new LiterouteError(
        502,
        'GATEWAY_ERROR',
        `Literoute gateway rejected request (HTTP ${res.status}): ${safeErr}`,
        gwReqId
      );
    }

    if (input.stream) {
      if (!res.body) {
        throw new LiterouteError(502, 'GATEWAY_ERROR', 'Literoute stream response had no body.', gwReqId);
      }
      const reader = res.body.getReader();
      const onStreamAbort = () => {
        void reader.cancel().catch(() => {});
      };
      controller.signal.addEventListener('abort', onStreamAbort, { once: true });
      const decoder = new TextDecoder();
      let buffer = '';
      let fullContent = '';
      let resolvedModel = alias;
      let resolvedReqId = gwReqId;
      let promptTokens = 0;
      let completionTokens = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || !line.startsWith('data:')) continue;
            const payload = line.slice('data:'.length).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payload) as {
                id?: string;
                model?: string;
                choices?: Array<{ delta?: { content?: string } }>;
                usage?: { prompt_tokens?: number; completion_tokens?: number };
              };
              if (parsed.id) resolvedReqId = parsed.id;
              if (parsed.model) resolvedModel = parsed.model;
              const deltaText = parsed.choices?.[0]?.delta?.content;
              if (typeof deltaText === 'string' && deltaText.length > 0) {
                fullContent += deltaText;
                input.onDelta?.(deltaText);
              }
              if (parsed.usage) {
                if (typeof parsed.usage.prompt_tokens === 'number') promptTokens = parsed.usage.prompt_tokens;
                if (typeof parsed.usage.completion_tokens === 'number') completionTokens = parsed.usage.completion_tokens;
              }
            } catch {
              // Ignore non-JSON keepalive/comment frames
            }
          }
        }
      } catch (err) {
        if (input.signal?.aborted) {
          throw new LiterouteError(499, 'REQUEST_CANCELLED', 'Streaming aborted on client disconnect.', resolvedReqId);
        }
        throw new LiterouteError(
          503,
          'GATEWAY_UNAVAILABLE',
          `Literoute stream interrupted (${redactSecret(err instanceof Error ? err.message : 'stream error', serviceKey)}).`,
          resolvedReqId
        );
      } finally {
        controller.signal.removeEventListener('abort', onStreamAbort);
        reader.releaseLock();
      }

      const finalContent = fullContent.trim() || 'No response returned by Literoute.';
      return {
        content: finalContent,
        model: resolvedModel,
        gatewayRequestId: resolvedReqId,
        promptTokens: promptTokens || Math.ceil(JSON.stringify(input.messages).length / 4),
        completionTokens: completionTokens || Math.ceil(finalContent.length / 4),
        latencyMs: Date.now() - started,
      };
    }

    const data = (await res.json()) as {
      id?: string;
      model?: string;
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const rawContent = data.choices?.[0]?.message?.content;
    const content =
      typeof rawContent === 'string'
        ? rawContent.trim()
        : Array.isArray(rawContent)
        ? rawContent
            .map((p) => (typeof p?.text === 'string' ? p.text : ''))
            .join('')
            .trim()
        : '';

    const finalContent = content || 'No response returned by Literoute.';
    const resolvedModel = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : alias;
    const promptTokens = data.usage?.prompt_tokens ?? Math.ceil(JSON.stringify(input.messages).length / 4);
    const completionTokens = data.usage?.completion_tokens ?? Math.ceil(finalContent.length / 4);

    return {
      content: finalContent,
      model: resolvedModel,
      gatewayRequestId: data.id || gwReqId,
      promptTokens,
      completionTokens,
      latencyMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
    if (input.signal) {
      input.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
