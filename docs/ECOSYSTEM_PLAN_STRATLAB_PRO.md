# Ecosystem Development Plan — StratLab-Pro (Quant Research & Analytics)

> **Target Repository:** `g:\My Drive\project\StratLab-Pro`  
> **Role in Ecosystem:** Canonical Quantitative Research, Strategy Versioning, Backtesting, Optimization, Walk-Forward/CPCV, Portfolio Combiner, Risk Simulator, Immutable Smart Money Snapshot Backtester, and Research Trade Journal.  
> **Contract Reference:** `docs/ECOSYSTEM_CONTRACTS.md` (`v1.0.0`). **Do not modify `docs/ECOSYSTEM_CONTRACTS.md`.** If you find a gap, record it in `docs/CONTRACT_CHANGE_REQUEST.md` and keep implementing the contract as written.

---

## 0. Pre-Flight & Isolated Agent Rules

1. **Check `git status` first:** Commit or stash any local changes before starting. Re-verify audit file/line citations against `HEAD`.
2. **You cannot see or reach `terminal`, `Literouter`, or `ecosystem-shell`.** Copy fixtures from `docs/ECOSYSTEM_CONTRACTS.md` §10 into `test/fixtures/ecosystem/`.
   - **Providers** (`GET /api/signals/overlay`, `POST /api/journal/fills`, `GET /api/eco/summary`): add contract tests validating responses against §6–§7 and §10 fixtures.
   - **Consumers** (`Literouter`, `Terminal /api/export/bars`, `Smart Money snapshots`): add local mock servers replaying §10 fixtures and test success, every listed error code, timeout, and malformed body.
3. **Feature flags (default OFF):** Gate every new cross-app integration behind `ECOSYSTEM_SSO=off|optional|required`, `ECO_SIGNALS_OVERLAY=0|1`, `ECO_FILLS_INGEST=0|1`, `ECO_IMPORT_BARS=0|1`, and `ECO_SUMMARY=0|1`.
4. **Live trading is out of scope:** Keep `getEffectiveCapabilities()` reporting `liveTrading.supported: false, enabled: false`, and reject `ClosedTradeFill.source === 'live'` with `422 live_not_enabled`.

---

## 1. Critical Dependency Safeguards & Cross-App Wiring

1. **Before deleting `server/moomooService.ts`:** Move `parseOhlcvCsv` (with `# provenance_class=` comment-line handling) to `server/utils/csv.ts`, update `server/routes/marketData.ts:13,291`, and remove `incrementMoomooQuota` references.
2. **Before removing live Smart Money collectors (`src/modules/smart-money/services.ts`):** Decouple `server/services/paperMarkService.ts:2,92` from `resolveLiveCryptoPricesBatch`. Route live crypto marks to Terminal when `TERMINAL_BASE_URL` is configured, or keep a tiny standalone public spot-price fallback when offline/standalone.
3. **Retire OmniRoute Completely:** Remove all 54 `omniroute` references in `server/aiService.ts`, remove `'omniroute'` from `AIAssistantDrawer.tsx`, delete direct `gemini`/`grok`/`openrouter` transports and `@google/genai`, and wire `AIAssistantDrawer.tsx` exclusively to **Literouter** (`research-assistant`, `strategy-drafter`, `fast-research`, `/api/ai/chat/stream`, `X-App-User-Id`, `X-Request-Id`, plus single retry to `research-assistant` on `403 alias_not_allowed`).
4. **Paper Blotter Transition:**
   - When `ECO_FILLS_INGEST=0` (default), existing manual `paper_orders` blotter works unchanged.
   - When `ECO_FILLS_INGEST=1`, `POST /api/journal/fills` ingests `ClosedTradeFill[]` (idempotent on `fillId`, rejects `source: 'live'` with `422 live_not_enabled`), blotter displays synced Terminal paper trades + Live-vs-Backtest Drift analytics, and legacy manual rows remain visible tagged `source: 'manual_legacy'`.
