import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as yaml from 'js-yaml';
import {
  Plus,
  Copy,
  Archive,
  Save,
  CheckCircle2,
  AlertCircle,
  MessageSquare,
  History,
  Play,
  SlidersHorizontal,
  Code2,
  Trash2,
  GitCompare,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { MultiSymbolSelector } from '../components/SymbolSelector';
import type { StrategyStatus } from '../quant/types';
import type { PageId } from '../components/AppShell';

const RULE_CATALOG: Array<{
  key: string;
  label: string;
  kind: 'number' | 'boolean';
  defaultVal: number | boolean;
  group: 'entry' | 'exit' | 'both';
}> = [
  { key: 'stoch_k_crosses_above', label: 'Stoch %K crosses above', kind: 'number', defaultVal: 20, group: 'entry' },
  { key: 'stoch_k_crosses_below', label: 'Stoch %K crosses below', kind: 'number', defaultVal: 80, group: 'both' },
  { key: 'stoch_k_above', label: 'Stoch %K above', kind: 'number', defaultVal: 85, group: 'exit' },
  { key: 'stoch_k_below', label: 'Stoch %K below', kind: 'number', defaultVal: 25, group: 'entry' },
  { key: 'rsi_below', label: 'RSI(14) below', kind: 'number', defaultVal: 35, group: 'entry' },
  { key: 'rsi_above', label: 'RSI(14) above', kind: 'number', defaultVal: 68, group: 'exit' },
  { key: 'rsi2_below', label: 'RSI(2) below (Connors)', kind: 'number', defaultVal: 10, group: 'entry' },
  { key: 'rsi2_above', label: 'RSI(2) above (Connors)', kind: 'number', defaultVal: 70, group: 'exit' },
  { key: 'adx_above', label: 'ADX(14) above (Trend strength)', kind: 'number', defaultVal: 25, group: 'entry' },
  { key: 'close_above_ema', label: 'Close above EMA period', kind: 'number', defaultVal: 9, group: 'both' },
  { key: 'close_below_ema', label: 'Close below EMA period', kind: 'number', defaultVal: 21, group: 'both' },
  { key: 'close_above_sma', label: 'Close above SMA period', kind: 'number', defaultVal: 200, group: 'both' },
  { key: 'close_below_sma', label: 'Close below SMA period', kind: 'number', defaultVal: 50, group: 'both' },
  { key: 'ema_fast_above_slow', label: 'EMA-9 above EMA-21', kind: 'boolean', defaultVal: true, group: 'entry' },
  { key: 'macd_histogram_turns_positive', label: 'MACD hist turns positive', kind: 'boolean', defaultVal: true, group: 'entry' },
  { key: 'macd_histogram_turns_negative', label: 'MACD hist turns negative', kind: 'boolean', defaultVal: true, group: 'exit' },
  { key: 'macd_above_signal', label: 'MACD above signal line', kind: 'boolean', defaultVal: true, group: 'entry' },
  { key: 'price_breaks_donchian_high', label: 'Breaks Donchian high (bars)', kind: 'number', defaultVal: 20, group: 'entry' },
  { key: 'price_breaks_donchian_low', label: 'Breaks Donchian low (bars)', kind: 'number', defaultVal: 20, group: 'both' },
  { key: 'close_below_bb_lower', label: 'Close below lower Bollinger Band', kind: 'boolean', defaultVal: true, group: 'entry' },
  { key: 'close_above_bb_upper', label: 'Close above upper Bollinger Band', kind: 'boolean', defaultVal: true, group: 'exit' },
  { key: 'volume_above_sma_mult', label: 'Volume > SMA20 × mult', kind: 'number', defaultVal: 1.2, group: 'entry' },
  { key: 'prior_momentum_min_pct', label: 'Prior 1M/3M Momentum >= %', kind: 'number', defaultVal: 8, group: 'entry' },
  { key: 'volatility_contraction_max_ratio', label: '5d/20d Range Contraction <= ratio', kind: 'number', defaultVal: 0.85, group: 'entry' },
  { key: 'market_above_sma', label: 'SPY Market above SMA period', kind: 'number', defaultVal: 200, group: 'entry' },
  { key: 'market_ema_uptrend', label: 'SPY EMA-9 above EMA-21 (Regime)', kind: 'boolean', defaultVal: true, group: 'entry' },
  { key: 'min_rs_rating', label: 'Min RS Rating vs SPY (1-99)', kind: 'number', defaultVal: 75, group: 'entry' },
  { key: 'take_profit_pct', label: 'Take Profit (%)', kind: 'number', defaultVal: 10, group: 'exit' },
  { key: 'trailing_stop_pct', label: 'Trailing Stop (%)', kind: 'number', defaultVal: 8, group: 'exit' },
  { key: 'time_stop_days', label: 'Time Stop (bars)', kind: 'number', defaultVal: 15, group: 'exit' },
];

interface DiffLine {
  kind: 'same' | 'add' | 'remove';
  text: string;
}

function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText.replace(/\r\n/g, '\n').split('\n');
  const b = newText.replace(/\r\n/g, '\n').split('\n');
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'remove', text: a[i] });
      i++;
    } else {
      out.push({ kind: 'add', text: b[j] });
      j++;
    }
  }
  while (i < n) out.push({ kind: 'remove', text: a[i++] });
  while (j < m) out.push({ kind: 'add', text: b[j++] });
  return out;
}

