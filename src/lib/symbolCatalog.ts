export interface CatalogSymbol {
  symbol: string;
  name: string;
  asset_class: 'Equity' | 'Index ETF' | 'Leveraged ETF' | 'Sector ETF' | 'Crypto';
  leverage_factor: number;
  category: string;
}

export const POPULAR_SYMBOL_CATALOG: CatalogSymbol[] = [
  // Leveraged ETFs
  { symbol: 'SOXL', name: 'Direxion Daily Semiconductor Bull 3X', asset_class: 'Leveraged ETF', leverage_factor: 3, category: 'Leveraged' },
  { symbol: 'SOXS', name: 'Direxion Daily Semiconductor Bear 3X', asset_class: 'Leveraged ETF', leverage_factor: 3, category: 'Leveraged' },
  { symbol: 'TQQQ', name: 'ProShares UltraPro QQQ 3X Bull', asset_class: 'Leveraged ETF', leverage_factor: 3, category: 'Leveraged' },
  { symbol: 'SQQQ', name: 'ProShares UltraPro Short QQQ 3X Bear', asset_class: 'Leveraged ETF', leverage_factor: 3, category: 'Leveraged' },
  { symbol: 'UPRO', name: 'ProShares UltraPro S&P 500 3X Bull', asset_class: 'Leveraged ETF', leverage_factor: 3, category: 'Leveraged' },
  { symbol: 'SPXU', name: 'ProShares UltraPro Short S&P 500 3X', asset_class: 'Leveraged ETF', leverage_factor: 3, category: 'Leveraged' },
  { symbol: 'TNA', name: 'Direxion Daily Small Cap Bull 3X', asset_class: 'Leveraged ETF', leverage_factor: 3, category: 'Leveraged' },
  { symbol: 'LABU', name: 'Direxion Daily S&P Biotech Bull 3X', asset_class: 'Leveraged ETF', leverage_factor: 3, category: 'Leveraged' },
  { symbol: 'NVDL', name: 'GraniteShares 2x Long NVDA Daily ETF', asset_class: 'Leveraged ETF', leverage_factor: 2, category: 'Leveraged' },
  { symbol: 'TSLL', name: 'Direxion Daily TSLA Bull 2X Shares', asset_class: 'Leveraged ETF', leverage_factor: 2, category: 'Leveraged' },

  // Index & Sector ETFs
  { symbol: 'QQQ', name: 'Invesco QQQ Trust (Nasdaq-100)', asset_class: 'Index ETF', leverage_factor: 1, category: 'Index ETF' },
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', asset_class: 'Index ETF', leverage_factor: 1, category: 'Index ETF' },
  { symbol: 'IWM', name: 'iShares Russell 2000 ETF', asset_class: 'Index ETF', leverage_factor: 1, category: 'Index ETF' },
  { symbol: 'DIA', name: 'SPDR Dow Jones Industrial Average ETF', asset_class: 'Index ETF', leverage_factor: 1, category: 'Index ETF' },
  { symbol: 'SMH', name: 'VanEck Semiconductor ETF', asset_class: 'Sector ETF', leverage_factor: 1, category: 'Sector ETF' },
  { symbol: 'XLK', name: 'Technology Select Sector SPDR Fund', asset_class: 'Sector ETF', leverage_factor: 1, category: 'Sector ETF' },
  { symbol: 'XLF', name: 'Financial Select Sector SPDR Fund', asset_class: 'Sector ETF', leverage_factor: 1, category: 'Sector ETF' },
  { symbol: 'XLE', name: 'Energy Select Sector SPDR Fund', asset_class: 'Sector ETF', leverage_factor: 1, category: 'Sector ETF' },
  { symbol: 'GLD', name: 'SPDR Gold Shares', asset_class: 'Sector ETF', leverage_factor: 1, category: 'Commodity' },
  { symbol: 'TLT', name: 'iShares 20+ Year Treasury Bond ETF', asset_class: 'Index ETF', leverage_factor: 1, category: 'Rates' },
  { symbol: 'ARKK', name: 'ARK Innovation ETF', asset_class: 'Sector ETF', leverage_factor: 1, category: 'Growth ETF' },

  // Active Swing Equities
  { symbol: 'NVDA', name: 'NVIDIA Corporation', asset_class: 'Equity', leverage_factor: 1, category: 'Semiconductors' },
  { symbol: 'TSLA', name: 'Tesla, Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Auto / AI' },
  { symbol: 'AMD', name: 'Advanced Micro Devices, Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Semiconductors' },
  { symbol: 'AAPL', name: 'Apple Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Mega-Cap Tech' },
  { symbol: 'MSFT', name: 'Microsoft Corporation', asset_class: 'Equity', leverage_factor: 1, category: 'Mega-Cap Tech' },
  { symbol: 'META', name: 'Meta Platforms, Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Mega-Cap Tech' },
  { symbol: 'AMZN', name: 'Amazon.com, Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Mega-Cap Tech' },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Mega-Cap Tech' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Semiconductors' },
  { symbol: 'NFLX', name: 'Netflix, Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Tech / Media' },
  { symbol: 'PLTR', name: 'Palantir Technologies Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Software / AI' },
  { symbol: 'COIN', name: 'Coinbase Global, Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Fintech' },
  { symbol: 'MSTR', name: 'Strategy (MicroStrategy) Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'High-Beta' },
  { symbol: 'MU', name: 'Micron Technology, Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Semiconductors' },
  { symbol: 'ARM', name: 'Arm Holdings plc', asset_class: 'Equity', leverage_factor: 1, category: 'Semiconductors' },
  { symbol: 'CRWD', name: 'CrowdStrike Holdings, Inc.', asset_class: 'Equity', leverage_factor: 1, category: 'Cybersecurity' },

  // Cryptocurrencies (24/7 Spot)
  { symbol: 'BTC-USD', name: 'Bitcoin (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'ETH-USD', name: 'Ethereum (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'SOL-USD', name: 'Solana (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'BNB-USD', name: 'BNB (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'XRP-USD', name: 'XRP (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'DOGE-USD', name: 'Dogecoin (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'AVAX-USD', name: 'Avalanche (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'LINK-USD', name: 'Chainlink (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'ADA-USD', name: 'Cardano (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'SUI-USD', name: 'Sui (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'LTC-USD', name: 'Litecoin (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
  { symbol: 'DOT-USD', name: 'Polkadot (Spot USD)', asset_class: 'Crypto', leverage_factor: 1, category: 'Crypto' },
];

export function findCatalogSymbol(ticker: string): CatalogSymbol | undefined {
  const upper = ticker.trim().toUpperCase();
  return POPULAR_SYMBOL_CATALOG.find((c) => c.symbol === upper);
}
