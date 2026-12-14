import crypto from 'node:crypto';
import type { CanonicalBar } from './ecosystemTypes.ts';

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJsonStringify(item)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJsonStringify(obj[k])).join(',') + '}';
}

export function computeBarsContentDigest(bars: unknown[]): string {
  const canonical = canonicalJsonStringify(bars);
  const hex = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  return `sha256:${hex}`;
}

export interface TerminalBarsExportResponse {
  schemaVersion: number;
  instrumentId: string;
  interval: string;
  adjustments: string;
  from: string;
  to: string;
  provenanceClass: string;
  provider: string;
  generatedAt: string;
  contentDigest: string;
  bars: CanonicalBar[];
}

export async function importBarsFromTerminal(params: {
  instrumentId: string;
  interval: string;
  from: string;
  to: string;
  adjustments?: string;
  includePartial?: boolean;
  appUserId: string;
  requestId?: string;
}): Promise<TerminalBarsExportResponse> {
  if (process.env.ECO_IMPORT_BARS !== '1') {
    throw new Error('ECO_IMPORT_BARS is disabled.');
  }
  const baseUrl = process.env.TERMINAL_BASE_URL?.trim().replace(/\/+$/, '');
  const token = process.env.TERMINAL_SERVICE_TOKEN?.trim();
  if (!baseUrl || !token) {
    throw new Error('TERMINAL_BASE_URL and TERMINAL_SERVICE_TOKEN are required.');
  }

  const qs = new URLSearchParams({
    instrumentId: params.instrumentId,
    interval: params.interval,
    from: params.from,
    to: params.to,
    adjustments: params.adjustments || 'split',
    includePartial: String(Boolean(params.includePartial)),
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(`${baseUrl}/api/export/bars?${qs.toString()}`, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Request-Id': params.requestId || crypto.randomUUID(),
        'X-App-User-Id': params.appUserId,
      },
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Terminal bars export failed (${res.status}): ${errBody.slice(0, 200)}`);
    }
    const data = (await res.json()) as TerminalBarsExportResponse;
    if (!data || !Array.isArray(data.bars) || typeof data.contentDigest !== 'string') {
      throw new Error('Malformed bars export response from Terminal.');
    }
    const expectedDigest = computeBarsContentDigest(data.bars);
    if (data.contentDigest !== expectedDigest) {
      throw new Error(`contentDigest mismatch: expected ${expectedDigest}, got ${data.contentDigest}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}
