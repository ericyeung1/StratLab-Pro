import crypto from 'node:crypto';

export interface EcoSessionClaims {
  iss: string;
  aud: string[];
  sub: string;
  name?: string;
  roles?: string[];
  sid?: string;
  iat?: number;
  exp: number;
}

const SUB_REGEX = /^[a-zA-Z0-9._@-]{1,128}$/;

function normalizePem(raw?: string): string | null {
  if (!raw || !raw.trim()) return null;
  return raw.trim().replace(/\\n/g, '\n');
}

function base64UrlDecode(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(b64, 'base64');
}

export function getEcosystemSsoMode(): 'off' | 'optional' | 'required' {
  const raw = (process.env.ECOSYSTEM_SSO || 'off').trim().toLowerCase();
  if (raw === 'optional' || raw === 'required') return raw;
  return 'off';
}

export function getAllowedReturnToOrigins(): string[] {
  const candidates = [
    process.env.ECOSYSTEM_SHELL_URL,
    process.env.TERMINAL_PUBLIC_URL,
    process.env.STRATLAB_PUBLIC_URL,
  ];
  const origins: string[] = [];
  for (const c of candidates) {
    if (!c?.trim()) continue;
    try {
      origins.push(new URL(c.trim()).origin);
    } catch {
      // ignore invalid URL
    }
  }
  return origins;
}

export function isValidReturnTo(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return getAllowedReturnToOrigins().includes(parsed.origin);
  } catch {
    return false;
  }
}

export function verifyEcoSessionToken(
  token: string,
  options?: { publicKeyPem?: string; nextPublicKeyPem?: string; nowSec?: number }
): { ok: true; claims: EcoSessionClaims } | { ok: false; reason: string } {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, reason: 'malformed_jwt' };
  }
  const [headerB64, payloadB64, sigB64] = parts;

  let header: { alg?: string; typ?: string; kid?: string };
  let claims: EcoSessionClaims;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }

  if (header.alg !== 'EdDSA') {
    return { ok: false, reason: 'invalid_alg' };
  }

  const keys = [
    normalizePem(options?.publicKeyPem ?? process.env.ECOSYSTEM_JWT_PUBLIC_KEY),
    normalizePem(options?.nextPublicKeyPem ?? process.env.ECOSYSTEM_JWT_PUBLIC_KEY_NEXT),
  ].filter((k): k is string => Boolean(k));

  if (keys.length === 0) {
    return { ok: false, reason: 'no_public_key' };
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const sigBuf = base64UrlDecode(sigB64);

  let verified = false;
  for (const pem of keys) {
    try {
      const keyObj = crypto.createPublicKey(pem);
      if (crypto.verify(null, signingInput, keyObj, sigBuf)) {
        verified = true;
        break;
      }
    } catch {
      // try next key
    }
  }

  if (!verified) {
    return { ok: false, reason: 'signature' };
  }

  if (claims.iss !== 'ecosystem-shell') {
    return { ok: false, reason: 'issuer' };
  }
  if (!Array.isArray(claims.aud) || !claims.aud.includes('stratlab')) {
    return { ok: false, reason: 'audience' };
  }
  if (typeof claims.sub !== 'string' || !SUB_REGEX.test(claims.sub)) {
    return { ok: false, reason: 'subject' };
  }
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec - 60) {
    return { ok: false, reason: 'expired' };
  }

  return { ok: true, claims };
}
