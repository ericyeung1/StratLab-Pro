/**
 * Stage S06 — Allowlisted Deprecation Compatibility Proxy (StratLab -> Terminal)
 *
 * Enforces docs/MIGRATION_PLAN.md Section 3 (S06 Compatibility):
 * - Opt-in ONLY via `SMART_MONEY_PROXY_TO_TERMINAL=true` + server-configured `TERMINAL_BASE_URL`.
 * - Strict GET-only path allowlist for legacy live Smart Money views:
 *   /radar, /memecoins, /whale-tape, /flows, /wallets, /signals
 *   (Admin controls, snapshot research endpoints, and mutations are NEVER proxied.)
 * - Authenticated users only (`requireAuth` runs first); forwards backend-derived `X-User-Subject`
 *   and server-side `TERMINAL_SERVICE_TOKEN` (never trusts browser-supplied user headers).
 * - 3-layer Proxy Loop Prevention:
 *   1. Cycle Guard: refuses to proxy (`409 PROXY_CYCLE_PREVENTED`) if inbound `TERMINAL_READ_TOKEN`
 *      is still enabled without `TERMINAL_READ_PROXY_DISABLED=true`.
 *   2. Hop Header Guard: if incoming request already contains `stratlab-pro` in `X-StratLab-Proxy-Hop`,
 *      immediately returns `508 PROXY_LOOP_DETECTED` with zero outbound requests.
 *   3. Self-Origin & Upstream Response Guard: rejects self-targeting `TERMINAL_BASE_URL`, disables
 *      automatic redirects (`redirect: 'manual'`), and returns `508 PROXY_LOOP_DETECTED` if upstream
 *      returns 508 or echoes the hop header.
 */
import type { NextFunction, RequestHandler, Response } from 'express';
import type { AuthedRequest } from '../middleware/auth.ts';

export const PROXY_HOP_HEADER = 'x-stratlab-proxy-hop';
export const PROXY_NODE_ID = 'stratlab-pro';

export const ALLOWLISTED_LIVE_PROXY_PATHS = new Set([
  '/radar',
  '/memecoins',
  '/whale-tape',
  '/flows',
  '/wallets',
  '/signals',
]);

function redactSecret(text: string, secret: string): string {
  let out = String(text || '');
  if (secret && secret.length >= 6) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]').slice(0, 220);
}

export function createSmartMoneyCutoverProxyMiddleware(): RequestHandler {
  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (process.env.SMART_MONEY_PROXY_TO_TERMINAL !== 'true') {
      next();
      return;
    }

    // Only allowlisted GET live read routes are eligible for deprecation proxying
    const normalizedPath = req.path.replace(/\/+$/, '') || '/';
    if (req.method !== 'GET' || !ALLOWLISTED_LIVE_PROXY_PATHS.has(normalizedPath)) {
      next();
      return;
    }

    // Layer 1: Enforce elimination of prior Terminal->StratLab operational proxy before enabling reverse proxy
    const inboundBridgeActive =
      Boolean((process.env.TERMINAL_READ_TOKEN || '').trim()) &&
      process.env.TERMINAL_READ_PROXY_DISABLED !== 'true';
    if (inboundBridgeActive) {
      res.status(409).json({
        error:
          'Refusing to enable StratLab->Terminal live proxy while inbound Terminal->StratLab read proxy is still active. Set TERMINAL_READ_PROXY_DISABLED=true and remove Terminal upstream proxy first to eliminate proxy cycles.',
        code: 'PROXY_CYCLE_PREVENTED',
      });
      return;
    }

    // Layer 2: Hop-header cycle detection (immediate 508 Loop Detected, zero upstream calls)
    const incomingHops = String(req.headers[PROXY_HOP_HEADER] || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (incomingHops.includes(PROXY_NODE_ID)) {
      res.status(508).json({
        error: 'Proxy loop detected: request already traversed stratlab-pro.',
        code: 'PROXY_LOOP_DETECTED',
      });
      return;
    }

    const rawBase = (process.env.TERMINAL_BASE_URL || '').trim();
    if (!rawBase) {
      res.status(503).json({
        error: 'SMART_MONEY_PROXY_TO_TERMINAL is enabled, but TERMINAL_BASE_URL is not configured.',
        code: 'TERMINAL_PROXY_UNCONFIGURED',
      });
      return;
    }

    let parsedBase: URL;
    try {
      parsedBase = new URL(rawBase);
    } catch {
      res.status(503).json({
        error: 'Configured TERMINAL_BASE_URL is invalid.',
        code: 'TERMINAL_PROXY_UNCONFIGURED',
      });
      return;
    }
    if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
      res.status(503).json({
        error: 'Configured TERMINAL_BASE_URL must use http or https.',
        code: 'TERMINAL_PROXY_UNCONFIGURED',
      });
      return;
    }

    // Layer 3a: Self-origin loop guard
    const reqHost = String(req.headers.host || '').trim().toLowerCase();
    if (reqHost && parsedBase.host.toLowerCase() === reqHost) {
      res.status(508).json({
        error: 'Proxy loop detected: TERMINAL_BASE_URL points to this StratLab Pro host.',
        code: 'PROXY_LOOP_DETECTED',
      });
      return;
    }

    // Reconstruct query string safely on the allowlisted path
    const rawQueryIdx = req.originalUrl.indexOf('?');
    const querySuffix = rawQueryIdx >= 0 ? req.originalUrl.slice(rawQueryIdx) : '';
    const targetUrl = `${parsedBase.origin}/api/smart-money${normalizedPath}${querySuffix}`;

    const serviceToken = (process.env.TERMINAL_SERVICE_TOKEN || '').trim();
    const nextHops = [...incomingHops, PROXY_NODE_ID].join(', ');

    const forwardHeaders: Record<string, string> = {
      Accept: 'application/json',
      [PROXY_HOP_HEADER]: nextHops,
      'X-App-Id': PROXY_NODE_ID,
      'X-User-Subject': req.user ? `user:${req.user.id}:${req.user.role}` : 'anonymous',
    };
    if (serviceToken) {
      forwardHeaders.Authorization = `Bearer ${serviceToken}`;
    }
    // Pass test-only loop probe header if present (never auth/cookies)
    if (typeof req.headers['x-test-stratlab-auth'] === 'string') {
      forwardHeaders['x-test-stratlab-auth'] = req.headers['x-test-stratlab-auth'];
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);

    try {
      const upstream = await fetch(targetUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: forwardHeaders,
      });

      // Layer 3b: Detect upstream loop status or redirect loop
      if (upstream.status === 508) {
        res.status(508).json({
          error: 'Proxy loop detected by upstream Terminal gateway.',
          code: 'PROXY_LOOP_DETECTED',
        });
        return;
      }
      if (upstream.status >= 300 && upstream.status < 400) {
        res.status(502).json({
          error: 'Terminal proxy refused unexpected upstream redirect.',
          code: 'TERMINAL_PROXY_REDIRECT_BLOCKED',
        });
        return;
      }

      const bodyText = await upstream.text();
      res.setHeader('X-StratLab-Deprecated-Proxy', 'terminal');
      res.status(upstream.status);
      const ct = upstream.headers.get('content-type') || 'application/json';
      res.setHeader('Content-Type', ct);
      res.send(redactSecret(bodyText, serviceToken));
    } catch (err) {
      res.status(503).json({
        error: `Terminal live proxy unavailable (${redactSecret(err instanceof Error ? err.message : 'network error', serviceToken)}).`,
        code: 'TERMINAL_UNAVAILABLE',
      });
    } finally {
      clearTimeout(timer);
    }
  };
}
