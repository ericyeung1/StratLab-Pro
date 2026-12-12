# StratLab Pro (`ApexSwing Lab`) — Source Inventory (S00)

Date: 2026-12-11
Stage: **S00 — Read-Only Codebase Inventory (No Code Changed)**
Baseline SHA: `7b7cecc9d6d946c727f1563a8ca50d16817b1e1f` *(Note: workspace arrived with no `.git` history; initialized local git baseline at this commit to track per-stage branches and SHAs cleanly.)*

---

## 1. Runtime, Toolchain & Scripts

- **Node.js**: `v22.23.5` (native TypeScript execution supported for `.ts` imports with explicit extensions)
- **npm**: `10.9.9`
- **Package Name / Version**: `react-example@0.0.0` (`"type": "module"`, no `"engines"` field, `bun.lock` also present)
- **Key Dependencies**: React `19.0.1`, Vite `8.3.0` (`vite v8.4.1` resolved), Express `4.21.2`, `better-sqlite3@13.2.0`, `zod@4.6.7`, `@tanstack/react-query@5.108.5`, `@google/genai@3.7.0`, `js-yaml@5.5.0`, `tsx@4.21.0`, `typescript@7.0.2`
- **Package Scripts (`package.json`)**:
  - `dev`: `tsx server.ts`
  - `start`: `node server.ts`
  - `build`: `vite build`
  - `preview`: `vite preview`
  - `clean`: `rm -rf dist server.js`
  - `lint`: `tsc --noEmit`
  - `test`: `tsx --test src/quant/engine.test.ts`
  - `test:api`: `node --test scripts/api.test.ts`
  - *(Note: `scripts/api.contract.test.ts` exists and passes via `node --test scripts/api.contract.test.ts`, not wired into `npm test`.)*
- **Feature Pages (`src/pages/`)**: `DashboardPage`, `ScannerPage` (includes Paper Blotter & Correlation tabs), `SmartMoneyPage` (wraps portable `SmartMoneyWidget`), `MarketDataPage`, `StrategyLibraryPage`, `BacktestPage`, `PortfolioPage`, `OptimizationPage`, `ValidationPage`, `RiskSimulatorPage`, `TradeJournalPage`, `SettingsPage`.
- **Auth UI (`src/components/AuthGate.tsx`)**: Present on disk with first-run setup & login form, **NOT mounted** in `src/App.tsx`.

---

## 2. Verification of Prior Plan Findings

