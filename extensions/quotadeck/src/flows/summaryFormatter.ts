import { formatResetCountdown } from '../timeFormat';
import { ProviderSnapshot, QuotaDisplayMode, formatCurrency } from '../types';

export function formatQuotaSummary(
  snapshots: ProviderSnapshot[],
  displayMode: QuotaDisplayMode,
  now = new Date()
): string {
  const timeLabel = now.toTimeString().slice(0, 5);
  const liveProviders = snapshots.filter((s) => s.status === 'live' && s.pools.length > 0);

  if (liveProviders.length === 0) {
    return `QuotaDeck Snapshot (${timeLabel})\nNo live providers connected.`;
  }

  const lines: string[] = [`QuotaDeck Snapshot (${timeLabel})`];
  for (const provider of liveProviders) {
    for (const pool of provider.pools) {
      const label = pool.name === provider.name ? provider.name : `${provider.name} · ${pool.name}`;
      if (typeof pool.balanceAmount === 'number') {
        const balStr = formatCurrency(pool.balanceAmount, pool.balanceCurrency ?? 'USD');
        const capStr = typeof pool.remainingPct === 'number' && typeof pool.budgetCapAmount === 'number'
          ? ` (${pool.remainingPct}% of ${formatCurrency(pool.budgetCapAmount, pool.balanceCurrency ?? 'USD')})`
          : '';
        lines.push(`- ${label}: ${balStr} left${capStr}`);
        continue;
      }

      if (typeof pool.remainingPct === 'number') {
        const pct = displayMode === 'used' ? 100 - pool.remainingPct : pool.remainingPct;
        const suffix = displayMode === 'used' ? 'used' : 'left';
        const extras: string[] = [];
        if (typeof pool.weeklyPct === 'number' && typeof pool.fiveHourPct === 'number') {
          const wPct = displayMode === 'used' ? 100 - pool.weeklyPct : pool.weeklyPct;
          extras.push(`Weekly ${wPct}%`);
        }
        const resetRaw = pool.fiveHourReset ?? pool.weeklyReset;
        if (resetRaw) {
          const resetLabel = formatResetCountdown(resetRaw);
          if (resetLabel && resetLabel !== '--') {
            extras.push(`Resets in ${resetLabel}`);
          }
        }
        const detail = extras.length > 0 ? ` (${extras.join(' · ')})` : '';
        lines.push(`- ${label}: ${pct}% ${suffix}${detail}`);
      }
    }
  }

  return lines.join('\n');
}