function extractYamlUniverse(yamlText: string): string[] {
  const inlineMatch = yamlText.match(/^universe:\s*\[([^\]]+)\]/m);
  if (inlineMatch) {
    return inlineMatch[1]
      .split(',')
      .map((s) => s.replace(/['"\s]/g, '').toUpperCase())
      .filter(Boolean);
  }
  const blockMatch = yamlText.match(/^universe:\s*\r?\n((?:\s*-\s*[^\r\n]+\r?\n?)+)/m);
  if (blockMatch) {
    return blockMatch[1]
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*-\s*/, '').replace(/['"\s]/g, '').toUpperCase())
      .filter(Boolean);
  }
  return [];
}

function updateYamlUniverse(yamlText: string, symbols: string[]): string {
  const clean = symbols.map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (clean.length === 0) return yamlText;
  const replacementBlock = `universe:\n${clean.map((s) => `  - ${s}`).join('\n')}\n`;
  if (/^universe:\s*\[[^\]]*\]\s*\r?\n?/m.test(yamlText)) {
    return yamlText.replace(/^universe:\s*\[[^\]]*\]\s*\r?\n?/m, replacementBlock);
  }
  if (/^universe:\s*\r?\n(?:\s*-\s*[^\r\n]+\r?\n?)+/m.test(yamlText)) {
    return yamlText.replace(/^universe:\s*\r?\n(?:\s*-\s*[^\r\n]+\r?\n?)+/m, replacementBlock);
  }
  return `${replacementBlock}${yamlText}`;
}

interface StrategyListItem {
  id: number;
  strategy_key: string;
  name: string;
  thesis: string;
  status: StrategyStatus;
  universe: string[];
  timeframe: string;
  current_version: number;
  is_archived: number;
  latest_yaml: string;
  updated_at: string;
}

interface StrategyVersionRow {
  id: number;
  version_number: number;
  spec_yaml: string;
  change_notes: string;
  created_by: string;
  created_at: string;
}

const NEW_TEMPLATE_YAML = `strategy_id: custom_swing_v1
name: Custom Swing Momentum Strategy
thesis: >-
  Enter long on pullback recovery when Stoch RSI crosses above 25 and price holds above EMA-9.
direction: long
universe:
  - QQQ
  - SPY
timeframe: 1d
data_start: "2021-01-01"
data_end: "2026-12-01"

entry:
  require_all:
    - stoch_k_crosses_above: 25
    - close_above_ema: 9

exit:
  any_of:
    - stoch_k_above: 85
      require_min_profit_pct: 5
    - macd_histogram_turns_negative: true
    - time_stop_days: 14

risk:
  position_sizing: fixed_dollar_risk
  risk_per_trade: 200
  max_position_pct_equity: 20
  max_open_positions: 2
  stop_loss_pct: 8
  daily_loss_limit_pct: 2

costs:
  commission_per_share: 0.005
  slippage_bps: 5

validation:
  walk_forward:
    train_window: 540d
    test_window: 180d
    step: 90d
    mode: rolling
    purge_bars: 3
    embargo_bars: 2
  holdout:
    last_pct: 20
`;

const STATUS_FILTERS: Array<'All' | StrategyStatus> = [
  'All',
  'Draft',
  'Backtested',
  'Validated',
  'Paper Trading',
  'Rejected',
];

export function StrategyLibraryPage({
  initialStrategyId,
  onSelectStrategy,
  onNavigate,
  onOpenAiDrawer,
}: {
  initialStrategyId?: number | null;
  onSelectStrategy?: (strategyId: number | null) => void;
  onNavigate: (page: PageId) => void;
  onOpenAiDrawer: () => void;
}) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'All' | StrategyStatus>('All');
  const [selectedId, setSelectedId] = useState<number | null>(initialStrategyId ?? null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [editorMode, setEditorMode] = useState<'yaml' | 'visual'>('yaml');
  const [diffVersionId, setDiffVersionId] = useState<number | null>(null);
  const [editorYaml, setEditorYaml] = useState('');
  const [changeNotes, setChangeNotes] = useState('');
  const [validationState, setValidationState] = useState<{ valid: boolean; errors: string[] } | null>(null);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (initialStrategyId != null) {
      setIsCreatingNew(false);
      setSelectedId(initialStrategyId);
      setDiffVersionId(null);
    }
  }, [initialStrategyId]);

  useEffect(() => {
    if (selectedId != null) {
      onSelectStrategy?.(selectedId);
    }
  }, [selectedId]);

  const strategiesQuery = useQuery({
    queryKey: ['strategies'],
    queryFn: () => apiFetch<{ strategies: StrategyListItem[] }>('/api/strategies'),
  });

  const detailQuery = useQuery({
    queryKey: ['strategy-detail', selectedId],
    queryFn: () =>
      apiFetch<{ strategy: StrategyListItem; versions: StrategyVersionRow[] }>(
        `/api/strategies/${selectedId}`
      ),
    enabled: selectedId !== null && !isCreatingNew,
  });

  const strategies = strategiesQuery.data?.strategies ?? [];
  const filtered =
    statusFilter === 'All' ? strategies : strategies.filter((s) => s.status === statusFilter);

  useEffect(() => {
    if (!isCreatingNew && selectedId === null && strategies.length > 0) {
      setSelectedId(strategies[0].id);
    }
  }, [strategies, selectedId, isCreatingNew]);

  useEffect(() => {
    if (!isCreatingNew && detailQuery.data?.versions?.[0]) {
      setEditorYaml(detailQuery.data.versions[0].spec_yaml);
      setValidationState(null);
      setDiffVersionId(null);
    }
  }, [detailQuery.data, isCreatingNew]);

  const parsedVisualSpec = useMemo(() => {
    try {
      const obj = yaml.load(editorYaml);
      if (!obj || typeof obj !== 'object') return { ok: false as const, error: 'Specification is empty or not an object.' };
      return { ok: true as const, spec: obj as Record<string, any> };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : 'YAML syntax error.' };
    }
  }, [editorYaml]);

  const updateVisualSpec = (mutator: (draft: Record<string, any>) => void) => {
    if (!parsedVisualSpec.ok) return;
    const copy = JSON.parse(JSON.stringify(parsedVisualSpec.spec));
    mutator(copy);
    setEditorYaml(yaml.dump(copy, { lineWidth: 100, noRefs: true }));
    setValidationState(null);
  };

  const validateYamlMutation = useMutation({
    mutationFn: (specYaml: string) =>
      apiFetch<{ valid: boolean; errors: string[] }>('/api/strategies/validate-yaml', {
        method: 'POST',
        body: JSON.stringify({ specYaml }),
      }),
    onSuccess: (res) => setValidationState(res),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ id: number }>('/api/strategies', {
        method: 'POST',
        body: JSON.stringify({
          specYaml: editorYaml,
          status: 'Draft',
          changeNotes: changeNotes || 'Initial YAML specification',
        }),
      }),
    onSuccess: (res) => {
      setIsCreatingNew(false);
      setSelectedId(res.id);
      setChangeNotes('');
      setBanner({ ok: true, text: 'Created new Draft strategy and saved Version 1.' });
      qc.invalidateQueries({ queryKey: ['strategies'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => setBanner({ ok: false, text: err instanceof Error ? err.message : 'Save failed.' }),
  });

  const saveVersionMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ versionNumber: number }>(`/api/strategies/${selectedId}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          specYaml: editorYaml,
          changeNotes: changeNotes || 'Updated YAML rules',
        }),
      }),
    onSuccess: (res) => {
      setChangeNotes('');
      setBanner({ ok: true, text: `Saved immutable Version v${res.versionNumber}.` });
      qc.invalidateQueries({ queryKey: ['strategies'] });
      qc.invalidateQueries({ queryKey: ['strategy-detail', selectedId] });
    },
    onError: (err) => setBanner({ ok: false, text: err instanceof Error ? err.message : 'Version save failed.' }),
  });

  const statusMutation = useMutation({
    mutationFn: (nextStatus: StrategyStatus) =>
      apiFetch(`/api/strategies/${selectedId}`, {
        method: 'PUT',
        body: JSON.stringify({ status: nextStatus }),
      }),
    onSuccess: (_d, nextStatus) => {
      setBanner({ ok: true, text: `Strategy status updated to ${nextStatus}.` });
      qc.invalidateQueries({ queryKey: ['strategies'] });
      qc.invalidateQueries({ queryKey: ['strategy-detail', selectedId] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => setBanner({ ok: false, text: err instanceof Error ? err.message : 'Status update rejected.' }),
  });

  const duplicateMutation = useMutation({
    mutationFn: () => apiFetch<{ id: number }>(`/api/strategies/${selectedId}/duplicate`, { method: 'POST' }),
    onSuccess: (res) => {
      setSelectedId(res.id);
      setBanner({ ok: true, text: 'Duplicated strategy as a new Draft.' });
      qc.invalidateQueries({ queryKey: ['strategies'] });
    },
  });

  const archiveMutation = useMutation({
    mutationFn: () => apiFetch(`/api/strategies/${selectedId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setSelectedId(null);
      setBanner({ ok: true, text: 'Strategy archived.' });
      qc.invalidateQueries({ queryKey: ['strategies'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const activeStrategy = detailQuery.data?.strategy;
  const versions = detailQuery.data?.versions ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
            Strategy Library
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Declarative YAML/JSON strategy specifications with immutable version history and strict schema validation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setIsCreatingNew(true);
              setEditorYaml(NEW_TEMPLATE_YAML);
              setChangeNotes('Initial draft from template');
              setBanner(null);
              setValidationState(null);
            }}
            className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>New Strategy</span>
          </button>
          <button
            type="button"
            onClick={onOpenAiDrawer}
            className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Draft with AI</span>
          </button>
        </div>
      </div>

      {/* Status Filter Segmented Controls */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800 w-fit">
        {STATUS_FILTERS.map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              statusFilter === st
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {st}
          </button>
        ))}
      </div>

      {banner && (
        <div
          role="status"
          className={`flex items-center gap-2.5 p-3.5 rounded-lg text-xs border ${
            banner.ok
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
              : 'bg-red-950/40 border-red-800/60 text-red-200'
          }`}
        >
          {banner.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> : <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />}
          <span>{banner.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left on Desktop / Second on Mobile: Strategy List */}
        <aside className="order-2 xl:order-1 xl:col-span-4 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden h-fit">
          <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Strategies ({filtered.length})</h2>
          </div>
          {filtered.length === 0 ? (
            <p className="p-6 text-xs text-slate-400">No strategies match the selected status filter.</p>
          ) : (
            <div className="divide-y divide-slate-800/70 max-h-[420px] xl:max-h-none overflow-y-auto">
              {filtered.map((st) => {
                const active = !isCreatingNew && selectedId === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => {
                      setIsCreatingNew(false);
                      setSelectedId(st.id);
                      setBanner(null);
                    }}
                    className={`w-full text-left p-4 transition-colors cursor-pointer ${
                      active ? 'bg-blue-600/15' : 'hover:bg-slate-800/35'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium text-slate-100">{st.name}</p>
                      <span className="text-xs font-medium text-slate-400 shrink-0">{st.status}</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400 line-clamp-2">{st.thesis || 'No thesis recorded.'}</p>
                    <p className="mt-2 text-[11px] font-mono text-slate-500">
                      {st.universe.join(', ')} · {st.timeframe} · v{st.current_version}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right on Desktop / First on Mobile: Editor & Version History */}
        <div className="order-1 xl:order-2 xl:col-span-8 space-y-4">
          {/* Mobile Instant Strategy Switcher */}
          {filtered.length > 0 && (
            <div className="xl:hidden p-3.5 rounded-xl bg-[#111827] border border-slate-800 space-y-1.5">
              <label htmlFor="mobile-strategy-picker" className="block text-xs font-medium text-slate-400">
                Active Strategy ({filtered.length})
              </label>
              <select
                id="mobile-strategy-picker"
                value={isCreatingNew ? '' : (selectedId ?? '')}
                onChange={(e) => {
                  const nextId = Number(e.target.value);
                  if (!Number.isNaN(nextId) && nextId > 0) {
                    setIsCreatingNew(false);
                    setSelectedId(nextId);
                    setBanner(null);
                  }
                }}
                className="w-full h-11 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100"
              >
                {isCreatingNew && <option value="">New Draft Strategy</option>}
                {filtered.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name} ({st.status} · v{st.current_version})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="p-4 sm:p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  {isCreatingNew ? 'New Draft Strategy (YAML / JSON)' : activeStrategy?.name || 'Strategy Editor'}
                </h2>
                {!isCreatingNew && activeStrategy && (
                  <p className="text-xs text-slate-400 mt-0.5 font-mono">
                    {activeStrategy.strategy_key} · Version v{activeStrategy.current_version} · {activeStrategy.timeframe}
                  </p>
                )}
              </div>

              {!isCreatingNew && activeStrategy && (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Strategy lifecycle status"
                    value={activeStrategy.status}
                    onChange={(e) => statusMutation.mutate(e.target.value as StrategyStatus)}
                    className="h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-200"
                  >
                    <option value="Draft">Draft</option>
                    <option value="Backtested">Backtested</option>
                    <option value="Validated">Validated (Gate Checked)</option>
                    <option value="Paper Trading">Paper Trading</option>
                    <option value="Rejected">Rejected</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => duplicateMutation.mutate()}
                    className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-700 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Duplicate</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => archiveMutation.mutate()}
                    className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-700 text-xs text-slate-300 hover:text-red-300 hover:border-red-800 cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>Archive</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('backtest')}
                    className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Backtest</span>
                  </button>
                </div>
              )}
            </div>

            <div className="p-3 rounded-lg bg-[#0B0F17]/70 border border-slate-800">
              <MultiSymbolSelector
                label="Strategy Universe:"
                selectedSymbols={extractYamlUniverse(editorYaml)}
                onChange={(nextSymbols) => {
                  setEditorYaml((prev) => updateYamlUniverse(prev, nextSymbols));
                  setValidationState(null);
                }}
              />
            </div>

            {/* Mode Toggle: YAML Editor vs Visual Rule Builder */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0B0F17] border border-slate-800 text-xs">
                <button
                  type="button"
                  onClick={() => setEditorMode('yaml')}
                  className={`h-8 px-3 inline-flex items-center gap-1.5 rounded font-medium cursor-pointer transition-colors ${
                    editorMode === 'yaml' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>YAML Editor</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditorMode('visual')}
                  className={`h-8 px-3 inline-flex items-center gap-1.5 rounded font-medium cursor-pointer transition-colors ${
                    editorMode === 'visual' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Visual Builder</span>
                </button>
              </div>
              <span className="text-[11px] text-slate-500">
                Two-way synced with schema-validated YAML specification
              </span>
            </div>

            {editorMode === 'yaml' ? (
              <div>
                <label htmlFor="strategy-yaml-editor" className="block text-xs font-medium text-slate-400 mb-1.5">
                  Declarative Strategy Specification (YAML or JSON)
                </label>
                <textarea
                  id="strategy-yaml-editor"
                  rows={22}
                  spellCheck={false}
                  value={editorYaml}
                  onChange={(e) => {
                    setEditorYaml(e.target.value);
                    setValidationState(null);
                  }}
                  className="w-full p-4 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs leading-relaxed text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            ) : !parsedVisualSpec.ok ? (
              <div className="p-4 rounded-lg bg-red-950/40 border border-red-800/60 text-xs text-red-200 space-y-2">
                <p className="font-medium">Unable to open Visual Builder because current YAML has a syntax error:</p>
                <p className="font-mono text-[11px]">{parsedVisualSpec.error}</p>
                <button
                  type="button"
                  onClick={() => setEditorMode('yaml')}
                  className="h-8 px-3 rounded bg-slate-800 text-slate-100 text-xs cursor-pointer"
                >
                  Return to YAML Editor
                </button>
              </div>
            ) : (
              <div className="space-y-5 p-4 rounded-lg bg-[#0B0F17]/80 border border-slate-800">
                {/* Identity & Core Parameters */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="sm:col-span-2">
                    <label htmlFor="vb-name" className="block text-slate-400 mb-1">Strategy Name</label>
                    <input
                      id="vb-name"
                      type="text"
                      value={parsedVisualSpec.spec.name ?? ''}
                      onChange={(e) => updateVisualSpec((d) => { d.name = e.target.value; })}
                      className="w-full h-9 px-3 rounded bg-[#111827] border border-slate-700 text-slate-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="vb-dir" className="block text-slate-400 mb-1">Direction</label>
                    <select
                      id="vb-dir"
                      value={parsedVisualSpec.spec.direction ?? 'long'}
                      onChange={(e) => updateVisualSpec((d) => { d.direction = e.target.value; })}
                      className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 text-slate-100"
                    >
                      <option value="long">Long Only</option>
                      <option value="short">Short Only</option>
                      <option value="both">Long & Short</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="vb-tf" className="block text-slate-400 mb-1">Timeframe</label>
                    <select
                      id="vb-tf"
                      value={parsedVisualSpec.spec.timeframe ?? '1d'}
                      onChange={(e) => updateVisualSpec((d) => { d.timeframe = e.target.value; })}
                      className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 font-mono text-slate-100"
                    >
                      {['1d', '4h', '1h', '15m', '5m', '1m'].map((tf) => (
                        <option key={tf} value={tf}>{tf}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Entry Rules (require_all) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-emerald-300">Entry Conditions (Require All)</p>
                    <button
                      type="button"
                      onClick={() =>
                        updateVisualSpec((d) => {
                          d.entry = d.entry || {};
                          d.entry.require_all = Array.isArray(d.entry.require_all) ? d.entry.require_all : [];
                          d.entry.require_all.push({ close_above_ema: 21 });
                        })
                      }
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 text-[11px] hover:bg-emerald-600/30 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Entry Rule</span>
                    </button>
                  </div>
                  <div className="space-y-2">
                    {((parsedVisualSpec.spec.entry?.require_all ?? []) as Array<Record<string, any>>).map((rule, idx) => {
                      const ruleKey = Object.keys(rule)[0] || 'close_above_ema';
                      const ruleVal = rule[ruleKey];
                      const meta = RULE_CATALOG.find((r) => r.key === ruleKey);
                      const isBool = meta ? meta.kind === 'boolean' : typeof ruleVal === 'boolean';
                      return (
                        <div key={idx} className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-[#111827] border border-slate-800 text-xs">
                          <select
                            aria-label={`Entry rule ${idx + 1} indicator`}
                            value={ruleKey}
                            onChange={(e) => {
                              const nextKey = e.target.value;
                              const nextMeta = RULE_CATALOG.find((r) => r.key === nextKey);
                              updateVisualSpec((d) => {
                                d.entry.require_all[idx] = { [nextKey]: nextMeta?.defaultVal ?? true };
                              });
                            }}
                            className="w-full sm:w-auto sm:flex-1 sm:min-w-[210px] h-10 sm:h-8 px-2.5 rounded bg-[#0B0F17] border border-slate-700 text-slate-100"
                          >
                            {RULE_CATALOG.filter((r) => r.group !== 'exit' || r.key === ruleKey).map((r) => (
                              <option key={r.key} value={r.key}>{r.label}</option>
                            ))}
                          </select>
                          {isBool ? (
                            <label className="inline-flex items-center gap-1.5 px-2 text-slate-300">
                              <input
                                type="checkbox"
                                checked={Boolean(ruleVal)}
                                onChange={(e) =>
                                  updateVisualSpec((d) => {
                                    d.entry.require_all[idx][ruleKey] = e.target.checked;
                                  })
                                }
                                className="accent-blue-500"
                              />
                              <span>Enabled</span>
                            </label>
                          ) : (
                            <input
                              type="number"
                              step="any"
                              aria-label={`Entry rule ${idx + 1} threshold`}
                              value={Number(ruleVal ?? 0)}
                              onChange={(e) =>
                                updateVisualSpec((d) => {
                                  d.entry.require_all[idx][ruleKey] = Number(e.target.value);
                                })
                              }
                              className="w-24 h-8 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              updateVisualSpec((d) => {
                                if (d.entry.require_all.length > 1) d.entry.require_all.splice(idx, 1);
                              })
                            }
                            aria-label={`Remove entry rule ${idx + 1}`}
                            className="p-1.5 text-slate-500 hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Exit Rules (any_of) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-amber-300">Exit Triggers (Any Of)</p>
                    <button
                      type="button"
                      onClick={() =>
                        updateVisualSpec((d) => {
                          d.exit = d.exit || {};
                          d.exit.any_of = Array.isArray(d.exit.any_of) ? d.exit.any_of : [];
                          d.exit.any_of.push({ time_stop_days: 15 });
                        })
                      }
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-amber-600/20 border border-amber-500/40 text-amber-200 text-[11px] hover:bg-amber-600/30 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Exit Rule</span>
                    </button>
                  </div>
                  <div className="space-y-2">
                    {((parsedVisualSpec.spec.exit?.any_of ?? []) as Array<Record<string, any>>).map((rule, idx) => {
                      const primaryKey = Object.keys(rule).find((k) => k !== 'require_min_profit_pct') || 'time_stop_days';
                      const ruleVal = rule[primaryKey];
                      const meta = RULE_CATALOG.find((r) => r.key === primaryKey);
                      const isBool = meta ? meta.kind === 'boolean' : typeof ruleVal === 'boolean';
                      return (
                        <div key={idx} className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-[#111827] border border-slate-800 text-xs">
                          <select
                            aria-label={`Exit rule ${idx + 1} trigger`}
                            value={primaryKey}
                            onChange={(e) => {
                              const nextKey = e.target.value;
                              const nextMeta = RULE_CATALOG.find((r) => r.key === nextKey);
                              updateVisualSpec((d) => {
                                d.exit.any_of[idx] = { [nextKey]: nextMeta?.defaultVal ?? 15 };
                              });
                            }}
                            className="w-full sm:w-auto sm:flex-1 sm:min-w-[210px] h-10 sm:h-8 px-2.5 rounded bg-[#0B0F17] border border-slate-700 text-slate-100"
                          >
                            {RULE_CATALOG.filter((r) => r.group !== 'entry' || r.key === primaryKey).map((r) => (
                              <option key={r.key} value={r.key}>{r.label}</option>
                            ))}
                          </select>
                          {isBool ? (
                            <label className="inline-flex items-center gap-1.5 px-2 text-slate-300">
                              <input
                                type="checkbox"
                                checked={Boolean(ruleVal)}
                                onChange={(e) =>
                                  updateVisualSpec((d) => {
                                    d.exit.any_of[idx][primaryKey] = e.target.checked;
                                  })
                                }
                                className="accent-blue-500"
                              />
                              <span>Enabled</span>
                            </label>
                          ) : (
                            <input
                              type="number"
                              step="any"
                              aria-label={`Exit rule ${idx + 1} threshold`}
                              value={Number(ruleVal ?? 0)}
                              onChange={(e) =>
                                updateVisualSpec((d) => {
                                  d.exit.any_of[idx][primaryKey] = Number(e.target.value);
                                })
                              }
                              className="w-24 h-8 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              updateVisualSpec((d) => {
                                if (d.exit.any_of.length > 1) d.exit.any_of.splice(idx, 1);
                              })
                            }
                            aria-label={`Remove exit rule ${idx + 1}`}
                            className="p-1.5 text-slate-500 hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Risk & Cost Settings */}
                <div className="pt-3 border-t border-slate-800 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
                  <div className="col-span-2 sm:col-span-1 lg:col-span-2">
                    <label htmlFor="vb-sizing" className="block text-slate-400 mb-1">Position Sizing</label>
                    <select
                      id="vb-sizing"
                      value={parsedVisualSpec.spec.risk?.position_sizing ?? 'fixed_dollar_risk'}
                      onChange={(e) =>
                        updateVisualSpec((d) => {
                          d.risk = d.risk || {};
                          d.risk.position_sizing = e.target.value;
                        })
                      }
                      className="w-full h-9 px-2 rounded bg-[#111827] border border-slate-700 text-slate-100"
                    >
                      <option value="fixed_dollar_risk">Fixed Dollar Risk ($)</option>
                      <option value="percent_equity_risk">Percent Equity Risk (%)</option>
                      <option value="volatility_atr">ATR Volatility Scaled</option>
                      <option value="fixed_dollar_notional">Fixed Notional ($)</option>
                      <option value="fixed_shares">Fixed Shares</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="vb-risk" className="block text-slate-400 mb-1">Risk / Trade</label>
                    <input
                      id="vb-risk"
                      type="number"
                      step="any"
                      value={parsedVisualSpec.spec.risk?.risk_per_trade ?? 200}
                      onChange={(e) =>
                        updateVisualSpec((d) => {
                          d.risk = d.risk || {};
                          d.risk.risk_per_trade = Number(e.target.value);
                        })
                      }
                      className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="vb-stop" className="block text-slate-400 mb-1">Stop Loss (%)</label>
                    <input
                      id="vb-stop"
                      type="number"
                      step={0.5}
                      value={parsedVisualSpec.spec.risk?.stop_loss_pct ?? 8}
                      onChange={(e) =>
                        updateVisualSpec((d) => {
                          d.risk = d.risk || {};
                          d.risk.stop_loss_pct = Number(e.target.value);
                        })
                      }
                      className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="vb-maxpos" className="block text-slate-400 mb-1">Max Pos (%)</label>
                    <input
                      id="vb-maxpos"
                      type="number"
                      step={1}
                      value={parsedVisualSpec.spec.risk?.max_position_pct_equity ?? 20}
                      onChange={(e) =>
                        updateVisualSpec((d) => {
                          d.risk = d.risk || {};
                          d.risk.max_position_pct_equity = Number(e.target.value);
                        })
                      }
                      className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="vb-slip" className="block text-slate-400 mb-1">Slippage (bps)</label>
                    <input
                      id="vb-slip"
                      type="number"
                      step={1}
                      value={parsedVisualSpec.spec.costs?.slippage_bps ?? 5}
                      onChange={(e) =>
                        updateVisualSpec((d) => {
                          d.costs = d.costs || {};
                          d.costs.slippage_bps = Number(e.target.value);
                        })
                      }
                      className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 font-mono text-slate-100"
                    />
                  </div>
                </div>

                {/* Scale-Out & Breakeven Stop Automation */}
                <div className="pt-3 border-t border-slate-800 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-sky-300">Scale-Out & Breakeven Stop Automation (Optional)</p>
                    <span className="text-[11px] text-slate-500">Leave blank to disable partial exits</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label htmlFor="vb-scale-pct" className="block text-slate-400 mb-1">Scale-Out Trim (%)</label>
                      <input
                        id="vb-scale-pct"
                        type="number"
                        min={10}
                        max={90}
                        step={5}
                        placeholder="e.g. 50"
                        value={parsedVisualSpec.spec.risk?.scale_out_pct ?? ''}
                        onChange={(e) =>
                          updateVisualSpec((d) => {
                            d.risk = d.risk || {};
                            const val = Number(e.target.value);
                            if (!e.target.value || val <= 0) delete d.risk.scale_out_pct;
                            else d.risk.scale_out_pct = val;
                          })
                        }
                        className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 font-mono text-slate-100 placeholder:text-slate-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="vb-scale-r" className="block text-slate-400 mb-1">Scale-Out @ R-Mult</label>
                      <input
                        id="vb-scale-r"
                        type="number"
                        min={0.5}
                        max={20}
                        step={0.25}
                        placeholder="e.g. 1.5"
                        value={parsedVisualSpec.spec.risk?.scale_out_at_r ?? ''}
                        onChange={(e) =>
                          updateVisualSpec((d) => {
                            d.risk = d.risk || {};
                            const val = Number(e.target.value);
                            if (!e.target.value || val <= 0) delete d.risk.scale_out_at_r;
                            else d.risk.scale_out_at_r = val;
                          })
                        }
                        className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 font-mono text-slate-100 placeholder:text-slate-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="vb-scale-days" className="block text-slate-400 mb-1">Or After Days</label>
                      <input
                        id="vb-scale-days"
                        type="number"
                        min={1}
                        max={60}
                        step={1}
                        placeholder="e.g. 4"
                        value={parsedVisualSpec.spec.risk?.scale_out_after_days ?? ''}
                        onChange={(e) =>
                          updateVisualSpec((d) => {
                            d.risk = d.risk || {};
                            const val = Number(e.target.value);
                            if (!e.target.value || val <= 0) delete d.risk.scale_out_after_days;
                            else d.risk.scale_out_after_days = Math.round(val);
                          })
                        }
                        className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 font-mono text-slate-100 placeholder:text-slate-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="vb-be-r" className="block text-slate-400 mb-1">Breakeven Stop @ R</label>
                      <input
                        id="vb-be-r"
                        type="number"
                        min={0.5}
                        max={10}
                        step={0.25}
                        placeholder="e.g. 1.0"
                        value={parsedVisualSpec.spec.risk?.move_stop_to_breakeven_at_r ?? ''}
                        onChange={(e) =>
                          updateVisualSpec((d) => {
                            d.risk = d.risk || {};
                            const val = Number(e.target.value);
                            if (!e.target.value || val <= 0) delete d.risk.move_stop_to_breakeven_at_r;
                            else d.risk.move_stop_to_breakeven_at_r = val;
                          })
                        }
                        className="w-full h-9 px-2.5 rounded bg-[#111827] border border-slate-700 font-mono text-slate-100 placeholder:text-slate-600"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {validationState && (
              <div
                className={`p-3 rounded-lg text-xs border ${
                  validationState.valid
                    ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
                    : 'bg-red-950/40 border-red-800/60 text-red-200'
                }`}
              >
                {validationState.valid ? (
                  <p className="font-medium">Schema validation passed. Specification is ready to save and backtest.</p>
                ) : (
                  <ul className="list-disc pl-4 space-y-1">
                    {validationState.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-1">
              <input
                type="text"
                value={changeNotes}
                onChange={(e) => setChangeNotes(e.target.value)}
                aria-label="Version change notes"
                placeholder="Version change notes (e.g. Tightened stop loss to 10%)"
                className="flex-1 h-10 px-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => validateYamlMutation.mutate(editorYaml)}
                  className="h-10 px-3.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
                >
                  Validate Schema
                </button>
                <button
                  type="button"
                  disabled={createMutation.isPending || saveVersionMutation.isPending}
                  onClick={() => (isCreatingNew ? createMutation.mutate() : saveVersionMutation.mutate())}
                  className="h-10 px-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{isCreatingNew ? 'Create Draft Strategy' : 'Save New Version'}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Version History & Diff Viewer */}
          {!isCreatingNew && versions.length > 0 && (
            <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <History className="w-4 h-4 text-slate-400" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-slate-100">Version History</h3>
                </div>
                {diffVersionId !== null && (
                  <button
                    type="button"
                    onClick={() => setDiffVersionId(null)}
                    className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Close Diff
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-800/70">
                {versions.map((v) => {
                  const isDiffOpen = diffVersionId === v.id;
                  const diffLines = isDiffOpen ? computeLineDiff(v.spec_yaml, editorYaml) : [];
                  const hasChanges = diffLines.some((l) => l.kind !== 'same');
                  return (
                    <div key={v.id} className="px-5 py-3 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-mono font-medium text-slate-200">
                            v{v.version_number} <span className="font-sans text-slate-400 font-normal">· {v.change_notes || 'No notes'}</span>
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                            {v.created_at} · by {v.created_by}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDiffVersionId(isDiffOpen ? null : v.id)}
                            className={`h-8 px-3 inline-flex items-center gap-1.5 rounded-md border cursor-pointer whitespace-nowrap ${
                              isDiffOpen
                                ? 'bg-blue-600/20 border-blue-500/50 text-blue-300'
                                : 'border-slate-700 hover:bg-slate-800 text-slate-300'
                            }`}
                          >
                            <GitCompare className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{isDiffOpen ? 'Hide Diff' : 'Diff vs Editor'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditorYaml(v.spec_yaml);
                              setBanner({ ok: true, text: `Loaded v${v.version_number} into editor. Save as new version to restore.` });
                            }}
                            className="h-8 px-3 rounded-md border border-slate-700 hover:bg-slate-800 text-slate-300 cursor-pointer whitespace-nowrap"
                          >
                            Load into Editor
                          </button>
                        </div>
                      </div>

                      {isDiffOpen && (
                        <div className="p-3 rounded-lg bg-[#0B0F17] border border-slate-800 font-mono text-[11px] overflow-x-auto max-h-64 overflow-y-auto">
                          {!hasChanges ? (
                            <p className="text-slate-400 font-sans">No differences between v{v.version_number} and current editor content.</p>
                          ) : (
                            diffLines.map((line, idx) => (
                              <div
                                key={idx}
                                className={`px-2 py-0.5 whitespace-pre ${
                                  line.kind === 'add'
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : line.kind === 'remove'
                                    ? 'bg-red-500/15 text-red-300'
                                    : 'text-slate-500'
                                }`}
                              >
                                {line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}
                                {line.text}
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
