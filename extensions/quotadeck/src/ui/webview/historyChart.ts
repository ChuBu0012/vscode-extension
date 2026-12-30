import { computeHistoryInsights } from '../../historyInsights';
import { DashboardStatePayload, HistoryEntryPayload } from './types';
import { esc, formatMoney } from './utils';

export function getProviderHistoryValue(
  entry: HistoryEntryPayload['providers'][number],
  win: 'all' | '5h' | 'weekly'
): number | null {
  if (win === '5h') {
    if (!Array.isArray(entry.pools)) {
      return null;
    }
    const vals = entry.pools
      .map((p) => p.fiveHourPct)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (vals.length === 0) {
      return null;
    }
    return Math.round(vals.reduce((s, v) => s + v, 0) / vals.length);
  }
  if (win === 'weekly') {
    if (!Array.isArray(entry.pools)) {
      return null;
    }
    const vals = entry.pools
      .map((p) => p.weeklyPct)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (vals.length === 0) {
      return null;
    }
    return Math.round(vals.reduce((s, v) => s + v, 0) / vals.length);
  }
  if (Array.isArray(entry.pools)) {
    const hasNumeric = entry.pools.some((p) => typeof p.remainingPct === 'number');
    if (!hasNumeric) {
      return null;
    }
  }
  return typeof entry.remainingPct === 'number' && Number.isFinite(entry.remainingPct)
    ? entry.remainingPct
    : null;
}

function renderHistoryInsights(
  filtered: HistoryEntryPayload[],
  historyProviderFilter: string,
  isUsedGlobal: boolean,
  win: 'all' | '5h' | 'weekly'
): void {
  const stripEl = document.getElementById('historyInsights');
  if (!stripEl) {
    return;
  }

  const samples = filtered.map((pt) => {
    const entries = Array.isArray(pt.providers)
      ? historyProviderFilter === 'all'
        ? pt.providers
        : pt.providers.filter((p) => p.id === historyProviderFilter)
      : [];
    const pctVals = entries
      .map((p) => getProviderHistoryValue(p, win))
      .filter((v): v is number => v !== null);
    const balVals = entries
      .map((p) =>
        typeof p.balanceAmount === 'number' && Number.isFinite(p.balanceAmount)
          ? p.balanceAmount
          : null
      )
      .filter((v): v is number => v !== null);
    return {
      timestampMs: Date.parse(pt.timestamp),
      remainingPct:
        pctVals.length > 0
          ? Math.round(pctVals.reduce((s, v) => s + v, 0) / pctVals.length)
          : null,
      balanceAmount: balVals.length > 0 ? balVals.reduce((s, v) => s + v, 0) : null,
    };
  });

  const summary = computeHistoryInsights(samples);
  if (summary.sampleCount === 0) {
    stripEl.innerHTML = '<span class="insight-label">No snapshots in this range.</span>';
    return;
  }

  const items: string[] = [];
  if (summary.avgRemainingPct !== null) {
    const avgShown = isUsedGlobal ? 100 - summary.avgRemainingPct : summary.avgRemainingPct;
    items.push(
      `<span class="insight-item"><span class="insight-label">Avg</span><span class="insight-val">${avgShown}%</span></span>`
    );
  }
  if (summary.minRemainingPct !== null) {
    const extremeShown = isUsedGlobal ? 100 - summary.minRemainingPct : summary.minRemainingPct;
    const extremeLbl = isUsedGlobal ? 'Peak' : 'Low';
    items.push(
      `<span class="insight-item"><span class="insight-label">${extremeLbl}</span><span class="insight-val">${extremeShown}%</span></span>`
    );
  }
  if (summary.burnRatePctPerHour !== null) {
    items.push(
      `<span class="insight-item"><span class="insight-label">Burn</span><span class="insight-val">${summary.burnRatePctPerHour.toFixed(1)}%/h</span></span>`
    );
  }
  if (summary.netDeltaPct !== null) {
    const shownDelta = isUsedGlobal ? -summary.netDeltaPct : summary.netDeltaPct;
    const sign = shownDelta > 0 ? '+' : '';
    items.push(
      `<span class="insight-item"><span class="insight-label">Delta</span><span class="insight-val">${sign}${shownDelta}%</span></span>`
    );
  } else if (summary.netDeltaUsd !== null) {
    const sign = summary.netDeltaUsd > 0 ? '+' : '';
    items.push(
      `<span class="insight-item"><span class="insight-label">USD Delta</span><span class="insight-val">${sign}$${summary.netDeltaUsd.toFixed(2)}</span></span>`
    );
  } else if (summary.sampleCount < 2) {
    items.push(
      '<span class="insight-item"><span class="insight-label">Need 2+ snapshots for trend</span></span>'
    );
  }

  stripEl.innerHTML = items.join('');
}

