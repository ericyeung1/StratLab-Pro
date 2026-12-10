import * as yaml from 'js-yaml';
import { z } from 'zod';
import type { StrategySpec } from './types.ts';

const ConditionRuleSchema = z
  .object({
    stoch_k_crosses_above: z.number().min(0).max(100).optional(),
    stoch_k_crosses_below: z.number().min(0).max(100).optional(),
    stoch_k_above: z.number().min(0).max(100).optional(),
    stoch_k_below: z.number().min(0).max(100).optional(),
    rsi_below: z.number().min(0).max(100).optional(),
    rsi_above: z.number().min(0).max(100).optional(),
    rsi2_below: z.number().min(0).max(100).optional(),
    rsi2_above: z.number().min(0).max(100).optional(),
    adx_above: z.number().min(5).max(80).optional(),
    close_above_ema: z.number().int().min(2).max(250).optional(),
    close_below_ema: z.number().int().min(2).max(250).optional(),
    close_above_sma: z.number().int().min(5).max(300).optional(),
    close_below_sma: z.number().int().min(5).max(300).optional(),
    ema_fast_above_slow: z.boolean().optional(),
    macd_histogram_turns_positive: z.boolean().optional(),
    macd_histogram_turns_negative: z.boolean().optional(),
    macd_above_signal: z.boolean().optional(),
    price_breaks_donchian_high: z.number().int().min(5).max(120).optional(),
    price_breaks_donchian_low: z.number().int().min(5).max(120).optional(),
    close_below_bb_lower: z.boolean().optional(),
    close_above_bb_upper: z.boolean().optional(),
    volume_above_sma_mult: z.number().min(0.5).max(10).optional(),
    prior_momentum_min_pct: z.number().min(1).max(300).optional(),
    volatility_contraction_max_ratio: z.number().min(0.2).max(2).optional(),
    market_above_sma: z.number().int().min(10).max(300).optional(),
    market_ema_uptrend: z.boolean().optional(),
    min_rs_rating: z.number().min(1).max(99).optional(),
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
  universe: z.array(z.string().min(1).max(16)).min(1, 'At least one symbol is required'),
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
    stop_loss_pct: z.number().min(0.5).max(60),
    take_profit_pct: z.number().min(0.5).max(200).optional(),
    trailing_stop_pct: z.number().min(0.5).max(60).optional(),
    scale_out_pct: z.number().min(10).max(90).optional(),
    scale_out_at_r: z.number().min(0.5).max(10).optional(),
    scale_out_after_days: z.number().int().min(1).max(60).optional(),
    move_stop_to_breakeven_at_r: z.number().min(0.5).max(10).optional(),
    daily_loss_limit_pct: z.number().min(0.25).max(25).default(2),
  }),
  costs: z.object({
    commission_per_share: z.number().min(0).max(1).default(0.005),
    commission_bps: z.number().min(0).max(200).optional(),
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
  {
    id: 'qullamaggie_breakout_v1',
    name: 'Qullamaggie Momentum Breakout (10/20 EMA Surf)',
    status: 'Backtested',
    thesis:
      'Kristjan Kullamagi high-tight momentum breakout playbook: target leading stocks and ETFs in a confirmed uptrend (EMA-9 > EMA-21 and above 50-SMA) with prior 1M–3M momentum, entering on a 10-day consolidation breakout confirmed by volume expansion, risking 1% equity with a tight 6% stop and surfing winners until the first daily close below the 10-day EMA.',
    yaml: `strategy_id: qullamaggie_breakout_v1
name: Qullamaggie Momentum Breakout (10/20 EMA Surf)
thesis: >-
  Kristjan Kullamagi high-tight momentum breakout playbook: target leading stocks and ETFs in a
  confirmed uptrend (EMA-9 > EMA-21 and above 50-SMA) with prior 1M-3M momentum, entering on a
  10-day consolidation breakout confirmed by volume expansion, risking 1% equity with a tight 6%
  stop and surfing winners until the first daily close below the 10-day EMA.
direction: long
universe:
  - NVDA
  - TSLA
  - SOXL
  - QQQ
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - ema_fast_above_slow: true
    - close_above_sma: 50
    - prior_momentum_min_pct: 8
    - price_breaks_donchian_high: 10
    - volume_above_sma_mult: 1.15

exit:
  any_of:
    - close_below_ema: 10
    - trailing_stop_pct: 9
    - time_stop_days: 30

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 20
  max_open_positions: 3
  stop_loss_pct: 6
  trailing_stop_pct: 9
  daily_loss_limit_pct: 2

costs:
  commission_per_share: 0.005
  slippage_bps: 6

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
    id: 'minervini_vcp_v1',
    name: 'Mark Minervini SEPA VCP Breakout',
    status: 'Backtested',
    thesis:
      'Mark Minervini Stage-2 Trend Template & Volatility Contraction Pattern (VCP): filter stocks trading above both 50-SMA and 200-SMA with EMA-9 > EMA-21, wait for tight range contraction (5d/20d range ratio <= 0.92), enter on a 15-bar pivot breakout with volume expansion, and trail winners along the 21-EMA with a tight 6% stop.',
    yaml: `strategy_id: minervini_vcp_v1
name: Mark Minervini SEPA VCP Breakout
thesis: >-
  Mark Minervini Stage-2 Trend Template & Volatility Contraction Pattern (VCP): filter leaders above
  both 50-SMA and 200-SMA with EMA-9 > EMA-21, wait for tight range contraction, enter on a 15-bar
  pivot breakout with volume expansion, and ride the trend until a daily close below the 21-EMA.
direction: long
universe:
  - NVDA
  - AAPL
  - MSFT
  - QQQ
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - close_above_sma: 200
    - close_above_sma: 50
    - ema_fast_above_slow: true
    - volatility_contraction_max_ratio: 0.92
    - price_breaks_donchian_high: 15
    - volume_above_sma_mult: 1.1

exit:
  any_of:
    - close_below_ema: 21
    - trailing_stop_pct: 8
    - time_stop_days: 35

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 20
  max_open_positions: 3
  stop_loss_pct: 6
  trailing_stop_pct: 8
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
    id: 'connors_rsi2_v1',
    name: 'Larry Connors RSI-2 Mean Reversion',
    status: 'Backtested',
    thesis:
      'Classic Larry Connors short-term mean-reversion playbook: buy liquid broad-market ETFs in a long-term uptrend (above 200-SMA) when 2-period Wilder RSI plunges below 10, then exit quickly on a snapback close above the 5-SMA or RSI(2) > 70.',
    yaml: `strategy_id: connors_rsi2_v1
name: Larry Connors RSI-2 Mean Reversion
thesis: >-
  Classic Larry Connors short-term mean-reversion playbook: buy liquid index ETFs above their
  200-day SMA when 2-period Wilder RSI drops below 10, then exit promptly on strength above the
  5-day SMA or RSI(2) > 70.
direction: long
universe:
  - SPY
  - QQQ
  - IWM
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - close_above_sma: 200
    - rsi2_below: 10

exit:
  any_of:
    - close_above_sma: 5
    - rsi2_above: 70
    - time_stop_days: 7

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 25
  max_open_positions: 3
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
    id: 'turtle_system1_v1',
    name: 'Richard Dennis Classic Turtle System 1 (20/10)',
    status: 'Backtested',
    thesis:
      'Original 1983 Turtle Traders System 1 trend-following rules adapted for equities & ETFs: enter on a 20-day Donchian channel high breakout above the 50-SMA using ATR volatility-adjusted sizing, and exit systematically on a 10-day Donchian channel low breakdown.',
    yaml: `strategy_id: turtle_system1_v1
name: Richard Dennis Classic Turtle System 1 (20/10)
thesis: >-
  Original 1983 Turtle Traders System 1 trend-following rules adapted for liquid stocks & ETFs:
  enter on a 20-day Donchian high breakout with ATR volatility sizing, and exit on a 10-day
  Donchian low breakdown or 10% trailing stop.
direction: long
universe:
  - SPY
  - QQQ
  - NVDA
  - TSLA
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - close_above_sma: 50
    - price_breaks_donchian_high: 20

exit:
  any_of:
    - price_breaks_donchian_low: 10
    - trailing_stop_pct: 10
    - time_stop_days: 45

risk:
  position_sizing: volatility_atr
  risk_per_trade: 250
  max_position_pct_equity: 20
  max_open_positions: 3
  stop_loss_pct: 7
  trailing_stop_pct: 10
  daily_loss_limit_pct: 2.5

costs:
  commission_per_share: 0.005
  slippage_bps: 5

validation:
  walk_forward:
    train_window: 540d
    test_window: 180d
    step: 90d
    mode: rolling
    purge_bars: 4
    embargo_bars: 2
  holdout:
    last_pct: 20
`,
  },
  {
    id: 'raschke_holy_grail_v1',
    name: 'Linda Raschke Holy Grail (ADX + 20-EMA Pullback)',
    status: 'Backtested',
    thesis:
      'Linda Raschke & Laurence Connors Street Smarts Holy Grail setup: identify strong trending markets (ADX-14 > 24, EMA-9 > EMA-21, above 50-SMA), buy controlled pullbacks (RSI-14 < 54) as MACD histogram turns up, and capture the trend resumption leg.',
    yaml: `strategy_id: raschke_holy_grail_v1
name: Linda Raschke Holy Grail (ADX + 20-EMA Pullback)
thesis: >-
  Linda Raschke Street Smarts Holy Grail setup: locate strong trending stocks (ADX-14 > 24,
  EMA-9 > EMA-21, above 50-SMA), enter controlled pullbacks (RSI-14 < 54) on positive MACD
  momentum inflection, and take profits on trend continuation.
direction: long
universe:
  - QQQ
  - NVDA
  - MSFT
  - AAPL
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - adx_above: 24
    - ema_fast_above_slow: true
    - close_above_sma: 50
    - rsi_below: 54
    - macd_histogram_turns_positive: true

exit:
  any_of:
    - take_profit_pct: 9
    - close_below_ema: 20
    - time_stop_days: 15

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 20
  max_open_positions: 3
  stop_loss_pct: 5.5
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
    id: 'weinstein_stage2_v1',
    name: 'Stan Weinstein Stage 2 Breakout (30-Week / 150-SMA)',
    status: 'Backtested',
    thesis:
      'Stan Weinstein Secrets for Profiting in Bull and Bear Markets Stage-2 breakout: enter high-momentum leaders breaking out of a 30-day base above the rising 150-day (30-week) SMA on strong volume expansion (>= 1.2x), holding the primary advance until price violates the 50-SMA or 12% trail.',
    yaml: `strategy_id: weinstein_stage2_v1
name: Stan Weinstein Stage 2 Breakout (30-Week / 150-SMA)
thesis: >-
  Stan Weinstein Stage-2 advancing phase breakout: enter stocks breaking above a 30-day base
  above the 150-day (30-week) SMA on 1.2x volume expansion, and hold the primary trend until
  a close below the 50-SMA or 12% trailing stop.
direction: long
universe:
  - NVDA
  - TSLA
  - SOXL
  - SPY
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - close_above_sma: 150
    - price_breaks_donchian_high: 30
    - volume_above_sma_mult: 1.2

exit:
  any_of:
    - close_below_sma: 50
    - trailing_stop_pct: 12
    - time_stop_days: 60

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 20
  max_open_positions: 3
  stop_loss_pct: 8
  trailing_stop_pct: 12
  daily_loss_limit_pct: 2.5

costs:
  commission_per_share: 0.005
  slippage_bps: 6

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
  {
    id: 'oneil_canslim_rs_leader_v1',
    name: "William O'Neil RS-70 Leader Pivot Breakout",
    status: 'Validated',
    thesis:
      "Classic CAN SLIM institutional leader breakout: requires broad market uptrend (SPY > 200-SMA), strong relative strength (RS >= 70 vs SPY), established momentum (+8%), and a high-volume 20-day pivot breakout above the 50-SMA. Scales out 50% at +2R, moves stop to breakeven at +1.5R, and trails the runner with the 21-EMA.",
    yaml: `strategy_id: oneil_canslim_rs_leader_v1
name: William O'Neil RS-70 Leader Pivot Breakout
thesis: >-
  Institutional relative-strength breakout inspired by William O'Neil: buy market leaders
  with RS >= 70 breaking out to a 20-day high on 1.2x volume while SPY is above its 200-SMA.
  Take 50% partial profits at +2R, move stop to breakeven at +1.5R, and ride the 21-EMA runner.
direction: long
universe:
  - NVDA
  - TSLA
  - SOXL
  - QQQ
  - MSFT
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - market_above_sma: 200
    - min_rs_rating: 70
    - close_above_sma: 50
    - prior_momentum_min_pct: 8
    - price_breaks_donchian_high: 20
    - volume_above_sma_mult: 1.2

exit:
  any_of:
    - close_below_ema: 21
    - trailing_stop_pct: 10
    - time_stop_days: 45

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 22
  max_open_positions: 3
  stop_loss_pct: 7
  trailing_stop_pct: 10
  scale_out_pct: 50
  scale_out_at_r: 2
  move_stop_to_breakeven_at_r: 1.5
  daily_loss_limit_pct: 2.5

costs:
  commission_per_share: 0.005
  slippage_bps: 6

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
  {
    id: 'ttm_volatility_squeeze_v1',
    name: 'John Carter TTM Volatility Squeeze Breakout',
    status: 'Backtested',
    thesis:
      'Volatility compression-to-expansion swing breakout: waits for 5-day average range to compress below 90% of the 20-day average range inside a bullish EMA structure (9-EMA > 21-EMA, SPY > 50-SMA), then fires on MACD histogram turning positive plus a 10-day breakout. Scales out 40% at +1.8R and surfs the 10-EMA.',
    yaml: `strategy_id: ttm_volatility_squeeze_v1
name: John Carter TTM Volatility Squeeze Breakout
thesis: >-
  Captures explosive post-compression swings: enters when short-term range contracts below
  90% of 20-day volatility while 9/21 EMA trends up, MACD momentum inflects positive, and
  price clears a 10-day high. Takes 40% off at +1.8R and moves stop to breakeven at +1.2R.
direction: long
universe:
  - NVDA
  - TSLA
  - SOXL
  - QQQ
  - IWM
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - market_above_sma: 50
    - volatility_contraction_max_ratio: 0.9
    - ema_fast_above_slow: true
    - macd_histogram_turns_positive: true
    - price_breaks_donchian_high: 10

exit:
  any_of:
    - close_below_ema: 10
    - trailing_stop_pct: 9
    - time_stop_days: 30

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 20
  max_open_positions: 3
  stop_loss_pct: 6
  trailing_stop_pct: 9
  scale_out_pct: 40
  scale_out_at_r: 1.8
  move_stop_to_breakeven_at_r: 1.2
  daily_loss_limit_pct: 2.5

costs:
  commission_per_share: 0.005
  slippage_bps: 7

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
    id: 'institutional_21ema_pullback_v1',
    name: 'Institutional 21-EMA Uptrend Pullback',
    status: 'Validated',
    thesis:
      'Trend-continuation pullback swing on institutional leaders: buys confirmed dip reversals inside an established uptrend (SPY > 200-SMA, RS >= 55, close > 50-SMA) when Stoch %K crosses back above 20 and MACD momentum turns positive. Scales out 50% at +1.8R with breakeven stop protection at +1R.',
    yaml: `strategy_id: institutional_21ema_pullback_v1
name: Institutional 21-EMA Uptrend Pullback
thesis: >-
  Trend-continuation pullback swing on market leaders: enters confirmed rebounds inside a
  primary uptrend (SPY > 200-SMA, RS >= 55, close > 50-SMA) as Stoch %K crosses above 20
  with MACD turning positive. Scales out 50% at +1.8R and locks breakeven at +1R.
direction: long
universe:
  - NVDA
  - MSFT
  - AAPL
  - QQQ
  - SOXL
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - market_above_sma: 200
    - close_above_sma: 50
    - min_rs_rating: 55
    - stoch_k_crosses_above: 20
    - macd_histogram_turns_positive: true

exit:
  any_of:
    - rsi_above: 72
    - take_profit_pct: 14
    - trailing_stop_pct: 8
    - time_stop_days: 22

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 22
  max_open_positions: 3
  stop_loss_pct: 6.5
  trailing_stop_pct: 8
  scale_out_pct: 50
  scale_out_at_r: 1.8
  move_stop_to_breakeven_at_r: 1
  daily_loss_limit_pct: 2.5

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
    id: 'bb_panic_snapback_v1',
    name: 'RSI-2 / RSI-14 Bull-Regime Oversold Snapback',
    status: 'Validated',
    thesis:
      'Regime-gated mean-reversion swing designed to diversify breakout portfolios: buys multi-day oversold flushes (RSI-14 < 38 and RSI-2 < 25) strictly when both SPY and the ticker remain above their 200-SMA. Exits rapidly into relief rallies above RSI 64, +8% target, or 12-day time stop.',
    yaml: `strategy_id: bb_panic_snapback_v1
name: RSI-2 / RSI-14 Bull-Regime Oversold Snapback
thesis: >-
  Counter-trend mean-reversion swing inside a bull regime: buys sharp oversold pullbacks
  (RSI-14 < 38 and RSI-2 < 25) only while both SPY and the ticker remain above 200-SMA,
  then exits quickly on a rebound above RSI 64, +8% target, or 12-day time stop.
direction: long
universe:
  - SPY
  - QQQ
  - IWM
  - AAPL
  - MSFT
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - market_above_sma: 200
    - close_above_sma: 200
    - rsi_below: 38
    - rsi2_below: 25

exit:
  any_of:
    - rsi_above: 64
    - take_profit_pct: 8
    - time_stop_days: 12

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 25
  max_open_positions: 3
  stop_loss_pct: 5.5
  daily_loss_limit_pct: 2

costs:
  commission_per_share: 0.005
  slippage_bps: 4

validation:
  walk_forward:
    train_window: 540d
    test_window: 180d
    step: 90d
    mode: rolling
    purge_bars: 2
    embargo_bars: 1
  holdout:
    last_pct: 20
`,
  },
  {
    id: 'bear_regime_short_breakdown_v1',
    name: 'Defensive Bear-Regime Breakdown Short',
    status: 'Backtested',
    thesis:
      'True short-side portfolio hedge that stays completely in cash during bull markets and activates only when SPY 9-EMA falls below 21-EMA. Shorts weak symbols below their 50-SMA breaking a 15-day Donchian low with realistic 1.5% annual borrow costs, 50% scale-out at +1.8R, breakeven stop at +1R, and fast 10-EMA cover.',
    yaml: `strategy_id: bear_regime_short_breakdown_v1
name: Defensive Bear-Regime Breakdown Short
thesis: >-
  Dedicated bear-market portfolio hedge: activates strictly when SPY enters a short-term
  downtrend (9-EMA < 21-EMA) and shorts weak names trading below 50-SMA on a 15-day low
  breakdown. Includes 1.5% annual borrow cost, 50% cover at +1.8R, and fast 10-EMA exit.
direction: short
universe:
  - IWM
  - TSLA
  - QQQ
  - SOXL
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - market_ema_uptrend: false
    - close_below_sma: 50
    - ema_fast_above_slow: false
    - price_breaks_donchian_low: 15

exit:
  any_of:
    - close_above_ema: 10
    - trailing_stop_pct: 7
    - time_stop_days: 20

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 0.85
  max_position_pct_equity: 18
  max_open_positions: 2
  stop_loss_pct: 5.5
  trailing_stop_pct: 7
  scale_out_pct: 50
  scale_out_at_r: 1.8
  move_stop_to_breakeven_at_r: 1
  daily_loss_limit_pct: 2

costs:
  commission_per_share: 0.005
  slippage_bps: 7
  borrow_fee_annual_pct: 1.5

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
    id: 'crypto_btc_donchian_trend_v1',
    name: 'Crypto Majors 20-Day Donchian Trend Rider',
    status: 'Validated',
    thesis:
      '24/7 spot crypto trend-following swing on BTC, ETH, and SOL: activates when BTC trades above its 50-day SMA, entering 20-day Donchian breakouts with volume expansion, 10 bps spot exchange fee modeling, 50% scale-out at +2R, breakeven protection at +1.5R, and a 14% trailing stop.',
    yaml: `strategy_id: crypto_btc_donchian_trend_v1
name: Crypto Majors 20-Day Donchian Trend Rider
thesis: >-
  24/7 spot crypto trend-following swing on BTC, ETH, and SOL: enters 20-day Donchian breakouts
  while BTC trades above its 50-day SMA, models 10 bps exchange taker fees, scales out 50% at
  +2R, moves stop to breakeven at +1.5R, and rides trends with a 14% trailing stop.
direction: long
universe:
  - BTC-USD
  - ETH-USD
  - SOL-USD
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - market_above_sma: 50
    - close_above_sma: 50
    - price_breaks_donchian_high: 20
    - volume_above_sma_mult: 1.05

exit:
  any_of:
    - price_breaks_donchian_low: 10
    - trailing_stop_pct: 14
    - time_stop_days: 60

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1.25
  max_position_pct_equity: 30
  max_open_positions: 3
  stop_loss_pct: 12
  trailing_stop_pct: 14
  scale_out_pct: 50
  scale_out_at_r: 2
  move_stop_to_breakeven_at_r: 1.5
  daily_loss_limit_pct: 4

costs:
  commission_per_share: 0
  commission_bps: 10
  slippage_bps: 10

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
  {
    id: 'crypto_4h_ema21_momentum_v1',
    name: 'Crypto 4H 24/7 Momentum Inflection Swing',
    status: 'Backtested',
    thesis:
      'True 24/7 4-hour crypto swing strategy (6 UTC candles/day): captures multi-day crypto momentum waves on BTC, ETH, SOL, and AVAX when 9-EMA > 21-EMA, Stoch %K crosses above 20, and MACD histogram turns positive, taking 50% at +1.8R and riding the 21-EMA.',
    yaml: `strategy_id: crypto_4h_ema21_momentum_v1
name: Crypto 4H 24/7 Momentum Inflection Swing
thesis: >-
  True 24/7 4-hour crypto swing strategy: enters BTC, ETH, SOL, and AVAX momentum waves when
  9-EMA > 21-EMA, Stoch %K crosses above 20, and MACD histogram turns positive. Models 10 bps
  spot exchange fees with 50% partial scale-out at +1.8R.
direction: long
universe:
  - BTC-USD
  - ETH-USD
  - SOL-USD
  - AVAX-USD
timeframe: 4h
data_start: "2025-10-01"
data_end: "2026-12-01"

entry:
  require_all:
    - ema_fast_above_slow: true
    - stoch_k_crosses_above: 20
    - macd_histogram_turns_positive: true

exit:
  any_of:
    - close_below_ema: 21
    - trailing_stop_pct: 9
    - time_stop_days: 12

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 25
  max_open_positions: 3
  stop_loss_pct: 7.5
  trailing_stop_pct: 9
  scale_out_pct: 50
  scale_out_at_r: 1.8
  move_stop_to_breakeven_at_r: 1.1
  daily_loss_limit_pct: 3.5

costs:
  commission_per_share: 0
  commission_bps: 10
  slippage_bps: 12

validation:
  walk_forward:
    train_window: 180d
    test_window: 60d
    step: 30d
    mode: rolling
    purge_bars: 6
    embargo_bars: 3
  holdout:
    last_pct: 20
`,
  },
  {
    id: 'crypto_alt_rs_leader_v1',
    name: 'Altcoin RS-Leader Rotation (vs BTC)',
    status: 'Backtested',
    thesis:
      'High-beta altcoin relative-strength leader rotation benchmarked against BTC-USD: buys altcoins outperforming Bitcoin (RS >= 65) during BTC risk-on regimes (BTC > 50-SMA) on a 15-day Donchian breakout with volume expansion, scaling out 50% at +2R and trailing with the 21-EMA.',
    yaml: `strategy_id: crypto_alt_rs_leader_v1
name: Altcoin RS-Leader Rotation (vs BTC)
thesis: >-
  Rotates into altcoins showing strong relative strength vs BTC-USD (RS >= 65) during BTC
  bull regimes (BTC > 50-SMA), entering 15-day breakouts with volume expansion and fractional
  position sizing including sub-dollar coins like DOGE and XRP.
direction: long
universe:
  - SOL-USD
  - AVAX-USD
  - LINK-USD
  - DOGE-USD
  - XRP-USD
  - SUI-USD
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - market_above_sma: 50
    - min_rs_rating: 65
    - close_above_sma: 50
    - price_breaks_donchian_high: 15
    - volume_above_sma_mult: 1.15

exit:
  any_of:
    - close_below_ema: 21
    - trailing_stop_pct: 15
    - time_stop_days: 35

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1
  max_position_pct_equity: 22
  max_open_positions: 3
  stop_loss_pct: 12
  trailing_stop_pct: 15
  scale_out_pct: 50
  scale_out_at_r: 2
  move_stop_to_breakeven_at_r: 1.5
  daily_loss_limit_pct: 4

costs:
  commission_per_share: 0
  commission_bps: 10
  slippage_bps: 15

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
  {
    id: 'crypto_oversold_flush_reversion_v1',
    name: 'Crypto Bull-Regime Oversold Flush Snapback',
    status: 'Validated',
    thesis:
      'Counter-trend spot crypto mean-reversion inside macro bull cycles: buys leverage liquidation flushes (RSI-14 < 36 and RSI-2 < 20) strictly while both BTC and the coin hold above their 200-day SMA, exiting rapidly into relief bounces above RSI 64 or +14% gain.',
    yaml: `strategy_id: crypto_oversold_flush_reversion_v1
name: Crypto Bull-Regime Oversold Flush Snapback
thesis: >-
  Buys sharp crypto leverage flushes (RSI-14 < 36 and RSI-2 < 20) only inside confirmed bull
  cycles (BTC > 200-SMA and coin > 200-SMA), taking rapid snapback profits above RSI 64,
  +14% gain, or a 14-day time stop.
direction: long
universe:
  - BTC-USD
  - ETH-USD
  - SOL-USD
  - LINK-USD
timeframe: 1d
data_start: "2020-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - market_above_sma: 200
    - close_above_sma: 200
    - rsi_below: 36
    - rsi2_below: 20

exit:
  any_of:
    - rsi_above: 64
    - take_profit_pct: 14
    - time_stop_days: 14

risk:
  position_sizing: percent_equity_risk
  risk_per_trade: 1.25
  max_position_pct_equity: 25
  max_open_positions: 3
  stop_loss_pct: 10
  daily_loss_limit_pct: 3.5

costs:
  commission_per_share: 0
  commission_bps: 10
  slippage_bps: 10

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
];

