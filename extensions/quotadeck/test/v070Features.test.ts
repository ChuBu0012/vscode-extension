import { describe, expect, it } from 'bun:test';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { formatHistoryCsv, formatHistoryJson } from '../src/export/historyExport';
import {
  computeCreditsRollup,
  detectResetReadyProviders,
  rankBestAvailableAgents,
} from '../src/intelligence';
import { SnapshotCacheStore } from '../src/storage/snapshotCache';
import { HistoryPoint, ProviderSnapshot } from '../src/types';

function makeSnap(overrides: Partial<ProviderSnapshot>): ProviderSnapshot {
  return {
    id: 'claude',
    shortCode: 'CL',
    name: 'Claude Code',
    status: 'live',
    sourceKind: 'Exact',
    pools: [{ id: 'claude-main', name: 'Claude', remainingPct: 80, fiveHourPct: 80 }],
    ...overrides,
  };
}

describe('SnapshotCacheStore (multi-window cache & lease)', () => {
  it('writes and reads snapshots atomically and checks freshness accurately', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'quotadeck-cache-test-'));
    try {
      const store = new SnapshotCacheStore(dir);
      const snaps = [makeSnap({ id: 'claude' }), makeSnap({ id: 'codex', shortCode: 'CX', name: 'Codex' })];

      expect(await store.readCachedSnapshots()).toBeNull();
      await store.writeSnapshots(snaps, 'win-a', 100_000);

      const loaded = await store.readCachedSnapshots();
      expect(loaded?.version).toBe(1);
      expect(loaded?.windowId).toBe('win-a');
      expect(loaded?.snapshots).toHaveLength(2);
      expect(store.isCacheFresh(loaded, 60_000, 120_000)).toBe(true);
      expect(store.isCacheFresh(loaded, 60_000, 170_000)).toBe(false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('coordinates cross-window poll leases and recovers expired leases', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'quotadeck-lease-test-'));
    try {
      const store = new SnapshotCacheStore(dir);
      expect(await store.tryAcquirePollLease('win-a', 30_000, 1000)).toBe(true);
      // Window B should be blocked while lease is active
      expect(await store.tryAcquirePollLease('win-b', 30_000, 15_000)).toBe(false);
      // Same owner can re-acquire/extend
      expect(await store.tryAcquirePollLease('win-a', 30_000, 15_000)).toBe(true);
      // Expired lease can be taken over by Window B
      expect(await store.tryAcquirePollLease('win-b', 30_000, 60_000)).toBe(true);
      // Release frees lease for Window A immediately
      await store.releasePollLease('win-b');
      expect(await store.tryAcquirePollLease('win-a', 30_000, 61_000)).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('guarantees mutual exclusion under concurrent multi-window lease contention', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'quotadeck-race-test-'));
    try {
      const store = new SnapshotCacheStore(dir);
      const windows = ['win-1', 'win-2', 'win-3', 'win-4', 'win-5'];
      const results = await Promise.all(
        windows.map((id) => store.tryAcquirePollLease(id, 30_000, 5000))
      );
      const winners = results.filter(Boolean);
      expect(winners).toHaveLength(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Actionable Intelligence (Reset-Ready, Ranking, Credits Rollup)', () => {
  it('detects depleted (0%) to recovered (>= 50%) reset transitions only', () => {
    const prev = [
      makeSnap({ id: 'claude', pools: [{ id: 'claude-main', name: 'Claude', remainingPct: 0 }] }),
      makeSnap({ id: 'codex', shortCode: 'CX', name: 'Codex', pools: [{ id: 'codex-main', name: 'Codex', remainingPct: 20 }] }),
    ];
    const next = [
      makeSnap({ id: 'claude', pools: [{ id: 'claude-main', name: 'Claude', remainingPct: 100 }] }),
      makeSnap({ id: 'codex', shortCode: 'CX', name: 'Codex', pools: [{ id: 'codex-main', name: 'Codex', remainingPct: 100 }] }),
    ];

    const events = detectResetReadyProviders(prev, next);
    expect(events).toHaveLength(1);
    expect(events[0].providerId).toBe('claude');
    expect(events[0].remainingPct).toBe(100);
  });

  it('ranks live percentage providers highest-first, followed by balance and unavailable providers', () => {
    const snaps = [
      makeSnap({ id: 'claude', pools: [{ id: 'c', name: 'Claude', remainingPct: 25 }] }),
      makeSnap({ id: 'codex', shortCode: 'CX', name: 'Codex', pools: [{ id: 'x', name: 'Codex', remainingPct: 95 }] }),
      makeSnap({
        id: 'openrouter',
        shortCode: 'OR',
        name: 'OpenRouter',
        pools: [{ id: 'or', name: 'Credits', balanceAmount: 14.5, balanceCurrency: 'USD' }],
      }),
      makeSnap({ id: 'agy', shortCode: 'AG', name: 'Antigravity', status: 'unavailable', pools: [] }),
    ];

    const ranked = rankBestAvailableAgents(snaps, { displayMode: 'remaining' });
    expect(ranked.map((r) => r.providerId)).toEqual(['codex', 'claude', 'openrouter', 'agy']);
    expect(ranked[0].headline).toBe('95% left');
    expect(ranked[2].headline).toBe('$14.50');
  });

  it('rolls up credits per currency and returns empty when no balance providers are live', () => {
    const pctOnly = [makeSnap({ id: 'claude' })];
    expect(computeCreditsRollup(pctOnly)).toEqual([]);

    const mixed = [
      makeSnap({
        id: 'openrouter',
        shortCode: 'OR',
        name: 'OpenRouter',
        pools: [{ id: 'or', name: 'Credits', balanceAmount: 12.25, balanceCurrency: 'USD' }],
      }),
      makeSnap({
        id: 'deepseek',
        shortCode: 'DS',
        name: 'DeepSeek',
        pools: [{ id: 'ds', name: 'Balance', balanceAmount: 7.75, balanceCurrency: 'USD' }],
      }),
      makeSnap({
        id: 'moonshot',
        shortCode: 'KM',
        name: 'Moonshot',
        pools: [{ id: 'km', name: 'Balance', balanceAmount: 50, balanceCurrency: 'CNY' }],
      }),
    ];
    const rollup = computeCreditsRollup(mixed);
    expect(rollup).toEqual([
      { currency: 'USD', totalAmount: 20, providerCount: 2, formatted: '$20.00' },
      { currency: 'CNY', totalAmount: 50, providerCount: 1, formatted: '¥50.00' },
    ]);
  });
});

describe('History Export (CSV / JSON)', () => {
  const sample: HistoryPoint[] = [
    {
      timestamp: '2026-12-27T10:00:00.000Z',
      providers: [
        {
          id: 'claude',
          remainingPct: 80,
          usedTokens: 0,
          pools: [
            { id: 'claude-main', name: 'Claude, Main', remainingPct: 80, fiveHourPct: 80, weeklyPct: 90 },
          ],
        },
        {
          id: 'openrouter',
          remainingPct: 0,
          usedTokens: 0,
          balanceAmount: 12.5,
          balanceCurrency: 'USD',
        },
      ],
    },
  ];

  it('exports valid RFC-4180 CSV escaping commas in pool names', () => {
    const csv = formatHistoryCsv(sample);
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      'timestamp,providerId,poolId,poolName,remainingPct,fiveHourPct,weeklyPct,balanceAmount,balanceCurrency'
    );
    expect(lines[1]).toContain('"Claude, Main",80,80,90');
    expect(lines[2]).toContain('openrouter,default,openrouter,0,,,12.5,USD');
  });

  it('exports structured JSON with metadata', () => {
    const raw = formatHistoryJson(sample, '2026-12-27T12:00:00.000Z');
    const parsed = JSON.parse(raw) as { exportedAt: string; recordCount: number; history: HistoryPoint[] };
    expect(parsed.exportedAt).toBe('2026-12-27T12:00:00.000Z');
    expect(parsed.recordCount).toBe(1);
    expect(parsed.history).toHaveLength(1);
  });
});
