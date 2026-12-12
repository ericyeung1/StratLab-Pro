# Smart Money Module Inventory (Stage S05)

**Generated on branch:** `stage/s05-smart-money-transfer`  
**Base `main` SHA:** `32df463f1b54ebe652b5dd4b598b195ba5a68408`  
**Scope:** Full verification of the portable Smart Money module (`src/modules/smart-money/`), its SQLite tables (`server/db.ts`), Express mounting (`server/app.ts`), collectors/timers, wallets, alerts, tenant scope, and migration readiness for Terminal handoff.

---

## 1. Module File Inventory (`src/modules/smart-money/`)

| File | Responsibility | Host-App Imports |
|---|---|---|
| `src/modules/smart-money/index.ts` | Public barrel export for portable module | None (verified) |
| `src/modules/smart-money/types.ts` | Shared TypeScript interfaces for radar, memecoins, wallets, signals, history, backtester, storage | None (verified) |
| `src/modules/smart-money/utils.ts` | Pure math/indicator series, memecoin classifier, formatting, CSV sanitization, default fetcher | None (verified) |
| `src/modules/smart-money/services.ts` | Live upstream fetchers (Hyperliquid, OKX, Coinbase, Kraken, DeFiLlama, Mempool, Blockscout, EVM/SOL RPCs, DexScreener) **+ inline signal scoring (`computeSmartScore`, `scoreDexMemecoin`, signal builders)** | None (verified) |
| `src/modules/smart-money/backtester.ts` | Pure historical Smart Money signal backtester & wallet copy-trade replay engine | None (verified) |
| `src/modules/smart-money/storage.ts` | `InMemorySmartMoneyStorage`, `createSqliteSmartMoneyStorage(db)`, `DEFAULT_SEED_WALLETS` | None (verified) |
| `src/modules/smart-money/expressRouter.ts` | Express router factory `createSmartMoneyRouter(options)` mounting all `/api/smart-money/*` endpoints | None (verified) |
| `src/modules/smart-money/ui/*` | Portable React UI components (`SmartMoneyPage.tsx` wrapper imports these) | None (verified) |

**Host mounting (`server/app.ts:132-155`):**
- Mounted at `/api/smart-money` behind `requireAuth`.
- Uses `createSqliteSmartMoneyStorage(db)` backed by `data/swing_lab.db`.
- Supplies `loadPriceBars`, `onRefreshSpotBars`, `onAudit`, and `rateLimitMiddleware`.

---

## 2. Database Tables, Constraints & Current Row Counts (`data/swing_lab.db`)

### `smart_money_wallets` (current rows: `10`)
- Columns: `id` (PK), `label`, `chain`, `address`, `category`, `notes`, `last_native_balance`, `prev_native_balance`, `last_usd_value`, `prev_usd_value`, `hyperliquid_equity_usd`, `open_perp_count`, `net_flow_label`, `provider`, `last_checked_at`, `created_at`
- Constraints: `UNIQUE(chain, address)`
- Indexes: `idx_smart_wallets_chain(chain)`
- **Pre-S05 Gaps:** Missing `available_at`, `revision`, `owner_user_id`.

### `smart_money_signals` (current rows: `0`)
- Columns: `id` (PK), `signal_key`, `chain`, `symbol`, `wallet_id` (logical FK to `smart_money_wallets.id`, nullable, no DB-level `REFERENCES` constraint), `wallet_label`, `action`, `direction`, `notional_usd`, `reference_price`, `confidence_score`, `rationale`, `tx_hash`, `detected_at`
- Constraints: `UNIQUE(signal_key)`
- Indexes: `idx_smart_signals_detected(detected_at DESC)`
- **Pre-S05 Gaps:** Missing `available_at`, `revision`, `owner_user_id`. Note that `detected_at` for on-chain transfers is set to `topTransfer.timestamp` (event time) rather than system observation/availability time (`available_at`).

### `smart_money_history` (current rows: `0`)
- Columns: `id` (PK), `symbol`, `date`, `funding_apr_pct`, `top_trader_ls`, `crowd_ls`, `taker_buy_pct`, `stablecoin_supply_usd`, `stablecoin_7d_flow_usd`, `source`, `updated_at`
- Constraints: `UNIQUE(symbol, date)`
- Indexes: `idx_smart_history_sym_date(symbol, date)`
- **Pre-S05 Gaps:** Missing `available_at`, `revision`, `owner_user_id`.

---

## 3. Seeded Wallets & Current Workspace Wallets

- `src/modules/smart-money/storage.ts` defines `9` `DEFAULT_SEED_WALLETS` (used by `InMemorySmartMoneyStorage`).
- `server/db.ts` (`seedInitialData`) seeds `10` wallets into `data/swing_lab.db` across 7 chains:
  1. `id=1` Bitfinex Cold Reserve (`BTC`)
  2. `id=2` Binance Cold BTC Vault (`BTC`)
  3. `id=3` U.S. Gov Seized BTC Reserve (`BTC`)
  4. `id=4` Vitalik Buterin (`ETH`)
  5. `id=5` Binance 14 Hot Wallet (`ETH`)
  6. `id=6` Hyperliquid HLP Liquidity Vault (`HYPERLIQUID`)
  7. `id=7` Binance SOL Hot Wallet (`SOL`)
  8. `id=8` Coinbase Base Hot Reserve (`BASE`)
  9. `id=9` Binance Arbitrum Hot Wallet (`ARB`)
  10. `id=10` Binance BSC Hot Reserve (`BSC`)
