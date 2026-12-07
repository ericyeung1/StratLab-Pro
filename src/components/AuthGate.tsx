import React, { useState } from 'react';
import { Lock, ShieldCheck, ArrowRight, AlertCircle } from 'lucide-react';
import { apiFetch, setSessionToken } from '../lib/api';

export interface AuthUser {
  id: number;
  username: string;
  role: string;
}

interface AuthGateProps {
  hasUsers: boolean;
  singleUserMode: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthGate({ hasUsers, singleUserMode, onAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<'setup' | 'login'>(hasUsers ? 'login' : 'setup');
  const [username, setUsername] = useState(hasUsers ? '' : 'trader');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (username.trim().length < 3) {
      setError('Username must be at least 3 characters.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (mode === 'setup' && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const endpoint = mode === 'setup' ? '/api/auth/register' : '/api/auth/login';
      const data = await apiFetch<{ token: string; user: AuthUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password }),
      });
      setSessionToken(data.token);
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 border border-slate-800 bg-[#111827] rounded-xl overflow-hidden">
        {/* Left context panel */}
        <div className="lg:col-span-5 p-6 sm:p-8 bg-[#0E1422] border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col justify-between gap-8">
          <div>
            <p className="text-xs font-mono text-slate-400 tracking-wide">
              LOCAL-FIRST RESEARCH WORKSPACE
            </p>
            <h1 className="mt-3 text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
              ApexSwing Lab
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-slate-400">
              Private quantitative research environment for swing-trading strategy design, event-driven backtesting, parameter stability heatmaps, walk-forward validation, and trade journaling.
            </p>
          </div>

          <div className="space-y-4 pt-6 border-t border-slate-800/80 text-xs text-slate-400">
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                <span className="text-slate-200 font-medium">Live trading disabled.</span> Research and paper-tracking only; order routing remains locked off.
              </p>
            </div>
            <div className="flex items-start gap-3">
              <Lock className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                <span className="text-slate-200 font-medium">Local scrypt credential hashing.</span> Session tokens stay in memory and API keys remain strictly server-side.
              </p>
            </div>
          </div>
        </div>

        {/* Right form panel */}
        <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-center">
          <div className="mb-6">
            <h2 className="text-xl font-semibold text-slate-50">
              {mode === 'setup' ? 'Create Local Admin Account' : 'Sign In to Strategy Lab'}
            </h2>
            <p className="mt-1.5 text-sm text-slate-400">
              {mode === 'setup'
                ? 'First-run workspace bootstrap. Choose a local username and strong password to protect your research database.'
                : 'Enter your local lab credentials to access strategies, market cache, and trade journal.'}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 p-3.5 rounded-lg bg-red-950/50 border border-red-800/60 text-sm text-red-200"
            >
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="auth-username" className="block text-sm font-medium text-slate-300 mb-1.5">
                Username
              </label>
              <input
                id="auth-username"
                name="username"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. trader"
                className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-slate-100 placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-sm font-medium text-slate-300 mb-1.5">
                Password
              </label>
              <input
                id="auth-password"
                name="password"
                type="password"
                autoComplete={mode === 'setup' ? 'new-password' : 'current-password'}
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-slate-100 placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>

            {mode === 'setup' && (
              <div>
                <label htmlFor="auth-confirm" className="block text-sm font-medium text-slate-300 mb-1.5">
                  Confirm Password
                </label>
                <input
                  id="auth-confirm"
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-slate-100 placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full h-11 mt-2 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-medium text-sm transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>
                {loading
                  ? 'Authenticating...'
                  : mode === 'setup'
                  ? 'Initialize Workspace & Sign In'
                  : 'Sign In'}
              </span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>

          {hasUsers && !singleUserMode && (
            <div className="mt-5 pt-4 border-t border-slate-800 text-center">
              <button
                type="button"
                onClick={() => {
                  setMode(mode === 'login' ? 'setup' : 'login');
                  setError(null);
                }}
                className="text-xs text-slate-400 hover:text-slate-200 underline underline-offset-4 cursor-pointer"
              >
                {mode === 'login' ? 'Create an additional local account' : 'Back to Sign In'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
