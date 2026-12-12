# StratLab Pro — Quantitative Strategy Research & Validation Platform

A local-first quantitative swing-trading and crypto research workspace built on **Node.js 22**, **TypeScript**, **Express**, **SQLite (`better-sqlite3`)**, and **React + Vite + Tailwind CSS**.

**Live automated order execution is not implemented and is permanently disabled.** StratLab Pro reports its real effective capability (`liveTrading.supported: false`, `liveTrading.enabled: false`) on `/api/health` and `/api/capabilities`, regardless of environment overrides.

---

## Architecture Overview

```text
+-------------------------------------------------------------------------+
| Responsive Dark-Mode Web UI (React 19 + TypeScript + Vite + Tailwind +  |
| TanStack Query + Recharts) — Canonical URL Routing (/research/*)        |
+-----------------------------------+-------------------------------------+
                                    | REST API & SSE (Bearer Token in Memory)
                                    v
+-------------------------------------------------------------------------+
| Node.js 22 API Server (server.ts -> server/app.ts, port 3000)           |
|  • Auth & RBAC (server/routes/auth.ts, scrypt + SHA-256 session tokens) |
|  • Provenance-Gated Market Data (server/routes/marketData.ts)           |
|  • Strategies, Backtests, Optimization, Validation & Durable Jobs API   |
|  • Immutable Historical Smart Money Snapshots (/api/smart-money/snapshots)|
|  • Draft-Only AI Research Adapter (Literoute / OmniRoute backend-only)  |
+-------------------+-------------------------------+---------------------+
                    |                               |
                    v                               v
+---------------------------------------+ +-------------------------------+
| Out-of-Loop Research Job Worker       | | Deterministic Quant Engine    |
| (server/jobs/worker.ts)               | | (src/quant/*)                 |
| • Atomic SQLite claim & worker leases | | • Next-bar-open execution     |
| • Heartbeat renewal & crash recovery  | | • Stop-first intra-bar rule   |
| • Safe mid-run cancel checkpoints     | | • Walk-forward + holdout gate |
+-------------------+-------------------+ +---------------+---------------+
                    |                                     |
                    v                                     v
+-------------------------------------------------------------------------+
| Local SQLite Database (./data/swing_lab.db, WAL mode)                   |
| • Users, sessions, symbols, datasets (REAL/SYNTHETIC/UNKNOWN provenance)|
| • Strategies/versions, backtests, optimizations, validations, journal   |
| • Durable `research_jobs`, immutable `smart_money_snapshots`, audit log |
+-------------------------------------------------------------------------+
```

### Cross-Platform Ownership Boundary
- **StratLab Pro (this repository):** Strategy versions, immutable provenance-tracked datasets, backtests, parameter optimization, walk-forward validation, risk simulation, research journal, paper blotter, and point-in-time historical Smart Money snapshot research.
- **Terminal (separate workspace):** Live interactive charts/replay, live market screening, and live Smart Money operational collectors/alerts. Configure `TERMINAL_WEB_URL` to enable deep-link handoffs from StratLab Pro into Terminal `/workspace`.
- **Literoute (separate AI gateway):** Model keys, routing, and provider retries. StratLab Pro calls Literoute strictly from its backend and treats all AI output as schema-validated drafts only.

---

## Local Setup & Commands

### Prerequisites
- **Node.js 22.x** (`node --version` -> `v22.x`) and **npm**

### 1. Install Dependencies
```bash
npm ci
```

### 2. Configure Environment
Copy `.env.example` to `.env` and fill in only the optional integrations you use (never commit `.env`):
```bash
cp .env.example .env
```

### 3. Run the Server & Out-of-Loop Worker
Start the integrated API + frontend server on `http://localhost:3000`:
```bash
npm run dev
```

In a second shell, run the standalone durable research job worker outside the HTTP event loop:
```bash
npm run worker
```

### 4. Production Build & Start
```bash
npm run build
NODE_ENV=production npm start
```

### 5. Typecheck & Tests
```bash
npm run lint          # TypeScript strict check (tsc --noEmit)
npm test              # Pure quant engine unit tests
npm run test:api      # Integration API tests
npm run test:all      # Full quant + S01-S09 + contract + API test suite
```

### 6. Docker
```bash
docker compose up --build
```

---

## Core REST & SSE Contracts

All protected endpoints require `Authorization: Bearer <token>` issued by `/api/auth/register` or `/api/auth/login`.

- **Health & Capabilities**: `GET /api/health`, `GET /api/capabilities`
- **Auth**: `GET /api/auth/status`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- **Datasets & Provenance**: `GET /api/symbols`, `POST /api/symbols`, `DELETE /api/symbols/:symbol`, `POST /api/data/download`, `POST /api/data/import-csv`, `GET /api/data/candles`, `GET /api/data/export-csv`
- **Strategies**: `GET /api/strategies`, `POST /api/strategies`, `GET /api/strategies/:id`, `PUT /api/strategies/:id`, `DELETE /api/strategies/:id`, `POST /api/strategies/:id/versions`, `POST /api/strategies/validate-yaml`
- **Research & Durable Jobs**: `POST /api/backtests`, `GET /api/backtests/:id`, `POST /api/optimizations`, `POST /api/validations`, `GET /api/jobs`, `POST /api/jobs`, `GET /api/jobs/:id`, `GET /api/jobs/:id/stream` (SSE), `POST /api/jobs/:id/cancel`
- **Historical Smart Money Snapshots**: `GET /api/smart-money/snapshots`, `POST /api/smart-money/snapshots/import`, `POST /api/smart-money/snapshots/import-from-terminal`, `POST /api/smart-money/snapshots/:id/backtest`
- **Risk, Paper Blotter & Journal**: `POST /api/risk/simulate`, `GET /api/paper-orders`, `GET /api/journal/trades`, `GET /api/journal/summary`
- **AI Assistant**: `GET /api/ai/providers`, `POST /api/ai/chat`, `POST /api/ai/strategy-draft`, `GET /api/ai/threads`
- **Settings & Audit**: `GET /api/settings`, `PUT /api/settings`, `GET /api/backup/export`, `GET /api/audit-logs`

---

## Security & Research Integrity Notes

- **Fail-Closed Auth**: Missing, malformed, expired, or revoked tokens return `401`. Single-user setups disable anonymous registration after first admin bootstrap; `LOCAL_NO_AUTH=true` is loopback-only and refused in production.
- **Provenance Quarantine**: Synthetic or ambiguous (`UNKNOWN`) datasets are quarantined and blocked from backtests/optimizations/validations (`422`) unless explicit demo opt-in is passed and labeled across API, UI, and exports.
- **Point-in-Time Snapshot Research**: Smart Money snapshot backtests filter strictly on `available_at <= decisionTime`, block unknown availability (`422`) and date gaps (`422`) by default, and run with zero network calls even when Terminal is offline.
- **Safe Deep-Links**: Return URLs are restricted to allowlisted app-relative paths; Terminal deep-links require `http:` / `https:` origins and epoch-second timestamps.
- **Live Trading Disabled**: No real broker order execution exists in StratLab Pro (`liveTradingEnabled: false`).
