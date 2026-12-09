import { GoogleGenAI } from '@google/genai';

export type AIProviderId = 'gemini' | 'grok' | 'openrouter';

export interface AIProviderInfo {
  id: AIProviderId;
  name: string;
  configured: boolean;
  envVar: string;
  models: Array<{ id: string; label: string; inputPer1M: number; outputPer1M: number }>;
}

export interface AIChatRequest {
  provider: AIProviderId;
  model: string;
  temperature: number;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  contextSummary: string;
  draftStrategyMode?: boolean;
}

export interface AIChatResponse {
  content: string;
  extractedYaml: string | null;
  provider: AIProviderId;
  model: string;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
}

export const AI_PROVIDER_CATALOG: Record<AIProviderId, Omit<AIProviderInfo, 'configured'>> = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    envVar: 'GEMINI_API_KEY',
    models: [
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Fast Research)', inputPer1M: 0.15, outputPer1M: 0.6 },
      { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite (Low Cost)', inputPer1M: 0.08, outputPer1M: 0.3 },
    ],
  },
  grok: {
    id: 'grok',
    name: 'xAI Grok',
    envVar: 'XAI_API_KEY',
    models: [
      { id: 'grok-3-mini', label: 'Grok 3 Mini', inputPer1M: 0.3, outputPer1M: 0.5 },
      { id: 'grok-3', label: 'Grok 3', inputPer1M: 3.0, outputPer1M: 15.0 },
    ],
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    envVar: 'OPENROUTER_API_KEY',
    models: [
      { id: 'anthropic/claude-3.5-sonnet', label: 'Claude 3.5 Sonnet (via OpenRouter)', inputPer1M: 3.0, outputPer1M: 15.0 },
      { id: 'openai/gpt-4o-mini', label: 'GPT-4o Mini (via OpenRouter)', inputPer1M: 0.15, outputPer1M: 0.6 },
      { id: 'deepseek/deepseek-chat-v3', label: 'DeepSeek V3 (via OpenRouter)', inputPer1M: 0.27, outputPer1M: 1.1 },
    ],
  },
};

export function getProviderStatuses(): AIProviderInfo[] {
  return (['gemini', 'grok', 'openrouter'] as AIProviderId[]).map((id) => {
    const meta = AI_PROVIDER_CATALOG[id];
    const configured = Boolean(process.env[meta.envVar]?.trim());
    return { ...meta, configured };
  });
}

const SYSTEM_SAFETY_PROMPT = `You are a quantitative swing-trading research assistant inside ApexSwing Lab.
MANDATORY SAFETY & RESEARCH RULES:
1. NEVER invent market data, price bars, or backtest numbers. Only cite deterministic metrics provided in the Research Context.
2. NEVER claim a strategy is profitable without deterministic backtest evidence, and NEVER promise guaranteed returns.
3. NEVER give personalized financial advice or recommend placing a live trade. Live trading is disabled.
4. NEVER suggest bypassing risk limits, stop losses, or out-of-sample validation.
5. Identify overfitting risks, low trade counts (< 30 trades), fragile single-cell parameters, slippage sensitivity, and leveraged ETF volatility decay whenever relevant.
6. When creating or refining a strategy specification, output a clean fenced \`\`\`yaml block conforming to this exact schema:
   - strategy_id (alphanumeric/underscore)
   - name, thesis, direction (long|short|both), universe (list of ticker strings), timeframe (1d|4h|1h|15m|5m|1m)
   - data_start (YYYY-MM-DD), data_end (YYYY-MM-DD)
   - entry: { require_all: [...] } using supported keys: stoch_k_crosses_above, stoch_k_crosses_below, stoch_k_above, stoch_k_below, rsi_below, rsi_above, close_above_ema, close_below_ema, close_above_sma, ema_fast_above_slow, macd_histogram_turns_positive, macd_histogram_turns_negative, macd_above_signal, price_breaks_donchian_high, price_breaks_donchian_low, close_below_bb_lower, close_above_bb_upper, volume_above_sma_mult
   - exit: { any_of: [...] } supporting the above plus time_stop_days, trailing_stop_pct, take_profit_pct, require_min_profit_pct
   - risk: { position_sizing, risk_per_trade, max_position_pct_equity, max_open_positions, stop_loss_pct, daily_loss_limit_pct }
   - costs: { commission_per_share, slippage_bps }
   - validation: { walk_forward: { train_window, test_window, step, mode, purge_bars, embargo_bars }, holdout: { last_pct } }
Keep responses structured, concise, objective, and research-grade.`;

function extractYamlBlock(text: string): string | null {
  const match = text.match(/```(?:yaml|yml)\s*\n([\s\S]*?)```/i);
  return match ? match[1].trim() : null;
}

function estimateCost(provider: AIProviderId, modelId: string, promptTokens: number, completionTokens: number): number {
  const model = AI_PROVIDER_CATALOG[provider]?.models.find((m) => m.id === modelId);
  const inRate = model?.inputPer1M ?? 0.25;
  const outRate = model?.outputPer1M ?? 0.8;
  return Number((((promptTokens / 1_000_000) * inRate) + ((completionTokens / 1_000_000) * outRate)).toFixed(6));
}

