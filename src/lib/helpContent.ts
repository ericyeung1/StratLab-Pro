import type { PageId } from '../components/AppShell';

export interface HelpControlExplanation {
  name: string;
  description: string;
}

export interface PageHelpContent {
  id: PageId;
  title: string;
  tagline: string;
  purpose: string;
  whenToUse: string;
  steps: string[];
  controls: HelpControlExplanation[];
  nextPage?: { id: PageId; label: string; reason: string };
}

export interface GuidedTourStep {
  page: PageId;
  title: string;
  whatItDoes: string;
  tryNow: string;
  tip: string;
}

export interface GlossaryItem {
  term: string;
  category: 'Indicators' | 'Risk & Sizing' | 'Backtesting' | 'Workflow';
  plainEnglish: string;
}

export const PAGE_HELP: Record<PageId, PageHelpContent> = {
  dashboard: {
    id: 'dashboard',
    title: 'Dashboard',
    tagline: 'Daily overview of your research workspace and paper portfolio.',
    purpose:
      'Gives you a quick snapshot of tracked symbols, active strategies, latest backtest performance, and any open paper positions so you know where to focus each day.',
    whenToUse: 'Start here whenever you open the app to check status or jump into a specific workflow.',
    steps: [
      'Review the top KPI cards for your total strategies, open paper risk, and latest backtest metrics.',
      'Click any recent backtest run or strategy row to jump straight into its full report or editor.',
      'Use Quick Actions (or press Ctrl+K) to jump directly to the Daily Scanner, Backtester, or Market Data.',
    ],
    controls: [
      {
        name: 'Quick Jump (Ctrl+K)',
        description: 'Instantly search and open any workspace, tracked ticker, or strategy from your keyboard.',
      },
      {
        name: 'Ask AI Drawer',
        description: 'Opens the context-aware AI Strategy Assistant to draft rules or review results on the current screen.',
      },
      {
        name: 'Paper Research Mode',
        description: 'Confirms live brokerage order placement is locked off — all tracking is strictly simulation and paper trading.',
      },
    ],
    nextPage: {
      id: 'market-data',
      label: 'Market Data',
      reason: 'Check your ticker universe, RS ratings, and fresh historical price bars first.',
    },
  },

  scanner: {
    id: 'scanner',
    title: 'Scanner & Paper Blotter',
    tagline: 'Screen end-of-day setups, verify risk with a checklist, and track paper trades.',
    purpose:
      'Runs all of your active strategy rules against the latest daily close for every tracked symbol, flags earnings gap risks, and lets you track forward paper trades without real money.',
    whenToUse: 'Use after market close each day to find fresh entries, check exit alerts, and trail paper stops.',
    steps: [
      'Check the Broad-Market Regime strip at the top to see whether SPY is in a bullish, choppy, or defensive trend.',
      'Click "Run End-of-Day Scan" and filter by Actionable, Entry / Watch, or a specific strategy.',
      'Enable "Hide Earnings Blackout" if you want to avoid holding through upcoming earnings gaps.',
      'Click "Stage Paper" on a setup to review the 5-point Pre-Trade Discipline Checklist before adding it to your Paper Blotter.',
      'In the Paper Blotter tab, click a stop price to trail it upward, or click "Close → Journal" to log a finished trade.',
    ],
    controls: [
      {
        name: 'Broad-Market Regime Strip',
        description: 'Shows SPY price relative to its 50-SMA, 200-SMA, and EMA 9/21 trend so you avoid buying breakouts in bear markets.',
      },
      {
        name: 'RS (SPY) Column',
        description: '1–99 Relative Strength rating comparing each ticker’s weighted 3M–12M performance against SPY. Readings of 80+ indicate market leaders.',
      },
      {
        name: 'Earnings Gap Guard',
        description: 'Flags tickers reporting earnings within your blackout window (default 5 days) where overnight gaps can bypass stop losses.',
      },
      {
        name: 'Pre-Trade Discipline Checklist',
        description: 'A 5-point confirmation dialog verifying market regime, hard stop, dollar risk, earnings clearance, and reward-to-risk before staging a paper trade.',
      },
      {
        name: 'EOD Briefing Button',
        description: 'Builds a clean Markdown summary of today’s entries and exits to copy or push to Discord, Slack, or Telegram.',
      },
      {
        name: 'Correlation Matrix Tab',
        description: 'Highlights pairs of symbols moving together (|r| >= 0.75) so you do not accidentally double up on the same risk.',
      },
    ],
    nextPage: {
      id: 'smart-money',
      label: 'Smart Money',
      reason: 'Check where crypto whales, Hyperliquid perps, and stablecoin liquidity are rotating live.',
    },
  },

  'smart-money': {
    id: 'smart-money',
    title: 'Crypto Smart Money & Copy-Trade Lab',
    tagline: 'Detect live whale & memecoin moves across 7 chains, stage paper follows, and backtest realistically.',
    purpose:
      'Monitors live smart-money signals across 7 chains (Bitcoin, Ethereum, Base, Arbitrum, BNB Chain, Solana, and Hyperliquid perps) for both major cryptos and memecoins, combining DexScreener on-chain DEX buy pressure, Hyperliquid memecoin perps, OKX Top Trader divergence, Coinbase/Kraken whale sweeps, and DeFiLlama stablecoin flows.',
    whenToUse: 'Use to spot live cross-chain whale & memecoin activity, verify whether smart-money rules actually improve historical risk-adjusted returns, and stage disciplined paper follow orders.',
    steps: [
      'Start on Live Signals and click "Scan 7 Chains Live" to detect actionable whale positions, perp squeezes, memecoin DEX breakouts, and on-chain wallet accumulation.',
      'Open Memecoins to scan live Solana, Base, Ethereum, BSC, and Arbitrum DEX pools (with liquidity rug-risk guardrails) plus Hyperliquid memecoin perps (PEPE, WIF, BONK, SHIB, FLOKI, FARTCOIN, PENGU, TRUMP, DOGE).',
      'Click "Paper Follow" on any high-conviction buy signal to log a risk-capped simulated order into your Paper Blotter (live trading remains locked off).',
      'Use Copy Backtest to run either a Zero-Lookahead A/B Smart-Money Signal Backtest (majors & memecoins) or a Delayed Wallet Copy-Trade Replay with realistic slippage, fees, and stops.',
    ],
    controls: [
      {
        name: 'Live Multi-Chain Signal Scanner',
        description: 'Scans Hyperliquid open perp positions, OKX Top Trader divergence, DexScreener memecoin breakouts, and watched wallets across 7 chains.',
      },
      {
        name: 'Memecoins Perps & DEX Scanner',
        description: 'Tracks live DEX buy/sell transaction pressure, liquidity depth guardrails, and memecoin perpetual funding/OI across Solana, Base, ETH, BSC, and Arbitrum.',
      },
      {
        name: 'Stage Paper Follow',
        description: 'Creates a risk-sized paper order with automatic 7% stop-loss and 18% target directly in the Paper Blotter so you can track forward performance safely.',
      },
      {
        name: 'Historical Smart-Money A/B Backtest',
        description: 'Syncs historical funding APR, Top Trader L/S, Taker Buy %, and multi-year DeFiLlama stablecoin supply to prove whether smart-money filters beat a Price-Only baseline.',
      },
    ],
    nextPage: {
      id: 'market-data',
      label: 'Market Data',
      reason: 'Inspect candlestick structure and technical indicators on the coins showing top smart-money conviction.',
    },
  },

  'market-data': {
    id: 'market-data',
    title: 'Market Data & Charts',
    tagline: 'Manage tickers, inspect candlestick charts, RS ratings, and earnings dates.',
    purpose:
      'Stores and validates the historical OHLCV price bars used by every backtest, optimizer, and daily scan. Also lets you inspect indicators and edit earnings calendar dates.',
    whenToUse: 'Use whenever you want to add new stocks/ETFs, pull live Yahoo or Moomoo prices, import CSV data, or update earnings dates.',
    steps: [
      'Use "Choose / Add Symbol" or click a quick-add ticker button (like + NVDA or + TQQQ) to track new symbols.',
      'Click "Yahoo Live Sync" or "Refresh from Moomoo" to fetch up-to-date daily bars into your local SQLite cache.',
      'Toggle chart overlays (EMA 9, EMA 21, SMA 50, Bollinger Bands, VWAP) to visually confirm how setups look on price.',
      'Use the Earnings Gap Guard panel at the bottom right to set or update the selected symbol’s upcoming earnings date.',
    ],
    controls: [
      {
        name: 'RS Rating in Watchlist',
        description: 'Displays each ticker’s 1–99 Relative Strength score vs. SPY right beside its symbol.',
      },
      {
        name: 'Price Adjustment Selector',
        description: 'Switch between Forward Adjusted (recommended for swing indicators), Backward Adjusted, or Unadjusted raw prices.',
      },
      {
        name: 'Dataset Integrity Diagnostics',
        description: 'Audits cached candles for missing calendar bars, duplicates, or invalid high/low values.',
      },
      {
        name: 'Earnings Gap Guard Editor',
        description: 'Set an upcoming earnings date and BMO/AMC timing for the selected ticker so the Scanner warns you automatically.',
      },
    ],
    nextPage: {
      id: 'strategies',
      label: 'Strategy Library',
      reason: 'Review or customize the swing-trading rules that run on these symbols.',
    },
  },

  strategies: {
    id: 'strategies',
    title: 'Strategy Library',
    tagline: 'Build, edit, and version-control declarative swing-trading rules.',
    purpose:
      'Holds all of your swing-trading strategies — including classic templates like Qullamaggie Breakout, Minervini VCP, Connors RSI-2, Turtle System 1, Raschke Holy Grail, and Weinstein Stage 2 — with full version history.',
    whenToUse: 'Use when creating a new strategy idea, editing entry/exit thresholds, adding scale-out rules, or comparing past versions.',
    steps: [
      'Select any strategy on the left to inspect its thesis, symbol universe, and rules.',
      'Switch between "Visual Builder" (dropdowns and numeric boxes) and "YAML Editor" (full declarative text) — both stay in sync.',
      'Add entry filters like "SPY Market above SMA period" or "Min RS Rating vs SPY", and optional Scale-Out / Breakeven stop settings.',
      'Click "Validate Schema" to verify there are no typos, enter brief change notes, and click "Save New Version".',
      'Use Version History at the bottom to inspect a line-by-line diff against any previous version.',
    ],
    controls: [
      {
        name: 'Visual Builder vs. YAML Editor',
        description: 'Edit rules with guided dropdowns in Visual mode or edit raw YAML directly; changes sync automatically.',
      },
      {
        name: 'Strategy Universe Picker',
        description: 'Choose which stocks or ETFs this strategy is designed to trade.',
      },
      {
        name: 'Scale-Out & Breakeven Stop Automation',
        description: 'Optionally trim a percentage of shares at a target R-multiple (or after N days) and automatically move the stop on the remaining runner to breakeven.',
      },
      {
        name: 'Lifecycle Status Dropdown',
        description: 'Tracks a strategy from Draft → Backtested → Validated (Gate Checked) → Paper Trading or Rejected.',
      },
      {
        name: 'Version Diff Viewer',
        description: 'Compares any saved immutable version against your current draft line by line.',
      },
    ],
    nextPage: {
      id: 'backtest',
      label: 'Backtest',
      reason: 'Simulate your strategy on historical bars with realistic fills and slippage.',
    },
  },

  backtest: {
    id: 'backtest',
    title: 'Backtest Engine',
    tagline: 'Simulate a single strategy historically with zero lookahead bias.',
    purpose:
      'Tests how a strategy would have performed across historical data using strict next-bar-open execution, realistic commissions, slippage, hard stops, scale-out trims, and benchmark comparison.',
    whenToUse: 'Run after creating or modifying a strategy to verify whether it has a positive expectancy and acceptable drawdown.',
    steps: [
      'Pick a strategy, select the symbols you want to test, and set your date range and starting capital.',
      'Click "Run Backtest" to generate the equity curve, drawdown chart, performance metrics, and trade ledger.',
      'Inspect Expectancy (R), Profit Factor, Max Drawdown, and Trade Count — avoid trusting results with too few trades.',
      'Review individual trades in the trade table (including any Partial Scale-Out exits) and export CSV if needed.',
    ],
    controls: [
      {
        name: 'Next-Bar-Open Execution',
        description: 'Signals triggered on day T close are filled at day T+1 open so backtests never peek at future prices.',
      },
      {
        name: 'Expectancy (R) & Profit Factor',
        description: 'Expectancy measures average profit per trade in units of initial risk (R). Profit Factor is gross gains divided by gross losses (aim for > 1.3).',
      },
      {
        name: 'Max Drawdown & Underwater Curve',
        description: 'Shows the worst peak-to-trough drop your account would have endured while trading the strategy.',
      },
      {
        name: 'Benchmark Overlay',
        description: 'Compares your strategy equity curve against buy-and-hold SPY over the exact same dates.',
      },
    ],
    nextPage: {
      id: 'portfolio',
      label: 'Portfolio Lab',
      reason: 'Combine multiple complementary strategies to smooth your equity curve.',
    },
  },

  portfolio: {
    id: 'portfolio',
    title: 'Portfolio Lab',
    tagline: 'Blend 2 to 6 strategies into one diversified swing-trading portfolio.',
    purpose:
      'Shows what happens when you split capital across multiple uncorrelated strategies (for example, Momentum Breakouts + Mean Reversion) instead of relying on a single style.',
    whenToUse: 'Use after backtesting individual strategies to test portfolio-level drawdown reduction and strategy correlations.',
    steps: [
      'Select 2 to 6 strategies on the left and assign capital weights (or click "Equal Weights").',
      'Toggle "Apply SPY Regime Gate" to test keeping breakout entries off when SPY is below its 200-SMA.',
      'Toggle "Apply Scale-Out + Breakeven Runner" to test trimming 50% at +1.5R and moving the runner stop to breakeven.',
      'Click "Run Portfolio Blend" and inspect Drawdown Reduction, blended Sharpe ratio, and the Strategy Correlation Matrix.',
    ],
    controls: [
      {
        name: 'Drawdown Reduction KPI',
        description: 'Compares the blended portfolio’s max drawdown against the weighted average drawdown of its individual strategies.',
      },
      {
        name: 'Global SPY Regime Gate Toggle',
        description: 'Temporarily overlays a broad-market SPY moving-average filter across the whole blend without editing each strategy’s YAML.',
      },
      {
        name: 'Global Scale-Out Runner Toggle',
        description: 'Tests automated partial profit-taking and breakeven stops across all selected strategies at once.',
      },
      {
        name: 'Strategy Correlation Matrix',
        description: 'Measures how closely daily returns of each pair of strategies move together; lower numbers (closer to 0) give stronger diversification.',
      },
    ],
    nextPage: {
      id: 'validation',
      label: 'Validation',
      reason: 'Verify out-of-sample stability and Monte Carlo robustness before paper trading.',
    },
  },

  optimization: {
    id: 'optimization',
    title: 'Parameter Optimization',
    tagline: 'Test parameter ranges safely and spot fragile overfit peaks.',
    purpose:
      'Sweeps two strategy parameters across a grid and visualizes a stability heatmap so you can choose broad, durable plateaus instead of lucky single-point spikes.',
    whenToUse: 'Use when tuning indicator thresholds or stop sizes — always look for smooth green neighborhoods, not isolated peaks.',
    steps: [
      'Select a strategy and choose the two parameters you want to test (for example, stop loss % and entry threshold).',
      'Set reasonable min/max bounds and step sizes, then click "Run Grid Optimization".',
      'Inspect the heatmap: look for clusters where neighboring cells perform consistently well (high Neighborhood Stability).',
      'Avoid picking the highest single cell if adjacent values collapse into losses.',
    ],
    controls: [
      {
        name: 'Parameter Heatmap',
        description: 'Color-coded grid of performance across every combination of your two chosen parameters.',
      },
      {
        name: 'Neighborhood Stability Score',
        description: 'Measures how well surrounding parameter combinations hold up, helping filter out curve-fitted settings.',
      },
      {
        name: 'Objective Metric Selector',
        description: 'Rank combinations by Sharpe Ratio, Profit Factor, Expectancy (R), or Calmar Ratio.',
      },
    ],
    nextPage: {
      id: 'validation',
      label: 'Validation',
      reason: 'Confirm tuned parameters still work on unseen out-of-sample data.',
    },
  },

  validation: {
    id: 'validation',
    title: 'Walk-Forward & Validation',
    tagline: 'Stress-test strategies on unseen data and check the Promotion Gate.',
    purpose:
      'Protects you from overfitting by running rolling Walk-Forward splits (with purge/embargo buffers), Monte Carlo trade-order simulations, and a strict Promotion Gate checklist.',
    whenToUse: 'Run before promoting any strategy from Backtested to Validated or Paper Trading.',
    steps: [
      'Choose a strategy and review the Walk-Forward train/test window lengths and purge/embargo bar buffers.',
      'Click "Run Validation Suite" to evaluate out-of-sample (OOS) splits and Monte Carlo drawdown percentiles.',
      'Inspect the Promotion Gate scorecard (minimum OOS trades, expectancy, max drawdown, profit factor, Sharpe).',
      'Keep the final 20% Holdout locked until you are ready for a single final confirmation check.',
    ],
    controls: [
      {
        name: 'Walk-Forward Splits',
        description: 'Tests how reliably a strategy performs across sequential unseen time periods rather than one single historical window.',
      },
      {
        name: 'Purge & Embargo Bars',
        description: 'Inserts a small gap between training and test windows so overlapping trades cannot leak information across splits.',
      },
      {
        name: 'Monte Carlo Simulation',
        description: 'Randomly reshuffles trade sequences hundreds of times to estimate worst-case (95th percentile) drawdown risk.',
      },
      {
        name: 'Locked Holdout Set',
        description: 'Reserves the most recent slice of market history untouched until final validation to prevent accidental data snooping.',
      },
    ],
    nextPage: {
      id: 'risk',
      label: 'Risk Simulator',
      reason: 'Size positions accurately and test portfolio heat and leveraged ETF gap shocks.',
    },
  },

  risk: {
    id: 'risk',
    title: 'Risk & Sizing Simulator',
    tagline: 'Calculate exact share sizes, portfolio heat, and overnight gap shocks.',
    purpose:
      'Helps you size individual trades so a stop-out only costs your planned dollar risk, monitors total open portfolio heat, and stress-tests 3× leveraged ETF overnight gaps.',
    whenToUse: 'Use before entering a manual trade or whenever sizing volatile names and leveraged ETFs like SOXL or TQQQ.',
    steps: [
      'Enter your account equity, risk per trade %, entry price, and stop price to get exact share counts.',
      'Check the Portfolio Heat gauge to confirm total open stop risk across all paper trades stays below your comfort cap (typically 4–6%).',
      'Review the Leveraged ETF Gap Stress test to see how an overnight -10% to -20% gap would affect your equity.',
    ],
    controls: [
      {
        name: 'Position Size Calculator',
        description: 'Computes exact shares = (Account Risk $) ÷ (Entry Price − Stop Price), capped by your maximum position %.',
      },
      {
        name: 'Portfolio Heat',
        description: 'Total percentage of your account at risk if every open position hit its stop loss simultaneously.',
      },
      {
        name: 'Overnight Gap Stress Test',
        description: 'Simulates adverse overnight openings where price gaps past your stop loss, especially critical for 2× and 3× ETFs.',
      },
    ],
    nextPage: {
      id: 'scanner',
      label: 'Scanner & Blotter',
      reason: 'Apply your sizing rules to today’s live end-of-day scanner setups.',
    },
  },

  journal: {
    id: 'journal',
    title: 'Trade Journal',
    tagline: 'Log trades, track R-multiples, and measure execution discipline.',
    purpose:
      'Captures closed paper or research trades along with entry/exit prices, R-multiples, emotional state, and post-trade review notes so you can spot behavioral leaks.',
    whenToUse: 'Review weekly to compare actual execution against backtested expectations and record lessons learned.',
    steps: [
      'Close positions from the Paper Blotter ("Close → Journal") to auto-fill prices and R-multiples, or click "Log Trade" manually.',
      'Tag your execution state (Disciplined, Calm, Cautious, Impatient) and write a short takeaway note.',
      'Review win rate, average R-multiple, and cumulative P&L to identify which setups and habits produce your best results.',
    ],
    controls: [
      {
        name: 'R-Multiple Tracking',
        description: 'Expresses each trade’s outcome as a multiple of initial risk (e.g., +2.4R means you made 2.4× what you risked).',
      },
      {
        name: 'Execution State Tags',
        description: 'Separates strategy edge from emotional mistakes like chasing entries or cutting winners early.',
      },
      {
        name: 'CSV Export',
        description: 'Downloads your journal history for offline spreadsheet analysis or archival.',
      },
    ],
    nextPage: {
      id: 'ai',
      label: 'AI Assistant',
      reason: 'Ask the assistant to review your recent setups or brainstorm strategy improvements.',
    },
  },

  ai: {
    id: 'ai',
    title: 'AI Strategy Assistant',
    tagline: 'Turn plain-English swing ideas into schema-valid YAML strategies.',
    purpose:
      'Helps you translate trading ideas into structured YAML rules, explain backtest trade-offs, and suggest walk-forward validation plans.',
    whenToUse: 'Use whenever you want help drafting a new strategy specification, adding filters, or interpreting complex metrics.',
    steps: [
      'Describe a swing-trading setup in plain English (e.g., "Pullback above 200-SMA with RS > 80 and 50% scale-out at 1.5R").',
      'Review the generated YAML draft and copy or apply it in Strategy Library.',
      'Always verify AI-suggested strategies in Backtest and Validation before paper trading.',
    ],
    controls: [
      {
        name: 'Workspace Context Awareness',
        description: 'Knows which screen, ticker, or strategy you are currently inspecting so answers stay relevant.',
      },
      {
        name: 'Quick Prompt Starters',
        description: 'One-click prompts for drafting rules, diagnosing drawdowns, or designing validation tests.',
      },
    ],
    nextPage: {
      id: 'settings',
      label: 'Settings',
      reason: 'Configure default capital, webhook alerts, earnings blackout days, and backups.',
    },
  },

  settings: {
    id: 'settings',
    title: 'Workspace Settings & Integrations',
    tagline: 'Configure defaults, market data feeds, EOD webhook alerts, and full backups.',
    purpose:
      'Controls workspace-wide trading defaults, Moomoo read-only data connectivity, Earnings Blackout window days, Discord/Slack/Telegram EOD alert delivery, and atomic JSON backups.',
    whenToUse: 'Visit once during setup to set your account size, risk %, blackout window, optional webhook alerts, or to export/restore backups.',
    steps: [
      'Set your Default Capital, Commission, Slippage, Risk per Trade %, and Validation Gate thresholds.',
      'Set your Earnings Blackout window (default 5 days) and optionally paste an HTTPS Discord, Slack, or Telegram webhook URL.',
      'Click "Send Test Alert" to verify webhook delivery, then click "Save Workspace Settings".',
      'Use "Export Backup JSON" regularly to save a full portable snapshot of your strategies, symbols, earnings dates, paper orders, and journal.',
    ],
    controls: [
      {
        name: 'EOD Scanner Webhook Alerts',
        description: 'Sends end-of-day scanner summaries to an approved HTTPS Discord, Slack, or Telegram webhook. Saved URLs are masked and omitted from exports.',
      },
      {
        name: 'Earnings Blackout (Days)',
        description: 'Sets how many days before an earnings date the Scanner flags a ticker with an Earnings Gap Guard warning.',
      },
      {
        name: 'Full Backup Export & Restore',
        description: 'Downloads or atomically restores strategies, version history, tracked symbols, earnings dates, paper orders, and journal trades.',
      },
      {
        name: 'Moomoo Market Data Connection',
        description: 'Configures read-only historical data access via OAuth 2.1 + PKCE or local OpenD gateway (live trading remains locked off).',
      },
    ],
    nextPage: {
      id: 'dashboard',
      label: 'Dashboard',
      reason: 'Return to your main research overview.',
    },
  },
};

