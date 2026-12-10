# Portable Crypto & Memecoin Smart Money Module

This entire directory (`src/modules/smart-money/`) is **100% self-contained** with **zero imports outside this folder**. You can copy-paste it directly into any Node.js, Express, Next.js, Fastify, or React project.

## Folder Contents

| File | Purpose | Runtime |
| --- | --- | --- |
| `types.ts` | Shared TypeScript interfaces (Radar, Memecoins, Whale Tape, Wallets, Signals, Backtest, `SmartMoneyStorageAdapter`) | Node & Browser |
| `utils.ts` | Pure math indicators, sub-penny price precision (`priceDecimals` / `roundPrice`), formatters, CSV export, default fetcher | Node & Browser |
| `services.ts` | Zero-key live data fetchers across 7 chains + DexScreener memecoins + Hyperliquid/OKX/Coinbase/Kraken/DeFiLlama + live mark-price resolver (`resolveLiveCryptoPricesBatch`) | Node 18+ (native `fetch`) |
| `backtester.ts` | Pure zero-lookahead Smart Money Signal A/B Backtester & Delayed Wallet Copy-Trade Replay engine | Node & Browser |
| `storage.ts` | `InMemorySmartMoneyStorage` (zero DB setup) + `createSqliteSmartMoneyStorage(db)` (`better-sqlite3` adapter) | Node |
| `expressRouter.ts` | Drop-in Express router (`createSmartMoneyRouter`) exposing all `/api/smart-money/*` routes | Express 4/5 + Zod |
| `ui/SmartMoneyWidget.tsx` | Full React Smart Money dashboard (`Live Signals`, `Memecoins`, `Live Radar`, `Whale Wallets`, `Copy Backtest`, `Tape & Flows`) | React 18/19 + Tailwind + React Query |
| `ui/SmartMoneyBacktestWidget.tsx` | Standalone Copy-Trade Backtest UI panel | React 18/19 + Tailwind + Recharts |

---

## Quick Start in Another Project

### 1. Backend (Express — 2 lines, zero database needed)
```ts
import express from 'express';
import { createSmartMoneyRouter } from './modules/smart-money';

const app = express();
app.use(express.json());

// Uses built-in InMemorySmartMoneyStorage + live Coinbase 1D bars out of the box:
app.use('/api/smart-money', createSmartMoneyRouter());

app.listen(4000);
```

### 2. Backend with SQLite / PostgreSQL / Custom DB
Implement `SmartMoneyStorageAdapter` (from `types.ts`) or use the built-in `createSqliteSmartMoneyStorage(db)`:
```ts
import { createSmartMoneyRouter, createSqliteSmartMoneyStorage } from './modules/smart-money';

app.use(
  '/api/smart-money',
  createSmartMoneyRouter({
    storage: createSqliteSmartMoneyStorage(mySqliteDb),
    loadPriceBars: (symbol) => myDbLoadDailyBars(symbol),
  })
);
```

### 3. Headless / Next.js App Router / Cron Bot (No Express needed)
Call the live fetchers and backtester directly in any route handler or script:
```ts
import {
  fetchSmartMoneyRadar,
  fetchMemecoinRadar,
  detectLiveSmartMoneySignals,
  resolveLiveCryptoPricesBatch,
  runSmartMoneySignalBacktest,
  DEFAULT_SEED_WALLETS,
} from './modules/smart-money';

const memecoins = await fetchMemecoinRadar('solana', '');
const liveMarks = await resolveLiveCryptoPricesBatch(['LINK-USD', 'PEPE-USD', 'BTC-USD']);
```

### 4. Frontend (React + Tailwind + TanStack Query)
```tsx
import { SmartMoneyWidget } from './modules/smart-money/ui/SmartMoneyWidget';

export function MySmartMoneyPage() {
  return (
    <SmartMoneyWidget
      apiBase="/api/smart-money"
      onOpenSymbolChart={(symbol) => router.push(`/chart/${symbol}`)}
      onStageOrder={async (order) => {
        const res = await fetch('/api/my-paper-orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(order),
        });
        return res.json();
      }}
    />
  );
}
```

## Peer Dependencies
- **Server / Core**: `express`, `zod` (core `services.ts` and `backtester.ts` require **zero** npm dependencies on Node 18+).
- **UI Widgets**: `react`, `@tanstack/react-query`, `lucide-react`, `recharts`, and Tailwind CSS.
