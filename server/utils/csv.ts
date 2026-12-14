import type { OHLCVBar } from '../../src/quant/types.ts';
import type { ProvenanceClass } from '../provenance.ts';

export function csvCell(val: unknown): string {
  const s = String(val ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Parse an OHLCV CSV string into canonical bars, honoring `# provenance_class=...` comment lines.
 * Expected columns: date/timestamp, open, high, low, close, volume
 */
export function parseOhlcvCsv(csvText: string): {
  bars: OHLCVBar[];
  errors: string[];
  provenanceClass: ProvenanceClass;
} {
  const rawLines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let provenanceClass: ProvenanceClass = 'REAL';
  const lines: string[] = [];
  for (const line of rawLines) {
    if (line.startsWith('#')) {
      const m = line.match(/^#\s*provenance_class\s*=\s*([A-Za-z0-9_]+)/i);
      if (m) {
        const val = m[1].toUpperCase();
        if (val === 'REAL' || val === 'SYNTHETIC' || val === 'DEMO' || val === 'UNKNOWN') {
          provenanceClass = val as ProvenanceClass;
        }
      }
      continue;
    }
    lines.push(line);
  }

  if (lines.length < 2) {
    return { bars: [], errors: ['CSV must contain a header row and at least one OHLCV bar row.'], provenanceClass };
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
      provenanceClass,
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

  return { bars, errors, provenanceClass };
}
