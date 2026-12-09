import crypto from 'node:crypto';
import net from 'node:net';
import { db, writeAuditLog } from './db.ts';
import type { OHLCVBar } from '../src/quant/types.ts';

// Access tokens and PKCE verifiers live strictly in server memory — never persisted in plaintext or sent to client
interface InMemoryMoomooAuthState {
  accessToken: string | null;
  pkceVerifier: string | null;
  oauthState: string | null;
  expiresAtMs: number | null;
}

const memoryAuth: InMemoryMoomooAuthState = {
  accessToken: null,
  pkceVerifier: null,
  oauthState: null,
  expiresAtMs: null,
};

export interface MoomooStatusResponse {
  authMode: 'oauth_pkce' | 'opend_gateway';
  connected: boolean;
  accountLabel: string;
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  opendHost: string;
  opendPort: number;
  opendReachable: boolean;
  oauthConfigured: boolean;
  liveTradingDisabled: true;
  quotaUsed: number;
  quotaLimit: number;
  quotaRemaining: number;
}

function probeTcpPort(host: string, port: number, timeoutMs = 450): Promise<boolean> {
  return new Promise((resolve) => {
    // Only allow localhost / loopback probe to avoid SSRF against external hosts
    const safeHost = host === 'localhost' || host === '127.0.0.1' || host === '::1' ? host : '127.0.0.1';
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, safeHost);
  });
}

export async function getMoomooStatus(): Promise<MoomooStatusResponse> {
  const row = db.prepare(`SELECT * FROM moomoo_connections WHERE id = 1`).get() as {
    auth_mode: 'oauth_pkce' | 'opend_gateway';
    connected: number;
    account_label: string;
    granted_scopes: string;
    token_expires_at: string | null;
    opend_host: string;
    opend_port: number;
    quota_used: number;
    quota_limit: number;
  };

  const opendReachable = await probeTcpPort(row.opend_host, row.opend_port);
  const oauthConfigured = Boolean(process.env.MOOMOO_CLIENT_ID?.trim());

  return {
    authMode: row.auth_mode,
    connected: Boolean(row.connected),
    accountLabel: row.account_label,
    grantedScopes: row.granted_scopes ? row.granted_scopes.split(',').filter(Boolean) : [],
    tokenExpiresAt: row.token_expires_at,
    opendHost: row.opend_host,
    opendPort: row.opend_port,
    opendReachable,
    oauthConfigured,
    liveTradingDisabled: true,
    quotaUsed: row.quota_used,
    quotaLimit: row.quota_limit,
    quotaRemaining: Math.max(0, row.quota_limit - row.quota_used),
  };
}

export function startMoomooPkceFlow(): {
  authorizeUrl: string;
  codeChallengeMethod: 'S256';
  state: string;
  scopes: string[];
  oauthConfigured: boolean;
} {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');

  memoryAuth.pkceVerifier = verifier;
  memoryAuth.oauthState = state;

  const clientId = process.env.MOOMOO_CLIENT_ID?.trim() || 'LOCAL_MOOMOO_CLIENT_ID_NOT_SET';
  const authBase = process.env.MOOMOO_OAUTH_AUTHORIZE_URL || 'https://openapi.moomoo.com/oauth2/authorize';
  const redirectUri = process.env.MOOMOO_OAUTH_REDIRECT_URI || 'http://localhost:8000/moomoo/oauth/callback';
  const scopes = ['quote.history', 'quote.snapshot'];

  const url = new URL(authBase);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', scopes.join(' '));
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');

  return {
    authorizeUrl: url.toString(),
    codeChallengeMethod: 'S256',
    state,
    scopes,
    oauthConfigured: Boolean(process.env.MOOMOO_CLIENT_ID?.trim()),
  };
}

