import { formatResetCountdown } from './timeFormat';
import {
  ModelPoolSnapshot,
  MonitorConfig,
  ProviderSnapshot,
  QuotaDisplayMode,
  formatCurrency,
} from './types';

export interface ResetReadyEvent {
  providerId: string;
  providerName: string;
  shortCode: string;
  poolName: string;
  remainingPct: number;
}

export interface CurrencyRollup {
  currency: string;
  totalAmount: number;
  providerCount: number;
  formatted: string;
}

export interface RankedAgentEntry {
  providerId: string;
  providerName: string;
  shortCode: string;
  status: ProviderSnapshot['status'];
  scorePct: number | null;
  balanceAmount?: number;
  balanceCurrency?: string;
  headline: string;
  detail: string;
}

/**
 * Detects pools that transitioned from depleted (0%) to recovered (>= recoveryThresholdPct).
 */
export function detectResetReadyProviders(
  prevSnapshots: ProviderSnapshot[],
  nextSnapshots: ProviderSnapshot[],
  recoveryThresholdPct = 50
): ResetReadyEvent[] {
  const events: ResetReadyEvent[] = [];
  if (prevSnapshots.length === 0 || nextSnapshots.length === 0) {
    return events;
  }

  const prevById = new Map(prevSnapshots.map((s) => [s.id, s]));

  for (const next of nextSnapshots) {
    if (next.status !== 'live') {
      continue;
    }
    const prev = prevById.get(next.id);
    if (!prev || prev.status !== 'live') {
      continue;
    }

    for (const nextPool of next.pools) {
      if (typeof nextPool.remainingPct !== 'number' || nextPool.remainingPct < recoveryThresholdPct) {
        continue;
      }
      const prevPool = prev.pools.find((p) => p.id === nextPool.id);
      if (prevPool && prevPool.remainingPct === 0) {
        events.push({
          providerId: next.id,
          providerName: next.name,
          shortCode: next.shortCode,
          poolName: nextPool.name,
          remainingPct: nextPool.remainingPct,
        });
      }
    }
  }

  return events;
}

/**
 * Computes per-currency total remaining balance across live balance providers.
 * Returns an empty array when the user has no balance-based providers (Progressive Disclosure).
 */
export function computeCreditsRollup(snapshots: ProviderSnapshot[]): CurrencyRollup[] {
  const totals = new Map<string, { amount: number; count: number }>();

  for (const snap of snapshots) {
    if (snap.status !== 'live') {
      continue;
    }
    const balPool = snap.pools.find(
      (p) => typeof p.balanceAmount === 'number' && Number.isFinite(p.balanceAmount)
    );
    if (!balPool || typeof balPool.balanceAmount !== 'number') {
      continue;
    }
    const currency = (balPool.balanceCurrency || 'USD').toUpperCase();
    const cur = totals.get(currency) ?? { amount: 0, count: 0 };
    cur.amount += balPool.balanceAmount;
    cur.count += 1;
    totals.set(currency, cur);
  }

  return Array.from(totals.entries())
    .sort((a, b) => (a[0] === 'USD' ? -1 : b[0] === 'USD' ? 1 : a[0].localeCompare(b[0])))
    .map(([currency, data]) => ({
      currency,
      totalAmount: Math.round(data.amount * 100) / 100,
      providerCount: data.count,
      formatted: formatCurrency(data.amount, currency),
    }));
}

function pickPrimaryPool(pools: ModelPoolSnapshot[]): ModelPoolSnapshot | undefined {
  const numeric = pools.filter((p) => typeof p.remainingPct === 'number' && Number.isFinite(p.remainingPct));
  if (numeric.length > 0) {
    return [...numeric].sort((a, b) => (b.remainingPct ?? 0) - (a.remainingPct ?? 0))[0];
  }
  return pools[0];
}

/**
 * Ranks all visible providers from highest remaining quota to lowest for quick decision-making.
 */
export function rankBestAvailableAgents(
  snapshots: ProviderSnapshot[],
  config?: Pick<MonitorConfig, 'displayMode'>
): RankedAgentEntry[] {
  const mode: QuotaDisplayMode = config?.displayMode ?? 'remaining';
  const isUsed = mode === 'used';
  const fmtPct = (remaining: number): string =>
    isUsed ? `${Math.max(0, Math.min(100, 100 - remaining))}% used` : `${Math.max(0, Math.min(100, remaining))}% left`;

  const visible = snapshots.filter((s) => s.status !== 'not_connected');
  const entries: RankedAgentEntry[] = [];

  for (const snap of visible) {
    if (snap.status !== 'live' || snap.pools.length === 0) {
      entries.push({
        providerId: snap.id,
        providerName: snap.name,
        shortCode: snap.shortCode,
        status: snap.status,
        scorePct: null,
        headline: snap.status === 'unavailable' ? 'Unavailable' : snap.sourceKind,
        detail: snap.note || 'Not available',
      });
      continue;
    }

    const bestPool = pickPrimaryPool(snap.pools);
    if (!bestPool) {
      continue;
    }

    const numericPools = snap.pools.filter(
      (p) => typeof p.remainingPct === 'number' && Number.isFinite(p.remainingPct)
    );
    const scorePct =
      numericPools.length > 0
        ? Math.max(...numericPools.map((p) => p.remainingPct ?? 0))
        : null;

    const detailParts: string[] = [];
    if (snap.pools.length > 1) {
      detailParts.push(
        snap.pools
          .map((p) =>
            typeof p.remainingPct === 'number'
              ? `${p.name}: ${fmtPct(p.remainingPct)}`
              : typeof p.balanceAmount === 'number'
                ? `${p.name}: ${formatCurrency(p.balanceAmount, p.balanceCurrency)}`
                : p.name
          )
          .join(' · ')
      );
    } else if (typeof bestPool.weeklyPct === 'number') {
      detailParts.push(`Weekly ${fmtPct(bestPool.weeklyPct)}`);
    }

    const resetStr = formatResetCountdown(bestPool.fiveHourReset ?? bestPool.windowReset ?? bestPool.weeklyReset);
    if (resetStr && resetStr !== '--') {
      detailParts.push(`Resets ${resetStr}`);
    }

    let headline = '--';
    if (scorePct !== null) {
      headline = fmtPct(scorePct);
    } else if (typeof bestPool.balanceAmount === 'number') {
      headline = formatCurrency(bestPool.balanceAmount, bestPool.balanceCurrency);
    }

    entries.push({
      providerId: snap.id,
      providerName: snap.name,
      shortCode: snap.shortCode,
      status: snap.status,
      scorePct,
      balanceAmount: bestPool.balanceAmount,
      balanceCurrency: bestPool.balanceCurrency,
      headline,
      detail: detailParts.join(' · ') || snap.sourceKind,
    });
  }

  return entries.sort((a, b) => {
    const aLive = a.status === 'live' ? 0 : 1;
    const bLive = b.status === 'live' ? 0 : 1;
    if (aLive !== bLive) {
      return aLive - bLive;
    }
    const aHasPct = a.scorePct !== null ? 0 : 1;
    const bHasPct = b.scorePct !== null ? 0 : 1;
    if (aHasPct !== bHasPct) {
      return aHasPct - bHasPct;
    }
    if (a.scorePct !== null && b.scorePct !== null && a.scorePct !== b.scorePct) {
      return b.scorePct - a.scorePct;
    }
    const aBal = a.balanceAmount ?? -1;
    const bBal = b.balanceAmount ?? -1;
    if (aBal !== bBal) {
      return bBal - aBal;
    }
    return a.providerName.localeCompare(b.providerName);
  });
}
