import { HistoryPoint, HistoryPoolEntry, ProviderSnapshot, averageRemainingPct } from './types';

export const HISTORY_HEARTBEAT_MS = 30 * 60 * 1000;
export const HISTORY_MANUAL_MIN_MS = 5 * 60 * 1000;

function signatureFromRecordedProviders(
  providers: Array<{
    id: string;
    remainingPct: number;
    balanceAmount?: number;
    pools?: HistoryPoolEntry[];
  }>
): string {
  return [...providers]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((p) => {
      const pools = Array.isArray(p.pools)
        ? [...p.pools]
            .sort((x, y) => x.id.localeCompare(y.id))
            .map(
              (pl) =>
                `${pl.id}:${pl.remainingPct ?? ''}:${pl.fiveHourPct ?? ''}:${pl.weeklyPct ?? ''}:${pl.balanceAmount ?? ''}`
            )
            .join(',')
        : '';
      return `${p.id}=${p.remainingPct}:${p.balanceAmount ?? ''}[${pools}]`;
    })
    .join('|');
}

export function shouldRecordHistoryPoint(
  lastPoint: HistoryPoint | undefined,
  nextSnapshots: ProviderSnapshot[],
  options?: { nowMs?: number; isManual?: boolean }
): boolean {
  const live = nextSnapshots.filter(
    (s) =>
      s.status === 'live' &&
      s.pools.some((p) => typeof p.remainingPct === 'number' || typeof p.balanceAmount === 'number')
  );
  if (live.length === 0) {
    return false;
  }
  if (!lastPoint) {
    return true;
  }

  const nowMs = options?.nowMs ?? Date.now();
  const lastMs = Date.parse(lastPoint.timestamp);
  if (!Number.isFinite(lastMs)) {
    return true;
  }

  const nextNormalized = live.map((s) => {
    const primaryBalPool = s.pools.find((p) => typeof p.balanceAmount === 'number');
    const hasNumericPct = s.pools.some((p) => typeof p.remainingPct === 'number');
    return {
      id: s.id,
      remainingPct: hasNumericPct ? averageRemainingPct(s.pools) : 0,
      balanceAmount: primaryBalPool?.balanceAmount,
      pools: s.pools.map((p) => ({
        id: p.id,
        remainingPct: p.remainingPct,
        fiveHourPct: p.fiveHourPct,
        weeklyPct: p.weeklyPct,
        balanceAmount: p.balanceAmount,
      })),
    };
  });

  if (signatureFromRecordedProviders(lastPoint.providers) !== signatureFromRecordedProviders(nextNormalized)) {
    return true;
  }

  const elapsed = nowMs - lastMs;
  if (options?.isManual && elapsed >= HISTORY_MANUAL_MIN_MS) {
    return true;
  }
  return elapsed >= HISTORY_HEARTBEAT_MS;
}

export interface HistoryInsightSummary {
  sampleCount: number;
  avgRemainingPct: number | null;
  minRemainingPct: number | null;
  burnRatePctPerHour: number | null;
  netDeltaPct: number | null;
  netDeltaUsd: number | null;
}

export interface HistoryInsightSample {
  timestampMs: number;
  remainingPct: number | null;
  balanceAmount: number | null;
}

const RESET_JUMP_THRESHOLD_PCT = 15;

export function computeHistoryInsights(samples: HistoryInsightSample[]): HistoryInsightSummary {
  const ordered = [...samples]
    .filter((s) => Number.isFinite(s.timestampMs))
    .sort((a, b) => a.timestampMs - b.timestampMs);

  const pctSamples = ordered.filter(
    (s): s is { timestampMs: number; remainingPct: number; balanceAmount: number | null } =>
      typeof s.remainingPct === 'number' && Number.isFinite(s.remainingPct)
  );
  const balSamples = ordered.filter(
    (s): s is { timestampMs: number; remainingPct: number | null; balanceAmount: number } =>
      typeof s.balanceAmount === 'number' && Number.isFinite(s.balanceAmount)
  );

  let avgRemainingPct: number | null = null;
  let minRemainingPct: number | null = null;
  let burnRatePctPerHour: number | null = null;
  let netDeltaPct: number | null = null;

  if (pctSamples.length > 0) {
    const sum = pctSamples.reduce((acc, s) => acc + s.remainingPct, 0);
    avgRemainingPct = Math.round(sum / pctSamples.length);
    minRemainingPct = Math.min(...pctSamples.map((s) => Math.round(s.remainingPct)));

    if (pctSamples.length >= 2) {
      let consumedPct = 0;
      let activeDurationMs = 0;
      let latestSpanStartIdx = 0;

      for (let i = 1; i < pctSamples.length; i++) {
        const prev = pctSamples[i - 1];
        const curr = pctSamples[i];
        const diff = curr.remainingPct - prev.remainingPct;
        const dt = curr.timestampMs - prev.timestampMs;

        if (diff > RESET_JUMP_THRESHOLD_PCT) {
          latestSpanStartIdx = i;
          continue;
        }
        if (dt > 0) {
          activeDurationMs += dt;
          if (diff < 0) {
            consumedPct += -diff;
          }
        }
      }

      if (activeDurationMs >= 60_000 && consumedPct > 0) {
        burnRatePctPerHour = Number((consumedPct / (activeDurationMs / 3_600_000)).toFixed(1));
      } else if (activeDurationMs >= 60_000) {
        burnRatePctPerHour = 0;
      }

      const spanStart = pctSamples[latestSpanStartIdx];
      const spanEnd = pctSamples[pctSamples.length - 1];
      if (spanEnd.timestampMs > spanStart.timestampMs || latestSpanStartIdx < pctSamples.length - 1) {
        netDeltaPct = Math.round(spanEnd.remainingPct - spanStart.remainingPct);
      }
    }
  }

  let netDeltaUsd: number | null = null;
  if (balSamples.length >= 2) {
    const firstBal = balSamples[0].balanceAmount;
    const lastBal = balSamples[balSamples.length - 1].balanceAmount;
    netDeltaUsd = Number((lastBal - firstBal).toFixed(2));
  }

  return {
    sampleCount: ordered.length,
    avgRemainingPct,
    minRemainingPct,
    burnRatePctPerHour,
    netDeltaPct,
    netDeltaUsd,
  };
}
