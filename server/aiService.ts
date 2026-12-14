import {
  PROMPT_VERSION,
  callLiterouteCompletion,
  getApprovedLiterouteAliases,
  getLiterouteBaseUrl,
  isLiterouteConfigured,
} from './literouteClient.ts';

export { PROMPT_VERSION };

export type AIProviderId = 'literoute';

export interface AIModelOption {
  id: string;
  label: string;
  inputPer1M: number;
  outputPer1M: number;
}

export interface AIProviderInfo {
  id: AIProviderId;
  name: string;
  configured: boolean;
  envVar: string;
  baseUrl?: string;
  reachable?: boolean;
  liveModelCount?: number;
  statusMessage?: string;
  models: AIModelOption[];
}

export interface AIChatRequest {
  provider: AIProviderId;
  model: string;
  temperature: number;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  contextSummary: string;
  draftStrategyMode?: boolean;
  userAttribution?: { id: number; role: string; externalSubject?: string | null };
  stream?: boolean;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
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
  promptVersion?: string;
  gatewayRequestId?: string;
}

export const AI_PROVIDER_CATALOG: Record<AIProviderId, Omit<AIProviderInfo, 'configured'>> = {
  literoute: {
    id: 'literoute',
    name: 'Literoute AI Gateway',
    envVar: 'LITEROUTE_BASE_URL',
    models: [
      { id: 'research-assistant', label: 'research-assistant (Literoute Policy Alias)', inputPer1M: 0, outputPer1M: 0 },
      { id: 'strategy-drafter', label: 'strategy-drafter (Literoute Policy Alias)', inputPer1M: 0, outputPer1M: 0 },
      { id: 'fast-research', label: 'fast-research (Literoute Policy Alias)', inputPer1M: 0, outputPer1M: 0 },
    ],
  },
};

export function getProviderStatuses(): AIProviderInfo[] {
  const meta = AI_PROVIDER_CATALOG.literoute;
  const lrBaseUrl = getLiterouteBaseUrl();
  const aliases = getApprovedLiterouteAliases();
  return [
    {
      ...meta,
      models: aliases.map((a) => ({ id: a, label: `${a} (Literoute Policy Alias)`, inputPer1M: 0, outputPer1M: 0 })),
      baseUrl: lrBaseUrl ?? undefined,
      configured: isLiterouteConfigured(),
      statusMessage: isLiterouteConfigured()
        ? `Literoute Gateway configured (${aliases.length} approved aliases)`
        : 'Set LITEROUTE_BASE_URL and LITEROUTE_SERVICE_KEY on the server to enable Literoute.',
    },
  ];
}

export async function getProviderStatusesWithLiveModels(): Promise<AIProviderInfo[]> {
  return getProviderStatuses();
}

const SYSTEM_SAFETY_PROMPT = `You are a quantitative swing-trading research assistant inside StratLab Pro.
MANDATORY SAFETY & RESEARCH RULES:
1. NEVER invent market data, price bars, or backtest numbers. Only cite deterministic metrics provided in the Research Context.
2. NEVER claim a strategy is profitable without deterministic backtest evidence, and NEVER promise guaranteed returns.
3. NEVER give personalized financial advice or recommend placing a live trade. Live trading is disabled.
4. NEVER suggest bypassing risk limits, stop losses, or out-of-sample validation.
5. Identify overfitting risks, low trade counts (< 30 trades), fragile single-cell parameters, slippage sensitivity, and leveraged ETF volatility decay or 24/7 crypto crash risk whenever relevant.
6. When creating or refining a strategy specification, output a clean fenced \`\`\`yaml block conforming to this exact schema:
   - strategy_id (alphanumeric/underscore)
   - name, thesis, direction (long|short|both), universe (list of ticker strings, e.g. SPY, QQQ, BTC-USD, ETH-USD), timeframe (1d|4h|1h|15m|5m|1m)
   - data_start (YYYY-MM-DD), data_end (YYYY-MM-DD)
   - entry: { require_all: [...] } using supported keys: stoch_k_crosses_above, stoch_k_crosses_below, stoch_k_above, stoch_k_below, rsi_below, rsi_above, close_above_ema, close_below_ema, close_above_sma, ema_fast_above_slow, macd_histogram_turns_positive, macd_histogram_turns_negative, macd_above_signal, price_breaks_donchian_high, price_breaks_donchian_low, close_below_bb_lower, close_above_bb_upper, volume_above_sma_mult
   - exit: { any_of: [...] } supporting the above plus time_stop_days, trailing_stop_pct, take_profit_pct, require_min_profit_pct
   - risk: { position_sizing, risk_per_trade, max_position_pct_equity, max_open_positions, stop_loss_pct, daily_loss_limit_pct }
   - costs: { commission_per_share, commission_bps, slippage_bps }
   - validation: { walk_forward: { train_window, test_window, step, mode, purge_bars, embargo_bars }, holdout: { last_pct } }
Keep responses structured, concise, objective, and research-grade.`;

function extractYamlBlock(text: string): string | null {
  const match = text.match(/```(?:yaml|yml)\s*\n([\s\S]*?)```/i);
  return match ? match[1].trim() : null;
}

export async function generateAIChatResponse(req: AIChatRequest): Promise<AIChatResponse> {
  const started = Date.now();
  const sysInstruction = [
    SYSTEM_SAFETY_PROMPT,
    req.draftStrategyMode
      ? 'TASK MODE: Strategy Drafting / Refinement. Provide a brief quantitative rationale and one complete valid YAML block.'
      : 'TASK MODE: Quantitative Research Analysis.',
    `VERIFIED RESEARCH CONTEXT (Read-Only Deterministic Data):\n<research_context>\n${req.contextSummary}\n</research_context>`,
  ].join('\n\n');

  const lr = await callLiterouteCompletion({
    alias: req.model || (req.draftStrategyMode ? 'strategy-drafter' : 'research-assistant'),
    temperature: req.temperature,
    messages: [
      { role: 'system', content: sysInstruction },
      ...req.messages.map((m) => ({ role: m.role, content: m.content })),
    ],
    userAttribution: req.userAttribution ?? { id: 0, role: 'anonymous' },
    stream: req.stream,
    onDelta: req.onDelta,
    signal: req.signal,
  });

  return {
    content: lr.content,
    extractedYaml: extractYamlBlock(lr.content),
    provider: 'literoute',
    model: lr.alias,
    promptTokens: lr.promptTokens,
    completionTokens: lr.completionTokens,
    estimatedCostUsd: 0,
    latencyMs: Date.now() - started,
    promptVersion: lr.promptVersion,
    gatewayRequestId: lr.gatewayRequestId,
  };
}
