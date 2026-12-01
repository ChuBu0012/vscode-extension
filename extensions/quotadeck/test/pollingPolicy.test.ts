import { describe, expect, it } from 'bun:test';
import {
  computeNextPollDelayMs,
  computeQuotaSignature,
  computeSmartPollDelay,
  detectUrgentQuotaOrPace,
  evaluateProviderNextSchedule,
  findEarliestResetMs,
  hasQuotaOrBalanceDrop,
  isProviderDepletedUntilReset,
  shouldFetchProviderOnAutoPoll,
} from '../src/pollingPolicy';
import { ProviderSnapshot } from '../src/types';

const makeSnap = (fiveHourPct: number, weeklyPct: number, fiveHourReset?: string): ProviderSnapshot[] => [
  {
    id: 'agy',
    shortCode: 'AG',
    name: 'Antigravity',
    status: 'live',
    sourceKind: 'Exact',
    pools: [
      {
        id: 'agy-gemini',
        name: 'Gemini Models',
        remainingPct: fiveHourPct,
        fiveHourPct,
        weeklyPct,
        fiveHourReset,
      },
    ],
  },
];

describe('pollingPolicy', () => {
  it('detects quota changes via computeQuotaSignature', () => {
    const a = makeSnap(70, 51, '2026-11-26 14:39 +07');
    const b = makeSnap(70, 51, '2026-11-26 14:40 +07');
    const c = makeSnap(68, 51, '2026-11-26 14:39 +07');

    expect(computeQuotaSignature(a)).toBe(computeQuotaSignature(b));
    expect(computeQuotaSignature(a)).not.toBe(computeQuotaSignature(c));
  });

  it('applies 1x -> 2x -> 4x backoff capped at 30 minutes', () => {
    const now = Date.parse('2026-11-26T04:00:00Z');
    expect(computeNextPollDelayMs(300, 0, now, null)).toBe(300_000);
    expect(computeNextPollDelayMs(300, 1, now, null)).toBe(600_000);
    expect(computeNextPollDelayMs(300, 2, now, null)).toBe(1_200_000);
    expect(computeNextPollDelayMs(300, 5, now, null)).toBe(1_200_000);
    // Larger base (e.g. 600s) caps at 30m (1800s)
    expect(computeNextPollDelayMs(600, 2, now, null)).toBe(1_800_000);
  });

  it('wakes up shortly after earliest reset timestamp when reset occurs before backoff delay', () => {
    const now = Date.parse('2026-11-26T04:00:00Z');
    const snaps = makeSnap(70, 51, '2026-11-26 11:05:00 +07'); // 04:05:00Z -> +5 min
    const resetMs = findEarliestResetMs(snaps, now);
    expect(resetMs).toBe(Date.parse('2026-11-26T04:05:00Z'));

    // Streak 2 would normally wait 20m, but reset is in 5m -> wakes up at 5m + 2s
    expect(computeNextPollDelayMs(300, 2, now, resetMs)).toBe(302_000);
  });

  it('detects true quota or balance drops without triggering on upward resets', () => {
    const base: ProviderSnapshot[] = [
      {
        id: 'claude',
        shortCode: 'CL',
        name: 'Claude Code',
        status: 'live',
        sourceKind: 'Exact',
        pools: [{ id: 'claude-main', name: 'Claude (Pro)', remainingPct: 80, fiveHourPct: 80, weeklyPct: 90 }],
      },
      {
        id: 'deepseek',
        shortCode: 'DS',
        name: 'DeepSeek',
        status: 'live',
        sourceKind: 'Exact',
        pools: [{ id: 'deepseek-main', name: 'DeepSeek', balanceAmount: 10.0, balanceCurrency: 'USD' }],
      },
    ];
    const droppedPct: ProviderSnapshot[] = [
      { ...base[0], pools: [{ ...base[0].pools[0], remainingPct: 75, fiveHourPct: 75 }] },
      base[1],
    ];
    const droppedBal: ProviderSnapshot[] = [
      base[0],
      { ...base[1], pools: [{ ...base[1].pools[0], balanceAmount: 9.8 }] },
    ];
    const resetUp: ProviderSnapshot[] = [
      { ...base[0], pools: [{ ...base[0].pools[0], remainingPct: 100, fiveHourPct: 100 }] },
      base[1],
    ];

    expect(hasQuotaOrBalanceDrop(base, droppedPct)).toBe(true);
    expect(hasQuotaOrBalanceDrop(base, droppedBal)).toBe(true);
    expect(hasQuotaOrBalanceDrop(base, resetUp)).toBe(false);
    expect(hasQuotaOrBalanceDrop(base, base)).toBe(false);
  });

  it('computeSmartPollDelay switches to active 1m burst, preserves 30s floor, and honors fixed mode', () => {
    const now = Date.parse('2026-11-27T04:00:00Z');
    const active = computeSmartPollDelay({
      baseIntervalSeconds: 300,
      smartEnabled: true,
      activeBurstRemaining: 3,
      unchangedStreak: 0,
      nowMs: now,
      earliestResetMs: null,
    });
    expect(active.delayMs).toBe(60_000);
    expect(active.status.mode).toBe('active');
    expect(active.status.activeRemainingCooldown).toBe(3);

    const fastBase = computeSmartPollDelay({
      baseIntervalSeconds: 30,
      smartEnabled: true,
      activeBurstRemaining: 2,
      unchangedStreak: 0,
      nowMs: now,
      earliestResetMs: null,
    });
    expect(fastBase.delayMs).toBe(30_000);

    const idle = computeSmartPollDelay({
      baseIntervalSeconds: 300,
      smartEnabled: true,
      activeBurstRemaining: 0,
      unchangedStreak: 1,
      nowMs: now,
      earliestResetMs: null,
    });
    expect(idle.delayMs).toBe(600_000);
    expect(idle.status.mode).toBe('idle');

    const fixed = computeSmartPollDelay({
      baseIntervalSeconds: 30,
      smartEnabled: false,
      activeBurstRemaining: 3,
      unchangedStreak: 4,
      nowMs: now,
      earliestResetMs: null,
    });
    expect(fixed.delayMs).toBe(30_000);
    expect(fixed.status.mode).toBe('fixed');
    expect(fixed.status.nextPollAtMs).toBe(now + 30_000);
  });

  it('escalates smart polling on low quota, fast pace, and imminent reset (<= 2m)', () => {
    const now = Date.parse('2026-11-29T00:00:00Z');
    const lowSnaps = makeSnap(15, 60, new Date(now + 3 * 3600_000).toISOString());
    expect(detectUrgentQuotaOrPace(lowSnaps, { lowThresholdPct: 20, nowMs: now })).toBe('low');

    const urgentLow = computeSmartPollDelay({
      baseIntervalSeconds: 300,
      smartEnabled: true,
      activeBurstRemaining: 0,
      unchangedStreak: 2,
      nowMs: now,
      earliestResetMs: null,
      urgencyReason: 'low',
    });
    expect(urgentLow.delayMs).toBe(60_000);
    expect(urgentLow.status.mode).toBe('active');
    expect(urgentLow.status.urgencyReason).toBe('low');
    expect(urgentLow.status.nextPollAtMs).toBe(now + 60_000);

    const imminent = computeSmartPollDelay({
      baseIntervalSeconds: 300,
      smartEnabled: true,
      activeBurstRemaining: 0,
      unchangedStreak: 2,
      nowMs: now,
      earliestResetMs: now + 90_000,
    });
    expect(imminent.delayMs).toBe(30_000);
    expect(imminent.status.urgencyReason).toBe('reset_soon');
  });

  it('skips depleted 0% providers until reset and isolates per-provider cadence', () => {
    const now = Date.parse('2026-11-29T00:00:00Z');
    const resetAt = new Date(now + 45 * 60_000).toISOString();
    const depletedSnap = makeSnap(0, 0, resetAt)[0];

    const depletedUntil = isProviderDepletedUntilReset(depletedSnap, now);
    expect(depletedUntil).toBe(now + 45 * 60_000 + 2000);

    const depletedSchedule = evaluateProviderNextSchedule({
      nextSnapshot: depletedSnap,
      baseIntervalSeconds: 300,
      smartEnabled: true,
      nowMs: now,
    });
    expect(shouldFetchProviderOnAutoPoll(depletedSchedule, now + 60_000)).toBe(false);
    expect(shouldFetchProviderOnAutoPoll(depletedSchedule, depletedUntil!)).toBe(true);

    const healthySnap = makeSnap(90, 90, new Date(now + 3 * 3600_000).toISOString())[0];
    const s1 = evaluateProviderNextSchedule({
      nextSnapshot: healthySnap,
      baseIntervalSeconds: 300,
      smartEnabled: true,
      nowMs: now,
    });
    const s2 = evaluateProviderNextSchedule({
      prevSnapshot: healthySnap,
      nextSnapshot: healthySnap,
      prevSchedule: s1,
      baseIntervalSeconds: 300,
      smartEnabled: true,
      nowMs: now + 300_000,
    });
    expect(s2.unchangedStreak).toBe(1);
    expect(s2.nextDueMs).toBe(now + 300_000 + 600_000);
  });

  it('honors retryAfterMs 429 cooldown and enforces >= 5m minimum smart cadence for Groq', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    const rateLimitedSnap = {
      id: 'claude',
      shortCode: 'CL',
      name: 'Claude Code',
      status: 'unavailable' as const,
      sourceKind: 'Unavailable' as const,
      pools: [],
      retryAfterMs: 180_000,
    };
    const rlSched = evaluateProviderNextSchedule({
      nextSnapshot: rateLimitedSnap,
      baseIntervalSeconds: 60,
      smartEnabled: true,
      nowMs: now,
    });
    expect(rlSched.depletedUntilMs).toBe(now + 180_000);
    expect(shouldFetchProviderOnAutoPoll(rlSched, now + 60_000)).toBe(false);
    expect(shouldFetchProviderOnAutoPoll(rlSched, now + 180_000)).toBe(true);

    const groqSnap = {
      id: 'groq',
      shortCode: 'GQ',
      name: 'Groq',
      status: 'live' as const,
      sourceKind: 'Exact' as const,
      pools: [{ id: 'groq-requests', name: 'Requests', remainingPct: 99 }],
    };
    const groqSched = evaluateProviderNextSchedule({
      nextSnapshot: groqSnap,
      baseIntervalSeconds: 60,
      smartEnabled: true,
      nowMs: now,
    });
    expect(groqSched.nextDueMs).toBe(now + 300_000);
  });
});