5. **Hybrid SSO (`ECOSYSTEM_SSO=off|optional|required`) & App Switcher:**
   - Add `users.external_subject` column (unique, nullable; bootstrap admin gets `ECOSYSTEM_OWNER_SUB`). Verify `eco_session` Ed25519 JWT using Node's built-in `crypto.verify` (passing all §2.4 test vectors).
   - Keep local login + add HttpOnly session cookie + CSRF + Logout UI (navigating to `{ECOSYSTEM_SHELL_URL}/auth/logout` when SSO-signed-in).
   - Embed `<eco-app-switcher current="stratlab">` only when `ECOSYSTEM_SHELL_URL` is set; expose `GET /api/eco/summary` (`ECO_SUMMARY=1`); add `"contractVersion": "1.0.0"` to `GET /api/health`.

---

## 2. Verified Audit Findings to Fix

- **Cross-User Auth Bypasses:** `POST /api/portfolio/combine` (`tradingAndPortfolio.ts:977-985`), `POST /api/scanner/run` (`535-551`), and worker `optimization`/`validation` handlers (`executor.ts:261-446`) omit `canReadOwned`.
- **Provenance Quarantine Bypasses:** `POST /api/portfolio/combine` (`1008-1012`), `POST /api/scanner/run` (`574+`), and `GET /api/analytics/correlation` (`1272`) omit `evaluateDatasetProvenance`; `POST /api/data/import-csv` (`marketData.ts:315-328`) unconditionally marks CSVs `REAL`.
- **Quant Engine Logic Bugs:** `spec.risk.trailing_stop_pct` (`strategySchema.ts:81`) is never read in `backtester.ts`; `spec.direction: 'both'` (`51`) is treated as long-only (`backtester.ts:1082`); `OptimizationPage.tsx:112-114` regex-replaces wrong YAML keys; `executor.ts:420-440` never populates `validation_windows`.
- **Event-Loop Blocking & Unwired Worker:** `POST /api/backtests`, `/api/optimizations`, `/api/validations`, `/api/portfolio/combine`, and `/api/scanner/run` run synchronously in Express; `POST /api/jobs` has 0 callers in `src/`; `docker-compose.yml` has no `worker` service; `executor.ts:60-68` heartbeat is starved by sync backtests; `GET /api/symbols` recomputes full RS series on every request.
- **Auth UX, Hygiene & Backup:** `src/lib/api.ts:4` stores token in JS memory only (lost on refresh); no Logout UI; no CSP/`trust proxy`; Windows-incompatible `package.json:10` `"dev"`; `OptimizationPage`/`ValidationPage` lack `allowDemoData` toggle; hardcoded `2026-12-01` end dates; incomplete `ApexSwing Lab` rebrand; `/api/backup/export` omits 7 core tables & `restore` drops `owner_user_id`.

---

## 3. Benchmark-Gated Rust Strategy

- **Phase P2a (TypeScript First):** Precompute & cache indicators once per dataset across parameter sweep cells; upgrade `computeDonchian` ($O(N)$ deque) and `computeRollingVWAP`/`computeBollingerBands`/`computeStochRSI` ($O(N)$ prefix sums); run sweeps/validations off the main event loop (`worker_threads` or non-blocking chunked execution so lease heartbeats never expire).
- **Benchmark Gate:** Benchmark 8×8 daily 5y sweep + 50-symbol scan + 1,000-iter Monte Carlo. **Only proceed to Phase P2b Rust (`crates/stratlab-quant-lib` + `crates/stratlab-quant-core` via `napi-rs` `AsyncTask`)** if TypeScript exceeds target latency (`> 2s` for 8×8 daily sweep or intraday `1m`/`5m` sweeps needed).
- **Parity Spec (if Rust is triggered):** Deterministic ordered aggregation, exact integer trade count and entry/exit bar timestamps, and `<= 1e-6` relative float tolerance on metrics behind `QUANT_ENGINE=js|rust`.