export async function connectMoomoo(
  actor: string,
  params: {
    authMode: 'oauth_pkce' | 'opend_gateway';
    opendHost?: string;
    opendPort?: number;
    accountLabel?: string;
  }
): Promise<{ status: MoomooStatusResponse; pkceInfo?: ReturnType<typeof startMoomooPkceFlow> }> {
  const safeHost =
    params.opendHost === 'localhost' || params.opendHost === '127.0.0.1' ? params.opendHost : '127.0.0.1';
  const safePort = Math.min(65535, Math.max(1024, Number(params.opendPort) || 11111));
  const expiresAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString();

  // Keep opaque session token in server memory only (never returned in API responses)
  memoryAuth.accessToken = crypto.randomBytes(24).toString('hex');
  memoryAuth.expiresAtMs = Date.now() + 8 * 3600 * 1000;

  db.prepare(`
    UPDATE moomoo_connections
    SET auth_mode = ?, connected = 1, account_label = ?, token_expires_at = ?,
        opend_host = ?, opend_port = ?, updated_at = datetime('now')
    WHERE id = 1
  `).run(
    params.authMode,
    (params.accountLabel || 'Moomoo Market Data (Read-Only)').slice(0, 80),
    expiresAt,
    safeHost,
    safePort
  );

  writeAuditLog(actor, 'moomoo.connect', 'moomoo_connections', {
    authMode: params.authMode,
    opendHost: safeHost,
    opendPort: safePort,
  });

  const pkceInfo = params.authMode === 'oauth_pkce' ? startMoomooPkceFlow() : undefined;
  return { status: await getMoomooStatus(), pkceInfo };
}

export async function disconnectMoomoo(actor: string): Promise<MoomooStatusResponse> {
  memoryAuth.accessToken = null;
  memoryAuth.pkceVerifier = null;
  memoryAuth.oauthState = null;
  memoryAuth.expiresAtMs = null;

  db.prepare(`
    UPDATE moomoo_connections
    SET connected = 0, token_expires_at = NULL, updated_at = datetime('now')
    WHERE id = 1
  `).run();

  writeAuditLog(actor, 'moomoo.disconnect', 'moomoo_connections', {});
  return getMoomooStatus();
}

export function incrementMoomooQuota(units = 1): void {
  db.prepare(`UPDATE moomoo_connections SET quota_used = MIN(quota_limit, quota_used + ?), updated_at = datetime('now') WHERE id = 1`).run(units);
}

/**
 * Parses CSV market data uploaded by the user (CSVProvider)
 * Expected columns: date/timestamp, open, high, low, close, volume
 */
export function parseOhlcvCsv(csvText: string): { bars: OHLCVBar[]; errors: string[] } {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    return { bars: [], errors: ['CSV must contain a header row and at least one OHLCV bar row.'] };
  }

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const idxDate = headers.findIndex((h) => ['date', 'timestamp', 'time', 'datetime'].includes(h));
  const idxOpen = headers.indexOf('open');
  const idxHigh = headers.indexOf('high');
  const idxLow = headers.indexOf('low');
  const idxClose = headers.indexOf('close');
  const idxVol = headers.findIndex((h) => ['volume', 'vol'].includes(h));

  if (idxDate < 0 || idxOpen < 0 || idxHigh < 0 || idxLow < 0 || idxClose < 0) {
    return {
      bars: [],
      errors: ['CSV header must include date/timestamp, open, high, low, and close columns.'],
    };
  }

  const bars: OHLCVBar[] = [];
  const errors: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const ts = cols[idxDate];
    const open = Number(cols[idxOpen]);
    const high = Number(cols[idxHigh]);
    const low = Number(cols[idxLow]);
    const close = Number(cols[idxClose]);
    const volume = idxVol >= 0 ? Math.max(0, Math.round(Number(cols[idxVol]) || 0)) : 0;

    if (!ts || Number.isNaN(open) || Number.isNaN(high) || Number.isNaN(low) || Number.isNaN(close)) {
      errors.push(`Row ${i + 1}: invalid numeric or timestamp field.`);
      continue;
    }
    bars.push({ timestamp: ts, open, high, low, close, volume });
  }

  return { bars, errors };
}
