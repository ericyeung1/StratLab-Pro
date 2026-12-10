# StratLab Pro Review, Refactor and Integration Plan

Status: proposal. Written 2026-12-10.

## 1. Summary

StratLab Pro is already TypeScript, so there is no language migration. The work is to make the research results trustworthy, split the 157 KB `server.ts`, close a login bypass, and expose clean interfaces for the other platforms (Terminal and Literouter).

Scope of the review: `package.json`, `.env.example`, `README.md`, `server.ts` (first part, truncated), `server/aiService.ts`, `server/yahooService.ts`, `server/smartMoneyService.ts` (now a shim), `src/App.tsx`, `src/quant/marketDataGenerator.ts`, `src/modules/smart-money/README.md` and `expressRouter.ts`, `scripts/run_backend.ps1` and directory listings. `server/db.ts`, the quant engine, the rest of `server.ts` and the page components were not read in full. No tests were run.

## 2. Review findings

### Strengths

- Request bodies are validated with Zod, and SQL uses parameterized statements.
- Session tokens are stored hashed. Writes go to an audit log. Auth routes are rate limited.
- CSV export neutralizes formula injection (`csvCell`).
- Backtest runs store a `reproducibility_hash`, which is the key tool for safe refactoring.
- Live trading is disabled by design. The AI system prompt forbids invented numbers and trade advice.
- The UI lazy-loads pages and has an error boundary, a command palette and a guided tour.
- Smart Money is now a portable module under `src/modules/smart-money/` and is mounted through `createSmartMoneyRouter`.

### Issues

| Severity | Area | Observation |
|---|---|---|
| Critical | Authentication | `requireAuth` calls `next()` as user `{ id: 1, username: 'local', role: 'admin' }` when no valid bearer token is present. Every protected route is open to any caller |
| Critical | Research data | `POST /api/data/download` with the default provider `moomoo` calls `generateHistoricalBars` and stores the result labelled `MoomooProvider (Cached)`. `POST /api/symbols` also generates bars for 2019 to 2026. `marketDataGenerator.ts` produces seeded random prices from hard-coded profiles (for example SPY starts at 310). Backtests can run on synthetic data that looks like provider data |
| High | Registration | `POST /api/auth/register` needs no login. When `single_user_mode` is off, anyone can create an account |
| High | Structure | `server.ts` is about 157 KB. Auth, jobs, rate limiting, SQL, dashboard, data, strategies, backtests and AI are all in one file |
| Medium | CI and tests | No `.github` folder. `npm test` runs only `src/quant/engine.test.ts`. `scripts/api.test.ts` runs separately |
| Medium | Docs drift | `README.md`, `scripts/*.ps1` and `.env.example` describe a FastAPI `backend/` on port 8000. That folder does not exist. `DATABASE_URL` uses a Python style `sqlite:///` string |
| Medium | Jobs | The job registry is in memory. The download job is marked complete inside the request. I did not see the `cancelled` flag checked in the code I read |
| Medium | Flags | `/api/health` and the dashboard return a constant `liveTradingEnabled: false` instead of reading `LIVE_TRADING_ENABLED` |
| Medium | Dates | Defaults hard-code `2026-12-01` as the end date in the schema and the generator |
| Low | Package | Name `react-example`, version `0.0.0`, no `engines`. `start` uses `node server.ts` while `dev` uses `tsx`. `@types/*` packages sit in `dependencies`. Both `bun.lock` and npm scripts exist |
| Low | HTTP hardening | Only `nosniff` and `Referrer-Policy` headers. No CSP. The in-memory rate limiter keys on `req.ip`, which is wrong behind a proxy |
| Low | AI | Provider code overlaps with Terminal. StratLab uses `grok` and Terminal uses `groq` |

## 3. Plan

### Rules to avoid breaking anything

- Behavior fixes and structural refactors go in separate pull requests.
- Keep every route path and response shape until the versioned API exists.
- Every refactor pull request must pass: `tsc --noEmit`, all tests, an API snapshot diff, and identical `reproducibility_hash` values for a fixed set of backtests.
- Tag a git release and back up the SQLite file before each phase.

