# ApexSwing Lab — Private Local-First Swing Trading Strategy Lab

A private, local-first quantitative swing-trading research workspace built for Windows desktop and mobile browsers. **Live automated trading is disabled by default**; this platform focuses strictly on historical market-data research, declarative YAML strategy versioning, event-driven backtesting, parameter stability heatmaps, walk-forward + holdout validation, portfolio risk simulation, trade journaling, and multi-provider AI research assistance.

---

## Architecture Diagram

```text
+-------------------------------------------------------------------------+
| Responsive Dark-Mode Web UI (React + TypeScript + Vite + Tailwind +     |
| TanStack Query + Recharts) — Desktop Sidebar & Mobile Bottom/Drawer Nav |
+-----------------------------------+-------------------------------------+
                                    | REST API (Bearer Token in Memory)
                                    v
+-------------------------------------------------------------------------+
| API Layer                                                               |
|  • Preview / Full-Stack Node Runtime: Express (server.ts, port 3000)    |
|  • Windows Local Python Runtime: FastAPI (backend/app/main.py, :8000)   |
+-------------+-----------------------+-----------------------+-----------+
              |                       |                       |
              v                       v                       v
+-----------------------+ +-----------------------+ +---------------------+
| MarketDataProvider    | | Deterministic Quant   | | AI Research Service |
| • MoomooProvider      | | Engine                | | • Google Gemini     |
|   (OAuth 2.1 PKCE +   | | • Next-Bar-Open Fills | | • xAI Grok          |
|    OpenD fallback)    | | • Stop-First Rule     | | • OpenRouter        |
| • YahooProvider       | | • Backtesting.py +    | | (Server-Side Keys,  |
| • CSVProvider         | |   VectorBT Adapter    | |  Draft-Only Safety) |
+-----------+-----------+ +-----------+-----------+ +---------------------+
            |                         |
            v                         v
+-------------------------------------------------------------------------+
| Local Storage (./data/)                                                 |
|  • SQLite (21 tables: users, symbols, datasets, price_bars, strategies, |
|    strategy_versions, backtest_runs/trades, optimization_runs/results,  |
|    validation_runs/windows, ai_threads/messages/usage, journal_trades,  |
|    journal_attachments, paper_orders, audit_logs, settings)             |
|  • Parquet Historical OHLCV Cache (./data/parquet/{adjustment}/{tf}/)   |
+-------------------------------------------------------------------------+
```

---

## Windows Local Setup Instructions

### Prerequisites
- Windows 10/11 with PowerShell
- Python 3.11+ (`python --version`)
- Node.js 20+ (`node --version`)

### 1. Install Dependencies
```powershell
.\scripts\install.ps1
```

### 2. Configure Local Environment Secrets
Edit `.env` (copied automatically from `.env.example`, never committed to Git):
- `GEMINI_API_KEY` — Google Gemini API key
- `XAI_API_KEY` — xAI Grok API key (optional)
- `OPENROUTER_API_KEY` — OpenRouter API key (optional)
- `MOOMOO_CLIENT_ID` — Moomoo OAuth 2.1 + PKCE client ID (optional; or run OpenD locally on `127.0.0.1:11111`)

### 3. Initialize SQLite Database & Parquet Directories
```powershell
.\scripts\init_db.ps1
```

### 4. Start Backend (`http://localhost:8000`) & Frontend (`http://localhost:5173`)
In Terminal 1:
```powershell
.\scripts\run_backend.ps1
```
In Terminal 2:
```powershell
.\scripts\run_frontend.ps1
```

Alternatively, to run the integrated all-in-one full-stack Node/Express + SQLite preview server on `http://localhost:3000`:
```powershell
npm run dev
```

### 5. Run Tests
```powershell
.\scripts\run_tests.ps1
```

---

## REST API Contract Summary

All protected endpoints require `Authorization: Bearer <token>` (issued by `/api/auth/register` or `/api/auth/login`).