export interface RenderBarsOptions {
  history: HistoryEntryPayload[];
  payload: DashboardStatePayload | null;
  currentRange: string;
  historyProviderFilter: string;
  historyWindowFilter: 'all' | '5h' | 'weekly';
}

export function renderHistoryBars(opts: RenderBarsOptions): void {
  const barsEl = document.getElementById('barsRow');
  if (!barsEl) {
    return;
  }

  const isUsedGlobal = Boolean(opts.payload?.config?.displayMode === 'used');
  const unitWord = isUsedGlobal ? 'used' : 'left';
  const hours = opts.currentRange === '24H' ? 24 : opts.currentRange === '7D' ? 168 : 720;
  const cutoff = Date.now() - hours * 3600 * 1000;
  const filtered = opts.history.filter((pt) => {
    const ms = Date.parse(pt.timestamp);
    if (Number.isFinite(ms) && ms < cutoff) {
      return false;
    }
    const relevantEntries = Array.isArray(pt.providers)
      ? opts.historyProviderFilter === 'all'
        ? pt.providers
        : pt.providers.filter((p) => p.id === opts.historyProviderFilter)
      : [];
    if (relevantEntries.length === 0) {
      return false;
    }
    if (opts.historyWindowFilter === 'all') {
      return true;
    }
    return relevantEntries.some(
      (p) => getProviderHistoryValue(p, opts.historyWindowFilter) !== null
    );
  });

  renderHistoryInsights(filtered, opts.historyProviderFilter, isUsedGlobal, opts.historyWindowFilter);

  const containerWidth =
    barsEl.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 640) || 640;
  const isNarrowChart = containerWidth > 0 && containerWidth < 380;
  const isMediumChart = containerWidth >= 380 && containerWidth < 520;
  const maxBars = isNarrowChart
    ? 8
    : isMediumChart
      ? 10
      : opts.currentRange === '24H'
        ? 12
        : 14;

  let pts = filtered;
  if (filtered.length > maxBars) {
    const sampled: HistoryEntryPayload[] = [];
    const step = (filtered.length - 1) / (maxBars - 1);
    for (let i = 0; i < maxBars; i++) {
      sampled.push(filtered[Math.round(i * step)]);
    }
    pts = sampled;
  }

  if (pts.length === 0) {
    barsEl.innerHTML = '<div class="pr-sub">No history recorded for this filter.</div>';
    return;
  }

  const nameMap = new Map<string, string>();
  if (opts.payload && Array.isArray(opts.payload.snapshots)) {
    for (const s of opts.payload.snapshots) {
      nameMap.set(s.id, s.shortCode || s.name);
    }
  }

  let prevNumericVal: number | null = null;
  barsEl.innerHTML = pts
    .map((pt, idx) => {
      const entries = Array.isArray(pt.providers)
        ? opts.historyProviderFilter === 'all'
          ? pt.providers
          : pt.providers.filter((p) => p.id === opts.historyProviderFilter)
        : [];
      const numericVals = entries
        .map((p) => getProviderHistoryValue(p, opts.historyWindowFilter))
        .filter((v): v is number => v !== null);
      const avgRemaining =
        numericVals.length > 0
          ? Math.round(numericVals.reduce((s, v) => s + v, 0) / numericVals.length)
          : 0;
      const val = numericVals.length > 0 ? (isUsedGlobal ? 100 - avgRemaining : avgRemaining) : 0;
      let diffLbl = '';
      if (numericVals.length > 0 && prevNumericVal !== null) {
        const diff = val - prevNumericVal;
        if (diff !== 0) {
          diffLbl = `${diff > 0 ? '+' : ''}${diff}% vs prev`;
        }
      }
      if (numericVals.length > 0) {
        prevNumericVal = val;
      }

      const d = new Date(pt.timestamp);
      const validDate = Number.isFinite(d.getTime());
      const hhmm = validDate
        ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
        : pt.timestamp.slice(11, 16);
      const dateLbl = validDate
        ? `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
        : pt.timestamp.slice(5, 10);
      const axisLbl = opts.currentRange === '24H' ? hhmm : dateLbl;
      const fullTime = validDate ? `${dateLbl} ${hhmm}` : hhmm;
      const detail = entries
        .map((p) => {
          const code = nameMap.get(p.id) || p.id.toUpperCase();
          const winVal = getProviderHistoryValue(p, opts.historyWindowFilter);
          if (winVal !== null) {
            const pv = isUsedGlobal ? 100 - winVal : winVal;
            const balSuffix =
              typeof p.balanceAmount === 'number'
                ? ` (${formatMoney(p.balanceAmount, p.balanceCurrency)})`
                : '';
            return `${code}: ${pv}%${balSuffix}`;
          }
          if (typeof p.balanceAmount === 'number') {
            return `${code}: ${formatMoney(p.balanceAmount, p.balanceCurrency)}`;
          }
          return '';
        })
        .filter(Boolean)
        .join(' · ');

      const midIdx = Math.floor((pts.length - 1) / 2);
      let showAxisLbl = false;
      if (pts.length <= 3) {
        showAxisLbl = true;
      } else if (isNarrowChart) {
        showAxisLbl = idx === 0 || idx === midIdx || idx === pts.length - 1;
      } else {
        const stride = pts.length <= 6 ? 1 : isMediumChart ? 3 : 2;
        const isLast = idx === pts.length - 1;
        const tooCloseToLast = !isLast && pts.length - 1 - idx < Math.max(2, stride);
        showAxisLbl = isLast || (idx % stride === 0 && !tooCloseToLast);
      }
      const pctDisplay = numericVals.length > 0 ? String(val) : '--';

      return (
        `<div class="bar-col" data-idx="${idx}" data-pct="${pctDisplay}" data-unit="${unitWord}" data-time="${esc(fullTime)}" data-diff="${esc(diffLbl)}" data-detail="${esc(detail)}">` +
        `<div class="bar-cap"><div class="bar-fill" style="height:${numericVals.length > 0 ? Math.max(3, val) : 12}%"></div></div>` +
        `<span class="bar-label">${showAxisLbl ? esc(axisLbl) : ''}</span>` +
        `</div>`
      );
    })
    .join('');

  barsEl.querySelectorAll('.bar-col').forEach((col) => {
    col.addEventListener('mouseenter', () => {
      const popPct = document.getElementById('popPct');
      const popDesc = document.getElementById('popDesc');
      const popDetail = document.getElementById('popDetail');
      const rawPct = col.getAttribute('data-pct') || '--';
      const diffLbl = col.getAttribute('data-diff') || '';
      if (popPct) {
        popPct.textContent =
          rawPct === '--'
            ? 'Balance snapshot'
            : `${rawPct}% ${col.getAttribute('data-unit') || 'left'}`;
      }
      if (popDesc) {
        popDesc.textContent = `Snapshot at ${col.getAttribute('data-time')}${diffLbl ? ` · ${diffLbl}` : ''}`;
      }
      if (popDetail) {
        popDetail.textContent = col.getAttribute('data-detail') || '';
      }
      document.getElementById('chartPopover')?.classList.add('visible');
    });
  });
}
