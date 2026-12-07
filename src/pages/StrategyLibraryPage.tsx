import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { MultiSymbolSelector } from '../components/SymbolSelector';
import type { StrategyStatus } from '../quant/types';
import type { PageId } from '../components/AppShell';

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
  onNavigate,
  onOpenAiDrawer,
}: {
  onNavigate: (page: PageId) => void;
  onOpenAiDrawer: () => void;
}) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'All' | StrategyStatus>('All');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [editorYaml, setEditorYaml] = useState('');
  const [changeNotes, setChangeNotes] = useState('');
  const [validationState, setValidationState] = useState<{ valid: boolean; errors: string[] } | null>(null);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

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
    }
  }, [detailQuery.data, isCreatingNew]);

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
        {/* Left List */}
        <aside className="xl:col-span-4 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden h-fit">
          <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Strategies ({filtered.length})</h2>
          </div>
          {filtered.length === 0 ? (
            <p className="p-6 text-xs text-slate-400">No strategies match the selected status filter.</p>
          ) : (
            <div className="divide-y divide-slate-800/70">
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

        {/* Right Editor & Version History */}
        <div className="xl:col-span-8 space-y-4">
          <div className="p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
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

          {/* Version History */}
          {!isCreatingNew && versions.length > 0 && (
            <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 flex items-center gap-2">
                <History className="w-4 h-4 text-slate-400" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-slate-100">Version History</h3>
              </div>
              <div className="divide-y divide-slate-800/70">
                {versions.map((v) => (
                  <div key={v.id} className="px-5 py-3 flex items-center justify-between gap-4 text-xs">
                    <div className="min-w-0">
                      <p className="font-mono font-medium text-slate-200">
                        v{v.version_number} <span className="font-sans text-slate-400 font-normal">· {v.change_notes || 'No notes'}</span>
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                        {v.created_at} · by {v.created_by}
                      </p>
                    </div>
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
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
