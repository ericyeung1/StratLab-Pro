import { db } from '../db.ts';
import type { ProvenanceClass } from '../provenance.ts';
import type { AdjustmentType, Timeframe } from '../../src/quant/types.ts';

export type ProvenanceGateResult =
  | {
      ok: true;
      provenanceClass: ProvenanceClass;
      isDemoRun: boolean;
      provenanceWarning: string;
    }
  | {
      ok: false;
      error: string;
      blockedDatasets: Array<{ symbol: string; timeframe: string; provenanceClass: string; isQuarantined: boolean }>;
    };

export function evaluateDatasetProvenance(
  symbols: string[],
  timeframe: Timeframe,
  adjustment: AdjustmentType,
  allowDemoData: boolean
): ProvenanceGateResult {
  const blockedDatasets: Array<{
    symbol: string;
    timeframe: string;
    provenanceClass: string;
    isQuarantined: boolean;
  }> = [];
  const classes = new Set<ProvenanceClass>();

  for (const sym of symbols) {
    const upper = sym.toUpperCase();
    const row = db
      .prepare(
        `SELECT provenance_class, is_quarantined, bar_count FROM datasets WHERE symbol = ? AND timeframe = ? AND adjustment = ?`
      )
      .get(upper, timeframe, adjustment) as
      | { provenance_class: string | null; is_quarantined: number | null; bar_count: number | null }
      | undefined;
    const prov: ProvenanceClass = row
      ? ((row.provenance_class as ProvenanceClass | undefined) || 'UNKNOWN')
      : allowDemoData
        ? 'SYNTHETIC'
        : 'UNKNOWN';
    const isQuarantined = row ? Boolean(row.is_quarantined) : true;
    classes.add(prov);
    if (!row || prov !== 'REAL' || isQuarantined) {
      blockedDatasets.push({
        symbol: upper,
        timeframe,
        provenanceClass: prov,
        isQuarantined,
      });
    }
  }

  if (blockedDatasets.length > 0 && !allowDemoData) {
    const list = blockedDatasets
      .map((b) => `${b.symbol} (${b.provenanceClass}${b.isQuarantined ? ', quarantined' : ''})`)
      .join(', ');
    return {
      ok: false,
      error: `Blocked: research runs cannot execute on synthetic, unknown, or quarantined datasets unless demo mode (allowDemoData=true) is explicitly enabled. Affected: ${list}.`,
      blockedDatasets,
    };
  }

  const provenanceClass: ProvenanceClass = classes.has('SYNTHETIC')
    ? 'SYNTHETIC'
    : classes.has('UNKNOWN')
      ? 'UNKNOWN'
      : 'REAL';
  const isDemoRun = provenanceClass !== 'REAL';
  const provenanceWarning = isDemoRun
    ? `Demo/Non-REAL run (${provenanceClass}): results use synthetic or unverified market data and must not be used for live trading decisions.`
    : '';
  return { ok: true, provenanceClass, isDemoRun, provenanceWarning };
}