export const GUIDED_TOUR_STEPS: GuidedTourStep[] = [
  {
    page: 'dashboard',
    title: '1. Command Center Overview',
    whatItDoes:
      'Your Dashboard summarizes tracked symbols, active strategies, latest backtest results, and open paper positions in one view.',
    tryNow: 'Glance at your top KPI cards — notice that Live Trading is strictly disabled so you can experiment safely.',
    tip: 'You can press Ctrl+K anytime to jump directly to any page, ticker, or strategy.',
  },
  {
    page: 'market-data',
    title: '2. Track Symbols & Check Data',
    whatItDoes:
      'Market Data manages your ticker watchlist, interactive candlestick charts, 1–99 Relative Strength (RS) ratings vs. SPY, and upcoming earnings dates.',
    tryNow: 'Click any ticker in the Tracked Symbols list to inspect its chart, RS score, and Earnings Gap Guard panel below.',
    tip: 'Use "Yahoo Live Sync" to pull fresh daily candles directly into your local database.',
  },
  {
    page: 'strategies',
    title: '3. Build or Customize Strategies',
    whatItDoes:
      'Strategy Library includes 6 classic swing-trading templates (Qullamaggie, Minervini VCP, Connors RSI-2, Turtle, Raschke, Weinstein) with Visual and YAML editing.',
    tryNow: 'Click "Visual Builder" to inspect entry rules, SPY regime filters, RS rating minimums, and Scale-Out / Breakeven stop settings.',
    tip: 'Every save creates an immutable version so you can compare diffs or roll back safely.',
  },
  {
    page: 'backtest',
    title: '4. Run Realistic Backtests',
    whatItDoes:
      'The Backtest Engine simulates your strategy using next-bar-open fills, commissions, slippage, stops, and partial scale-outs.',
    tryNow: 'Select a strategy and click "Run Backtest" to inspect its equity curve, max drawdown, expectancy (R), and trade list.',
    tip: 'Always check both Profit Factor and total trade count — a strong curve needs enough sample trades to be meaningful.',
  },
  {
    page: 'portfolio',
    title: '5. Combine Strategies in Portfolio Lab',
    whatItDoes:
      'Portfolio Lab blends 2 to 6 strategies together to test whether diversification lowers your maximum drawdown and improves risk-adjusted returns.',
    tryNow: 'Toggle the SPY Regime Gate and Scale-Out Runner switches, then inspect the Drawdown Reduction metric and Correlation Matrix.',
    tip: 'Pairing a momentum breakout strategy with a pullback mean-reversion strategy often produces low correlation.',
  },
  {
    page: 'validation',
    title: '6. Stress-Test Before Trusting Results',
    whatItDoes:
      'Validation runs Walk-Forward out-of-sample splits and Monte Carlo trade-order simulations to expose curve-fitted strategies.',
    tryNow: 'Run the validation suite on your top strategy and check whether it passes every Promotion Gate threshold.',
    tip: 'Keep the final Holdout window locked until you are completely done tuning parameters.',
  },
  {
    page: 'scanner',
    title: '7. Screen Daily & Stage Paper Trades',
    whatItDoes:
      'Scanner & Blotter evaluates every tracked ticker against your strategies after market close, checks SPY regime and earnings risk, and tracks paper orders.',
    tryNow: 'Click "Stage Paper" on any row to see the 5-point Pre-Trade Discipline Checklist, or click "EOD Briefing" to generate a Markdown summary.',
    tip: 'Enable "Hide Earnings Blackout" to filter out tickers reporting earnings within your blackout window.',
  },
  {
    page: 'journal',
    title: '8. Close the Loop in Trade Journal',
    whatItDoes:
      'Trade Journal logs closed paper trades with R-multiples, execution state tags, and notes so you can refine your trading discipline.',
    tryNow: 'Review logged R-multiples or try closing an open paper trade from the Blotter directly into the Journal.',
    tip: 'Press "?" anywhere in ApexSwing Lab to reopen this Help Guide or search the Glossary.',
  },
];

