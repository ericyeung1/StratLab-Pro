import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  X,
  Send,
  Plus,
  Trash2,
  FilePlus2,
  AlertCircle,
  CheckCircle2,
  Sparkles,
  ShieldAlert,
  RefreshCw,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

type AIProviderId = 'omniroute' | 'gemini' | 'grok' | 'openrouter';

interface ProviderMeta {
  id: AIProviderId;
  name: string;
  configured: boolean;
  envVar: string;
  baseUrl?: string;
  reachable?: boolean;
  liveModelCount?: number;
  statusMessage?: string;
  models: Array<{ id: string; label: string }>;
}

interface AIThread {
  id: number;
  title: string;
  provider: string;
  model: string;
  message_count: number;
  updated_at: string;
}

interface AIMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  extracted_yaml: string | null;
  provider: string | null;
  model: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
  created_at: string;
}

export interface AIWorkspaceContext {
  pageLabel: string;
  symbol?: string;
  strategyId?: number | null;
  backtestId?: number | null;
}

interface AIAssistantPanelProps {
  embedded?: boolean;
  onClose?: () => void;
  onStrategySaved?: () => void;
  activeContext?: AIWorkspaceContext;
}

export function AIAssistantPanel({
  embedded = false,
  onClose,
  onStrategySaved,
  activeContext,
}: AIAssistantPanelProps) {
  const qc = useQueryClient();
  const [provider, setProvider] = useState<AIProviderId>('omniroute');
  const [model, setModel] = useState('auto');
  const [customModelMode, setCustomModelMode] = useState(false);
  const [customModelId, setCustomModelId] = useState('');
  const [temperature, setTemperature] = useState(0.3);
  const [activeThreadId, setActiveThreadId] = useState<number | null>(null);
  const [input, setInput] = useState('');
  const [draftMode, setDraftMode] = useState(false);
  const [showModelSettings, setShowModelSettings] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const providersQuery = useQuery({
    queryKey: ['ai-providers'],
    queryFn: () => apiFetch<{ providers: ProviderMeta[] }>('/api/ai/providers'),
  });

  const threadsQuery = useQuery({
    queryKey: ['ai-threads'],
    queryFn: () => apiFetch<{ threads: AIThread[] }>('/api/ai/threads'),
  });

  const threadDetailQuery = useQuery({
    queryKey: ['ai-thread', activeThreadId],
    queryFn: () => apiFetch<{ thread: AIThread; messages: AIMessage[] }>(`/api/ai/threads/${activeThreadId}`),
    enabled: activeThreadId !== null,
  });

  const providers = providersQuery.data?.providers ?? [];
  const selectedProviderMeta = providers.find((p) => p.id === provider);
  const effectiveModel = provider === 'omniroute' && customModelMode && customModelId.trim() ? customModelId.trim() : model;

  useEffect(() => {
    if (customModelMode && provider === 'omniroute') return;
    if (selectedProviderMeta && !selectedProviderMeta.models.some((m) => m.id === model)) {
      setModel(selectedProviderMeta.models[0]?.id || (provider === 'omniroute' ? 'auto' : 'gemini-4-hydrogen'));
    }
  }, [provider, selectedProviderMeta, model, customModelMode]);

  const sendMutation = useMutation({
    mutationFn: (payload: { message: string; forceDraft: boolean }) =>
      apiFetch<{ threadId: number }>('/api/ai/' + (payload.forceDraft ? 'strategy-draft' : 'chat'), {
        method: 'POST',
        body: JSON.stringify({
          threadId: activeThreadId ?? undefined,
          provider,
          model: effectiveModel,
          temperature,
          message: payload.message,
          strategyId: activeContext?.strategyId ?? undefined,
          draftStrategyMode: payload.forceDraft,
        }),
      }),
    onSuccess: (data) => {
      setActiveThreadId(data.threadId);
      setInput('');
      setDraftMode(false);
      qc.invalidateQueries({ queryKey: ['ai-threads'] });
      qc.invalidateQueries({ queryKey: ['ai-thread', data.threadId] });
    },
  });

  const deleteThreadMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/ai/threads/${id}`, { method: 'DELETE' }),
    onSuccess: (_d, deletedId) => {
      if (activeThreadId === deletedId) setActiveThreadId(null);
      qc.invalidateQueries({ queryKey: ['ai-threads'] });
    },
  });

  const saveDraftMutation = useMutation({
    mutationFn: (specYaml: string) =>
      apiFetch<{ id: number }>('/api/strategies', {
        method: 'POST',
        body: JSON.stringify({
          specYaml,
          status: 'Draft',
          changeNotes: `AI-assisted draft (${provider}/${effectiveModel})`,
        }),
      }),
    onSuccess: () => {
      setSaveFeedback({ ok: true, text: 'Saved as Draft strategy in Strategy Library.' });
      qc.invalidateQueries({ queryKey: ['strategies'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      if (onStrategySaved) onStrategySaved();
    },
    onError: (err) => {
      setSaveFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'YAML failed schema validation.',
      });
    },
  });

  const messages = threadDetailQuery.data?.messages ?? [];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || sendMutation.isPending) return;
    setSaveFeedback(null);
    sendMutation.mutate({ message: input.trim(), forceDraft: draftMode });
  };

  const quickPrompts = [
    {
      label: 'Draft QQQ RSI Pullback YAML',
      draft: true,
      text: 'Create a swing-trading YAML strategy for QQQ and SPY that enters when RSI drops below 35 while above the 200-day SMA, with a 6% stop loss and 12-day time stop.',
    },
    {
      label: 'Explain Latest Backtest',
      draft: false,
      text: 'Explain my latest backtest metrics in plain English, highlight potential overfitting or low-sample-size risks, and recommend the next two validation experiments.',
    },
    {
      label: 'Critique SOXL Leveraged Risk',
      draft: false,
      text: 'Evaluate the overnight gap and volatility decay risks of trading 3x leveraged SOXL with my current stop loss and sizing parameters.',
    },
  ];

  return (
    <div
      className={`flex flex-col bg-[#0E1422] ${
        embedded ? 'rounded-xl border border-slate-800 min-h-[720px]' : 'h-full'
      }`}
    >
      {/* Header */}
      <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-slate-100 truncate">Research AI Assistant</h2>
          <p className="text-xs text-slate-400 truncate">
            Strategy drafts, backtest critiques & validation planning · Never places orders
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setActiveThreadId(null);
              setSaveFeedback(null);
            }}
            className="h-10 sm:h-9 px-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden xs:inline sm:inline">New Thread</span>
            <span className="xs:hidden sm:hidden">New</span>
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close AI Assistant drawer"
              className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:w-9 sm:h-9 -mr-1.5 sm:mr-0 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-5 h-5 sm:w-4 sm:h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Mobile Compact Model Summary Strip (expands Provider/Model/Temp on tap) */}
      <div className="sm:hidden px-4 py-2 border-b border-slate-800/90 bg-[#0B0F17]/60 flex items-center justify-between gap-2 text-xs">
        <span className="font-mono text-slate-300 truncate">
          {provider} · {effectiveModel} · T={temperature.toFixed(1)}
        </span>
        <button
          type="button"
          onClick={() => setShowModelSettings((v) => !v)}
          className="h-8 px-2.5 rounded-md border border-slate-700 bg-[#111827] text-slate-200 text-xs font-medium cursor-pointer shrink-0 whitespace-nowrap"
        >
          {showModelSettings ? 'Hide Model' : 'Model'}
        </button>
      </div>

      {/* Provider, Model & Temperature Controls (collapsible on mobile, always open on sm+) */}
      <div
        className={`${
          showModelSettings ? 'grid' : 'hidden sm:grid'
        } px-4 py-3 border-b border-slate-800/90 bg-[#0B0F17]/60 grid-cols-1 sm:grid-cols-3 gap-3`}
      >
        <div>
          <label htmlFor="ai-provider-select" className="block text-[11px] font-medium text-slate-400 mb-1">
            Provider
          </label>
          <select
            id="ai-provider-select"
            value={provider}
            onChange={(e) => {
              const next = e.target.value as AIProviderId;
              setProvider(next);
              if (next !== 'omniroute') setCustomModelMode(false);
            }}
            className="w-full h-9 px-2.5 rounded-lg bg-[#111827] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            {(providers.length > 0
              ? providers
              : ([
                  { id: 'omniroute', name: 'OmniRoute Gateway', configured: true, envVar: 'OMNIROUTE_BASE_URL', models: [] },
                  { id: 'gemini', name: 'Google Gemini', configured: false, envVar: 'GEMINI_API_KEY', models: [] },
                  { id: 'grok', name: 'xAI Grok', configured: false, envVar: 'XAI_API_KEY', models: [] },
                  { id: 'openrouter', name: 'OpenRouter', configured: false, envVar: 'OPENROUTER_API_KEY', models: [] },
                ] as ProviderMeta[])
            ).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}{' '}
                {p.id === 'omniroute'
                  ? p.reachable
                    ? `(Connected · ${p.liveModelCount ?? p.models.length})`
                    : '(Container Offline)'
                  : p.configured
                    ? '(Ready)'
                    : '(Key Not Set)'}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="ai-model-select" className="block text-[11px] font-medium text-slate-400 mb-1">
            Model / Combo
          </label>
          <select
            id="ai-model-select"
            value={customModelMode && provider === 'omniroute' ? '__custom__' : model}
            onChange={(e) => {
              if (e.target.value === '__custom__') {
                setCustomModelMode(true);
                if (!customModelId) setCustomModelId(model);
              } else {
                setCustomModelMode(false);
                setModel(e.target.value);
              }
            }}
            className="w-full h-9 px-2.5 rounded-lg bg-[#111827] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            {(selectedProviderMeta?.models ?? [{ id: 'auto', label: 'OmniRoute Auto / Default Combo' }]).map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
            {provider === 'omniroute' && <option value="__custom__">Custom model or combo ID...</option>}
          </select>
        </div>

        <div>
          <label htmlFor="ai-temp-range" className="flex items-center justify-between text-[11px] font-medium text-slate-400 mb-1">
            <span>Temperature</span>
            <span className="font-mono tabular-nums text-slate-300">{temperature.toFixed(1)}</span>
          </label>
          <input
            id="ai-temp-range"
            type="range"
            min={0}
            max={1}
            step={0.1}
            value={temperature}
            onChange={(e) => setTemperature(Number(e.target.value))}
            className="w-full accent-blue-500 h-9"
          />
        </div>

        {provider === 'omniroute' && customModelMode && (
          <div className="sm:col-span-3">
            <label htmlFor="ai-custom-model" className="block text-[11px] font-medium text-slate-400 mb-1">
              Custom OmniRoute Model or Combo Alias
            </label>
            <input
              id="ai-custom-model"
              type="text"
              value={customModelId}
              onChange={(e) => setCustomModelId(e.target.value)}
              placeholder="e.g. auto, claude-sonnet-4-5, openai/gpt-4o, combo/research"
              className="w-full h-9 px-2.5 rounded-lg bg-[#111827] border border-slate-700 font-mono text-xs text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        )}

        {provider === 'omniroute' && selectedProviderMeta && (
          <div className="sm:col-span-3 flex items-center justify-between gap-2 pt-1 text-[11px] text-slate-400">
            <span className="truncate font-mono">
              <span className={selectedProviderMeta.reachable ? 'text-emerald-400' : 'text-amber-300'}>
                {selectedProviderMeta.reachable ? '● Online' : '○ Waiting for container'}
              </span>
              {' · '}
              {selectedProviderMeta.baseUrl || 'http://127.0.0.1:20128/v1'}
            </span>
            <button
              type="button"
              disabled={providersQuery.isFetching}
              onClick={() => providersQuery.refetch()}
              className="h-7 px-2 inline-flex items-center gap-1 rounded border border-slate-700 bg-[#111827] hover:bg-slate-800 text-slate-300 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <RefreshCw className={`w-3 h-3 ${providersQuery.isFetching ? 'animate-spin' : ''}`} />
              <span>Refresh Models</span>
            </button>
          </div>
        )}
      </div>

      {/* Active Workspace Context Strip */}
      {activeContext && (
        <div className="px-4 py-2 border-b border-slate-800/80 bg-blue-950/25 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-slate-300 truncate">
            Active View: <strong className="text-blue-300">{activeContext.pageLabel}</strong>
            {activeContext.symbol ? ` · ${activeContext.symbol}` : ''}
            {activeContext.backtestId ? ` · Run #${activeContext.backtestId}` : ''}
          </span>
          <button
            type="button"
            disabled={sendMutation.isPending}
            onClick={() => {
              const ctxParts = [
                `Workspace: ${activeContext.pageLabel}`,
                activeContext.symbol ? `Focused Symbol: ${activeContext.symbol}` : null,
                activeContext.backtestId ? `Focused Backtest Run ID: #${activeContext.backtestId}` : null,
                activeContext.strategyId ? `Focused Strategy ID: #${activeContext.strategyId}` : null,
              ]
                .filter(Boolean)
                .join(' | ');
              const prompt = `Analyze my current workspace context (${ctxParts}). Highlight key technical/statistical risks, potential overfitting or correlation traps, and recommend the next concrete research action.`;
              setInput(prompt);
              setDraftMode(false);
            }}
            className="h-7 px-2.5 inline-flex items-center gap-1.5 rounded bg-blue-600/25 hover:bg-blue-600/40 border border-blue-500/40 text-blue-200 text-[11px] font-medium cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-3 h-3" aria-hidden="true" />
            <span>Analyze Current View</span>
          </button>
        </div>
      )}

      {/* Main Split: Threads + Conversation */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        {embedded && (
          <aside className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-slate-800 p-3 overflow-y-auto max-h-48 md:max-h-none">
            <p className="text-xs font-medium text-slate-400 px-2 mb-2">Saved Threads</p>
            {(threadsQuery.data?.threads ?? []).length === 0 ? (
              <p className="text-xs text-slate-500 px-2 py-4">No conversation threads yet.</p>
            ) : (
              <div className="space-y-1">
                {(threadsQuery.data?.threads ?? []).map((t) => (
                  <div
                    key={t.id}
                    className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-2 text-xs ${
                      activeThreadId === t.id ? 'bg-blue-600/15 text-blue-200' : 'text-slate-300 hover:bg-slate-800/70'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveThreadId(t.id)}
                      className="flex-1 text-left min-w-0 cursor-pointer"
                    >
                      <p className="font-medium truncate">{t.title}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                        {t.provider} · {t.message_count} msgs
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteThreadMutation.mutate(t.id)}
                      aria-label={`Delete thread ${t.title}`}
                      className="p-1 text-slate-500 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </aside>
        )}

        <div className="flex-1 min-w-0 flex flex-col">
          {/* Messages Scroll Area */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.length === 0 && (
              <div className="space-y-4 py-2">
                <div className="p-4 rounded-lg bg-[#111827] border border-slate-800 text-xs text-slate-300 space-y-2">
                  <div className="flex items-center gap-2 text-slate-100 font-medium">
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
                    <span>Deterministic Research Guardrails Active</span>
                  </div>
                  <p className="text-slate-400 leading-relaxed">
                    The assistant receives your active strategy YAML, summary backtest metrics, and risk defaults—never raw brokerage credentials. AI-generated strategies are always saved as Drafts and must pass schema validation before backtesting.
                  </p>
                </div>

                <div>
                  <p className="text-xs font-medium text-slate-400 mb-2">Starter Research Prompts</p>
                  <div className="grid grid-cols-1 gap-2">
                    {quickPrompts.map((qp) => (
                      <button
                        key={qp.label}
                        type="button"
                        onClick={() => {
                          setInput(qp.text);
                          setDraftMode(qp.draft);
                        }}
                        className="text-left p-3 rounded-lg bg-[#111827] hover:bg-slate-800/80 border border-slate-800 transition-colors cursor-pointer"
                      >
                        <p className="text-xs font-medium text-slate-200">{qp.label}</p>
                        <p className="text-xs text-slate-400 mt-0.5 line-clamp-2">{qp.text}</p>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] rounded-lg px-3.5 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-blue-600/20 border border-blue-500/30 text-slate-100'
                      : 'bg-[#111827] border border-slate-800 text-slate-200'
                  }`}
                >
                  {m.content}
                </div>

                {m.extracted_yaml && (
                  <div className="mt-2 w-full max-w-[92%] p-3 rounded-lg bg-[#0B0F17] border border-emerald-800/60">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span className="text-xs font-medium text-emerald-300">
                        Draft Strategy YAML Detected
                      </span>
                      <button
                        type="button"
                        disabled={saveDraftMutation.isPending}
                        onClick={() => saveDraftMutation.mutate(m.extracted_yaml!)}
                        className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                      >
                        <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Save as Draft Strategy</span>
                      </button>
                    </div>
                    <pre className="text-[11px] font-mono text-slate-300 overflow-x-auto max-h-48">
                      {m.extracted_yaml}
                    </pre>
                  </div>
                )}

                {m.role === 'assistant' && m.model && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                    <span>{m.provider}</span>
                    <span aria-hidden="true">·</span>
                    <span>{m.model}</span>
                    <span aria-hidden="true">·</span>
                    <span>{(m.prompt_tokens || 0) + (m.completion_tokens || 0)} tok</span>
                    <span aria-hidden="true">·</span>
                    <span>${(m.estimated_cost_usd || 0).toFixed(5)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{m.latency_ms}ms</span>
                  </div>
                )}
              </div>
            ))}

            {sendMutation.isPending && (
              <div className="p-3.5 rounded-lg bg-[#111827] border border-slate-800 text-xs text-slate-400">
                Querying {provider} ({effectiveModel})...
              </div>
            )}

            {sendMutation.isError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3.5 rounded-lg bg-red-950/50 border border-red-800/60 text-xs text-red-200"
              >
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{sendMutation.error instanceof Error ? sendMutation.error.message : 'AI request failed.'}</span>
              </div>
            )}

            {saveFeedback && (
              <div
                className={`flex items-center gap-2 p-3 rounded-lg text-xs border ${
                  saveFeedback.ok
                    ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
                    : 'bg-red-950/40 border-red-800/60 text-red-200'
                }`}
              >
                {saveFeedback.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                )}
                <span>{saveFeedback.text}</span>
              </div>
            )}
          </div>

          {/* Input Composer */}
          <form
            onSubmit={handleSubmit}
            className="p-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] border-t border-slate-800 bg-[#0B0F17]/70 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftMode}
                  onChange={(e) => setDraftMode(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 accent-blue-500"
                />
                <span>Generate Schema-Valid Strategy YAML Draft</span>
              </label>
              <span className="text-[11px] text-slate-500">Manual execution only</span>
            </div>

            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit(e);
                  }
                }}
                aria-label="Message to AI Research Assistant"
                placeholder="Describe a swing strategy idea, ask to critique a backtest, or request validation steps..."
                className="flex-1 px-3 py-2.5 rounded-lg bg-[#111827] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="submit"
                disabled={sendMutation.isPending || !input.trim()}
                aria-label="Send message"
                className="h-11 px-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-medium cursor-pointer shrink-0 whitespace-nowrap"
              >
                {draftMode ? <Sparkles className="w-4 h-4" /> : <Send className="w-4 h-4" />}
                <span>Send</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

export function AIAssistantDrawer({
  open,
  onClose,
  onStrategySaved,
  activeContext,
}: {
  open: boolean;
  onClose: () => void;
  onStrategySaved?: () => void;
  activeContext?: AIWorkspaceContext;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/60" onClick={onClose} aria-hidden="true" />
      <div className="relative w-full max-w-xl h-full bg-[#0E1422] border-l border-slate-800 shadow-2xl">
        <AIAssistantPanel
          onClose={onClose}
          onStrategySaved={onStrategySaved}
          activeContext={activeContext}
        />
      </div>
    </div>
  );
}
