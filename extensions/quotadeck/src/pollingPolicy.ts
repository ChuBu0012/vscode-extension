import { computePoolPacing } from './pacing';
import { parseAgyResetTimestamp } from './timeFormat';
import { ProviderSnapshot } from './types';

const MAX_BACKOFF_MS = 30 * 60 * 1000;
export const ACTIVE_BURST_SECONDS = 60;
export const ACTIVE_COOLDOWN_POLLS = 3;
export const IMMINENT_RESET_WINDOW_MS = 120_000;
export const IMMINENT_RESET_CAP_MS = 30_000;
export const FOCUS_RETURN_COOLDOWN_MS = 60_000;

export interface ProviderScheduleState {
  nextDueMs: number;
  unchangedStreak: number;
  activeBurstRemaining: number;
  lastSignature: string;
  depletedUntilMs: number | null;
}

export type PollModeKind = 'active' | 'auto' | 'idle' | 'fixed';
export type PollUrgencyReason = 'drop' | 'low' | 'fast_pace' | 'reset_soon';

export interface PollStatusInfo {
  mode: PollModeKind;
  intervalSeconds: number;
  baseSeconds: number;
  smartEnabled: boolean;
  activeRemainingCooldown: number;
  nextPollAtMs?: number;
  urgencyReason?: PollUrgencyReason | null;
}

export function computeQuotaSignature(snapshots: ProviderSnapshot[]): string {
  return snapshots
    .map((s) => {
      const pools = s.pools
        .map((p) => `${p.id}:${p.remainingPct ?? ''}:${p.fiveHourPct ?? ''}:${p.weeklyPct ?? ''}:${p.balanceAmount ?? ''}`)
        .join(',');
      return `${s.id}=${s.status}[${pools}]`;
    })
    .join('|');
}

export function hasQuotaOrBalanceDrop(
  prevSnapshots: ProviderSnapshot[],
  nextSnapshots: ProviderSnapshot[]
): boolean {
  if (prevSnapshots.length === 0 || nextSnapshots.length === 0) {
    return false;
  }

  const prevPoolMap = new Map<string, { remainingPct?: number; fiveHourPct?: number; weeklyPct?: number; balanceAmount?: number }>();
  for (const s of prevSnapshots) {
    if (s.status !== 'live') continue;
    for (const p of s.pools) {
      prevPoolMap.set(`${s.id}:${p.id}`, p);
    }
  }

  for (const s of nextSnapshots) {
    if (s.status !== 'live') continue;
    for (const p of s.pools) {
      const prev = prevPoolMap.get(`${s.id}:${p.id}`);
      if (!prev) continue;
      if (typeof p.remainingPct === 'number' && typeof prev.remainingPct === 'number' && p.remainingPct < prev.remainingPct) {
        return true;
      }
      if (typeof p.fiveHourPct === 'number' && typeof prev.fiveHourPct === 'number' && p.fiveHourPct < prev.fiveHourPct) {
        return true;
      }
      if (typeof p.weeklyPct === 'number' && typeof prev.weeklyPct === 'number' && p.weeklyPct < prev.weeklyPct) {
        return true;
      }
      if (typeof p.balanceAmount === 'number' && typeof prev.balanceAmount === 'number' && p.balanceAmount < prev.balanceAmount) {
        return true;
      }
    }
  }

  return false;
}

export function findEarliestResetMs(snapshots: ProviderSnapshot[], nowMs: number): number | null {
  let earliest: number | null = null;
  for (const s of snapshots) {
    if (s.status !== 'live') {
      continue;
    }
    for (const p of s.pools) {
      // Ignore sub-5-minute windows (e.g. Groq TPM 1m) so they never force 1m wake-ups.
      const windowResetCandidate =
        p.windowReset && (!p.windowDurationMs || p.windowDurationMs >= 5 * 60 * 1000)
          ? p.windowReset
          : undefined;
      for (const raw of [p.fiveHourReset, p.weeklyReset, windowResetCandidate]) {
        if (!raw) {
          continue;
        }
        const parsed = parseAgyResetTimestamp(raw);
        if (parsed !== null && parsed > nowMs) {
          if (earliest === null || parsed < earliest) {
            earliest = parsed;
          }
        }
      }
    }
  }
  return earliest;
}

export function computeNextPollDelayMs(
  baseIntervalSeconds: number,
  unchangedStreak: number,
  nowMs: number,
  earliestResetMs: number | null
): number {
  const baseMs = Math.max(30, baseIntervalSeconds) * 1000;
  const multiplier = unchangedStreak <= 0 ? 1 : unchangedStreak === 1 ? 2 : 4;
  const maxMs = Math.max(baseMs, MAX_BACKOFF_MS);
  let delayMs = Math.min(baseMs * multiplier, maxMs);

  if (earliestResetMs !== null && earliestResetMs > nowMs) {
    const msUntilReset = earliestResetMs - nowMs;
    if (msUntilReset + 2000 < delayMs) {
      delayMs = Math.max(5000, msUntilReset + 2000);
    }
  }

  return delayMs;
}

