/**
 * Portable Crypto & Memecoin Smart Money Module — Main Entry Point
 *
 * Copy the entire `src/modules/smart-money/` folder into any TypeScript/Node/React project.
 * Zero host-app imports; all types, multi-chain fetchers, backtester, storage adapters,
 * Express router, and React UI widgets are self-contained inside this folder.
 */
export * from './types.ts';
export * from './utils.ts';
export * from './signals.ts';
export {
  DEFAULT_SMART_MONEY_COINS,
  MEMECOIN_PERP_COINS,
  buildExplorerUrl,
  detectLiveSmartMoneySignals,
  fetchHistoricalSmartMoneySeries,
  fetchMemecoinDexPulse,
  fetchMemecoinRadar,
  fetchOnChainFlows,
  fetchSmartMoneyRadar,
  fetchWalletHistoricalEvents,
  fetchWalletLiveActivity,
  fetchWhaleTape,
  getLiveSpotUsdPrices,
  isValidWalletAddress,
  resolveLiveCryptoPricesBatch,
  type LiveCryptoPriceQuote,
} from './services.ts';
export {
  runSmartMoneySignalBacktest,
  runWalletCopyReplayBacktest,
} from './backtester.ts';
export * from './storage.ts';
export * from './collectorControl.ts';
export * from './expressRouter.ts';
export * from './terminalReadRouter.ts';
export * from './transfer.ts';