| Plan Finding | Status | Current Code Evidence |
|---|---|---|
| `requireAuth` falls back to default admin when token missing/invalid | **PARTIALLY REMEDIATED / CONFIRMED GAPS** | `server.ts:178-209` now returns `401` unless `LOCAL_NO_AUTH=true`. However: (1) `LOCAL_NO_AUTH=true` is NOT refused when `NODE_ENV=production` (no production guard, no startup warning, no Origin/Host guard); (2) no object-level ownership or role checks exist on any resource; (3) `src/App.tsx` does not mount `AuthGate`. |
| Anonymous registration allowed when `single_user_mode` is off | **NOT PRESENT (remediated prior to S00) / PARTIAL GAP** | `server/routes/auth.ts:67-79` requires `caller.role === 'admin'` when `count > 0`, AND rejects when `single_user_mode` is on. Remaining gap: `COUNT(*)` + `INSERT` is not inside a SQLite transaction (TOCTOU bootstrap race), and `single_user_mode` check happens after role check rather than explicitly locking single-user workspaces. |
| Object-level access checks on strategies, runs, datasets, settings, exports | **CONFIRMED** | Zero `owner_user_id` columns on `strategies`, `backtest_runs`, `optimization_runs`, `validation_runs`, `journal_trades`, `paper_orders`, `ai_threads`, `datasets`; zero ownership/role checks on reads, mutations, backups, or exports. |
| Synthetic bars generated silently and labelled as real providers | **CONFIRMED** | `server/db.ts:547-548` (`loadPriceBars`) silently calls `generateHistoricalBars` and labels it `'Local Cache (Moomoo Ready)'`. `server/db.ts:572-573,641-646` (`seedInitialData`) labels generated bars `'Moomoo Cache (Seed)'` / `'Crypto 24/7 Cache (Seed)'`. `server.ts:447-448,497-527` still call `generateHistoricalBars` (relabeled `'SYNTHETIC (...)'` pre-S00, but no provenance schema, no quarantine, no backtest block). |
| Monolithic `server.ts` (~142–157 KB) with no app factory | **CONFIRMED** | `server.ts` is 3,646 lines with 60+ routes, middleware, jobs, and `app.listen` coupled in one file. Only `/api/auth` (`server/routes/auth.ts`) and `/api/smart-money` (`src/modules/smart-money/expressRouter.ts`) are extracted. |
| In-memory job registry; cancellation flag unused | **CONFIRMED** | `jobs` Map in `server.ts` lives in process memory; `cancelled` flag is never polled during synchronous backtest/optimization/validation runs. |
| `LIVE_TRADING_ENABLED` hardcoded `false` | **CONFIRMED (by design)** | `/api/health` and `/api/dashboard` return `liveTradingEnabled: false`. No real broker execution code exists; effective live-trading capability is `false`. |
| Docs/scripts drift (`backend/` FastAPI port 8000, `sqlite:///`) | **CONFIRMED** | `README.md`, `.env.example`, and `scripts/*.ps1` reference port 8000 / FastAPI `backend/` which does not exist. |
| Direct AI provider calls in `server/aiService.ts`; `grok` vs `groq` | **CONFIRMED** | `server/aiService.ts` calls `omniroute` (default, OpenAI-compatible), `gemini` (`@google/genai`), `grok` (xAI `https://api.x.ai/v1/chat/completions` — NOT Groq), and `openrouter`. |
| Literoute staging URL, auth keys, and alias registry | **CANNOT DETERMINE** | External repository (`Literoute`) is not visible in this workspace; no Literoute staging endpoint or key is configured. Step 4 (S04) remains blocked on Literoute staging readiness. |
| Risk, Journal, and Paper Blotter modules exist (simulated only) | **CONFIRMED** | All three exist in `server.ts` + `server/db.ts` (`journal_trades`, `paper_orders`, `simulatePortfolioRisk`); all are research/simulation only with zero live order routing. |

---

## 3. Complete HTTP Route Inventory

### 3.1 `server.ts` (Main App)

