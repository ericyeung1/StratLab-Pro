import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Shield,
  Plug,
  Unplug,
  Download,
  Upload,
  CheckCircle2,
  AlertCircle,
  Lock,
} from 'lucide-react';
import { apiFetch, downloadTextFile } from '../lib/api';

interface SettingsResponse {
  settings: {
    default_initial_capital: number;
    default_commission_per_share: number;
    default_slippage_bps: number;
    default_risk_per_trade_pct: number;
    timezone: string;
    data_dir: string;
    backup_dir: string;
    live_trading_enabled: false;
    single_user_mode: boolean;
    webhook_configured?: boolean;
    webhook_url_masked?: string;
    webhook_enabled?: boolean;
    earnings_blackout_days?: number;
    approvalCriteria: {
      minTrades: number;
      minOosExpectancyR: number;
      maxDrawdownPct: number;
      minProfitFactor: number;
      minSharpe: number;
    };
  };
  moomoo: {
    authMode: 'oauth_pkce' | 'opend_gateway';
    connected: boolean;
    accountLabel: string;
    grantedScopes: string[];
    tokenExpiresAt: string | null;
    opendHost: string;
    opendPort: number;
    opendReachable: boolean;
    oauthConfigured: boolean;
    quotaUsed: number;
    quotaLimit: number;
    quotaRemaining: number;
  };
  aiProviders: Array<{
    id: string;
    name: string;
    configured: boolean;
    envVar: string;
    baseUrl?: string;
    statusMessage?: string;
  }>;
  aiUsage: { calls: number; total_tokens: number; total_cost_usd: number };
}