- **Auth**: `GET /api/auth/status`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- **Dashboard & Settings**: `GET /api/dashboard`, `GET /api/settings`, `PUT /api/settings`, `GET /api/backup/export`, `POST /api/backup/restore`, `GET /api/audit-logs`
- **Symbols & Market Data**: `GET /api/symbols`, `POST /api/symbols`, `DELETE /api/symbols/{symbol}`, `POST /api/data/download`, `POST /api/data/import-csv`, `GET /api/data/status/{symbol}`, `GET /api/data/candles`, `GET /api/data/export-csv`
- **Strategies**: `GET /api/strategies`, `POST /api/strategies`, `GET /api/strategies/{id}`, `PUT /api/strategies/{id}`, `DELETE /api/strategies/{id}`, `POST /api/strategies/{id}/versions`, `POST /api/strategies/{id}/duplicate`, `POST /api/strategies/validate-yaml`
- **Research Engines**: `POST /api/backtests`, `GET /api/backtests/{id}`, `GET /api/backtests/{id}/trades`, `POST /api/optimizations`, `GET /api/optimizations/{id}`, `POST /api/validations`, `GET /api/validations/{id}`, `POST /api/strategies/{id}/approve-validation`
- **Risk & Paper Positions**: `POST /api/risk/simulate`, `GET /api/risk/position-size`, `GET /api/risk/portfolio`, `GET /api/paper-orders`
- **Trade Journal**: `GET /api/journal/trades`, `POST /api/journal/trades`, `PUT /api/journal/trades/{id}`, `DELETE /api/journal/trades/{id}`, `POST /api/journal/import`, `GET /api/journal/summary`
- **AI Assistant**: `GET /api/ai/providers`, `POST /api/ai/chat`, `POST /api/ai/strategy-draft`, `GET /api/ai/threads`, `GET /api/ai/threads/{id}`
- **Moomoo Integration**: `GET /api/moomoo/status`, `POST /api/moomoo/connect`, `POST /api/moomoo/disconnect`, `GET /api/moomoo/quota`

---

## Security Notes

- **Password Hashing**: Local accounts use salted `scrypt` (Node runtime) / `Argon2id` (Python runtime) with constant-time comparison. No default or hardcoded passwords are seeded; first launch presents an inline local admin account setup flow.
- **Session Handling**: Bearer session tokens are hashed (`SHA-256`) before storage in SQLite and kept strictly in React memory on the client (never written to `localStorage` or `sessionStorage`).
- **Secrets Isolation**: AI provider API keys and Moomoo OAuth tokens are read strictly from server environment variables / server memory and never returned to frontend responses or logs.
- **Live Trading Lock**: `LIVE_TRADING_ENABLED=false` is enforced across API and domain layers.
- **SQL & CSV Hygiene**: All SQLite queries use parameterized bindings; CSV exports neutralize formula injection (`=`, `+`, `-`, `@`).

---

## Implemented Features & Known Limitations

### Implemented
- Full 10-page responsive dark-mode web app (Dashboard, Market Data, Strategy Library, Backtest, Optimization, Validation, Risk Simulator, Trade Journal, AI Assistant drawer + page, Settings).
- Preloaded default symbols (`SOXL`, `SOXS`, `QQQ`, `SPY`, `TSLA`) with daily/intraday cache, Candlestick + EMA/SMA/BB/VWAP + Volume + MACD + Stoch RSI charts, and OHLCV integrity checks.
- Event-driven next-bar-open backtesting engine with stop-first intra-bar resolution, commissions/slippage, monthly returns, regime breakdown, and reproducibility hashing.
- 2D Parameter Optimization Heatmap with 3×3 neighborhood plateau stability scoring and explicit overfitting warnings.
- Walk-Forward Validation (rolling/anchored, purge/embargo) with locked Final Holdout, cost stress tests, Monte Carlo 200-run trade reshuffling, and gated Strategy Validation approval.
- Multi-provider AI assistant (Gemini, Grok, OpenRouter) with thread persistence, token/cost/latency tracking, and schema-validated Draft YAML extraction.
- Python FastAPI + SQLAlchemy (21 tables) + Alembic + Backtesting.py/VectorBT adapter + Parquet cache + Windows PowerShell scripts.

### Known Limitations
- Live Moomoo historical K-line fetching requires user-supplied Moomoo OAuth 2.1 client credentials or a locally running OpenD gateway on Windows; otherwise the app operates seamlessly on its local deterministic OHLCV cache and CSV/Yahoo fallback.
- VectorBT parallel portfolio sweep adapter is defined as an interface (`BacktestEngineAdapter`) ready for drop-in extension beyond the initial single-strategy Backtesting.py / event-driven engine.
- Journal screenshot attachments store metadata/file references; binary image upload storage can be added in a subsequent release.
