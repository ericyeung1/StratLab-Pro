export type Timeframe = '1d' | '4h' | '1h' | '15m' | '5m' | '1m';
export type AdjustmentType = 'forward' | 'backward' | 'unadjusted';
export type StrategyStatus = 'Draft' | 'Backtested' | 'Validated' | 'Paper Trading' | 'Rejected';
export type PositionSizingMode =
  | 'fixed_dollar_risk'
  | 'percent_equity_risk'
  | 'fixed_dollar_notional'
  | 'fixed_shares'
  | 'volatility_atr';

export interface OHLCVBar {
  timestamp: string; // ISO date or datetime string
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface DataQualityReport {
  symbol: string;
  timeframe: Timeframe;
  adjustment: AdjustmentType;
  barCount: number;
  startDate: string | null;
  endDate: string | null;
  missingBars: number;
  duplicateBars: number;
  invalidOhlcBars: number;
  negativeVolumeBars: number;
  warnings: string[];
  lastUpdated: string;
}

export interface IndicatorSeries {
  ema9: (number | null)[];
  ema21: (number | null)[];
  sma50: (number | null)[];
  sma200: (number | null)[];
  rsi14: (number | null)[];
  rsi2: (number | null)[];
  adx14: (number | null)[];
  stochK: (number | null)[];
  stochD: (number | null)[];
  macdLine: (number | null)[];
  macdSignal: (number | null)[];
  macdHist: (number | null)[];
  atr14: (number | null)[];
  bbUpper: (number | null)[];
  bbMid: (number | null)[];
  bbLower: (number | null)[];
  vwap: (number | null)[];
  donchianHigh20: (number | null)[];
  donchianLow20: (number | null)[];
  volSma20: (number | null)[];
}

export interface ConditionRule {
  stoch_k_crosses_above?: number;
  stoch_k_crosses_below?: number;
  stoch_k_above?: number;
  stoch_k_below?: number;
  rsi_below?: number;
  rsi_above?: number;
  rsi2_below?: number;
  rsi2_above?: number;
  adx_above?: number;
  close_above_ema?: number;
  close_below_ema?: number;
  close_above_sma?: number;
  close_below_sma?: number;
  ema_fast_above_slow?: boolean;
  macd_histogram_turns_positive?: boolean;
  macd_histogram_turns_negative?: boolean;
  macd_above_signal?: boolean;
  price_breaks_donchian_high?: number;
  price_breaks_donchian_low?: number;
  close_below_bb_lower?: boolean;
  close_above_bb_upper?: boolean;
  volume_above_sma_mult?: number;
  prior_momentum_min_pct?: number;
  volatility_contraction_max_ratio?: number;
  market_above_sma?: number;
  market_ema_uptrend?: boolean;
  min_rs_rating?: number;
  time_stop_days?: number;
  trailing_stop_pct?: number;
  take_profit_pct?: number;
  require_min_profit_pct?: number;
}

export interface StrategySpec {
  strategy_id: string;
  name: string;
  thesis?: string;
  direction?: 'long' | 'short' | 'both';
  universe: string[];
  timeframe: Timeframe;
  data_start: string;
  data_end: string;
  entry: {
    require_all?: ConditionRule[];
    any_of?: ConditionRule[];
  };
  exit: {
    any_of?: ConditionRule[];
    require_all?: ConditionRule[];
  };
  risk: {
    position_sizing: PositionSizingMode;
    risk_per_trade: number;
    max_position_pct_equity: number;
    max_open_positions: number;
    stop_loss_pct: number;
    take_profit_pct?: number;
    trailing_stop_pct?: number;
    scale_out_pct?: number;
    scale_out_at_r?: number;
    scale_out_after_days?: number;
    move_stop_to_breakeven_at_r?: number;
    daily_loss_limit_pct: number;
  };
  costs: {
    commission_per_share: number;
    commission_bps?: number;
    slippage_bps: number;
    borrow_fee_annual_pct?: number;
  };
  validation?: {
    walk_forward?: {
      train_window: string;
      test_window: string;
      step: string;
      mode?: 'rolling' | 'anchored';
      purge_bars?: number;
      embargo_bars?: number;
    };
    holdout?: {
      last_pct: number;
    };
  };
}

export interface BacktestConfig {
  strategySpec: StrategySpec;
  symbols: string[];
  startDate: string;
  endDate: string;
  initialCapital: number;
  commissionPerShare: number;
  commissionBps?: number;
  slippageBps: number;
  sameBarResolution: 'stop_first' | 'target_first';
  seed?: number;
  parameterOverrides?: Record<string, number>;
  benchmarkBars?: OHLCVBar[];
  allowFractional?: boolean;
}

export interface BacktestTrade {
  id: number;
  symbol: string;
  direction: 'long' | 'short';
  signalDate: string;
  entryDate: string;
  exitDate: string;
  entryPrice: number;
  exitPrice: number;
  shares: number;
  stopPrice: number;
  grossPnl: number;
  commission: number;
  slippageCost: number;
  netPnl: number;
  returnPct: number;
  rMultiple: number;
  holdingBars: number;
  exitReason: string;
  volatilityRegime: 'Low' | 'Normal' | 'High';
  marketRegime: 'Uptrend' | 'Sideways' | 'Downtrend';
}

export interface EquityPoint {
  date: string;
  equity: number;
  benchmarkEquity: number;
  drawdownPct: number;
  exposurePct: number;
  unrealizedPnl: number;
  realizedPnl: number;
}

export interface MonthlyReturnCell {
  year: number;
  month: number; // 1..12
  returnPct: number;
  trades: number;
}

export interface BreakdownBucket {
  label: string;
  trades: number;
  winRatePct: number;
  netPnl: number;
  profitFactor: number;
  avgReturnPct: number;
}

export interface BacktestMetrics {
  initialCapital: number;
  finalEquity: number;
  grossPnl: number;
  netPnl: number;
  realizedPnl: number;
  unrealizedPnl: number;
  totalReturnPct: number;
  cagrPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  winRatePct: number;
  profitFactor: number;
  expectancyDollar: number;
  expectancyR: number;
  avgWinDollar: number;
  avgLossDollar: number;
  exposurePct: number;
  totalTrades: number;
  longTrades: number;
  shortTrades: number;
  longWinRatePct: number;
  shortWinRatePct: number;
  totalCommissions: number;
  totalSlippage: number;
  lowTradeCountWarning: boolean;
}

export interface BacktestResult {
  reproducibilityHash: string;
  seed: number;
  metrics: BacktestMetrics;
  equityCurve: EquityPoint[];
  monthlyReturns: MonthlyReturnCell[];
  trades: BacktestTrade[];
  bySymbol: BreakdownBucket[];
  byYear: BreakdownBucket[];
  byVolatilityRegime: BreakdownBucket[];
  byMarketRegime: BreakdownBucket[];
  warnings: string[];
}

export interface OptimizationCell {
  paramXName: string;
  paramXValue: number;
  paramYName: string;
  paramYValue: number;
  sharpe: number;
  profitFactor: number;
  netPnl: number;
  maxDrawdownPct: number;
  winRatePct: number;
  trades: number;
  neighborhoodScore: number;
  isStableRegion: boolean;
  isIsolatedPeak: boolean;
}

export interface OptimizationResult {
  paramXName: string;
  paramYName: string;
  xValues: number[];
  yValues: number[];
  method: 'grid' | 'random';
  objective: 'sharpe' | 'profitFactor' | 'netPnl';
  cells: OptimizationCell[];
  topResults: OptimizationCell[];
  stableCandidate: OptimizationCell | null;
  overfittingWarning: string;
}

export interface WalkForwardWindowResult {
  windowIndex: number;
  trainStart: string;
  trainEnd: string;
  testStart: string;
  testEnd: string;
  inSampleReturnPct: number;
  inSampleSharpe: number;
  inSampleTrades: number;
  outOfSampleReturnPct: number;
  outOfSampleSharpe: number;
  outOfSampleDrawdownPct: number;
  outOfSampleProfitFactor: number;
  outOfSampleExpectancyR: number;
  outOfSampleTrades: number;
}

export interface StressTestRow {
  scenario: string;
  commissionMultiplier: number;
  slippageMultiplier: number;
  netPnl: number;
  profitFactor: number;
  sharpe: number;
  maxDrawdownPct: number;
}

export interface MonteCarloSummary {
  iterations: number;
  medianFinalEquity: number;
  p5FinalEquity: number;
  p95FinalEquity: number;
  medianMaxDrawdownPct: number;
  p95MaxDrawdownPct: number;
  probOfProfitPct: number;
}

export interface ApprovalGateCheck {
  criterion: string;
  required: string;
  actual: string;
  passed: boolean;
}

export interface ValidationResult {
  mode: 'rolling' | 'anchored';
  purgeBars: number;
  embargoBars: number;
  holdoutPct: number;
  holdoutLocked: boolean;
  holdoutDateRange: { start: string; end: string };
  windows: WalkForwardWindowResult[];
  inSampleAggregate: {
    avgReturnPct: number;
    avgSharpe: number;
    totalTrades: number;
  };
  outOfSampleAggregate: {
    avgReturnPct: number;
    avgSharpe: number;
    avgProfitFactor: number;
    avgExpectancyR: number;
    maxDrawdownPct: number;
    totalTrades: number;
    efficiencyRatio: number; // OOS Sharpe / IS Sharpe
  };
  holdoutResult: BacktestMetrics | null;
  stressTests: StressTestRow[];
  removeBestTradesImpact: {
    removedCount: number;
    remainingNetPnl: number;
    remainingProfitFactor: number;
  };
  removeWorstTradesImpact: {
    removedCount: number;
    remainingNetPnl: number;
    remainingProfitFactor: number;
  };
  monteCarlo: MonteCarloSummary;
  regimeBreakdown: BreakdownBucket[];
  approvalChecks: ApprovalGateCheck[];
  verdict: 'Promising' | 'Needs Work' | 'Reject';
  canMarkValidated: boolean;
}

export interface RiskSimulationInput {
  accountEquity: number;
  riskPerTradePct: number;
  entryPrice: number;
  stopPrice: number;
  instrumentType: 'cash_equity' | 'leveraged_etf' | 'crypto_spot' | 'crypto_perp';
  leverageFactor: number; // 1 for cash/spot, 2-5 for leveraged ETF or crypto perp
  maxPositionPctEquity: number;
  allowFractional?: boolean;
  existingPositions: Array<{
    symbol: string;
    shares: number;
    entryPrice: number;
    currentPrice: number;
    stopPrice: number;
    leverageFactor: number;
  }>;
}

export interface RiskSimulationOutput {
  riskBudgetDollar: number;
  stopDistanceDollar: number;
  stopDistancePct: number;
  recommendedShares: number;
  positionNotional: number;
  positionPctEquity: number;
  cappedByMaxPosition: boolean;
  effectiveRiskDollar: number;
  existingOpenRiskDollar: number;
  totalPortfolioHeatDollar: number;
  totalPortfolioHeatPct: number;
  maxLossAllStopsDollar: number;
  maxLossAllStopsPct: number;
  gapScenarios: Array<{
    underlyingGapPct: number;
    effectiveGapPct: number;
    projectedLossDollar: number;
    projectedLossPctEquity: number;
    exceedsPlannedStopByDollar: number;
  }>;
  warnings: string[];
}

export interface PortfolioBlendComponent {
  strategyId: number;
  strategyName: string;
  weightPct: number;
  symbols: string[];
  totalReturnPct: number;
  cagrPct: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  winRatePct: number;
  profitFactor: number;
  totalTrades: number;
}

export interface PortfolioBlendPoint {
  date: string;
  blendedEquity: number;
  benchmarkEquity: number;
  drawdownPct: number;
  components: Record<string, number>;
}

export interface PortfolioBlendResult {
  initialCapital: number;
  finalEquity: number;
  totalReturnPct: number;
  cagrPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  bestSingleMaxDrawdownPct: number;
  avgComponentMaxDrawdownPct: number;
  drawdownReductionPct: number;
  totalTrades: number;
  avgPairwiseCorrelation: number;
  components: PortfolioBlendComponent[];
  correlationMatrix: Record<string, Record<string, number>>;
  equityCurve: PortfolioBlendPoint[];
}
