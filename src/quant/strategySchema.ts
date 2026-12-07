import * as yaml from 'js-yaml';
import { z } from 'zod';
import type { StrategySpec } from './types';

const ConditionRuleSchema = z
  .object({
    stoch_k_crosses_above: z.number().min(0).max(100).optional(),
    stoch_k_crosses_below: z.number().min(0).max(100).optional(),
    stoch_k_above: z.number().min(0).max(100).optional(),
    stoch_k_below: z.number().min(0).max(100).optional(),
    rsi_below: z.number().min(0).max(100).optional(),
    rsi_above: z.number().min(0).max(100).optional(),
    close_above_ema: z.number().int().min(2).max(250).optional(),
    close_below_ema: z.number().int().min(2).max(250).optional(),
    close_above_sma: z.number().int().min(5).max(300).optional(),
    ema_fast_above_slow: z.boolean().optional(),
    macd_histogram_turns_positive: z.boolean().optional(),
    macd_histogram_turns_negative: z.boolean().optional(),
    macd_above_signal: z.boolean().optional(),
    price_breaks_donchian_high: z.number().int().min(5).max(120).optional(),
    price_breaks_donchian_low: z.number().int().min(5).max(120).optional(),
    close_below_bb_lower: z.boolean().optional(),
    close_above_bb_upper: z.boolean().optional(),
    volume_above_sma_mult: z.number().min(0.5).max(10).optional(),
    time_stop_days: z.number().int().min(1).max(365).optional(),
    trailing_stop_pct: z.number().min(0.5).max(60).optional(),
    take_profit_pct: z.number().min(0.5).max(200).optional(),
    require_min_profit_pct: z.number().min(-50).max(200).optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Condition rule must specify at least one indicator or exit condition.',
  });

export const StrategySpecSchema = z.object({
  strategy_id: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/, 'strategy_id must be alphanumeric with underscores or hyphens'),
  name: z.string().min(2).max(120),
  thesis: z.string().max(1000).optional(),
  direction: z.enum(['long', 'short', 'both']).optional().default('long'),
  universe: z.array(z.string().min(1).max(12)).min(1, 'At least one symbol is required'),
  timeframe: z.enum(['1d', '4h', '1h', '15m', '5m', '1m']).default('1d'),
  data_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data_start must be YYYY-MM-DD'),
  data_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data_end must be YYYY-MM-DD'),
  entry: z
    .object({
      require_all: z.array(ConditionRuleSchema).optional(),
      any_of: z.array(ConditionRuleSchema).optional(),
    })
    .refine((e) => (e.require_all && e.require_all.length > 0) || (e.any_of && e.any_of.length > 0), {
      message: 'Entry must define at least one rule in require_all or any_of',
    }),
  exit: z
    .object({
      any_of: z.array(ConditionRuleSchema).optional(),
      require_all: z.array(ConditionRuleSchema).optional(),
    })
    .refine((e) => (e.any_of && e.any_of.length > 0) || (e.require_all && e.require_all.length > 0), {
      message: 'Exit must define at least one rule in any_of or require_all',
    }),
  risk: z.object({
    position_sizing: z
      .enum(['fixed_dollar_risk', 'percent_equity_risk', 'fixed_dollar_notional', 'fixed_shares', 'volatility_atr'])
      .default('fixed_dollar_risk'),
    risk_per_trade: z.number().positive().max(100000),
    max_position_pct_equity: z.number().min(1).max(100).default(20),
    max_open_positions: z.number().int().min(1).max(20).default(1),
    stop_loss_pct: z.number().min(0.5).max(50),
    take_profit_pct: z.number().min(0.5).max(200).optional(),
    trailing_stop_pct: z.number().min(0.5).max(50).optional(),
    daily_loss_limit_pct: z.number().min(0.25).max(25).default(2),
  }),
  costs: z.object({
    commission_per_share: z.number().min(0).max(1).default(0.005),
    slippage_bps: z.number().min(0).max(200).default(5),
    borrow_fee_annual_pct: z.number().min(0).max(100).optional().default(0),
  }),
  validation: z
    .object({
      walk_forward: z
        .object({
          train_window: z.string().default('730d'),
          test_window: z.string().default('180d'),
          step: z.string().default('90d'),
          mode: z.enum(['rolling', 'anchored']).optional().default('rolling'),
          purge_bars: z.number().int().min(0).max(30).optional().default(3),
          embargo_bars: z.number().int().min(0).max(30).optional().default(2),
        })
        .optional(),
      holdout: z
        .object({
          last_pct: z.number().min(5).max(40).default(20),
        })
        .optional(),
    })
    .optional(),
});

export interface ParseStrategyResult {
  valid: boolean;
  spec?: StrategySpec;
  errors: string[];
  normalizedYaml?: string;
}