---

## 4. Phased Roadmap & Acceptance Criteria

### Phase P0 — Security, Logic & Contract Fixes
- **Deliverables:** Fix `canReadOwned` & `evaluateDatasetProvenance` bypasses; move `parseOhlcvCsv` to `server/utils/csv.ts` & fix `# provenance_class=` parsing; fix `trailing_stop_pct`, `direction: 'both'`, `OptimizationPage` YAML saver, and `validation_windows`; retire OmniRoute & direct LLM transports, wire `AIAssistantDrawer` to Literouter (`X-App-User-Id`, `X-Request-Id`); fix Windows `"dev"` script, dynamic dates, HttpOnly cookie + Logout UI, `allowDemoData` toggles, and `ECOSYSTEM_SSO` Ed25519 verification.
- **Done When:** `npm run lint` and `npm run test:all` pass; §2.4 Ed25519 test vectors pass; Literouter mock tests pass for all 3 aliases + `403` fallback.

### Phase P1 — Async Worker Migration, Cutover Cleanup & Ecosystem Bridges
- **Deliverables:** Wire `BacktestPage`, `OptimizationPage`, `ValidationPage`, `PortfolioPage`, `ScannerPage` to `POST /api/jobs` + SSE; add `worker` service to `docker-compose.yml`; cache `GET /api/symbols` RS series; decouple `paperMarkService.ts` from Smart Money; flip `CollectorController` to `readOnly: true`, delete `server/moomooService.ts`, live `/api/smart-money/*` routes, and ~4k lines of dead Smart Money UI; implement `GET /api/signals/overlay`, `POST /api/journal/fills`, `GET /api/eco/summary`, and Terminal `GET /api/export/bars` importer (verifying SHA-256 `contentDigest`).
- **Done When:** `docker compose config` validates `app` + `worker`; all §10 fixture contract tests pass against local mock servers; `paperMarkService` works with Smart Money live routes removed.

### Phase P2 — Quant Performance (TS First, Benchmark-Gated Rust) & Institutional Risk
- **Deliverables:** Indicator precompute cache + $O(N)$ indicators + `worker_threads` (P2a); benchmark gate; optional `stratlab-quant-core` `napi-rs` + `stratlab-quant-lib` (P2b); volume-participation slippage, corporate actions/dividends, perp 8h funding, VaR/CVaR & beta exposure.
- **Done When:** Benchmarks recorded; if Rust built, `QUANT_ENGINE=rust` passes deterministic parity suite.

### Phase P3 — Web + Mobile UI/Chart Overhaul & CI
- **Deliverables:** `--eco-*` tokens, `lightweight-charts` candlesticks, fix `RiskSimulatorPage.tsx:337`, mobile card views/sticky tables, modal keyboard fix, PWA manifest, full `StratLab Pro` rebrand, complete `/api/backup/export` & `restore`, Playwright `375×812` tests + `.github/workflows/ci.yml`.
- **Done When:** Playwright `375×812`, `768×1024`, `1280×800` + `npm run build` pass in CI.

---

## 5. Cross-Repo Milestone Schedule
| Milestone | Focus | Owner |
| :--- | :--- | :--- |
| **M0** | Contracts frozen (`ECOSYSTEM_CONTRACTS.md` v1.0.0) + pre-flight cleanups | All 4 |
| **M1** | Literouter P0 + Shell P0 | Literouter, Shell |
| **M2** | Terminal P0/P1 + **StratLab P0/P1** | Terminal, StratLab |
| **M3** | Terminal P2c Paper OMS ↔ **StratLab `/api/journal/fills`** | Terminal, StratLab |
| **M4** | **StratLab P3** Mobile/PWA + CI green across all 4 repos | All 4 |
| **M5** | Owner runs `docker-compose.ecosystem.yml` + `smoke-ecosystem.mjs` | Owner |