| Method | Path | Auth Class | Rate Limit | Notes |
|---|---|---|---|---|
| `GET` | `/api/health` | Public | None | DB check (`SELECT 1`), uptime, `liveTradingEnabled: false` |
| `USE` | `/api/auth` | Mounted Router | Per-route | Delegates to `server/routes/auth.ts` |
| `GET` | `/api/dashboard` | `requireAuth` | None | Dashboard KPIs, symbols, recent runs, SPY regime, live-marked paper orders |
| `GET` | `/api/symbols` | `requireAuth` | None | Lists tracked symbols + dataset metadata |
| `POST` | `/api/symbols` | `requireAuth` | None | Adds symbol; **currently generates synthetic bars** |
| `DELETE` | `/api/symbols/:symbol` | `requireAuth` | None | Soft-deletes symbol (`is_deleted = 1`) |
| `POST` | `/api/data/download` | `requireAuth` | `data` (40/min) | Fetches Yahoo/Crypto or **falls back to synthetic bars** |
| `POST` | `/api/data/import-csv` | `requireAuth` | None | Parses & stores user-uploaded OHLCV CSV |
| `GET` | `/api/data/status/:symbol` | `requireAuth` | None | Dataset coverage, warnings, corporate actions |
| `GET` | `/api/data/candles` | `requireAuth` | None | Returns OHLCV candles + indicators (calls `loadPriceBars`) |
| `GET` | `/api/data/export-csv` | `requireAuth` | None | Exports OHLCV CSV (calls `loadPriceBars`) |
| `POST` | `/api/strategies/validate-yaml` | `requireAuth` | None | Validates strategy YAML against Zod schema |
| `GET` | `/api/strategies` | `requireAuth` | None | Lists non-archived strategies + latest versions/runs |
| `GET` | `/api/strategies/:id` | `requireAuth` | None | Single strategy detail + versions + backtest runs |
| `POST` | `/api/strategies` | `requireAuth` | None | Creates strategy + version 1 |
| `PUT` | `/api/strategies/:id` | `requireAuth` | None | Updates strategy metadata / status |
| `POST` | `/api/strategies/:id/versions` | `requireAuth` | None | Appends immutable strategy version |
| `POST` | `/api/strategies/:id/duplicate` | `requireAuth` | None | Clones strategy + latest YAML |
| `DELETE` | `/api/strategies/:id` | `requireAuth` | None | Archives strategy (`is_archived = 1`) |
| `GET` | `/api/backtests` | `requireAuth` | None | Lists saved backtest runs |
| `POST` | `/api/backtests` | `requireAuth` | None | Runs deterministic quant backtest & stores run + trades |
| `GET` | `/api/backtests/:id` | `requireAuth` | None | Full backtest run detail |
| `GET` | `/api/backtests/:id/trades` | `requireAuth` | None | Trades list or CSV export (`?format=csv`) |
| `GET` | `/api/optimizations` | `requireAuth` | None | Lists saved optimization runs |
| `POST` | `/api/optimizations` | `requireAuth` | None | Runs 2D parameter grid optimization |
| `GET` | `/api/optimizations/:id` | `requireAuth` | None | Single optimization run + heatmap cells |
| `GET` | `/api/validations` | `requireAuth` | None | Lists saved walk-forward validation runs |
| `POST` | `/api/validations` | `requireAuth` | None | Runs walk-forward + holdout validation |
| `GET` | `/api/validations/:id` | `requireAuth` | None | Single validation run + windows |
| `POST` | `/api/strategies/:id/approve-validation` | `requireAuth` | None | Promotes strategy status to `Validated` |
| `GET` | `/api/jobs` | `requireAuth` | None | Lists in-memory jobs |
| `POST` | `/api/jobs/:id/cancel` | `requireAuth` | None | Marks in-memory job `cancelled` |
| `POST` | `/api/risk/simulate` | `requireAuth` | None | Position sizing & leveraged/crypto flash-crash stress sim |
| `GET` | `/api/risk/position-size` | `requireAuth` | None | Quick position sizing query |
| `GET` | `/api/risk/portfolio` | `requireAuth` | None | Open paper positions enriched with live mark prices |
| `GET` | `/api/journal/trades` | `requireAuth` | None | Lists trade journal entries |
| `GET` | `/api/journal/summary` | `requireAuth` | None | Journal KPIs & mistake breakdown |
| `POST` | `/api/journal/trades` | `requireAuth` | None | Creates journal entry |
| `PUT` | `/api/journal/trades/:id` | `requireAuth` | None | Updates journal entry |
| `DELETE` | `/api/journal/trades/:id` | `requireAuth` | None | Soft-deletes journal entry |
| `POST` | `/api/journal/import` | `requireAuth` | None | Bulk CSV journal import |
| `POST` | `/api/scanner/run` | `requireAuth` | None | Evaluates active strategies on latest cached bars |
| `GET` | `/api/earnings` | `requireAuth` | None | Lists earnings calendar rows |
| `POST` | `/api/earnings` | `requireAuth` | None | Upserts earnings calendar row |
| `DELETE` | `/api/earnings/:symbol` | `requireAuth` | None | Deletes earnings row |
| `POST` | `/api/portfolio/combine` | `requireAuth` | None | Multi-strategy portfolio blend + correlation matrix |
| `GET` | `/api/paper-orders` | `requireAuth` | None | Lists paper orders with live auto-synced marks |
| `POST` | `/api/paper-orders/sync-marks` | `requireAuth` | `paper-sync` (30/min) | Forces live mark sync for open paper positions |
| `POST` | `/api/paper-orders` | `requireAuth` | None | Stages new paper position |
| `PATCH` | `/api/paper-orders/:id` | `requireAuth` | None | Updates stop/target/shares/mark |
| `POST` | `/api/paper-orders/:id/close-to-journal` | `requireAuth` | None | Closes paper order and writes journal entry |
| `DELETE` | `/api/paper-orders/:id` | `requireAuth` | None | Deletes paper order |
| `GET` | `/api/analytics/correlation` | `requireAuth` | None | Pairwise return correlation matrix |
| `GET` | `/api/ai/providers` | `requireAuth` | None | Lists AI providers + live OmniRoute probe |
| `POST` | `/api/ai/omniroute/test` | `requireAuth` | `ai_probe` (20/min) | Probes configured OmniRoute container |
| `GET` | `/api/ai/threads` | `requireAuth` | None | Lists AI chat threads |
| `GET` | `/api/ai/threads/:id` | `requireAuth` | None | Returns thread + messages |
| `DELETE` | `/api/ai/threads/:id` | `requireAuth` | None | Deletes AI thread |
| `POST` | `/api/ai/chat` | `requireAuth` | `ai` (25/min) | Invokes configured AI provider with research context |
| `POST` | `/api/ai/strategy-draft` | `requireAuth` | `ai` (20/min) | Invokes AI provider in YAML draft mode |
| `GET` | `/api/moomoo/status` | `requireAuth` | None | Moomoo OAuth/OpenD status + loopback TCP probe |
| `POST` | `/api/moomoo/connect` | `requireAuth` | None | Configures Moomoo connection + starts PKCE |
| `POST` | `/api/moomoo/disconnect` | `requireAuth` | None | Clears in-memory token and disconnects |
| `GET` | `/api/moomoo/quota` | `requireAuth` | None | Returns Moomoo quota counters |
| `GET` | `/api/settings` | `requireAuth` | None | Returns workspace settings + DB stats + AI usage |
| `PUT` | `/api/settings` | `requireAuth` | None | Updates workspace settings (webhook URL validated) |
| `POST` | `/api/alerts/webhook/test` | `requireAuth` | None | Sends test payload to validated webhook URL |
| `POST` | `/api/alerts/webhook/send-scan` | `requireAuth` | None | Formats/sends EOD scan briefing |
| `GET` | `/api/backup/export` | `requireAuth` | None | Exports workspace JSON backup (strips `webhook_url`) |
| `POST` | `/api/backup/restore` | `requireAuth` | None | Restores workspace JSON backup into SQLite |
| `GET` | `/api/audit-logs` | `requireAuth` | None | Returns latest 40 audit log rows |
| `USE` | `/api/smart-money` | `requireAuth` | Mounted Router | Delegates to `createSmartMoneyRouter` |

