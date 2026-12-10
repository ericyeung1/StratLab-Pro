import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus, Search, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { findCatalogSymbol, POPULAR_SYMBOL_CATALOG, type CatalogSymbol } from '../lib/symbolCatalog';
import { isCryptoSymbol } from '../quant/cryptoUtils';

export interface TrackedSymbolItem {
  symbol: string;
  name: string;
  asset_class: 'Equity' | 'Index ETF' | 'Leveraged ETF' | 'Sector ETF' | 'Crypto';
  leverage_factor: number;
  bar_count?: number;
}

interface MultiSymbolSelectorProps {
  selectedSymbols: string[];
  onChange: (symbols: string[]) => void;
  label?: string;
}

/**
 * Multi-symbol selector with inline tracked toggles plus a searchable dropdown
 * that lets users pick from 35+ popular stocks/ETFs or add any custom ticker on the fly.
 */
export function MultiSymbolSelector({
  selectedSymbols,
  onChange,
  label = 'Symbols:',
}: MultiSymbolSelectorProps) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const symbolsQuery = useQuery({
    queryKey: ['symbols'],
    queryFn: () => apiFetch<{ symbols: TrackedSymbolItem[] }>('/api/symbols'),
  });

  const tracked = symbolsQuery.data?.symbols ?? [];
  const trackedSet = useMemo(() => new Set(tracked.map((s) => s.symbol)), [tracked]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const addSymbolMutation = useMutation({
    mutationFn: (item: {
      symbol: string;
      name?: string;
      asset_class?: CatalogSymbol['asset_class'];
      leverage_factor?: number;
    }) =>
      apiFetch<{ symbol: string }>('/api/symbols', {
        method: 'POST',
        body: JSON.stringify({
          symbol: item.symbol.toUpperCase(),
          name: item.name,
          asset_class: item.asset_class ?? (isCryptoSymbol(item.symbol) ? 'Crypto' : 'Equity'),
          leverage_factor: item.leverage_factor ?? 1,
        }),
      }),
    onSuccess: (res) => {
      setErrorMsg(null);
      qc.invalidateQueries({ queryKey: ['symbols'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      if (!selectedSymbols.includes(res.symbol)) {
        onChange([...selectedSymbols, res.symbol]);
      }
      setQuery('');
      setOpen(false);
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to add symbol.');
    },
  });

  const toggleSymbol = (sym: string) => {
    if (selectedSymbols.includes(sym)) {
      if (selectedSymbols.length > 1) {
        onChange(selectedSymbols.filter((s) => s !== sym));
      }
    } else {
      onChange([...selectedSymbols, sym]);
    }
  };

  const handleChooseFromDropdown = (item: CatalogSymbol) => {
    if (trackedSet.has(item.symbol)) {
      if (!selectedSymbols.includes(item.symbol)) {
        onChange([...selectedSymbols, item.symbol]);
      }
      setQuery('');
      setOpen(false);
    } else {
      addSymbolMutation.mutate(item);
    }
  };

  const normalizedQuery = query.trim().toUpperCase();
  const isCustomTickerValid =
    normalizedQuery.length >= 1 &&
    normalizedQuery.length <= 16 &&
    /^[A-Z0-9.-]+$/.test(normalizedQuery);

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return POPULAR_SYMBOL_CATALOG;
    return POPULAR_SYMBOL_CATALOG.filter(
      (item) =>
        item.symbol.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.asset_class.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
    );
  }, [query]);

  const exactCatalogMatch = findCatalogSymbol(normalizedQuery);

  // Union of tracked symbols + any currently selected symbols (in case strategy references another ticker)
  const displayedTickers = useMemo(() => {
    const list = new Set<string>(tracked.map((t) => t.symbol));
    for (const s of selectedSymbols) list.add(s);
    return Array.from(list).sort();
  }, [tracked, selectedSymbols]);

  return (
    <div ref={containerRef} className="relative flex flex-wrap items-center gap-2">
      <span className="text-xs text-slate-400 mr-0.5">{label}</span>

      {displayedTickers.map((sym) => {
        const active = selectedSymbols.includes(sym);
        return (
          <button
            key={sym}
            type="button"
            onClick={() => toggleSymbol(sym)}
            className={`h-8 px-3 rounded-md font-mono text-xs cursor-pointer transition-colors ${
              active
                ? 'bg-blue-600 text-white font-medium'
                : 'bg-[#0B0F17] border border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
          >
            {sym}
          </button>
        );
      })}

      {/* Add / Choose Other Symbol Trigger */}
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setErrorMsg(null);
        }}
        className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md bg-[#0B0F17] hover:bg-slate-800 border border-dashed border-slate-600 text-xs text-blue-300 font-medium cursor-pointer transition-colors whitespace-nowrap"
      >
        <Plus className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Other Symbol</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Choose or add trading symbol"
          className="absolute left-0 top-full mt-2 z-40 w-[min(22rem,calc(100vw-2rem))] sm:w-96 max-w-[calc(100vw-2rem)] rounded-xl bg-[#111827] border border-slate-700 shadow-2xl overflow-hidden"
        >
          <div className="p-2.5 border-b border-slate-800 flex items-center gap-2">
            <Search className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setErrorMsg(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (exactCatalogMatch) {
                    handleChooseFromDropdown(exactCatalogMatch);
                  } else if (isCustomTickerValid) {
                    addSymbolMutation.mutate({ symbol: normalizedQuery });
                  }
                }
              }}
              placeholder="Search ticker or type custom (e.g. BTC-USD, SOL-USD, NVDA)..."
              aria-label="Search or enter symbol ticker"
              className="flex-1 bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear symbol search"
                className="p-1 text-slate-500 hover:text-slate-300 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="px-3 py-2 text-xs text-red-300 bg-red-950/40 border-b border-red-900/50">
              {errorMsg}
            </div>
          )}

          {/* Custom ticker option if user typed a valid ticker not in catalog */}
          {isCustomTickerValid && !exactCatalogMatch && !trackedSet.has(normalizedQuery) && (
            <button
              type="button"
              disabled={addSymbolMutation.isPending}
              onClick={() => addSymbolMutation.mutate({ symbol: normalizedQuery })}
              className="w-full px-3 py-2.5 text-left flex items-center justify-between gap-2 bg-blue-600/15 hover:bg-blue-600/25 border-b border-slate-800 cursor-pointer transition-colors"
            >
              <div>
                <p className="text-xs font-mono font-semibold text-blue-300">
                  + Add & Select "{normalizedQuery}"
                </p>
                <p className="text-[11px] text-slate-400">
                  Cache daily OHLCV bars and include in universe
                </p>
              </div>
              <span className="text-[11px] text-blue-300 font-medium whitespace-nowrap">
                {addSymbolMutation.isPending ? 'Adding...' : 'Enter'}
              </span>
            </button>
          )}

          <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70">
            {filteredCatalog.length === 0 ? (
              <div className="p-4 text-xs text-slate-400 text-center">
                No catalog match. Press Enter to add <span className="font-mono text-slate-200">{normalizedQuery}</span> as a custom symbol.
              </div>
            ) : (
              filteredCatalog.map((item) => {
                const isSelected = selectedSymbols.includes(item.symbol);
                const isCached = trackedSet.has(item.symbol);
                return (
                  <button
                    key={item.symbol}
                    type="button"
                    disabled={addSymbolMutation.isPending}
                    onClick={() => handleChooseFromDropdown(item)}
                    className="w-full px-3 py-2.5 text-left flex items-center justify-between gap-3 hover:bg-slate-800/60 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-slate-100">
                          {item.symbol}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {item.asset_class}
                          {item.leverage_factor > 1 ? ` · ${item.leverage_factor}x` : ''}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 truncate">{item.name}</p>
                    </div>
                    <div className="shrink-0 flex items-center gap-1.5 text-[11px]">
                      {isSelected ? (
                        <span className="text-blue-400 inline-flex items-center gap-1 font-medium">
                          <Check className="w-3.5 h-3.5" />
                          Selected
                        </span>
                      ) : isCached ? (
                        <span className="text-slate-400">Select</span>
                      ) : (
                        <span className="text-emerald-400 inline-flex items-center gap-0.5 font-medium">
                          <Plus className="w-3 h-3" />
                          Add
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface SingleSymbolPickerProps {
  value: string;
  onSelect: (symbol: TrackedSymbolItem) => void;
  placeholder?: string;
  buttonLabel?: string;
}

/**
 * Compact searchable symbol picker that lets users switch to any tracked symbol
 * OR add & immediately select a ticker from the catalog or a custom symbol.
 */
export function SingleSymbolPicker({
  value,
  onSelect,
  placeholder = 'Search or add ticker (BTC-USD, SOL-USD, NVDA...)',
  buttonLabel,
}: SingleSymbolPickerProps) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const symbolsQuery = useQuery({
    queryKey: ['symbols'],
    queryFn: () => apiFetch<{ symbols: TrackedSymbolItem[] }>('/api/symbols'),
  });

  const tracked = symbolsQuery.data?.symbols ?? [];
  const trackedMap = useMemo(() => new Map(tracked.map((s) => [s.symbol, s])), [tracked]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const addMutation = useMutation({
    mutationFn: (item: {
      symbol: string;
      name: string;
      asset_class: CatalogSymbol['asset_class'];
      leverage_factor: number;
    }) =>
      apiFetch<{ symbol: string }>('/api/symbols', {
        method: 'POST',
        body: JSON.stringify(item),
      }).then(() => item),
    onSuccess: (item) => {
      setErrorMsg(null);
      qc.invalidateQueries({ queryKey: ['symbols'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      onSelect(item);
      setQuery('');
      setOpen(false);
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to add symbol.');
    },
  });

  const normalizedQuery = query.trim().toUpperCase();
  const isCustomValid =
    normalizedQuery.length >= 1 &&
    normalizedQuery.length <= 16 &&
    /^[A-Z0-9.-]+$/.test(normalizedQuery);
  const exactMatch = findCatalogSymbol(normalizedQuery);

  const combinedList = useMemo(() => {
    const q = query.trim().toLowerCase();
    const seen = new Set<string>();
    const items: Array<TrackedSymbolItem & { cached: boolean }> = [];
    for (const t of tracked) {
      seen.add(t.symbol);
      items.push({ ...t, cached: true });
    }
    for (const c of POPULAR_SYMBOL_CATALOG) {
      if (!seen.has(c.symbol)) {
        items.push({
          symbol: c.symbol,
          name: c.name,
          asset_class: c.asset_class,
          leverage_factor: c.leverage_factor,
          cached: false,
        });
      }
    }
    if (!q) return items;
    return items.filter(
      (i) =>
        i.symbol.toLowerCase().includes(q) ||
        i.name.toLowerCase().includes(q) ||
        i.asset_class.toLowerCase().includes(q)
    );
  }, [tracked, query]);

  const chooseItem = (item: TrackedSymbolItem & { cached?: boolean }) => {
    const existing = trackedMap.get(item.symbol);
    if (existing) {
      onSelect(existing);
      setQuery('');
      setOpen(false);
    } else {
      addMutation.mutate({
        symbol: item.symbol,
        name: item.name,
        asset_class: item.asset_class,
        leverage_factor: item.leverage_factor,
      });
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setErrorMsg(null);
        }}
        className="w-full h-10 px-3 rounded-lg bg-[#0B0F17] hover:bg-slate-900 border border-slate-700 flex items-center justify-between gap-2 text-left cursor-pointer transition-colors"
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
          <span className="font-mono text-xs font-semibold text-slate-100 truncate">
            {buttonLabel ?? value}
          </span>
        </span>
        <span className="text-[11px] text-blue-400 shrink-0">Choose symbol</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Select or add symbol"
          className="absolute left-0 right-0 top-full mt-1.5 z-40 min-w-[min(280px,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] rounded-xl bg-[#111827] border border-slate-700 shadow-2xl overflow-hidden"
        >
          <div className="p-2.5 border-b border-slate-800 flex items-center gap-2">
            <Search className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setErrorMsg(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (exactMatch) {
                    chooseItem(exactMatch);
                  } else if (isCustomValid) {
                    const existing = trackedMap.get(normalizedQuery);
                    if (existing) {
                      onSelect(existing);
                      setQuery('');
                      setOpen(false);
                    } else {
                      const cryptoFlag = isCryptoSymbol(normalizedQuery);
                      addMutation.mutate({
                        symbol: normalizedQuery,
                        name: cryptoFlag ? `${normalizedQuery} (Spot Crypto)` : `${normalizedQuery} US Equity`,
                        asset_class: cryptoFlag ? 'Crypto' : 'Equity',
                        leverage_factor: 1,
                      });
                    }
                  }
                }
              }}
              placeholder={placeholder}
              aria-label="Filter or type symbol"
              className="flex-1 bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
          </div>

          {errorMsg && (
            <div className="px-3 py-2 text-xs text-red-300 bg-red-950/40 border-b border-red-900/50">
              {errorMsg}
            </div>
          )}

          {isCustomValid && !exactMatch && !trackedMap.has(normalizedQuery) && (
            <button
              type="button"
              disabled={addMutation.isPending}
              onClick={() => {
                const cryptoFlag = isCryptoSymbol(normalizedQuery);
                addMutation.mutate({
                  symbol: normalizedQuery,
                  name: cryptoFlag ? `${normalizedQuery} (Spot Crypto)` : `${normalizedQuery} US Equity`,
                  asset_class: cryptoFlag ? 'Crypto' : 'Equity',
                  leverage_factor: 1,
                });
              }}
              className="w-full px-3 py-2.5 text-left flex items-center justify-between gap-2 bg-blue-600/15 hover:bg-blue-600/25 border-b border-slate-800 cursor-pointer"
            >
              <div>
                <p className="text-xs font-mono font-semibold text-blue-300">
                  + Add & Open "{normalizedQuery}"
                </p>
                <p className="text-[11px] text-slate-400">Load historical OHLCV bars automatically</p>
              </div>
              <span className="text-[11px] text-blue-300 font-medium">
                {addMutation.isPending ? 'Adding...' : 'Enter'}
              </span>
            </button>
          )}

          <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70">
            {combinedList.map((item) => {
              const active = item.symbol === value;
              return (
                <button
                  key={item.symbol}
                  type="button"
                  disabled={addMutation.isPending}
                  onClick={() => chooseItem(item)}
                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-800/60 transition-colors cursor-pointer ${
                    active ? 'bg-blue-600/15' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-100">
                        {item.symbol}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {item.asset_class}
                        {item.leverage_factor > 1 ? ` · ${item.leverage_factor}x` : ''}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 truncate">{item.name}</p>
                  </div>
                  <span className="text-[11px] shrink-0">
                    {active ? (
                      <span className="text-blue-400 font-medium">Active</span>
                    ) : item.cached ? (
                      <span className="text-slate-400">Cached</span>
                    ) : (
                      <span className="text-emerald-400 font-medium">+ Add</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
