import { describe, expect, it } from 'bun:test';
import { computeHistoryInsights, shouldRecordHistoryPoint } from '../src/historyInsights';
import { HistoryPoint, ProviderSnapshot } from '../src/types';

const makeLiveSnapshot = (remainingPct: number, balanceAmount?: number): ProviderSnapshot[] => [
  {
    id: 'claude',
    shortCode: 'CL',
    name: 'Claude Code',
    status: 'live',
    sourceKind: 'Exact',
    pools: [
      {
        id: 'claude-main',
        name: 'Claude (Pro)',
        remainingPct,
        fiveHourPct: remainingPct,
        weeklyPct: 80,
        balanceAmount,
      },
    ],
  },
];

describe('historyInsights', () => {
  it('deduplicates unchanged polls and records on change, manual >= 5m, or 30m heartbeat', () => {
    const t0 = Date.parse('2026-11-29T00:00:00Z');
    const lastPoint: HistoryPoint = {
      timestamp: new Date(t0).toISOString(),
      providers: [
        {
          id: 'claude',
          remainingPct: 70,
          usedTokens: 0,
          pools: [{ id: 'claude-main', name: 'Claude (Pro)', remainingPct: 70, fiveHourPct: 70, weeklyPct: 80 }],
        },
      ],
    };

    // Identical within 2m -> skip
    expect(shouldRecordHistoryPoint(lastPoint, makeLiveSnapshot(70), { nowMs: t0 + 120_000 })).toBe(false);

    // Changed value -> record immediately
    expect(shouldRecordHistoryPoint(lastPoint, makeLiveSnapshot(65), { nowMs: t0 + 60_000 })).toBe(true);

    // Manual refresh after 6m -> record
    expect(
      shouldRecordHistoryPoint(lastPoint, makeLiveSnapshot(70), { nowMs: t0 + 6 * 60_000, isManual: true })
    ).toBe(true);

    // Background heartbeat after 31m -> record
    expect(shouldRecordHistoryPoint(lastPoint, makeLiveSnapshot(70), { nowMs: t0 + 31 * 60_000 })).toBe(true);
  });

  it('computes average, min, reset-safe burn rate, and USD delta', () => {
    const base = Date.parse('2026-11-29T00:00:00Z');
    const summary = computeHistoryInsights([
      { timestampMs: base, remainingPct: 80, balanceAmount: 10 },
      { timestampMs: base + 3_600_000, remainingPct: 60, balanceAmount: 9.5 },
      // Upward reset jump (+40%) should not corrupt burn rate
      { timestampMs: base + 7_200_000, remainingPct: 100, balanceAmount: 9.5 },
      { timestampMs: base + 10_800_000, remainingPct: 90, balanceAmount: 9.0 },
    ]);

    expect(summary.sampleCount).toBe(4);
    expect(summary.avgRemainingPct).toBe(83);
    expect(summary.minRemainingPct).toBe(60);
    // Consumed 20% over 1h + 10% over 1h across 2 active 1h intervals (reset jump excluded) -> 30 / 2 = 15.0%/hr
    expect(summary.burnRatePctPerHour).toBe(15);
    // Latest contiguous span after reset: 100 -> 90 = -10%
    expect(summary.netDeltaPct).toBe(-10);
    expect(summary.netDeltaUsd).toBe(-1);
  });
});