### 3.2 `server/routes/auth.ts` (Mounted at `/api/auth`)

| Method | Path | Auth Class | Rate Limit | Notes |
|---|---|---|---|---|
| `GET` | `/api/auth/status` | Public | None | `hasUsers`, `singleUserMode`, `envPasscodeConfigured` |
| `POST` | `/api/auth/register` | Public (if 0 users) / Admin (if >0 users) | `auth` (20/min) | Creates admin (first user) or researcher |
| `POST` | `/api/auth/login` | Public | `auth` (30/min) | Verifies scrypt hash or `LOCAL_ADMIN_PASSCODE` |
| `POST` | `/api/auth/logout` | `requireAuth` | None | Deletes session token hash from `sessions` |
| `GET` | `/api/auth/me` | `requireAuth` | None | Returns authenticated `{ user }` |

### 3.3 `src/modules/smart-money/expressRouter.ts` (Mounted at `/api/smart-money`, wrapped by `requireAuth`)

| Method | Path | Auth Class | Rate Limit | Notes |
|---|---|---|---|---|
| `GET` | `/api/smart-money/radar` | `requireAuth` | `smart-money` (60/min) | Live Hyperliquid/Binance/OKX derivatives radar |
| `GET` | `/api/smart-money/memecoins` | `requireAuth` | `smart-money` (60/min) | Live memecoin perp + DexScreener multi-chain DEX radar |
| `GET` | `/api/smart-money/whale-tape` | `requireAuth` | `smart-money` (90/min) | Live large-print spot whale tape |
| `GET` | `/api/smart-money/flows` | `requireAuth` | `smart-money` (45/min) | Live DeFiLlama chain TVL & stablecoin flows |
| `GET` | `/api/smart-money/wallets` | `requireAuth` | None | Lists tracked wallets |
| `POST` | `/api/smart-money/wallets` | `requireAuth` | `smart-money` (30/min) | Adds tracked wallet (7 chains validated) |
| `PATCH` | `/api/smart-money/wallets/:id` | `requireAuth` | None | Updates wallet label/category/notes |
| `DELETE` | `/api/smart-money/wallets/:id` | `requireAuth` | None | Deletes tracked wallet |
| `GET` | `/api/smart-money/wallets/:id/activity` | `requireAuth` | `smart-money` (60/min) | Fetches live wallet balance, transfers & Hyperliquid perps |
| `POST` | `/api/smart-money/wallets/refresh-all` | `requireAuth` | `smart-money` (20/min) | Refreshes all tracked wallets in batches of 3 |
| `GET` | `/api/smart-money/signals` | `requireAuth` | None | Lists persisted live signals |
| `POST` | `/api/smart-money/signals/detect` | `requireAuth` | `smart-money` (25/min) | On-demand multi-chain signal scan + DB upsert |
| `POST` | `/api/smart-money/history/sync` | `requireAuth` | `smart-money` (25/min) | Syncs historical funding/LS/stablecoin series |
| `POST` | `/api/smart-money/backtest/signal` | `requireAuth` | `smart-money` (30/min) | Mode A: zero-lookahead Smart Money A/B backtest |
| `POST` | `/api/smart-money/backtest/wallet-copy` | `requireAuth` | `smart-money` (25/min) | Mode B: wallet copy-trade latency replay |