export function parseAndValidateStrategy(rawText: string): ParseStrategyResult {
  if (!rawText || !rawText.trim()) {
    return { valid: false, errors: ['Strategy YAML/JSON specification cannot be empty.'] };
  }
  let parsed: unknown;
  try {
    parsed = yaml.load(rawText);
  } catch (err) {
    return {
      valid: false,
      errors: [`YAML/JSON syntax error: ${err instanceof Error ? err.message : 'Unable to parse specification'}`],
    };
  }

  const res = StrategySpecSchema.safeParse(parsed);
  if (!res.success) {
    return {
      valid: false,
      errors: res.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
    };
  }

  const spec = res.data as StrategySpec;
  if (spec.data_start >= spec.data_end) {
    return { valid: false, errors: ['data_start must be earlier than data_end.'] };
  }

  return {
    valid: true,
    spec,
    errors: [],
    normalizedYaml: yaml.dump(spec, { lineWidth: 100, noRefs: true }),
  };
}

export const EXAMPLE_STRATEGY_YAMLS: Array<{
  id: string;
  name: string;
  status: 'Draft' | 'Backtested' | 'Validated' | 'Paper Trading' | 'Rejected';
  thesis: string;
  yaml: string;
}> = [
  {
    id: 'soxl_stoch_macd_v1',
    name: 'SOXL Stoch RSI + MACD Swing',
    status: 'Backtested',
    thesis:
      'Capture 3–15 day momentum reversals in leveraged semiconductor ETFs when Stoch RSI exits oversold territory with EMA-9 confirmation and MACD histogram inflection.',
    yaml: `strategy_id: soxl_stoch_macd_v1
name: SOXL Stoch RSI + MACD Swing
thesis: >-
  Capture 3-15 day momentum reversals in leveraged semiconductor ETFs when Stoch RSI exits
  oversold territory with EMA-9 confirmation and MACD histogram inflection.
direction: long
universe:
  - SOXL
  - QQQ
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - stoch_k_crosses_above: 20
    - close_above_ema: 9
    - macd_histogram_turns_positive: true

exit:
  any_of:
    - stoch_k_above: 90
      require_min_profit_pct: 10
    - macd_histogram_turns_negative: true
    - time_stop_days: 15

risk:
  position_sizing: fixed_dollar_risk
  risk_per_trade: 250
  max_position_pct_equity: 20
  max_open_positions: 2
  stop_loss_pct: 10
  daily_loss_limit_pct: 2

costs:
  commission_per_share: 0.005
  slippage_bps: 5

validation:
  walk_forward:
    train_window: 540d
    test_window: 180d
    step: 90d
    mode: rolling
    purge_bars: 3
    embargo_bars: 2
  holdout:
    last_pct: 20
`,
  },
  {
    id: 'qqq_bb_mean_reversion_v1',
    name: 'QQQ Bollinger Oversold Reversion',
    status: 'Draft',
    thesis:
      'Mean-reversion swing entries on index ETFs when RSI dips below 36 near the lower Bollinger Band while remaining inside a broader structural uptrend.',
    yaml: `strategy_id: qqq_bb_mean_reversion_v1
name: QQQ Bollinger Oversold Reversion
thesis: >-
  Mean-reversion swing entries on index ETFs when RSI dips below 36 near the lower Bollinger
  Band while above the 200-day moving average.
direction: long
universe:
  - QQQ
  - SPY
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - rsi_below: 38
    - close_above_sma: 200

exit:
  any_of:
    - rsi_above: 65
    - take_profit_pct: 8
    - time_stop_days: 12

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 25
  max_open_positions: 2
  stop_loss_pct: 5
  daily_loss_limit_pct: 2

costs:
  commission_per_share: 0.005
  slippage_bps: 3

validation:
  walk_forward:
    train_window: 540d
    test_window: 180d
    step: 90d
    mode: anchored
    purge_bars: 2
    embargo_bars: 2
  holdout:
    last_pct: 20
`,
  },
  {
    id: 'tsla_donchian_breakout_v1',
    name: 'TSLA Donchian Trend Breakout',
    status: 'Paper Trading',
    thesis:
      'Follow multi-week volatility expansions in high-beta large caps using 20-day Donchian channel breakouts confirmed by above-average volume and trailing stops.',
    yaml: `strategy_id: tsla_donchian_breakout_v1
name: TSLA Donchian Trend Breakout
thesis: >-
  Follow multi-week volatility expansions in high-beta large caps using 20-day Donchian
  channel breakouts confirmed by volume expansion and trailing stops.
direction: long
universe:
  - TSLA
  - SOXL
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - price_breaks_donchian_high: 20
    - volume_above_sma_mult: 1.1

exit:
  any_of:
    - trailing_stop_pct: 9
    - macd_histogram_turns_negative: true
    - time_stop_days: 25

risk:
  position_sizing: volatility_atr
  risk_per_trade: 200
  max_position_pct_equity: 18
  max_open_positions: 2
  stop_loss_pct: 8
  trailing_stop_pct: 9
  daily_loss_limit_pct: 2.5

costs:
  commission_per_share: 0.005
  slippage_bps: 8

validation:
  walk_forward:
    train_window: 540d
    test_window: 180d
    step: 90d
    mode: rolling
    purge_bars: 5
    embargo_bars: 2
  holdout:
    last_pct: 20
`,
  },
];