export const GLOSSARY_TERMS: GlossaryItem[] = [
  {
    term: 'Broad-Market Regime Filter (SPY Gate)',
    category: 'Workflow',
    plainEnglish:
      'Checks whether SPY (the S&P 500 ETF) is trending above its 50-SMA, 200-SMA, or EMA 9/21 before taking new long breakouts, helping avoid bear-market whipsaws.',
  },
  {
    term: 'Relative Strength (RS) Rating (1–99)',
    category: 'Indicators',
    plainEnglish:
      'An IBD-style 1–99 score comparing a ticker’s weighted 3M, 6M, 9M, and 12M return against SPY. Scores of 80+ indicate strong market leaders.',
  },
  {
    term: 'Scale-Out & Breakeven Stop',
    category: 'Risk & Sizing',
    plainEnglish:
      'Locks in partial gains by selling a set percentage of shares once price hits a profit target (e.g., +1.5R) or holding duration, then moves the stop on remaining shares to entry price.',
  },
  {
    term: 'Earnings Gap Guard / Blackout Window',
    category: 'Workflow',
    plainEnglish:
      'Flags tickers reporting earnings within N days (default 5) because post-earnings overnight gaps can jump right past a stop-loss order.',
  },
  {
    term: 'R-Multiple & Expectancy (R)',
    category: 'Risk & Sizing',
    plainEnglish:
      '1R is the dollar amount you risk from entry to initial stop. A +2.5R win earns 2.5× your risk. Expectancy (R) is your average R earned per trade over time.',
  },
  {
    term: 'Position Sizing (Fixed Risk)',
    category: 'Risk & Sizing',
    plainEnglish:
      'Calculates shares by dividing your allowed dollar risk by the distance from entry to stop so every trade risks the same small fraction of your account.',
  },
  {
    term: 'Portfolio Heat',
    category: 'Risk & Sizing',
    plainEnglish:
      'The combined percentage of your account that would be lost if every open position stopped out at the same time.',
  },
  {
    term: 'Drawdown & Underwater Curve',
    category: 'Backtesting',
    plainEnglish:
      'Measures the percentage drop from an equity peak to a subsequent trough. Smaller drawdowns are easier to stick with emotionally and recover from faster.',
  },
  {
    term: 'Profit Factor',
    category: 'Backtesting',
    plainEnglish:
      'Total gross profits divided by total gross losses. Values above 1.0 are profitable; healthy swing systems typically target 1.3 to 2.0+.',
  },
  {
    term: 'Sharpe & Sortino Ratio',
    category: 'Backtesting',
    plainEnglish:
      'Measure return earned per unit of volatility. Sortino focuses only on downside volatility, making it useful for asymmetric breakout strategies.',
  },
  {
    term: 'Next-Bar-Open Execution',
    category: 'Backtesting',
    plainEnglish:
      'When indicators trigger on today’s closing candle, the backtester enters at tomorrow’s opening price (plus slippage) to prevent lookahead bias.',
  },
  {
    term: 'Slippage (bps)',
    category: 'Backtesting',
    plainEnglish:
      'Basis points (1 bp = 0.01%) deducted from fills to simulate real-world bid/ask spread and market impact.',
  },
  {
    term: 'Walk-Forward Validation',
    category: 'Backtesting',
    plainEnglish:
      'Splits history into sequential train and unseen test windows to verify whether a strategy keeps working out-of-sample.',
  },
  {
    term: 'Purge & Embargo Bars',
    category: 'Backtesting',
    plainEnglish:
      'Small buffer gaps between train and test splits that prevent multi-day trades or rolling indicators from leaking across split boundaries.',
  },
  {
    term: 'Monte Carlo Bootstrap',
    category: 'Backtesting',
    plainEnglish:
      'Randomly resamples your trade returns hundreds of times to estimate how bad a losing streak could get under unlucky trade ordering.',
  },
  {
    term: 'VCP (Volatility Contraction Pattern)',
    category: 'Indicators',
    plainEnglish:
      'Popularized by Mark Minervini: price swings tighten progressively (low 5-day vs. 20-day range ratio) on drying volume before breaking out.',
  },
  {
    term: 'Wilder RSI(2)',
    category: 'Indicators',
    plainEnglish:
      'A fast 2-period Relative Strength Index used by Larry Connors to spot sharp short-term pullbacks (< 10) inside long-term uptrends.',
  },
  {
    term: 'ADX(14)',
    category: 'Indicators',
    plainEnglish:
      'Average Directional Index measuring trend strength regardless of direction. Readings above 25–30 confirm a strong active trend (used in Raschke’s Holy Grail).',
  },
  {
    term: 'Stoch RSI (%K / %D)',
    category: 'Indicators',
    plainEnglish:
      'Applies the Stochastic oscillator to RSI values to pinpoint oversold bounce zones (< 20) and overbought exit zones (> 80).',
  },
  {
    term: 'Donchian Channel Breakout',
    category: 'Indicators',
    plainEnglish:
      'Triggers when price closes above the highest high of the past N bars (such as 20 or 55 days), the core signal of the classic Turtle trading system.',
  },
  {
    term: 'ATR (Average True Range)',
    category: 'Indicators',
    plainEnglish:
      'Measures a stock’s typical daily price movement including gaps, used for volatility-scaled sizing and stop placement.',
  },
  {
    term: 'Paper Trading Blotter',
    category: 'Workflow',
    plainEnglish:
      'A simulated order log marked to cached daily closes where you practice staging setups, trailing stops, and closing trades into your Journal with zero real money.',
  },
];