export function detectUrgentQuotaOrPace(
  snapshots: ProviderSnapshot[],
  options?: { lowThresholdPct?: number; lowBalanceUsd?: number; nowMs?: number }
): PollUrgencyReason | null {
  const lowPct = options?.lowThresholdPct ?? 20;
  const lowBal = options?.lowBalanceUsd ?? 1;
  const nowMs = options?.nowMs ?? Date.now();

  let hasLow = false;
  let hasFastPace = false;

  for (const s of snapshots) {
    if (s.status !== 'live') {
      continue;
    }
    for (const p of s.pools) {
      if (typeof p.remainingPct === 'number' && p.remainingPct > 0 && p.remainingPct <= lowPct) {
        hasLow = true;
      } else if (
        typeof p.remainingPct !== 'number' &&
        typeof p.balanceAmount === 'number' &&
        p.balanceAmount > 0 &&
        p.balanceAmount <= lowBal
      ) {
        hasLow = true;
      }

      const fiveHourResetMs = parseAgyResetTimestamp(p.fiveHourReset);
      const weeklyResetMs = parseAgyResetTimestamp(p.weeklyReset);
      const pacing = computePoolPacing(p, fiveHourResetMs, weeklyResetMs, nowMs);
      if (pacing?.level === 'fast' && (typeof p.remainingPct !== 'number' || p.remainingPct > 0)) {
        hasFastPace = true;
      }
    }
  }

  if (hasLow) {
    return 'low';
  }
  if (hasFastPace) {
    return 'fast_pace';
  }
  return null;
}

export function computeSmartPollDelay(params: {
  baseIntervalSeconds: number;
  smartEnabled: boolean;
  activeBurstRemaining: number;
  unchangedStreak: number;
  nowMs: number;
  earliestResetMs: number | null;
  urgencyReason?: PollUrgencyReason | null;
}): { delayMs: number; status: PollStatusInfo } {
  const baseSeconds = Math.max(30, Math.round(params.baseIntervalSeconds));
  if (!params.smartEnabled) {
    const fixedMs = baseSeconds * 1000;
    return {
      delayMs: fixedMs,
      status: {
        mode: 'fixed',
        intervalSeconds: baseSeconds,
        baseSeconds,
        smartEnabled: false,
        activeRemainingCooldown: 0,
        nextPollAtMs: params.nowMs + fixedMs,
        urgencyReason: null,
      },
    };
  }

  const msUntilReset =
    params.earliestResetMs !== null && params.earliestResetMs > params.nowMs
      ? params.earliestResetMs - params.nowMs
      : null;
  const isResetSoon = msUntilReset !== null && msUntilReset <= IMMINENT_RESET_WINDOW_MS;

  let effectiveUrgency: PollUrgencyReason | null = null;
  if (isResetSoon) {
    effectiveUrgency = 'reset_soon';
  } else if (params.activeBurstRemaining > 0) {
    effectiveUrgency = params.urgencyReason ?? 'drop';
  } else if (params.urgencyReason) {
    effectiveUrgency = params.urgencyReason;
  }

  if (params.activeBurstRemaining > 0 || effectiveUrgency !== null) {
    const activeSec = Math.min(baseSeconds, ACTIVE_BURST_SECONDS);
    let delayMs = activeSec * 1000;
    if (msUntilReset !== null) {
      if (isResetSoon) {
        delayMs = Math.min(delayMs, Math.max(5000, Math.min(IMMINENT_RESET_CAP_MS, msUntilReset + 2000)));
      } else if (msUntilReset + 2000 < delayMs) {
        delayMs = Math.max(5000, msUntilReset + 2000);
      }
    }
    return {
      delayMs,
      status: {
        mode: 'active',
        intervalSeconds: Math.round(delayMs / 1000),
        baseSeconds,
        smartEnabled: true,
        activeRemainingCooldown: params.activeBurstRemaining,
        nextPollAtMs: params.nowMs + delayMs,
        urgencyReason: effectiveUrgency,
      },
    };
  }

  const delayMs = computeNextPollDelayMs(
    baseSeconds,
    params.unchangedStreak,
    params.nowMs,
    params.earliestResetMs
  );
  const mode: PollModeKind = delayMs > baseSeconds * 1000 ? 'idle' : 'auto';
  return {
    delayMs,
    status: {
      mode,
      intervalSeconds: Math.round(delayMs / 1000),
      baseSeconds,
      smartEnabled: true,
      activeRemainingCooldown: 0,
      nextPollAtMs: params.nowMs + delayMs,
      urgencyReason: null,
    },
  };
}

