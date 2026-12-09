import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Search,
  X,
  CandlestickChart,
  FileCode2,
  ArrowRight,
  Plus,
  HelpCircle,
} from 'lucide-react';
import { NAV_ITEMS, type PageId } from './AppShell';
import { apiFetch } from '../lib/api';
import { POPULAR_SYMBOL_CATALOG } from '../lib/symbolCatalog';

interface CommandItem {
  id: string;
  group: 'Help & Guides' | 'Workspaces' | 'Tracked Symbols' | 'Strategies' | 'Add from Catalog';
  title: string;
  subtitle: string;
  action: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (page: PageId) => void;
  onSelectSymbol: (symbol: string) => void;
  onSelectStrategy: (strategyId: number) => void;
  onOpenHelp?: () => void;
  onStartTour?: () => void;
}

export function CommandPalette({
  open,
  onClose,
  onNavigate,
  onSelectSymbol,
  onSelectStrategy,
  onOpenHelp,
  onStartTour,
}: CommandPaletteProps) {
  const qc = useQueryClient();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [addingTicker, setAddingTicker] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const symbolsQuery = useQuery({
    queryKey: ['symbols'],
    queryFn: () =>
      apiFetch<{ symbols: Array<{ symbol: string; name: string; asset_class: string }> }>('/api/symbols'),
    enabled: open,
  });

  const strategiesQuery = useQuery({
    queryKey: ['strategies'],
    queryFn: () =>
      apiFetch<{ strategies: Array<{ id: number; name: string; status: string; universe: string[] }> }>(
        '/api/strategies'
      ),
    enabled: open,
  });

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo<CommandItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: CommandItem[] = [];

    // 0. Help & Guides
    if (
      onOpenHelp &&
      (!q || 'help guide glossary docs explain what is'.includes(q) || q.includes('help') || q.includes('guide') || q.includes('gloss'))
    ) {
      list.push({
        id: 'help-open',
        group: 'Help & Guides',
        title: 'Open Page Guide & Glossary',
        subtitle: 'Plain-English explanation of the current screen and trading terms (?)',
        action: () => {
          onClose();
          onOpenHelp();
        },
      });
    }
    if (
      onStartTour &&
      (!q || 'tour walkthrough tutorial start guide onboard'.includes(q) || q.includes('tour') || q.includes('walk') || q.includes('help'))
    ) {
      list.push({
        id: 'help-tour',
        group: 'Help & Guides',
        title: 'Start 8-Step Interactive Walkthrough',
        subtitle: 'Step-by-step guided tour across all ApexSwing Lab workflows',
        action: () => {
          onClose();
          onStartTour();
        },
      });
    }

    // 1. Workspaces
    for (const nav of NAV_ITEMS) {
      if (!q || nav.label.toLowerCase().includes(q) || nav.id.includes(q)) {
        list.push({
          id: `nav-${nav.id}`,
          group: 'Workspaces',
          title: nav.label,
          subtitle: `Jump to ${nav.label}`,
          action: () => {
            onNavigate(nav.id);
            onClose();
          },
        });
      }
    }

    // 2. Tracked symbols
    const tracked = symbolsQuery.data?.symbols ?? [];
    const trackedSet = new Set(tracked.map((s) => s.symbol));
    for (const s of tracked) {
      if (!q || s.symbol.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)) {
        list.push({
          id: `sym-${s.symbol}`,
          group: 'Tracked Symbols',
          title: s.symbol,
          subtitle: `${s.name} · ${s.asset_class} · Open candlestick chart`,
          action: () => {
            onSelectSymbol(s.symbol);
            onClose();
          },
        });
      }
    }

    // 3. Strategies
    for (const st of strategiesQuery.data?.strategies ?? []) {
      if (
        !q ||
        st.name.toLowerCase().includes(q) ||
        st.status.toLowerCase().includes(q) ||
        st.universe.join(' ').toLowerCase().includes(q)
      ) {
        list.push({
          id: `strat-${st.id}`,
          group: 'Strategies',
          title: st.name,
          subtitle: `${st.status} · ${st.universe.join(', ')}`,
          action: () => {
            onSelectStrategy(st.id);
            onClose();
          },
        });
      }
    }

    // 4. Add from catalog when searching
    const catalogMatches = POPULAR_SYMBOL_CATALOG.filter(
      (c) =>
        !trackedSet.has(c.symbol) &&
        (q
          ? c.symbol.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)
          : ['NVDA', 'AAPL', 'TQQQ', 'AMD', 'SMH'].includes(c.symbol))
    ).slice(0, 6);

    for (const c of catalogMatches) {
      list.push({
        id: `cat-${c.symbol}`,
        group: 'Add from Catalog',
        title: `+ Track ${c.symbol}`,
        subtitle: `${c.name} · ${c.asset_class} (auto-cache & open chart)`,
        action: async () => {
          setAddingTicker(c.symbol);
          try {
            await apiFetch('/api/symbols', {
              method: 'POST',
              body: JSON.stringify({
                symbol: c.symbol,
                name: c.name,
                asset_class: c.asset_class,
                leverage_factor: c.leverage_factor,
              }),
            });
            qc.invalidateQueries({ queryKey: ['symbols'] });
            qc.invalidateQueries({ queryKey: ['dashboard'] });
            onSelectSymbol(c.symbol);
            onClose();
          } finally {
            setAddingTicker(null);
          }
        },
      });
    }

    return list;
  }, [query, symbolsQuery.data, strategiesQuery.data, onNavigate, onSelectSymbol, onSelectStrategy, onOpenHelp, onStartTour, onClose, qc]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (items.length ? (prev + 1) % items.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (items.length ? (prev - 1 + items.length) % items.length : 0));
      } else if (e.key === 'Enter' && items[activeIndex]) {
        e.preventDefault();
        items[activeIndex].action();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, items, activeIndex, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] px-4">
      <div
        className="fixed inset-0 bg-black/70 backdrop-blur-xs"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Global Command Palette"
        className="relative w-full max-w-xl rounded-xl bg-[#0E1422] border border-slate-700 shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-3">
          <Search className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search pages, symbols, and strategies"
            placeholder="Jump to workspace, ticker (SOXL, NVDA, QQQ...), or strategy..."
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2 space-y-1">
          {items.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-400">
              No workspaces, tickers, or strategies match "{query}".
            </p>
          ) : (
            items.map((item, idx) => {
              const selected = idx === activeIndex;
              const prevGroup = idx > 0 ? items[idx - 1].group : null;
              return (
                <React.Fragment key={item.id}>
                  {item.group !== prevGroup && (
                    <p className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      {item.group}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={addingTicker !== null}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => item.action()}
                    className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                      selected ? 'bg-blue-600/20 text-blue-200' : 'text-slate-200 hover:bg-slate-800/60'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {item.group === 'Help & Guides' ? (
                        <HelpCircle className="w-4 h-4 text-blue-400 shrink-0" />
                      ) : item.group === 'Tracked Symbols' ? (
                        <CandlestickChart className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : item.group === 'Strategies' ? (
                        <FileCode2 className="w-4 h-4 text-blue-400 shrink-0" />
                      ) : item.group === 'Add from Catalog' ? (
                        <Plus className="w-4 h-4 text-amber-400 shrink-0" />
                      ) : (
                        <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{item.title}</p>
                        <p className="text-[11px] text-slate-400 truncate">{item.subtitle}</p>
                      </div>
                    </div>
                    {selected && <span className="text-[10px] font-mono text-blue-300 shrink-0">Enter ↵</span>}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-slate-800 bg-[#0B0F17]/80 flex items-center justify-between text-[11px] text-slate-500 font-mono">
          <span>↑↓ Navigate · Enter Open · Esc Close</span>
          <span>Ctrl+K / Cmd+K</span>
        </div>
      </div>
    </div>
  );
}