- All 10 seeded rows currently have `last_checked_at = NULL`.

---

## 4. Collectors, Timers & External Upstream Providers

- **Background Timers / Daemons:** **NOT PRESENT** — verified zero `setInterval`, `setTimeout` polling loops, or cron schedulers anywhere in `server/` or `src/modules/smart-money/`.
- **Request-Triggered Collector Entrypoints (all write to SQLite):**
  1. `POST /api/smart-money/wallets/refresh-all` — polls all watched wallets and calls `storage.saveWalletSnapshot(...)`.
  2. `GET /api/smart-money/wallets/:id/activity` — inspects one wallet live and calls `storage.saveWalletSnapshot(...)`.
  3. `POST /api/smart-money/signals/detect` — scans derivatives radar, DEX memecoins, and watched wallets, then calls `storage.upsertSignals(...)`.
  4. `POST /api/smart-money/history/sync` — fetches daily funding/L-S/taker/stablecoin history and calls `storage.upsertHistory(...)` + `onRefreshSpotBars(...)`.
  5. `POST /api/smart-money/backtest/signal` — auto-triggers `syncHistory(...)` when `forceSync=true` or fewer than 30 history rows exist.
  6. `POST /api/smart-money/wallets` (`syncNow=true`) — creates wallet and optionally fetches/saves initial live snapshot.
- **External Zero-Key Public Providers (no secrets stored in Smart Money):**
  - Hyperliquid (`https://api.hyperliquid.xyz/info`)
  - OKX Rubik (`https://www.okx.com/api/v5/rubik/...`, `/api/v5/public/funding-rate-history`)
  - Coinbase Exchange (`https://api.exchange.coinbase.com/products/...`)
  - Kraken (`https://api.kraken.com/0/public/Trades`)
  - DeFiLlama (`https://api.llama.fi/...`, `https://stablecoins.llama.fi/...`)
  - Mempool.space / Blockstream (`https://mempool.space/api/...`, `https://blockstream.info/api/...`)
  - Blockscout v2 (`https://eth.blockscout.com/api/v2/...`)
  - Public EVM RPCs (`https://mainnet.base.org`, `https://arb1.arbitrum.io/rpc`, `https://bsc-dataseed.binance.org`)
  - Solana Mainnet RPC (`https://api.mainnet-beta.solana.com`)
  - DexScreener (`https://api.dexscreener.com/...`)

---

## 5. Alerts & Delivery State

- **Smart Money Outbound Alerts / Subscriptions / Delivery Ledger:** **NOT PRESENT**.
- Signals are stored in `smart_money_signals` and queried via `GET /api/smart-money/signals`. There is no Smart Money alert subscription table, webhook dispatcher, or notification delivery ledger in this module. (The app-level `settings.webhook_url` is not wired to Smart Money signal detection.)

---

## 6. Tenant / Ownership Scope & Migration Policy

- **Current Scope:** Global single-workspace tables (no `owner_user_id` column).
- **S05 Policy:**
  - Add nullable `owner_user_id INTEGER` column to `smart_money_wallets`, `smart_money_signals`, and `smart_money_history`.
  - Existing/legacy rows retain `owner_user_id = NULL` (shared/unattributed workspace scope). **Never** migrate unknown ownership to user `1` or a default admin.
  - Per-user ownership mapping during Terminal cutover preserves explicit `owner_user_id` values (`null` stays `null`).

---

## 7. Point-in-Time (`available_at`) & `revision` Limitations

- Pre-S05 rows in `smart_money_wallets`, `smart_money_signals`, and `smart_money_history` never recorded when the observation became available to the system.
- **Strict S05 Rule:**
  - Add nullable `available_at TEXT` and `revision INTEGER NOT NULL DEFAULT 1` to all 3 tables.
  - **Do NOT backfill `available_at` on legacy rows** from `detected_at`, `date`, `last_checked_at`, or migration time — leave `available_at = NULL` so downstream historical backtests know availability was unrecorded.
  - Newly observed/saved rows record `available_at` as RFC3339 UTC observation time, and every subsequent update increments `revision = revision + 1`.

---

## 8. Endpoint Classification (Terminal vs. StratLab)

| Endpoint | Role | Target Owner |
|---|---|---|
| `GET /api/smart-money/radar` | Live derivatives radar | Terminal |
| `GET /api/smart-money/memecoins` | Live memecoin perp + DEX radar | Terminal |
| `GET /api/smart-money/whale-tape` | Live spot whale tape | Terminal |
| `GET /api/smart-money/flows` | Live DeFiLlama capital flows | Terminal |
| `GET/POST/PATCH/DELETE /api/smart-money/wallets*` | Live watched wallet CRUD + refresh | Terminal |
| `GET /api/smart-money/signals`, `POST /api/smart-money/signals/detect` | Live signal store & collector | Terminal |
| `POST /api/smart-money/history/sync` | Historical collector sync | Terminal (snapshot export to StratLab) |
| `POST /api/smart-money/backtest/signal` | Historical signal backtest | StratLab (on immutable snapshots) |
| `POST /api/smart-money/backtest/wallet-copy` | Wallet copy-trade replay backtest | StratLab (on immutable snapshots) |
| `GET /api/smart-money/admin/collector/*` & `POST .../stop|start` *(S05)* | Sole-writer drain/fence controls | StratLab Ops (admin only) |
| `GET /api/smart-money/terminal-read/*` *(S05)* | Allowlisted read-only API for Terminal shadow-read | Temporary bridge (dedicated bearer token) |