### Phase 0: stop-the-bleeding fixes

1. Authentication: return 401 when the token is missing or invalid. If a no-login local mode is wanted, make it explicit (`LOCAL_NO_AUTH=true`), bind the server to `127.0.0.1`, and log a startup warning.
2. Registration: require an existing admin session, or disable registration once an account exists.
3. Synthetic data: add `is_synthetic` to datasets and label generated data `SYNTHETIC`, never as a provider. Block backtests, optimization and validation on synthetic datasets unless demo mode is on. Show a visible banner.
4. Health: read `LIVE_TRADING_ENABLED` instead of a constant.
5. Add CI: type check, all tests, and the API tests, on the pinned Node version.
6. Fix `README.md`, `scripts/*.ps1` and `.env.example` to match the Node server. Remove the FastAPI references or restore the folder.
7. Fix `package.json`: real name, `engines`, one package manager, `@types/*` in devDependencies. Use the same runtime for `dev` and `start`.

### Phase 1: characterization tests

Extend `scripts/api.test.ts` into golden snapshots of every route using a fixed seeded database. Record `reproducibility_hash` values for a set of strategies. Add a route and method table test.

### Phase 2: split `server.ts`

Target layout: `app.ts` (middleware and wiring), `routes/` (one file per area: auth, dashboard, symbols, data, strategies, backtests, optimization, validation, risk, journal, paper, ai, smartMoney, settings), `repositories/` (SQL), `services/`. Move one router per pull request and keep paths unchanged.

### Phase 3: contracts

Put shared types and Zod schemas in one package (instrument, dataset, bar, strategy, backtest run). Generate an OpenAPI file. Add `/api/v1/*` as aliases. Never remove the old paths.

### Phase 4: data layer

- Define a `MarketDataProvider` interface for Yahoo, Moomoo, Coinbase and CSV.
- Give each dataset an identity: provider, session scope, adjustment, timezone, retrieval time, revision hash, synthetic flag.
- Use epoch or Z-suffixed timestamps. Replace the fixed UTC-hour 4H grouping in `yahooService.ts` with exchange-calendar aware grouping.
- Share fixtures with Terminal so both platforms produce the same bars.

### Phase 5: jobs

Move backtests, optimization and validation into worker threads or a queue. Persist status, progress and results. Make cancellation real.

### Phase 6: toolchain

Pin Node 24 LTS. Enable `erasableSyntaxOnly` so `node server.ts` keeps working. Add Vitest. Consider Express 5 later, not now.

### Phase 7: front end

Keep React, Vite and TanStack Query. Replace state-based navigation with URL routes so a refresh keeps the selected strategy, run or symbol. Reuse one shared AI assistant component.

## 4. Integration plan

| Surface | Plan |
|---|---|
| API | `/api/v1` plus an OpenAPI file and a generated typed client |
| Auth | Per-app service tokens. Never the local-admin fallback |
| Terminal charts | Open charts through Terminal's embed bridge (`?embed=1&s=SYMBOL&tf=1h`) instead of the local Market Data page. Use an origin allowlist on both sides |
| Smart Money | Keep the module portable. Mount it through a small module registry instead of editing `server.ts` |
| AI | Replace `aiService.ts` provider branches with a shared gateway client for Literouter. Keep the strategy YAML prompt and extraction |
| Events | Add a server-sent events stream for job progress and new signals |
| Deep links | `/research/backtests/:id`, `/research/strategies/:id` |

## 5. What not to do

- Do not rewrite the quant engine while splitting the server.
- Do not change any backtest result silently. A changed hash must be explained.
- Do not delete synthetic data support. Keep it as an explicit demo mode.
- Do not move storage to another database until the repositories layer exists.

## 6. Open decisions

- Whether StratLab stays single-user and local, or becomes multi-user.
- Whether the original FastAPI backend should be restored or the references removed.
- Whether Smart Money keeps its own SQLite file or shares the main one.
