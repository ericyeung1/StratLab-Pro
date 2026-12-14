import { isCryptoSymbol, priceDecimals } from '../quant/cryptoUtils';

// In-memory session token (never written to localStorage/sessionStorage)
let sessionToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setSessionToken(token: string | null): void {
  sessionToken = token;
}

export function getSessionToken(): string | null {
  return sessionToken;
}

export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorizedCallback = fn;
}

const API_BASE = import.meta.env.VITE_API_BASE || '';

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
}

export async function apiFetch<T = any>(
  path: string,
  options: ApiFetchOptions = {}
): Promise<T> {
  const { timeoutMs = 45_000, signal: callerSignal, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  if (!headers.has('Content-Type') && fetchOptions.body && typeof fetchOptions.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (sessionToken) {
    headers.set('Authorization', `Bearer ${sessionToken}`);
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer =
    timeoutMs > 0
      ? window.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...fetchOptions,
      credentials: fetchOptions.credentials ?? 'include',
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new Error('Request timed out. The server took too long to respond — please try again.');
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Request was cancelled.');
    }
    throw new Error('Unable to reach the ApexSwing Lab server. Check your connection and retry.');
  } finally {
    if (timer !== null) window.clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
  }

  if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/register') {
    sessionToken = null;
    if (onUnauthorizedCallback) onUnauthorizedCallback();
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    let errMsg = `Request failed (${res.status})`;
    if (contentType.includes('application/json')) {
      const data = await res.json().catch(() => null);
      if (data?.error) errMsg = data.error;
    }
    throw new Error(errMsg);
  }

  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export function fmtCurrency(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtSignedCurrency(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtPct(val: number | null | undefined, digits = 2, signed = false): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = signed && val > 0 ? '+' : '';
  return `${sign}${val.toFixed(digits)}%`;
}

export function fmtNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  return val.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const dec = priceDecimals(val);
  const sign = val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  })}`;
}

export function fmtQty(val: number | null | undefined, symbol?: string): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const isFrac = !Number.isInteger(val) || (symbol ? isCryptoSymbol(symbol) : false);
  if (!isFrac) {
    return Math.round(val).toLocaleString('en-US');
  }
  const abs = Math.abs(val);
  const maxFrac = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return val.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFrac,
  });
}

export function fmtCompactVol(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const abs = Math.abs(val);
  if (abs >= 1e9) return `${(val / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${(val / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${(val / 1e3).toFixed(1)}K`;
  return String(Math.round(val));
}

export function csvCell(val: unknown): string {
  const s = String(val ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function classifyDataSource(
  provider: string | null | undefined,
  provenanceClass?: string | null,
  isQuarantined?: boolean | number | null
): {
  label: string;
  shortLabel: string;
  isLive: boolean;
  toneClass: string;
} {
  const prov = (provenanceClass || '').toUpperCase();
  const quarantined = Boolean(isQuarantined);
  if (prov === 'REAL' && !quarantined) {
    const p = (provider || '').toLowerCase();
    if (p.includes('csv')) {
      return { label: 'REAL · CSV Import', shortLabel: 'REAL', isLive: true, toneClass: 'text-sky-400' };
    }
    return { label: `REAL · ${provider || 'Verified Feed'}`, shortLabel: 'REAL', isLive: true, toneClass: 'text-emerald-400' };
  }
  if (prov === 'SYNTHETIC') {
    return {
      label: quarantined ? 'SYNTHETIC (Quarantined Demo)' : 'SYNTHETIC Demo',
      shortLabel: 'SYNTHETIC',
      isLive: false,
      toneClass: 'text-amber-400',
    };
  }
  if (prov === 'UNKNOWN') {
    return {
      label: quarantined ? 'UNKNOWN (Quarantined Legacy)' : 'UNKNOWN Provenance',
      shortLabel: 'UNKNOWN',
      isLive: false,
      toneClass: 'text-rose-400',
    };
  }
  const p = (provider || '').toLowerCase();
  if (p.includes('binance') || p.includes('coinbase')) {
    return { label: 'Live Crypto', shortLabel: 'Live', isLive: true, toneClass: 'text-emerald-400' };
  }
  if (p.includes('yahoo') && !p.includes('fallback')) {
    return { label: 'Live Yahoo', shortLabel: 'Live', isLive: true, toneClass: 'text-emerald-400' };
  }
  if (p.includes('csv')) {
    return { label: 'CSV Import', shortLabel: 'CSV', isLive: true, toneClass: 'text-sky-400' };
  }
  return { label: 'SYNTHETIC / Unverified', shortLabel: 'SYNTHETIC', isLive: false, toneClass: 'text-amber-400' };
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