export function SettingsPage() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Settings form state
  const [capital, setCapital] = useState(25000);
  const [commission, setCommission] = useState(0.005);
  const [slippage, setSlippage] = useState(5);
  const [riskPct, setRiskPct] = useState(1.0);
  const [timezone, setTimezone] = useState('America/New_York');
  const [dataDir, setDataDir] = useState('./data');
  const [backupDir, setBackupDir] = useState('./data/backups');
  const [singleUser, setSingleUser] = useState(true);
  const [minTrades, setMinTrades] = useState(20);
  const [minExpR, setMinExpR] = useState(0.05);
  const [maxDd, setMaxDd] = useState(25);
  const [minPf, setMinPf] = useState(1.15);
  const [minSharpe, setMinSharpe] = useState(0.5);
  const [earningsBlackoutDays, setEarningsBlackoutDays] = useState(5);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookEnabled, setWebhookEnabled] = useState(false);

  // Moomoo controls
  const [authMode, setAuthMode] = useState<'oauth_pkce' | 'opend_gateway'>('oauth_pkce');
  const [opendHost, setOpendHost] = useState('127.0.0.1');
  const [opendPort, setOpendPort] = useState(11111);
  const [pkcePreviewUrl, setPkcePreviewUrl] = useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiFetch<SettingsResponse>('/api/settings'),
  });

  const auditQuery = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => apiFetch<{ logs: Array<{ id: number; actor: string; action: string; resource: string; created_at: string }> }>('/api/audit-logs'),
  });

  useEffect(() => {
    if (settingsQuery.data) {
      const s = settingsQuery.data.settings;
      setCapital(s.default_initial_capital);
      setCommission(s.default_commission_per_share);
      setSlippage(s.default_slippage_bps);
      setRiskPct(s.default_risk_per_trade_pct);
      setTimezone(s.timezone);
      setDataDir(s.data_dir);
      setBackupDir(s.backup_dir);
      setSingleUser(s.single_user_mode);
      setEarningsBlackoutDays(s.earnings_blackout_days ?? 5);
      setWebhookEnabled(Boolean(s.webhook_enabled));
      if (s.approvalCriteria) {
        setMinTrades(s.approvalCriteria.minTrades ?? 20);
        setMinExpR(s.approvalCriteria.minOosExpectancyR ?? 0.05);
        setMaxDd(s.approvalCriteria.maxDrawdownPct ?? 25);
        setMinPf(s.approvalCriteria.minProfitFactor ?? 1.15);
        setMinSharpe(s.approvalCriteria.minSharpe ?? 0.5);
      }
      setAuthMode(settingsQuery.data.moomoo.authMode);
      setOpendHost(settingsQuery.data.moomoo.opendHost);
      setOpendPort(settingsQuery.data.moomoo.opendPort);
    }
  }, [settingsQuery.data]);

  const saveSettingsMutation = useMutation({
    mutationFn: (opts?: { clearWebhook?: boolean }) =>
      apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          default_initial_capital: capital,
          default_commission_per_share: commission,
          default_slippage_bps: slippage,
          default_risk_per_trade_pct: riskPct,
          timezone,
          data_dir: dataDir,
          backup_dir: backupDir,
          single_user_mode: singleUser,
          earnings_blackout_days: earningsBlackoutDays,
          webhook_enabled: opts?.clearWebhook ? false : webhookEnabled,
          ...(opts?.clearWebhook
            ? { clear_webhook_url: true }
            : webhookUrl.trim()
              ? { webhook_url: webhookUrl.trim() }
              : {}),
          approvalCriteria: {
            minTrades,
            minOosExpectancyR: minExpR,
            maxDrawdownPct: maxDd,
            minProfitFactor: minPf,
            minSharpe,
          },
        }),
      }),
    onSuccess: (_res, opts) => {
      setWebhookUrl('');
      setNotice({
        ok: true,
        text: opts?.clearWebhook
          ? 'Cleared saved webhook URL and disabled outbound alerts.'
          : 'Workspace defaults, alert settings, and validation criteria saved.',
      });
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => setNotice({ ok: false, text: err instanceof Error ? err.message : 'Save failed.' }),
  });

  const testWebhookMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ ok: boolean; message: string }>('/api/alerts/webhook/test', {
        method: 'POST',
        body: JSON.stringify(webhookUrl.trim() ? { webhook_url: webhookUrl.trim() } : {}),
      }),
    onSuccess: (res) => setNotice({ ok: true, text: res.message || 'Test alert delivered.' }),
    onError: (err) => setNotice({ ok: false, text: err instanceof Error ? err.message : 'Webhook test failed.' }),
  });

  const testOmniRouteMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ reachable: boolean; baseUrl: string; message: string }>('/api/ai/omniroute/test', {
        method: 'POST',
      }),
    onSuccess: (res) => {
      setNotice({ ok: res.reachable, text: res.message });
      qc.invalidateQueries({ queryKey: ['ai-providers'] });
    },
    onError: (err) => setNotice({ ok: false, text: err instanceof Error ? err.message : 'OmniRoute check failed.' }),
  });

  const connectMoomooMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ status: SettingsResponse['moomoo']; pkceInfo?: { authorizeUrl: string } }>('/api/moomoo/connect', {
        method: 'POST',
        body: JSON.stringify({ authMode, opendHost, opendPort }),
      }),
    onSuccess: (res) => {
      setPkcePreviewUrl(res.pkceInfo?.authorizeUrl ?? null);
      setNotice({
        ok: true,
        text:
          authMode === 'oauth_pkce'
            ? 'Moomoo OAuth 2.1 + PKCE session initialized (read-only market-data scopes).'
            : `Moomoo OpenD gateway configured at ${opendHost}:${opendPort}.`,
      });
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const disconnectMoomooMutation = useMutation({
    mutationFn: () => apiFetch('/api/moomoo/disconnect', { method: 'POST' }),
    onSuccess: () => {
      setPkcePreviewUrl(null);
      setNotice({ ok: true, text: 'Disconnected Moomoo session and cleared in-memory access token.' });
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const handleExportBackup = async () => {
    try {
      const data = await apiFetch('/api/backup/export');
      downloadTextFile(
        `apexswing_backup_${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(data, null, 2),
        'application/json'
      );
      setNotice({ ok: true, text: 'Exported SQLite research backup JSON.' });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Backup export failed.' });
    }
  };

  const handleRestoreBackup = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await apiFetch<{
        restoredStrategies?: number;
        restoredSymbols?: number;
        restoredEarnings?: number;
        restoredPaperOrders?: number;
        restoredJournals?: number;
      }>('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      setNotice({
        ok: true,
        text: `Full backup restored: ${res.restoredStrategies ?? 0} strategies, ${res.restoredSymbols ?? 0} symbols, ${res.restoredEarnings ?? 0} earnings dates, ${res.restoredPaperOrders ?? 0} paper orders, ${res.restoredJournals ?? 0} journal trades.`,
      });
      qc.invalidateQueries();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Restore failed: invalid backup JSON.' });
    }
  };

  const moomoo = settingsQuery.data?.moomoo;
  const aiProviders = settingsQuery.data?.aiProviders ?? [];
  const aiUsage = settingsQuery.data?.aiUsage;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
          Workspace Settings & Integrations
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Configure Moomoo market-data connectivity, review server-managed AI provider status, tune research defaults, and export database backups.
        </p>
      </div>

      {notice && (
        <div
          role="status"
          className={`flex items-center gap-2.5 p-3.5 rounded-xl border text-xs ${
            notice.ok
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
              : 'bg-red-950/40 border-red-800/60 text-red-200'
          }`}
        >
          {notice.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> : <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Live Trading Safety Lock */}
      <div className="p-4 rounded-xl bg-[#111827] border border-slate-800 flex items-center gap-3 text-xs text-slate-300">
        <Lock className="w-4 h-4 text-emerald-400 shrink-0" />
        <p>
          <span className="font-semibold text-slate-100">Live Order Execution Locked Off:</span> Automated order placement is disabled at the API and domain layers. Only read-only historical market data and manual paper tracking are active.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Moomoo Integration Card */}
        <section className="xl:col-span-6 p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Moomoo Market Data Connection</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Preferred: OAuth 2.1 + PKCE · Fallback: Local OpenD Gateway
              </p>
            </div>
            <span className={`text-xs font-medium ${moomoo?.connected ? 'text-emerald-400' : 'text-amber-400'}`}>
              {moomoo?.connected ? 'Connected' : 'Disconnected'}
            </span>
          </div>

          <div className="grid grid-cols-2 items-center gap-1 p-1 rounded-lg bg-[#0B0F17] border border-slate-800">
            <button
              type="button"
              onClick={() => setAuthMode('oauth_pkce')}
              className={`min-h-[40px] sm:min-h-0 py-2 px-2 rounded text-xs font-medium cursor-pointer whitespace-nowrap ${
                authMode === 'oauth_pkce' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className="sm:hidden">OAuth 2.1 PKCE</span>
              <span className="hidden sm:inline">OAuth 2.1 + PKCE (Preferred)</span>
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('opend_gateway')}
              className={`min-h-[40px] sm:min-h-0 py-2 px-2 rounded text-xs font-medium cursor-pointer whitespace-nowrap ${
                authMode === 'opend_gateway' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className="sm:hidden">OpenD Gateway</span>
              <span className="hidden sm:inline">OpenD Local Gateway (Fallback)</span>
            </button>
          </div>

          {authMode === 'opend_gateway' ? (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="opend-host" className="block text-slate-400 mb-1">OpenD Host</label>
                <input
                  id="opend-host"
                  value={opendHost}
                  onChange={(e) => setOpendHost(e.target.value)}
                  className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="opend-port" className="block text-slate-400 mb-1">OpenD Port</label>
                <input
                  id="opend-port"
                  type="number"
                  value={opendPort}
                  onChange={(e) => setOpendPort(Number(e.target.value) || 11111)}
                  className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
                />
              </div>
              <p className="col-span-2 text-slate-400">
                Local OpenD reachability:{' '}
                <span className={moomoo?.opendReachable ? 'text-emerald-400 font-medium' : 'text-amber-300 font-medium'}>
                  {moomoo?.opendReachable ? 'Reachable on TCP port' : 'Not detected on 127.0.0.1:11111 (using local cache)'}
                </span>
              </p>
            </div>
          ) : (
            <div className="text-xs text-slate-400 space-y-1.5">
              <p>
                Access tokens remain strictly in server memory (never in browser storage or plaintext SQLite).
              </p>
              <p className="font-mono text-slate-300">
                Scopes: {(moomoo?.grantedScopes ?? ['quote.history', 'quote.snapshot']).join(', ')}
              </p>
              {moomoo?.tokenExpiresAt && (
                <p className="font-mono text-slate-400">Token Expiry: {moomoo.tokenExpiresAt.slice(0, 19).replace('T', ' ')} UTC</p>
              )}
              {pkcePreviewUrl && (
                <p className="font-mono text-[11px] text-blue-300 break-all bg-[#0B0F17] p-2.5 rounded border border-slate-800">
                  PKCE S256 Authorization URI generated: {pkcePreviewUrl}
                </p>
              )}
            </div>
          )}

          {moomoo && (
            <div className="pt-3 border-t border-slate-800 flex items-center justify-between text-xs font-mono tabular-nums text-slate-400">
              <span>K-Line Quota Used: {moomoo.quotaUsed} / {moomoo.quotaLimit}</span>
              <span className="text-emerald-400">{moomoo.quotaRemaining} remaining</span>
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={connectMoomooMutation.isPending}
              onClick={() => connectMoomooMutation.mutate()}
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
            >
              <Plug className="w-3.5 h-3.5" />
              <span>{moomoo?.connected ? 'Refresh Session' : 'Connect Moomoo'}</span>
            </button>
            {moomoo?.connected && (
              <button
                type="button"
                onClick={() => disconnectMoomooMutation.mutate()}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer"
              >
                <Unplug className="w-3.5 h-3.5" />
                <span>Disconnect & Revoke</span>
              </button>
            )}
          </div>
        </section>

        {/* AI Providers Server Environment Status (Read-Only — Zero API Key UI Inputs) */}
        <section className="xl:col-span-6 p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">AI Provider Credentials</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Server-side environment variables only (Secrets panel or local .env — never entered in browser UI)
              </p>
            </div>
            <Shield className="w-4 h-4 text-blue-400 shrink-0" />
          </div>

          <div className="divide-y divide-slate-800/70 text-xs">
            {aiProviders.map((p) => (
              <div key={p.id} className="py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-slate-100">
                    {p.name}
                    {p.id === 'omniroute' && (
                      <span className="ml-2 font-mono text-[10px] text-blue-300">Default Router</span>
                    )}
                  </p>
                  <p className="font-mono text-[11px] text-slate-500 mt-0.5 truncate">
                    {p.id === 'omniroute'
                      ? `${p.baseUrl || 'http://127.0.0.1:20128/v1'} · Env: OMNIROUTE_BASE_URL / OMNIROUTE_API_KEY`
                      : `Env: ${p.envVar}`}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {p.id === 'omniroute' ? (
                    <button
                      type="button"
                      disabled={testOmniRouteMutation.isPending}
                      onClick={() => testOmniRouteMutation.mutate()}
                      className="h-8 px-2.5 rounded-md bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-[11px] font-medium text-slate-200 cursor-pointer whitespace-nowrap"
                    >
                      {testOmniRouteMutation.isPending ? 'Checking...' : 'Test Container'}
                    </button>
                  ) : (
                    <span className={p.configured ? 'text-emerald-400 font-medium' : 'text-slate-500'}>
                      {p.configured ? 'Configured on Server' : 'Not Set in Environment'}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {aiUsage && (
            <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-400">
              <span>Total AI Calls: {aiUsage.calls}</span>
              <span>Tokens Used: {Number(aiUsage.total_tokens || 0).toLocaleString()}</span>
              <span>Est. Spend: ${Number(aiUsage.total_cost_usd || 0).toFixed(4)}</span>
            </div>
          )}
        </section>
      </div>

      {/* Research Defaults & Approval Gate Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveSettingsMutation.mutate(undefined);
        }}
        className="p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-5"
      >
        <h2 className="text-base font-semibold text-slate-100">
          Backtest Defaults, Storage Directories & Validation Approval Criteria
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <label htmlFor="set-cap" className="block text-slate-400 mb-1">Default Capital ($)</label>
            <input id="set-cap" type="number" value={capital} onChange={(e) => setCapital(Number(e.target.value))} className="w-full h-9 px-3 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
          </div>
          <div>
            <label htmlFor="set-comm" className="block text-slate-400 mb-1">Commission ($/share)</label>
            <input id="set-comm" type="number" step={0.001} value={commission} onChange={(e) => setCommission(Number(e.target.value))} className="w-full h-9 px-3 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
          </div>
          <div>
            <label htmlFor="set-slip" className="block text-slate-400 mb-1">Slippage (bps)</label>
            <input id="set-slip" type="number" step={1} value={slippage} onChange={(e) => setSlippage(Number(e.target.value))} className="w-full h-9 px-3 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
          </div>
          <div>
            <label htmlFor="set-risk" className="block text-slate-400 mb-1">Risk per Trade (%)</label>
            <input id="set-risk" type="number" step={0.1} value={riskPct} onChange={(e) => setRiskPct(Number(e.target.value))} className="w-full h-9 px-3 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
          </div>
          <div>
            <label htmlFor="set-tz" className="block text-slate-400 mb-1">Market Timezone</label>
            <input id="set-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} className="w-full h-9 px-3 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
          </div>
          <div>
            <label htmlFor="set-ddir" className="block text-slate-400 mb-1">Local Data Directory</label>
            <input id="set-ddir" value={dataDir} onChange={(e) => setDataDir(e.target.value)} className="w-full h-9 px-3 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
          </div>
          <div>
            <label htmlFor="set-bdir" className="block text-slate-400 mb-1">Backup Directory</label>
            <input id="set-bdir" value={backupDir} onChange={(e) => setBackupDir(e.target.value)} className="w-full h-9 px-3 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
          </div>
          <div className="flex items-end pb-2">
            <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
              <input type="checkbox" checked={singleUser} onChange={(e) => setSingleUser(e.target.checked)} className="accent-blue-500" />
              <span>Single-User Local Mode</span>
            </label>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-800">
          <p className="text-xs font-medium text-slate-300 mb-3">
            Strategy Validation Gate Thresholds (Required to mark a strategy "Validated")
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
            <div>
              <label htmlFor="gate-trades" className="block text-slate-400 mb-1">Min OOS Trades</label>
              <input id="gate-trades" type="number" value={minTrades} onChange={(e) => setMinTrades(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="gate-expr" className="block text-slate-400 mb-1">Min Expectancy (R)</label>
              <input id="gate-expr" type="number" step={0.05} value={minExpR} onChange={(e) => setMinExpR(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="gate-dd" className="block text-slate-400 mb-1">Max Drawdown (%)</label>
              <input id="gate-dd" type="number" value={maxDd} onChange={(e) => setMaxDd(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="gate-pf" className="block text-slate-400 mb-1">Min Profit Factor</label>
              <input id="gate-pf" type="number" step={0.05} value={minPf} onChange={(e) => setMinPf(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
            <div>
              <label htmlFor="gate-sharpe" className="block text-slate-400 mb-1">Min OOS Sharpe</label>
              <input id="gate-sharpe" type="number" step={0.1} value={minSharpe} onChange={(e) => setMinSharpe(Number(e.target.value))} className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100" />
            </div>
          </div>
        </div>

        {/* EOD Webhook Alerts & Earnings Gap Guard */}
        <div className="pt-4 border-t border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-slate-200">
                EOD Scanner Webhook Alerts & Earnings Gap Guard
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Supports HTTPS Discord, Slack, or Telegram webhook endpoints. Saved URLs are masked and excluded from backup exports.
              </p>
            </div>
            {settingsQuery.data?.settings.webhook_configured && (
              <span className="text-[11px] font-mono text-emerald-400">
                Saved: {settingsQuery.data.settings.webhook_url_masked}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 text-xs items-end">
            <div className="lg:col-span-6">
              <label htmlFor="set-webhook" className="block text-slate-400 mb-1">
                Webhook URL (Discord / Slack / Telegram)
              </label>
              <input
                id="set-webhook"
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder={
                  settingsQuery.data?.settings.webhook_configured
                    ? 'Leave blank to keep saved webhook, or paste a new HTTPS URL'
                    : 'https://discord.com/api/webhooks/...'
                }
                className="w-full h-9 px-3 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100 placeholder:text-slate-600"
              />
            </div>
            <div className="lg:col-span-2">
              <label htmlFor="set-blackout" className="block text-slate-400 mb-1">Earnings Blackout (d)</label>
              <input
                id="set-blackout"
                type="number"
                min={0}
                max={30}
                value={earningsBlackoutDays}
                onChange={(e) => setEarningsBlackoutDays(Math.max(0, Math.min(30, Number(e.target.value) || 0)))}
                className="w-full h-9 px-2.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-slate-100"
              />
            </div>
            <div className="lg:col-span-4 flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer mr-1 h-9">
                <input
                  type="checkbox"
                  checked={webhookEnabled}
                  onChange={(e) => setWebhookEnabled(e.target.checked)}
                  className="accent-blue-500"
                />
                <span>Enable Push</span>
              </label>
              <button
                type="button"
                disabled={testWebhookMutation.isPending || (!webhookUrl.trim() && !settingsQuery.data?.settings.webhook_configured)}
                onClick={() => testWebhookMutation.mutate()}
                className="h-9 px-3 rounded-lg bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 disabled:opacity-50 text-slate-200 cursor-pointer whitespace-nowrap"
              >
                {testWebhookMutation.isPending ? 'Testing...' : 'Send Test Alert'}
              </button>
              {settingsQuery.data?.settings.webhook_configured && (
                <button
                  type="button"
                  disabled={saveSettingsMutation.isPending}
                  onClick={() => saveSettingsMutation.mutate({ clearWebhook: true })}
                  className="h-9 px-3 rounded-lg border border-slate-700 hover:border-red-800 hover:text-red-300 text-slate-400 cursor-pointer whitespace-nowrap"
                >
                  Clear URL
                </button>
              )}
            </div>
          </div>
        </div>

        <button
          type="submit"
          disabled={saveSettingsMutation.isPending}
          className="h-10 px-5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
        >
          Save Workspace Settings
        </button>
      </form>

      {/* Database Backup & Security Audit Log */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <section className="xl:col-span-5 p-5 rounded-xl bg-[#111827] border border-slate-800 space-y-4">
          <h2 className="text-base font-semibold text-slate-100">Database Backup & Restore</h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Export and atomically restore strategies, version history, tracked symbols, earnings dates, paper orders, and journal trades as a portable JSON snapshot (excludes credentials and webhook URLs).
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleExportBackup}
              className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Export Backup JSON</span>
            </button>
            <label className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>Import Backup JSON</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => handleRestoreBackup(e.target.files?.[0] ?? null)}
                className="sr-only"
              />
            </label>
          </div>
        </section>

        <section className="xl:col-span-7 rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800">
            <h2 className="text-sm font-semibold text-slate-100">Security & Activity Audit Log</h2>
          </div>
          <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/70 text-xs font-mono">
            {(auditQuery.data?.logs ?? []).map((log) => (
              <div key={log.id} className="px-5 py-2.5 flex items-center justify-between gap-3">
                <span className="text-slate-300 truncate">
                  {log.actor} · <span className="text-blue-300">{log.action}</span> ({log.resource})
                </span>
                <span className="text-slate-500 shrink-0">{log.created_at}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