const AI_REQUEST_TIMEOUT_MS = 35_000;

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  providerLabel: string,
  timeoutMs = AI_REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`${providerLabel} timed out after ${Math.round(timeoutMs / 1000)}s. Please retry.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function invokeAIProvider(req: AIChatRequest): Promise<AIChatResponse> {
  const started = Date.now();
  const sysInstruction = `${SYSTEM_SAFETY_PROMPT}\n\n--- RESEARCH CONTEXT (DO NOT FABRICATE BEYOND THIS) ---\n${req.contextSummary}${
    req.draftStrategyMode
      ? '\n\nUSER GOAL: Convert the user idea into a complete, schema-valid YAML swing-trading strategy draft inside a ```yaml block, plus a brief thesis and risk critique.'
      : ''
  }`;

  if (req.provider === 'gemini') {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        'Google Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets or your local .env file.'
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });

    const allowedGeminiModels = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
    const model = allowedGeminiModels.has(req.model) ? req.model : 'gemini-4-hydrogen';

    const contents = req.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

    // Note: Do not pass deprecated temperature/topP/topK to gemini-4-* models
    const config: Record<string, unknown> = {
      systemInstruction: sysInstruction,
    };
    if (!model.startsWith('gemini-4')) {
      config.temperature = Math.max(0, Math.min(1.5, req.temperature));
    }

    const response = await new Promise<Awaited<ReturnType<typeof ai.models.generateContent>>>(
      (resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Google Gemini timed out after ${Math.round(AI_REQUEST_TIMEOUT_MS / 1000)}s. Please retry.`)),
          AI_REQUEST_TIMEOUT_MS
        );
        ai.models
          .generateContent({ model, contents, config })
          .then((res) => {
            clearTimeout(timer);
            resolve(res);
          })
          .catch((err) => {
            clearTimeout(timer);
            reject(err);
          });
      }
    );

    const content = response.text?.trim() || 'No response generated by Gemini.';
    const usage = response.usageMetadata;
    const promptTokens = usage?.promptTokenCount ?? Math.ceil((sysInstruction.length + JSON.stringify(contents).length) / 4);
    const completionTokens = usage?.candidatesTokenCount ?? Math.ceil(content.length / 4);
    const latencyMs = Date.now() - started;

    return {
      content,
      extractedYaml: extractYamlBlock(content),
      provider: 'gemini',
      model,
      promptTokens,
      completionTokens,
      estimatedCostUsd: estimateCost('gemini', model, promptTokens, completionTokens),
      latencyMs,
    };
  }

  if (req.provider === 'grok') {
    const apiKey = process.env.XAI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        'xAI Grok API key is not configured on the server. Add XAI_API_KEY to your local .env file and restart the server.'
      );
    }

    const res = await fetchJsonWithTimeout(
      'https://api.x.ai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: req.model || 'grok-3-mini',
          temperature: Math.max(0, Math.min(1.5, req.temperature)),
          messages: [
            { role: 'system', content: sysInstruction },
            ...req.messages.map((m) => ({ role: m.role, content: m.content })),
          ],
        }),
      },
      'xAI Grok'
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`xAI Grok API returned ${res.status}: ${errText.slice(0, 200) || res.statusText}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = data.choices?.[0]?.message?.content?.trim() || 'No response returned by Grok.';
    const promptTokens = data.usage?.prompt_tokens ?? 0;
    const completionTokens = data.usage?.completion_tokens ?? 0;

    return {
      content,
      extractedYaml: extractYamlBlock(content),
      provider: 'grok',
      model: req.model || 'grok-3-mini',
      promptTokens,
      completionTokens,
      estimatedCostUsd: estimateCost('grok', req.model, promptTokens, completionTokens),
      latencyMs: Date.now() - started,
    };
  }

  // OpenRouter Chat Completions API
  const orKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!orKey) {
    throw new Error(
      'OpenRouter API key is not configured on the server. Add OPENROUTER_API_KEY to your local .env file and restart the server.'
    );
  }

  const res = await fetchJsonWithTimeout(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${orKey}`,
        'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
        'X-Title': 'ApexSwing Lab',
      },
      body: JSON.stringify({
        model: req.model || 'openai/gpt-4o-mini',
        temperature: Math.max(0, Math.min(1.5, req.temperature)),
        messages: [
          { role: 'system', content: sysInstruction },
          ...req.messages.map((m) => ({ role: m.role, content: m.content })),
        ],
      }),
    },
    'OpenRouter'
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenRouter API returned ${res.status}: ${errText.slice(0, 200) || res.statusText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content?.trim() || 'No response returned by OpenRouter.';
  const promptTokens = data.usage?.prompt_tokens ?? 0;
  const completionTokens = data.usage?.completion_tokens ?? 0;

  return {
    content,
    extractedYaml: extractYamlBlock(content),
    provider: 'openrouter',
    model: req.model || 'openai/gpt-4o-mini',
    promptTokens,
    completionTokens,
    estimatedCostUsd: estimateCost('openrouter', req.model, promptTokens, completionTokens),
    latencyMs: Date.now() - started,
  };
}
