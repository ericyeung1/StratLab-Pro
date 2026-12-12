/**
 * Stage S09 — Injectable Clock & Effective Platform Capabilities
 *
 * - Replaces hard-coded end dates with explicit parameters or an injectable clock.
 * - Reports REAL effective capabilities (StratLab Pro has no live broker execution engine,
 *   so liveTrading.supported and liveTrading.enabled are ALWAYS false regardless of env vars).
 */

export const RESEARCH_ENGINE_VERSION = 'stratlab-quant-1.0.0';

let clockFn: () => Date = () => new Date();

export function setClockForTests(fn: (() => Date) | null): void {
  clockFn = fn ?? (() => new Date());
}

export function getUtcDateString(now: Date = clockFn()): string {
  return now.toISOString().slice(0, 10);
}

export function getSafeTerminalWebUrl(): string | null {
  const raw = (process.env.TERMINAL_WEB_URL || process.env.VITE_TERMINAL_WEB_URL || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

export interface PlatformCapabilitiesReport {
  liveTradingEnabled: false;
  engineVersion: string;
  terminalWebUrl: string | null;
  capabilities: {
    liveTrading: {
      supported: false;
      enabled: false;
      envOverrideIgnored: boolean;
      reason: string;
    };
    paperSimulation: {
      supported: true;
      enabled: true;
    };
    durableResearchJobs: {
      supported: true;
      workerCommand: string;
    };
    historicalSmartMoneySnapshots: {
      supported: true;
      offlineCapable: true;
    };
  };
}

export function getEffectiveCapabilities(): PlatformCapabilitiesReport {
  const rawLiveEnv = (process.env.LIVE_TRADING_ENABLED || '').trim().toLowerCase();
  const envRequestedLive = rawLiveEnv === 'true' || rawLiveEnv === '1' || rawLiveEnv === 'yes';

  return {
    liveTradingEnabled: false,
    engineVersion: RESEARCH_ENGINE_VERSION,
    terminalWebUrl: getSafeTerminalWebUrl(),
    capabilities: {
      liveTrading: {
        supported: false,
        enabled: false,
        envOverrideIgnored: envRequestedLive,
        reason:
          'Live broker order execution is not implemented in StratLab Pro. Paper research simulation only.',
      },
      paperSimulation: {
        supported: true,
        enabled: true,
      },
      durableResearchJobs: {
        supported: true,
        workerCommand: 'npm run worker',
      },
      historicalSmartMoneySnapshots: {
        supported: true,
        offlineCapable: true,
      },
    },
  };
}