---

## 4. SQLite Database Inventory (`data/swing_lab.db`)

Total tables: **26** (WAL mode, `foreign_keys = ON`).

| Table | Current Rows | Foreign Keys | Per-User Ownership? |
|---|---:|---|---|
| `users` | 0 | — | Primary user table |
| `sessions` | 0 | `user_id -> users(id) CASCADE` | Yes (`user_id`) |
| `settings` | 1 | — (singleton `id = 1`) | Global workspace |
| `symbols` | 18 | — | None |
| `datasets` | 22 | — | None (no provenance columns yet) |
| `price_bars` | 53,858 | — | None |
| `corporate_actions` | 2 | — | None |
| `strategies` | 18 | — | **None** |
| `strategy_versions` | 18 | `strategy_id -> strategies(id) CASCADE` | `created_by` string only |
| `backtest_runs` | 17 | `strategy_id`, `strategy_version_id` | **None** |
| `backtest_trades` | 1,345 | `backtest_run_id -> backtest_runs(id) CASCADE` | Indirect via run |
| `optimization_runs` | 0 | `strategy_id`, `strategy_version_id` | **None** |
| `optimization_results` | 0 | `optimization_run_id -> optimization_runs(id) CASCADE` | Indirect via run |
| `validation_runs` | 0 | `strategy_id`, `strategy_version_id` | **None** |
| `validation_windows` | 0 | `validation_run_id -> validation_runs(id) CASCADE` | Indirect via run |
| `ai_threads` | 0 | — | **None** |
| `ai_messages` | 0 | `thread_id -> ai_threads(id) CASCADE` | Indirect via thread |
| `ai_usage` | 0 | `thread_id -> ai_threads(id) SET NULL` | None |
| `journal_trades` | 4 | — | **None** |
| `journal_attachments` | 0 | `journal_trade_id -> journal_trades(id) CASCADE` | Indirect via trade |
| `paper_orders` | 2 | — | **None** |
| `audit_logs` | 8 | — | `actor` string |
| `moomoo_connections` | 1 | — (singleton `id = 1`) | Global |
| `earnings_calendar` | 8 | — | Global |
| `smart_money_wallets` | 10 | — | **None** |
| `smart_money_history` | 0 | — | Global by `(symbol, date)` |
| `smart_money_signals` | 0 | — | **None** |

---

## 5. Every Synthetic Data Generation Path

| Location | Trigger | Current Provider Label | Risk |
|---|---|---|---|
| `server/db.ts:547-548` | `loadPriceBars()` when 0 rows exist for `(symbol, timeframe, adjustment)` | `'Local Cache (Moomoo Ready)'` | **Critical**: silently fabricates bars during backtest, candle view, or CSV export and disguises them as Moomoo cache |
| `server/db.ts:572-573` | `seedInitialData()` for 5 default ETFs/equities (`SOXL`, `SOXS`, `QQQ`, `SPY`, `TSLA`) | `'Moomoo Cache (Seed)'` | **Critical**: disguises seeded synthetic bars as Moomoo cache |
| `server/db.ts:641-646` | `seedInitialData()` -> `ensureSymbolReady()` for famous strategy universes | `'Crypto 24/7 Cache (Seed)'` / `'Moomoo Cache (Seed)'` | **Critical**: populates synthetic bars for 13+ additional symbols |
| `server.ts:447-448` | `POST /api/symbols` on adding a new ticker | `'SYNTHETIC (generated demo data)'` | **High**: implicit synthetic generation on symbol creation |
| `server.ts:497-527` | `POST /api/data/download` on provider failure or `provider === 'moomoo'` | `'SYNTHETIC (fallback after provider failure)'` / `'SYNTHETIC (generated demo data)'` | **High**: real provider failure silently falls back to synthetic bars instead of returning `503` unavailable |
| `src/quant/marketDataGenerator.ts:157` | Deterministic PRNG bar generator itself | N/A (library) | Retain for explicit demo mode & unit tests only |