export function isProviderDepletedUntilReset(snapshot: ProviderSnapshot, nowMs: number): number | null {
  if (snapshot.status !== 'live' || snapshot.pools.length === 0) {
    return null;
  }
  const hasAnyActiveOrBalance = snapshot.pools.some(
    (p) =>
      (typeof p.balanceAmount === 'number' && p.balanceAmount > 0) ||
      (typeof p.remainingPct === 'number' && p.remainingPct > 0)
  );
  if (hasAnyActiveOrBalance) {
    return null;
  }
  const hasZeroPctPool = snapshot.pools.some((p) => typeof p.remainingPct === 'number' && p.remainingPct === 0);
  if (!hasZeroPctPool) {
    return null;
  }
  const earliestReset = findEarliestResetMs([snapshot], nowMs);
  return earliestReset !== null && earliestReset > nowMs ? earliestReset + 2000 : null;
}

export function shouldFetchProviderOnAutoPoll(
  schedule: ProviderScheduleState | undefined,
  nowMs: number
): boolean {
  if (!schedule) {
    return true;
  }
  if (schedule.depletedUntilMs !== null && nowMs < schedule.depletedUntilMs) {
    return false;
  }
  return nowMs >= schedule.nextDueMs;
}

export function evaluateProviderNextSchedule(params: {
  prevSnapshot?: ProviderSnapshot;
  nextSnapshot: ProviderSnapshot;
  prevSchedule?: ProviderScheduleState;
  baseIntervalSeconds: number;
  smartEnabled: boolean;
  lowThresholdPct?: number;
  lowBalanceUsd?: number;
  nowMs: number;
}): ProviderScheduleState {
  const sig = computeQuotaSignature([params.nextSnapshot]);
  const prevSig = params.prevSchedule?.lastSignature ?? '';
  const dropped = params.prevSnapshot
    ? hasQuotaOrBalanceDrop([params.prevSnapshot], [params.nextSnapshot])
    : false;
  const urgency = detectUrgentQuotaOrPace([params.nextSnapshot], {
    lowThresholdPct: params.lowThresholdPct,
    lowBalanceUsd: params.lowBalanceUsd,
    nowMs: params.nowMs,
  });

  let unchangedStreak = params.prevSchedule?.unchangedStreak ?? 0;
  let activeBurstRemaining = params.prevSchedule?.activeBurstRemaining ?? 0;

  if (dropped) {
    activeBurstRemaining = ACTIVE_COOLDOWN_POLLS;
    unchangedStreak = 0;
  } else if (prevSig && prevSig === sig) {
    unchangedStreak += 1;
    if (activeBurstRemaining > 0) {
      activeBurstRemaining -= 1;
    }
  } else {
    unchangedStreak = 0;
    if (activeBurstRemaining > 0) {
      activeBurstRemaining -= 1;
    }
  }

  if (typeof params.nextSnapshot.retryAfterMs === 'number' && params.nextSnapshot.retryAfterMs > 0) {
    const cooldownUntil = params.nowMs + params.nextSnapshot.retryAfterMs;
    return {
      nextDueMs: cooldownUntil,
      unchangedStreak,
      activeBurstRemaining: 0,
      lastSignature: sig,
      depletedUntilMs: cooldownUntil,
    };
  }

  const depletedUntilMs = params.smartEnabled
    ? isProviderDepletedUntilReset(params.nextSnapshot, params.nowMs)
    : null;

  if (depletedUntilMs !== null) {
    return {
      nextDueMs: depletedUntilMs,
      unchangedStreak,
      activeBurstRemaining: 0,
      lastSignature: sig,
      depletedUntilMs,
    };
  }

  const effectiveBaseSeconds =
    params.nextSnapshot.id === 'groq' && params.smartEnabled
      ? Math.max(300, params.baseIntervalSeconds)
      : params.baseIntervalSeconds;

  const earliestResetMs = findEarliestResetMs([params.nextSnapshot], params.nowMs);
  const computed = computeSmartPollDelay({
    baseIntervalSeconds: effectiveBaseSeconds,
    smartEnabled: params.smartEnabled,
    activeBurstRemaining: params.nextSnapshot.id === 'groq' ? 0 : activeBurstRemaining,
    unchangedStreak,
    nowMs: params.nowMs,
    earliestResetMs,
    urgencyReason: params.nextSnapshot.id === 'groq' ? null : urgency,
  });

  return {
    nextDueMs: params.nowMs + computed.delayMs,
    unchangedStreak,
    activeBurstRemaining,
    lastSignature: sig,
    depletedUntilMs: null,
  };
}