### Current Datasets in `data/swing_lab.db` (All 22 Ambiguous / Synthetic)
- `Local Cache (Moomoo Ready)`: **15 datasets** (`AAPL`, `MSFT`, `IWM`, `BTC-USD` x2, `ETH-USD` x2, `SOL-USD` x2, `AVAX-USD` x2, `LINK-USD`, `DOGE-USD`, `XRP-USD`, `SUI-USD`)
- `Moomoo Cache`: **2 datasets** (`NVDA`, `TQQQ`)
- `Moomoo Cache (Seed)`: **5 datasets** (`SOXL`, `SOXS`, `QQQ`, `SPY`, `TSLA`)
- **Affected `backtest_runs`**: **17** existing seeded runs were computed over these unverified/synthetic datasets.

---

## 6. Every AI Provider Call

All AI calls live in `server/aiService.ts` and are invoked only from `server.ts` (`/api/ai/providers`, `/api/ai/omniroute/test`, `/api/ai/chat`, `/api/ai/strategy-draft`):
1. **`omniroute`** (default): `GET ${OMNIROUTE_BASE_URL}/models` (`probeOmniRoute`), `POST ${OMNIROUTE_BASE_URL}/chat/completions` (`invokeAIProvider`). Defaults to `http://127.0.0.1:20128/v1`.
2. **`gemini`**: `@google/genai` `ai.models.generateContent` using `GEMINI_API_KEY` (`gemini-4-hydrogen`, `gemini-3.1-flash-lite`).
3. **`grok`**: `POST https://api.x.ai/v1/chat/completions` using `XAI_API_KEY` (xAI Grok, distinct from Groq).
4. **`openrouter`**: `POST https://openrouter.ai/api/v1/chat/completions` using `OPENROUTER_API_KEY`.

**Literoute Readiness**: `CANNOT DETERMINE` — no Literoute staging URL, service key, or alias contract exists in this checkout. Step 4 (S04) is blocked until Literoute staging exists.

---

## 7. Smart Money Collectors, Timers & Scope

- **Location**: Self-contained portable module at `src/modules/smart-money/` (0 external host-app imports).
- **Server-side background collectors/timers**: **NONE** (`setInterval` is absent from all server files; only per-request `AbortController` timeouts exist).
- **On-demand collection triggers**:
  - `POST /api/smart-money/signals/detect`
  - `POST /api/smart-money/wallets/refresh-all`
  - `POST /api/smart-money/history/sync`
- **Client-side polling**: `SmartMoneyWidget.tsx` uses TanStack Query `refetchInterval` (off by default, user-selectable `pollIntervalMs`).
- **Tables**: `smart_money_wallets` (10 rows), `smart_money_history` (0 rows), `smart_money_signals` (0 rows).
- **Transfer Gaps (addressed in S05)**:
  - Missing `available_at` and `revision` columns on signals/history/wallets.
  - Pure signal scoring/calculation functions are co-located with HTTP fetchers inside `src/modules/smart-money/services.ts`.
  - No collector stop-and-drain fence flag.
  - No dedicated allowlisted Terminal read API or service-token auth seam.
  - No idempotent export/import, reconciliation report, or reverse-delta importer tooling.

---

## 8. Baseline Test & Build Results (S00 — Actually Executed)

| Command | Result | Details |
|---|---|---|
| `npm run lint` (`tsc --noEmit`) | **PASS** (exit 0) | 0 TypeScript errors |
| `npm test` (`tsx --test src/quant/engine.test.ts`) | **PASS** (exit 0) | 15/15 unit tests passed |
| `node --test scripts/api.contract.test.ts` | **PASS** (exit 0) | 4/4 contract tests passed; baseline SPY reproducibility hash: `e27bea3f` |
| `npm run test:api` (`node --test scripts/api.test.ts`) | **PASS** (exit 0) | 11/11 API integration tests passed |
| `npm run build` (`vite build`) | **PASS** (exit 0) | Built `dist/` in 1.05s (2,337 modules) |
