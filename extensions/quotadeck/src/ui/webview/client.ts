import { computeHistoryInsights } from '../../historyInsights';
import {
  buildStatusBarTagMap,
  normalizeStatusBarEnabledKeys,
  resolveStatusBarKey,
} from '../../statusBarTags';

interface VsCodeApi {
  postMessage: (msg: unknown) => void;
  getState: () => ViewState | undefined;
  setState: (state: ViewState) => void;
}

declare function acquireVsCodeApi(): VsCodeApi;

interface ViewState {
  providerFilter?: string;
  limitsLayout?: 'list' | 'grid';
  historyProvider?: string;
  historyWindow?: 'all' | '5h' | 'weekly';
  historyOpen?: boolean;
  collapsedProviders?: string[];
  pinnedProviders?: string[];
  cleanView?: boolean;
}

interface PacingPayload {
  window: '5h' | 'weekly';
  level: 'on_pace' | 'moderate' | 'fast';
  ratio: number;
  label: string;
  detail: string;
}

interface PoolPayload {
  id: string;
  name: string;
  remainingPct?: number;
  fiveHourPct?: number;
  fiveHourReset?: string;
  fiveHourResetLabel?: string;
  weeklyPct?: number;
  weeklyReset?: string;
  weeklyResetLabel?: string;
  nextResetMs?: number | null;
  nextResetLabel?: string;
  balanceAmount?: number;
  balanceCurrency?: string;
  budgetCapAmount?: number;
  pacing?: PacingPayload | null;
  fiveHourPacing?: PacingPayload | null;
  weeklyPacing?: PacingPayload | null;
}

interface SnapshotPayload {
  id: string;
  shortCode: string;
  name: string;
  status: string;
  sourceKind: string;
  note?: string;
  requiresConnect?: boolean;
  pools: PoolPayload[];
}

interface HistoryPoolPayload {
  id: string;
  name?: string;
  remainingPct?: number;
  fiveHourPct?: number;
  weeklyPct?: number;
  balanceAmount?: number;
  balanceCurrency?: string;
}

interface HistoryEntryPayload {
  timestamp: string;
  providers: Array<{
    id: string;
    remainingPct: number;
    usedTokens: number;
    balanceAmount?: number;
    balanceCurrency?: string;
    pools?: HistoryPoolPayload[];
  }>;
}

interface PollStatusPayload {
  mode: 'active' | 'auto' | 'idle' | 'fixed';
  intervalSeconds: number;
  baseSeconds: number;
  smartEnabled: boolean;
  activeRemainingCooldown: number;
  nextPollAtMs?: number;
  urgencyReason?: 'drop' | 'low' | 'fast_pace' | 'reset_soon' | null;
}

interface CreditsRollupPayload {
  currency: string;
  totalAmount: number;
  providerCount: number;
  formatted: string;
}

interface DashboardStatePayload {
  snapshots: SnapshotPayload[];
  history: HistoryEntryPayload[];
  creditsRollup?: CreditsRollupPayload[];
  config: {
    displayMode?: 'remaining' | 'used';
    pollingIntervalSeconds?: number;
    smartPolling?: boolean;
    statusBarProviders?: string[];
    statusBarLabels?: Record<string, string>;
    statusBarWarnOnWeekly?: boolean;
    lowThresholdPct?: number;
    lowBalanceUsd?: number;
  };
  pollStatus?: PollStatusPayload;
  updatedAt: string;
}

interface PendingAction {
  type: 'add' | 'connect' | 'disconnect' | 'remove' | 'refresh';
  providerId?: string;
}

const vscode = acquireVsCodeApi();
let lastPayload: DashboardStatePayload | null = null;
let currentRange = '24H';
let activeProviderFilter = 'all';
let limitsLayout: 'list' | 'grid' = 'list';
let historyProviderFilter = 'all';
let historyWindowFilter: 'all' | '5h' | 'weekly' = 'all';

function esc(str: unknown): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function saveViewState(patch: Partial<ViewState>): void {
  vscode.setState({ ...(vscode.getState() || {}), ...patch });
}

const savedState = vscode.getState() || {};
if (savedState.providerFilter) activeProviderFilter = savedState.providerFilter;
if (savedState.limitsLayout === 'grid' || savedState.limitsLayout === 'list') {
  limitsLayout = savedState.limitsLayout;
}
if (savedState.historyProvider) historyProviderFilter = savedState.historyProvider;
if (savedState.historyWindow === '5h' || savedState.historyWindow === 'weekly' || savedState.historyWindow === 'all') {
  historyWindowFilter = savedState.historyWindow;
}

const applyLimitsLayout = (layout: string): void => {
  limitsLayout = layout === 'grid' ? 'grid' : 'list';
  const breakdownEl = document.getElementById('quotaBreakdown');
  const mainShell = document.getElementById('mainShell');
  const listBtn = document.getElementById('layoutListBtn');
  const gridBtn = document.getElementById('layoutGridBtn');
  if (breakdownEl) breakdownEl.classList.toggle('grid-layout', limitsLayout === 'grid');
  if (mainShell) mainShell.classList.toggle('grid-mode', limitsLayout === 'grid');
  if (listBtn) listBtn.classList.toggle('active', limitsLayout === 'list');
  if (gridBtn) gridBtn.classList.toggle('active', limitsLayout === 'grid');
};
applyLimitsLayout(limitsLayout);

const layoutListBtn = document.getElementById('layoutListBtn');
const layoutGridBtn = document.getElementById('layoutGridBtn');
if (layoutListBtn) {
  layoutListBtn.addEventListener('click', () => {
    applyLimitsLayout('list');
    saveViewState({ limitsLayout: 'list' });
  });
}
if (layoutGridBtn) {
  layoutGridBtn.addEventListener('click', () => {
    applyLimitsLayout('grid');
    saveViewState({ limitsLayout: 'grid' });
  });
}

const formatCountdownSec = (sec: number): string => {
  const safe = Math.max(0, Math.floor(sec));
  if (safe < 60) return safe + 's';
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return s > 0 && m < 5 ? (m + 'm ' + s + 's') : (m + 'm');
};

const formatShortInterval = (sec: number): string => {
  if (!Number.isFinite(sec) || sec <= 0) return '5m';
  return sec >= 60 ? Math.round(sec / 60) + 'm' : sec + 's';
};

const pollIntervalSelect = document.getElementById('pollIntervalSelect') as HTMLSelectElement | null;
if (pollIntervalSelect) {
  pollIntervalSelect.addEventListener('change', () => {
    const val = Number(pollIntervalSelect.value);
    if (!Number.isFinite(val) || val < 30) return;
    if (lastPayload) {
      lastPayload.config = { ...(lastPayload.config || {}), pollingIntervalSeconds: val };
    }
    vscode.postMessage({ command: 'updateConfig', key: 'pollingIntervalSeconds', value: val });
  });
}

const smartPollBtn = document.getElementById('smartPollBtn');
if (smartPollBtn) {
  smartPollBtn.addEventListener('click', () => {
    const currentSmart = lastPayload?.config?.smartPolling !== false;
    const nextSmart = !currentSmart;
    if (lastPayload) {
      lastPayload.config = { ...(lastPayload.config || {}), smartPolling: nextSmart };
    }
    vscode.postMessage({ command: 'updateConfig', key: 'smartPolling', value: nextSmart });
    renderAll();
  });
}

const historyProviderSelect = document.getElementById('historyProviderSelect') as HTMLSelectElement | null;
if (historyProviderSelect) {
  historyProviderSelect.addEventListener('change', () => {
    historyProviderFilter = historyProviderSelect.value || 'all';
    saveViewState({ historyProvider: historyProviderFilter });
    if (lastPayload) renderBars(lastPayload.history);
  });
}

const historyWindowSelect = document.getElementById('historyWindowSelect') as HTMLSelectElement | null;
if (historyWindowSelect) {
  historyWindowSelect.value = historyWindowFilter;
  historyWindowSelect.addEventListener('change', () => {
    const val = historyWindowSelect.value;
    historyWindowFilter = val === '5h' || val === 'weekly' ? val : 'all';
    saveViewState({ historyWindow: historyWindowFilter });
    if (lastPayload) renderBars(lastPayload.history);
  });
}

const copySummaryBtn = document.getElementById('copySummaryBtn') as HTMLButtonElement | null;
if (copySummaryBtn) {
  copySummaryBtn.addEventListener('click', (ev) => {
    if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
    if (copySummaryBtn.disabled) return;
    copySummaryBtn.disabled = true;
    setActionNotice('Copying summary...');
    vscode.postMessage({ command: 'copySummary' });
  });
}

const settingsMenuWrap = document.getElementById('settingsMenuWrap');
const settingsMenuBtn = document.getElementById('settingsMenuBtn') as HTMLButtonElement | null;
const settingsDropdown = document.getElementById('settingsDropdown');
const warnWeeklyToggle = document.getElementById('warnWeeklyToggle') as HTMLButtonElement | null;
const warnWeeklyDesc = document.getElementById('warnWeeklyDesc');
const cleanViewToggle = document.getElementById('cleanViewToggle') as HTMLButtonElement | null;
let cleanView: boolean = savedState.cleanView === true;

const syncCleanViewUi = (): void => {
  if (typeof document.body?.classList?.toggle === 'function') {
    document.body.classList.toggle('clean-view', cleanView);
  }
  document.getElementById('mainShell')?.classList.toggle('clean-view', cleanView);
  if (cleanViewToggle) {
    cleanViewToggle.classList.toggle('active', cleanView);
    cleanViewToggle.setAttribute('aria-checked', cleanView ? 'true' : 'false');
  }
};
syncCleanViewUi();

if (cleanViewToggle) {
  cleanViewToggle.addEventListener('click', () => {
    cleanView = !cleanView;
    saveViewState({ cleanView });
    syncCleanViewUi();
  });
}

const setSettingsOpen = (open: boolean): void => {
  if (!settingsDropdown || !settingsMenuBtn) return;
  settingsDropdown.hidden = !open;
  settingsMenuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
};

if (settingsMenuBtn && settingsDropdown) {
  settingsMenuBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setSettingsOpen(settingsDropdown.hidden);
  });
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('click', (ev) => {
      if (!settingsDropdown.hidden && settingsMenuWrap && !settingsMenuWrap.contains(ev.target as Node)) {
        setSettingsOpen(false);
      }
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !settingsDropdown.hidden) {
        setSettingsOpen(false);
      }
    });
  }
}

if (warnWeeklyToggle) {
  warnWeeklyToggle.addEventListener('click', () => {
    const currentVal = lastPayload?.config?.statusBarWarnOnWeekly !== false;
    const nextVal = !currentVal;
    if (lastPayload) {
      lastPayload.config = { ...(lastPayload.config || {}), statusBarWarnOnWeekly: nextVal };
    }
    warnWeeklyToggle.classList.toggle('active', nextVal);
    warnWeeklyToggle.setAttribute('aria-checked', nextVal ? 'true' : 'false');
    vscode.postMessage({ command: 'updateConfig', key: 'statusBarWarnOnWeekly', value: nextVal });
  });
}

document.querySelectorAll<HTMLButtonElement>('.footer-link[data-external-url]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const url = btn.getAttribute('data-external-url');
    if (url) {
      vscode.postMessage({ command: 'openExternal', url });
    }
  });
});

const syncHistoryToggleUi = (collapsed: boolean): void => {
  const toggleBtn = document.getElementById('historyToggleBtn');
  if (!toggleBtn) return;
  toggleBtn.classList.toggle('collapsed-state', collapsed);
  toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  const label = collapsed ? 'Expand Usage History' : 'Collapse Usage History';
  toggleBtn.setAttribute('aria-label', label);
  toggleBtn.setAttribute('title', label);
};

const historyOpenInitial = savedState.historyOpen !== false;
const collapsedProviders = new Set<string>(
  Array.isArray(savedState.collapsedProviders) ? savedState.collapsedProviders : []
);
const pinnedProviders = new Set<string>(
  Array.isArray(savedState.pinnedProviders) ? savedState.pinnedProviders : []
);
const historyBodyEl = document.getElementById('historyBody');
if (historyBodyEl) {
  historyBodyEl.classList.toggle('collapsed', !historyOpenInitial);
}
syncHistoryToggleUi(!historyOpenInitial);

const toggleHistorySection = (): void => {
  const body = document.getElementById('historyBody');
  if (!body) return;
  const collapsed = body.classList.toggle('collapsed');
  syncHistoryToggleUi(collapsed);
  saveViewState({ historyOpen: !collapsed });
};

document.getElementById('historyToggleBtn')?.addEventListener('click', (ev) => {
  if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
  toggleHistorySection();
});
document.getElementById('historyHeaderBar')?.addEventListener('click', toggleHistorySection);

let pendingAction: PendingAction | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let prMenuDocListenerBound = false;

const setActionNotice = (text: string, autoClearMs?: number): void => {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  const el = document.getElementById('actionNotice');
  if (el) el.textContent = text ? '· ' + text : '';
  if (text && autoClearMs) {
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      if (el) el.textContent = '';
    }, autoClearMs);
  }
};

const setAddAgentVisual = (loading: boolean): void => {
  const btn = document.getElementById('addAgentBtn') as HTMLButtonElement | null;
  const lbl = document.getElementById('addAgentBtnLabel');
  const icon = document.getElementById('addAgentBtnIcon');
  if (btn) btn.disabled = loading;
  if (lbl) lbl.textContent = loading ? 'Adding...' : 'Add Agent';
  if (icon) icon.classList.toggle('spin', loading);
};

const setRefreshVisual = (loading: boolean): void => {
  const lbl = document.getElementById('refreshBtnLabel');
  const btn = document.getElementById('refreshBtn');
  const icon = document.getElementById('refreshBtnIcon');
  if (lbl) lbl.textContent = loading ? 'Refreshing...' : 'Refresh';
  else if (btn) btn.textContent = loading ? 'Refreshing...' : 'Refresh';
  if (icon) icon.classList.toggle('spin', loading);
};

document.getElementById('refreshBtn')?.addEventListener('click', () => {
  setRefreshVisual(true);
  vscode.postMessage({ command: 'refresh' });
});

document.getElementById('openFullDashboardBtn')?.addEventListener('click', () => {
  vscode.postMessage({ command: 'openDashboard' });
});

document.getElementById('addAgentBtn')?.addEventListener('click', () => {
  pendingAction = { type: 'add' };
  setAddAgentVisual(true);
  setActionNotice('Opening Add Agent prompt...');
  vscode.postMessage({ command: 'connectProvider' });
});

document.getElementById('clearHistoryBtn')?.addEventListener('click', (ev) => {
  if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
  vscode.postMessage({ command: 'clearHistory' });
});

const exportHistoryBtn = document.getElementById('exportHistoryBtn') as HTMLButtonElement | null;
if (exportHistoryBtn) {
  exportHistoryBtn.addEventListener('click', (ev) => {
    if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
    exportHistoryBtn.disabled = true;
    setActionNotice('Exporting history...');
    vscode.postMessage({ command: 'exportHistory' });
  });
}

const modeLeftBtn = document.getElementById('modeLeftBtn');
const modeUsedBtn = document.getElementById('modeUsedBtn');
const setMode = (mode: 'remaining' | 'used'): void => {
  vscode.postMessage({ command: 'updateConfig', key: 'displayMode', value: mode });
};
if (modeLeftBtn) modeLeftBtn.addEventListener('click', () => setMode('remaining'));
if (modeUsedBtn) modeUsedBtn.addEventListener('click', () => setMode('used'));

document.querySelectorAll('.range-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    currentRange = btn.getAttribute('data-range') || '24H';
    document.querySelectorAll('.range-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    if (lastPayload) renderBars(lastPayload.history);
  });
});

document.querySelector('.chart-area')?.addEventListener('mouseleave', () => {
  document.getElementById('chartPopover')?.classList.remove('visible');
});

const getActiveSbSet = (cfg?: DashboardStatePayload['config']): Set<string> =>
  normalizeStatusBarEnabledKeys(cfg && Array.isArray(cfg.statusBarProviders) ? cfg.statusBarProviders : undefined);

const formatMoney = (amount?: number, currency?: string): string => {
  const safe = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  const cur = (currency || 'USD').toUpperCase();
  const sym = (cur === 'CNY' || cur === 'RMB') ? '¥' : (cur === 'EUR' ? '€' : (cur === 'GBP' ? '£' : '$'));
  return sym + safe.toFixed(2);
};

function getProviderHistoryValue(entry: HistoryEntryPayload['providers'][number], win: 'all' | '5h' | 'weekly'): number | null {
  if (win === '5h') {
    if (!Array.isArray(entry.pools)) return null;
    const vals = entry.pools.map((p) => p.fiveHourPct).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (vals.length === 0) return null;
    return Math.round(vals.reduce((s, v) => s + v, 0) / vals.length);
  }
  if (win === 'weekly') {
    if (!Array.isArray(entry.pools)) return null;
    const vals = entry.pools.map((p) => p.weeklyPct).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (vals.length === 0) return null;
    return Math.round(vals.reduce((s, v) => s + v, 0) / vals.length);
  }
  if (Array.isArray(entry.pools)) {
    const hasNumeric = entry.pools.some((p) => typeof p.remainingPct === 'number');
    if (!hasNumeric) return null;
  }
  return typeof entry.remainingPct === 'number' && Number.isFinite(entry.remainingPct) ? entry.remainingPct : null;
}

function renderHistoryInsights(
  filtered: HistoryEntryPayload[],
  isUsedGlobal: boolean,
  win: 'all' | '5h' | 'weekly'
): void {
  const stripEl = document.getElementById('historyInsights');
  if (!stripEl) return;

  const samples = filtered.map((pt) => {
    const entries = Array.isArray(pt.providers)
      ? (historyProviderFilter === 'all' ? pt.providers : pt.providers.filter((p) => p.id === historyProviderFilter))
      : [];
    const pctVals = entries
      .map((p) => getProviderHistoryValue(p, win))
      .filter((v): v is number => v !== null);
    const balVals = entries
      .map((p) => (typeof p.balanceAmount === 'number' && Number.isFinite(p.balanceAmount) ? p.balanceAmount : null))
      .filter((v): v is number => v !== null);
    return {
      timestampMs: Date.parse(pt.timestamp),
      remainingPct: pctVals.length > 0 ? Math.round(pctVals.reduce((s, v) => s + v, 0) / pctVals.length) : null,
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
    items.push('<span class="insight-item"><span class="insight-label">Avg</span><span class="insight-val">' + avgShown + '%</span></span>');
  }
  if (summary.minRemainingPct !== null) {
    const extremeShown = isUsedGlobal ? 100 - summary.minRemainingPct : summary.minRemainingPct;
    const extremeLbl = isUsedGlobal ? 'Peak' : 'Low';
    items.push('<span class="insight-item"><span class="insight-label">' + extremeLbl + '</span><span class="insight-val">' + extremeShown + '%</span></span>');
  }
  if (summary.burnRatePctPerHour !== null) {
    items.push('<span class="insight-item"><span class="insight-label">Burn</span><span class="insight-val">' + summary.burnRatePctPerHour.toFixed(1) + '%/h</span></span>');
  }
  if (summary.netDeltaPct !== null) {
    const shownDelta = isUsedGlobal ? -summary.netDeltaPct : summary.netDeltaPct;
    const sign = shownDelta > 0 ? '+' : '';
    items.push('<span class="insight-item"><span class="insight-label">Delta</span><span class="insight-val">' + sign + shownDelta + '%</span></span>');
  } else if (summary.netDeltaUsd !== null) {
    const sign = summary.netDeltaUsd > 0 ? '+' : '';
    items.push('<span class="insight-item"><span class="insight-label">USD Delta</span><span class="insight-val">' + sign + '$' + summary.netDeltaUsd.toFixed(2) + '</span></span>');
  } else if (summary.sampleCount < 2) {
    items.push('<span class="insight-item"><span class="insight-label">Need 2+ snapshots for trend</span></span>');
  }

  stripEl.innerHTML = items.join('');
}

function renderBars(history: HistoryEntryPayload[]): void {
  const barsEl = document.getElementById('barsRow');
  if (!barsEl) return;
  const isUsedGlobal = Boolean(lastPayload?.config?.displayMode === 'used');
  const unitWord = isUsedGlobal ? 'used' : 'left';
  const hours = currentRange === '24H' ? 24 : currentRange === '7D' ? 168 : 720;
  const cutoff = Date.now() - hours * 3600 * 1000;
  const filtered = history.filter((pt) => {
    const ms = Date.parse(pt.timestamp);
    if (Number.isFinite(ms) && ms < cutoff) return false;
    const relevantEntries = Array.isArray(pt.providers)
      ? (historyProviderFilter === 'all' ? pt.providers : pt.providers.filter((p) => p.id === historyProviderFilter))
      : [];
    if (relevantEntries.length === 0) return false;
    if (historyWindowFilter === 'all') return true;
    return relevantEntries.some((p) => getProviderHistoryValue(p, historyWindowFilter) !== null);
  });

  renderHistoryInsights(filtered, isUsedGlobal, historyWindowFilter);

  const containerWidth = barsEl.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 640) || 640;
  const isNarrowChart = containerWidth > 0 && containerWidth < 380;
  const isMediumChart = containerWidth >= 380 && containerWidth < 520;
  const maxBars = isNarrowChart
    ? 8
    : isMediumChart
      ? 10
      : (currentRange === '24H' ? 12 : 14);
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
  if (lastPayload && Array.isArray(lastPayload.snapshots)) {
    lastPayload.snapshots.forEach((s) => nameMap.set(s.id, s.shortCode || s.name));
  }

  let prevNumericVal: number | null = null;
  barsEl.innerHTML = pts.map((pt, idx) => {
    const entries = Array.isArray(pt.providers)
      ? (historyProviderFilter === 'all' ? pt.providers : pt.providers.filter((p) => p.id === historyProviderFilter))
      : [];
    const numericVals = entries
      .map((p) => getProviderHistoryValue(p, historyWindowFilter))
      .filter((v): v is number => v !== null);
    const avgRemaining = numericVals.length > 0
      ? Math.round(numericVals.reduce((s, v) => s + v, 0) / numericVals.length)
      : 0;
    const val = numericVals.length > 0 ? (isUsedGlobal ? 100 - avgRemaining : avgRemaining) : 0;
    let diffLbl = '';
    if (numericVals.length > 0 && prevNumericVal !== null) {
      const diff = val - prevNumericVal;
      if (diff !== 0) {
        diffLbl = (diff > 0 ? '+' : '') + diff + '% vs prev';
      }
    }
    if (numericVals.length > 0) {
      prevNumericVal = val;
    }
    const d = new Date(pt.timestamp);
    const validDate = Number.isFinite(d.getTime());
    const hhmm = validDate
      ? String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
      : pt.timestamp.slice(11, 16);
    const dateLbl = validDate
      ? String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0')
      : pt.timestamp.slice(5, 10);
    const axisLbl = currentRange === '24H' ? hhmm : dateLbl;
    const fullTime = validDate ? (dateLbl + ' ' + hhmm) : hhmm;
    const detail = entries.map((p) => {
      const code = nameMap.get(p.id) || p.id.toUpperCase();
      const winVal = getProviderHistoryValue(p, historyWindowFilter);
      if (winVal !== null) {
        const pv = isUsedGlobal ? 100 - winVal : winVal;
        const balSuffix = typeof p.balanceAmount === 'number'
          ? ' (' + formatMoney(p.balanceAmount, p.balanceCurrency) + ')'
          : '';
        return code + ': ' + pv + '%' + balSuffix;
      }
      if (typeof p.balanceAmount === 'number') {
        return code + ': ' + formatMoney(p.balanceAmount, p.balanceCurrency);
      }
      return '';
    }).filter(Boolean).join(' · ');
    const midIdx = Math.floor((pts.length - 1) / 2);
    let showAxisLbl = false;
    if (pts.length <= 3) {
      showAxisLbl = true;
    } else if (isNarrowChart) {
      showAxisLbl = idx === 0 || idx === midIdx || idx === pts.length - 1;
    } else {
      const stride = pts.length <= 6 ? 1 : (isMediumChart ? 3 : 2);
      const isLast = idx === pts.length - 1;
      const tooCloseToLast = !isLast && (pts.length - 1 - idx) < Math.max(2, stride);
      showAxisLbl = isLast || (idx % stride === 0 && !tooCloseToLast);
    }
    const pctDisplay = numericVals.length > 0 ? String(val) : '--';

    return '<div class="bar-col" data-idx="' + idx + '" data-pct="' + pctDisplay + '" data-unit="' + unitWord + '" data-time="' + esc(fullTime) + '" data-diff="' + esc(diffLbl) + '" data-detail="' + esc(detail) + '">' +
      '<div class="bar-cap"><div class="bar-fill" style="height:' + (numericVals.length > 0 ? Math.max(3, val) : 12) + '%"></div></div>' +
      '<span class="bar-label">' + (showAxisLbl ? esc(axisLbl) : '') + '</span>' +
    '</div>';
  }).join('');

  barsEl.querySelectorAll('.bar-col').forEach((col) => {
    col.addEventListener('mouseenter', () => {
      const popPct = document.getElementById('popPct');
      const popDesc = document.getElementById('popDesc');
      const popDetail = document.getElementById('popDetail');
      const rawPct = col.getAttribute('data-pct') || '--';
      const diffLbl = col.getAttribute('data-diff') || '';
      if (popPct) {
        popPct.textContent = rawPct === '--'
          ? 'Balance snapshot'
          : (rawPct + '% ' + (col.getAttribute('data-unit') || 'left'));
      }
      if (popDesc) {
        popDesc.textContent = 'Snapshot at ' + col.getAttribute('data-time') + (diffLbl ? ' · ' + diffLbl : '');
      }
      if (popDetail) popDetail.textContent = col.getAttribute('data-detail') || '';
      document.getElementById('chartPopover')?.classList.add('visible');
    });
  });
}

function renderAll(): void {
  if (!lastPayload) return;
  const { snapshots, history, config, updatedAt } = lastPayload;
  const isUsedGlobal = Boolean(config && config.displayMode === 'used');
  const fmtVal = (remaining: unknown): number => {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(remaining) || 0)));
    return isUsedGlobal ? 100 - clamped : clamped;
  };
  const activeSb = getActiveSbSet(config);
  const lowPct = typeof config?.lowThresholdPct === 'number' ? config.lowThresholdPct : 20;
  const medPct = Math.min(85, Math.max(lowPct + 10, Math.round(lowPct * 2.5)));
  const lowBal = typeof config?.lowBalanceUsd === 'number' ? config.lowBalanceUsd : 1;

  const visibleSnapshots = snapshots.filter((s) => s.status !== 'not_connected');

  if (activeProviderFilter !== 'all' && !visibleSnapshots.some((s) => s.id === activeProviderFilter)) {
    activeProviderFilter = 'all';
  }
  if (historyProviderFilter !== 'all' && !visibleSnapshots.some((s) => s.id === historyProviderFilter)) {
    historyProviderFilter = 'all';
  }

  const mLeft = document.getElementById('modeLeftBtn');
  const mUsed = document.getElementById('modeUsedBtn');
  if (mLeft && mUsed) {
    mLeft.classList.toggle('active', !isUsedGlobal);
    mUsed.classList.toggle('active', isUsedGlobal);
  }

  setRefreshVisual(false);
  const pollSec = config && typeof config.pollingIntervalSeconds === 'number' ? config.pollingIntervalSeconds : 300;
  const smartEnabled = config?.smartPolling !== false;
  if (pollIntervalSelect) {
    const secStr = String(pollSec);
    if (!['30', '60', '300', '600'].includes(secStr)) {
      const existingCustom = Array.from(pollIntervalSelect.options || []).some((o) => o.value === secStr);
      if (!existingCustom && typeof document.createElement === 'function') {
        const opt = document.createElement('option');
        opt.value = secStr;
        opt.textContent = 'Reload: ' + formatShortInterval(pollSec);
        pollIntervalSelect.appendChild(opt);
      }
    }
    pollIntervalSelect.value = secStr;
  }
  if (smartPollBtn) {
    smartPollBtn.classList.toggle('active', smartEnabled);
    smartPollBtn.setAttribute('aria-pressed', smartEnabled ? 'true' : 'false');
  }
  if (warnWeeklyToggle) {
    const warnWeeklyEnabled = config?.statusBarWarnOnWeekly !== false;
    warnWeeklyToggle.classList.toggle('active', warnWeeklyEnabled);
    warnWeeklyToggle.setAttribute('aria-checked', warnWeeklyEnabled ? 'true' : 'false');
  }
  if (warnWeeklyDesc) {
    const lowPct = typeof config?.lowThresholdPct === 'number' ? config.lowThresholdPct : 20;
    warnWeeklyDesc.textContent = `Auto · W% when Weekly <= ${lowPct}%`;
  }

  const ps = lastPayload.pollStatus;
  let pollStr = '';
  let pollTitle = '';
  if (ps) {
    const curLabel = formatShortInterval(ps.intervalSeconds);
    const baseLabel = formatShortInterval(ps.baseSeconds);
    if (ps.mode === 'active') {
      const reasonSuffix = ps.urgencyReason ? (' (' + ps.urgencyReason.replace('_', ' ') + ')') : ' (Smart)';
      pollStr = ' · Active ' + curLabel + reasonSuffix;
      pollTitle = 'Checking every ' + curLabel + ' (baseline ' + baseLabel + ', ' + ps.activeRemainingCooldown + ' quiet checks to cooldown)';
    } else if (ps.mode === 'idle') {
      pollStr = ' · Idle ' + curLabel;
      pollTitle = 'Quota unchanged — backed off to ' + curLabel + ' (baseline ' + baseLabel + ')';
    } else if (ps.mode === 'fixed') {
      pollStr = ' · Fixed ' + curLabel;
      pollTitle = 'Smart polling off — fixed reload every ' + curLabel;
    } else {
      pollStr = ' · Auto ' + curLabel;
      pollTitle = 'Auto-reload every ' + baseLabel + ' (Smart mode speeds up on usage drop, low quota, or imminent reset)';
    }
  } else {
    const lbl = formatShortInterval(pollSec);
    pollStr = smartEnabled ? (' · Auto ' + lbl) : (' · Fixed ' + lbl);
    pollTitle = smartEnabled ? ('Baseline ' + lbl + ' (Smart auto-detect active)') : ('Fixed reload every ' + lbl);
  }
  const updatedAtEl = document.getElementById('updatedAt');
  const historyMetaEl = document.getElementById('historyMeta');
  const renderUpdatedAtLine = (): void => {
    if (!updatedAtEl) return;
    const nextMs = ps?.nextPollAtMs;
    const remSec = typeof nextMs === 'number' ? Math.max(0, Math.ceil((nextMs - Date.now()) / 1000)) : 0;
    const nextStr = remSec > 0 ? (' · Next ' + formatCountdownSec(remSec)) : '';
    updatedAtEl.textContent = 'Updated ' + updatedAt + pollStr + nextStr;
    updatedAtEl.setAttribute('title', pollTitle);
  };
  renderUpdatedAtLine();

  if (countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  if (typeof ps?.nextPollAtMs === 'number' && ps.nextPollAtMs > Date.now() && !document.hidden) {
    const targetPollMs = ps.nextPollAtMs;
    countdownTimer = setInterval(() => {
      if (!lastPayload || lastPayload.pollStatus?.nextPollAtMs !== targetPollMs || document.hidden) {
        if (countdownTimer !== null) {
          clearInterval(countdownTimer);
          countdownTimer = null;
        }
        return;
      }
      if (targetPollMs <= Date.now()) {
        renderUpdatedAtLine();
        if (countdownTimer !== null) {
          clearInterval(countdownTimer);
          countdownTimer = null;
        }
        return;
      }
      renderUpdatedAtLine();
    }, 1000);
  }
  if (historyMetaEl) historyMetaEl.textContent = history.length + ' snapshots';

  const clearBtn = document.getElementById('clearHistoryBtn') as HTMLButtonElement | null;
  if (clearBtn) clearBtn.disabled = history.length === 0;
  if (exportHistoryBtn) exportHistoryBtn.disabled = history.length === 0;

  const creditsRollupEl = document.getElementById('creditsRollup');
  if (creditsRollupEl) {
    const rollup = Array.isArray(lastPayload.creditsRollup) ? lastPayload.creditsRollup : [];
    if (rollup.length === 0) {
      creditsRollupEl.hidden = true;
      creditsRollupEl.innerHTML = '';
    } else {
      const totalProviders = rollup.reduce((sum, r) => sum + r.providerCount, 0);
      const parts = rollup
        .map((r) => '<span class="rollup-val">' + esc(r.formatted) + '</span> <span class="rollup-cur">' + esc(r.currency) + '</span>')
        .join('<span class="rollup-sep">·</span>');
      creditsRollupEl.innerHTML =
        '<span class="rollup-label">Credits Balance</span>' +
        '<span class="rollup-values">' + parts + '</span>' +
        '<span class="rollup-count">' + totalProviders + (totalProviders === 1 ? ' provider' : ' providers') + '</span>';
      creditsRollupEl.hidden = false;
    }
  }

  if (historyProviderSelect) {
    historyProviderSelect.innerHTML = ['<option value="all">All Providers</option>'].concat(
      visibleSnapshots.map((s) => '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>')
    ).join('');
    historyProviderSelect.value = historyProviderFilter;
  }

  const liveProviders = visibleSnapshots.filter((s) => s.status === 'live' && s.pools.length > 0);
  const allLivePools = liveProviders.flatMap((s) =>
    s.pools.map((pl) => ({ ...pl, providerId: s.id, providerName: s.name, shortCode: s.shortCode }))
  );

  const tabsEl = document.getElementById('providerFilterTabs');
  if (tabsEl) {
    const filterItems = [{ id: 'all', label: 'All (' + visibleSnapshots.length + ')', status: 'all' }].concat(
      visibleSnapshots.map((s) => ({ id: s.id, label: s.name, status: s.status }))
    );
    tabsEl.innerHTML = filterItems.map((item) => {
      const dot = item.id === 'all'
        ? ''
        : '<span class="status-dot' + (item.status === 'live' ? ' live' : (item.status === 'unavailable' ? ' warn' : '')) + '"></span>';
      return '<button type="button" class="filter-tab' + (activeProviderFilter === item.id ? ' active' : '') + '" data-provider="' + esc(item.id) + '">' + dot + '<span>' + esc(item.label) + '</span></button>';
    }).join('');
    tabsEl.querySelectorAll('.filter-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeProviderFilter = btn.getAttribute('data-provider') || 'all';
        saveViewState({ providerFilter: activeProviderFilter });
        renderAll();
      });
    });
  }

  const tagCandidates: Array<{ sbKey: string; shortCode: string; enabled: boolean }> = [];
  for (const s of snapshots) {
    for (const pl of s.pools) {
      const k = resolveStatusBarKey(s.id, pl.id);
      if (k) {
        tagCandidates.push({ sbKey: k, shortCode: s.shortCode, enabled: activeSb.has(k) });
      }
    }
  }
  const sbTagMap = buildStatusBarTagMap(tagCandidates, config?.statusBarLabels);

  const renderSbSwitch = (sbKey: string | null, pool: PoolPayload, shortCode: string): string => {
    if (!sbKey) return '';
    const isOn = activeSb.has(sbKey);
    const tag = sbTagMap.get(sbKey) || shortCode.toUpperCase();
    const valStr = typeof pool.remainingPct === 'number'
      ? (fmtVal(pool.remainingPct) + '%')
      : (typeof pool.balanceAmount === 'number' ? formatMoney(pool.balanceAmount, pool.balanceCurrency) : '');
    const tip = isOn
      ? 'Shown in Status Bar as "' + tag + ' ' + valStr + '" (click to hide)'
      : 'Hidden from Status Bar (click to show as "' + tag + '")';
    return '<button type="button" class="sb-switch-btn' + (isOn ? ' active' : '') + '" role="switch" aria-checked="' + (isOn ? 'true' : 'false') + '" aria-label="Show ' + esc(pool.name) + ' in Status Bar" title="' + esc(tip) + '" data-sb-toggle="' + esc(sbKey) + '">' +
      '<span class="sb-switch-label">Bar</span>' +
      '<span class="sb-switch-track"><span class="sb-switch-thumb"></span></span>' +
    '</button>';
  };

  const getQuotaTone = (remainingPct: unknown): string => {
    if (typeof remainingPct !== 'number' || !Number.isFinite(remainingPct)) return '';
    if (remainingPct <= lowPct) return 'tone-low';
    if (remainingPct <= medPct) return 'tone-medium';
    return 'tone-healthy';
  };

  const renderWeeklyDonut = (pl: PoolPayload): string => {
    if (typeof pl.weeklyPct !== 'number' || !Number.isFinite(pl.weeklyPct)) return '';
    const remWeekly = Math.max(0, Math.min(100, pl.weeklyPct));
    const shownWeekly = fmtVal(remWeekly);
    const tone = getQuotaTone(remWeekly);
    const radius = 9;
    const circ = 2 * Math.PI * radius;
    const arcLen = Math.max(shownWeekly > 0 || !isUsedGlobal ? 2.4 : 0, (shownWeekly / 100) * circ);
    const resetSub = pl.weeklyResetLabel && pl.weeklyResetLabel !== '--' ? pl.weeklyResetLabel : '';
    const valStr = shownWeekly + (isUsedGlobal ? '% used' : '%');
    return '<div class="weekly-mini ' + tone + '" data-weekly-donut="' + esc(pl.id) + '" title="Weekly limit: ' + remWeekly + '% left (' + (100 - remWeekly) + '% used)' + (resetSub ? ' · Resets ' + esc(resetSub) : '') + '">' +
      '<svg class="weekly-mini-svg" viewBox="0 0 24 24" aria-hidden="true">' +
        '<circle class="weekly-mini-bg" cx="12" cy="12" r="9"/>' +
        '<circle class="weekly-mini-fg" cx="12" cy="12" r="9" transform="rotate(-90 12 12)" stroke-dasharray="' + arcLen.toFixed(2) + ' ' + circ.toFixed(2) + '"/>' +
      '</svg>' +
      '<span class="weekly-mini-label">Weekly <span class="weekly-mini-val">' + esc(valStr) + '</span></span>' +
    '</div>';
  };

  const renderPoolItem = (s: SnapshotPayload, pl: PoolPayload, isFlat: boolean): string => {
    const hasPct = typeof pl.remainingPct === 'number';
    const hasBal = typeof pl.balanceAmount === 'number';
    const barVal = hasPct ? fmtVal(pl.remainingPct) : 0;
    const valText = hasPct
      ? (barVal + (isUsedGlobal ? '% used' : '%'))
      : (hasBal ? formatMoney(pl.balanceAmount, pl.balanceCurrency) : '--');
    const sbKey = resolveStatusBarKey(s.id, pl.id);
    const sbSwitchHtml = renderSbSwitch(sbKey, pl, s.shortCode);
    const isWarn = hasPct ? (pl.remainingPct! <= lowPct) : (hasBal && pl.balanceAmount! <= lowBal);
    const poolTone = hasPct ? getQuotaTone(pl.remainingPct) : (isWarn ? 'tone-low' : '');

    const hasFiveH = typeof pl.fiveHourPct === 'number';
    const hasWeekly = typeof pl.weeklyPct === 'number';
    const primaryRem = (hasFiveH && hasWeekly) ? pl.fiveHourPct : pl.remainingPct;
    const primaryFillVal = typeof primaryRem === 'number' ? fmtVal(primaryRem) : barVal;
    const primaryTone = typeof primaryRem === 'number' ? getQuotaTone(primaryRem) : poolTone;
    const primaryWarn = typeof primaryRem === 'number' ? (primaryRem <= lowPct) : isWarn;

    const metaParts: string[] = [];
    if (pl.weeklyPct === 0 && hasFiveH && pl.fiveHourPct! > 0) {
      metaParts.push('Weekly cap');
    }
    if (hasFiveH && pl.fiveHourPct !== pl.remainingPct) {
      metaParts.push('5h ' + fmtVal(pl.fiveHourPct) + '%');
    } else if (hasFiveH) {
      metaParts.push('5h');
    }
    if (hasBal && typeof pl.budgetCapAmount === 'number') {
      metaParts.push(formatMoney(pl.balanceAmount, pl.balanceCurrency) + ' / ' + formatMoney(pl.budgetCapAmount, pl.balanceCurrency) + ' cap');
    } else if (hasBal && !hasPct) {
      metaParts.push((pl.balanceCurrency || 'USD') + ' balance');
    }
    const resetLbl = (hasFiveH && pl.fiveHourResetLabel && pl.fiveHourResetLabel !== '--')
      ? pl.fiveHourResetLabel
      : ((pl.nextResetLabel && pl.nextResetLabel !== '--')
        ? pl.nextResetLabel
        : (pl.fiveHourReset || pl.weeklyResetLabel || pl.weeklyReset || ''));
    if (resetLbl && resetLbl !== '--') metaParts.push('Resets ' + resetLbl);

    const tooltipParts = [s.name + ' · ' + pl.name];
    if (hasFiveH) tooltipParts.push('5h: ' + pl.fiveHourPct + '% left (' + (100 - pl.fiveHourPct!) + '% used)');
    if (hasWeekly) tooltipParts.push('Weekly: ' + pl.weeklyPct + '% left (' + (100 - pl.weeklyPct!) + '% used)');
    if (hasBal) tooltipParts.push('Balance: ' + formatMoney(pl.balanceAmount, pl.balanceCurrency));
    if (pl.fiveHourReset) tooltipParts.push('5h reset: ' + pl.fiveHourReset);
    if (pl.weeklyReset) tooltipParts.push('Weekly reset: ' + pl.weeklyReset);
    if (pl.fiveHourPacing?.detail) tooltipParts.push('5h Pace: ' + pl.fiveHourPacing.detail);
    if (pl.weeklyPacing?.detail) tooltipParts.push('Weekly Pace: ' + pl.weeklyPacing.detail);
    if (!pl.fiveHourPacing?.detail && !pl.weeklyPacing?.detail && pl.pacing?.detail) {
      tooltipParts.push('Pace: ' + pl.pacing.detail);
    }

    const providerPill = isFlat
      ? '<span class="provider-code-pill" title="' + esc(s.name) + '">' + esc(s.shortCode) + '</span>'
      : '';

    const trackHtml = hasPct
      ? '<div class="q-track"><div class="q-fill ' + primaryTone + (primaryWarn ? ' warn' : '') + '" style="width:' + primaryFillVal + '%"></div></div>'
      : '';
    const donutHtml = renderWeeklyDonut(pl);
    const pacingBadgeHtml = pl.pacing
      ? '<span class="pacing-badge ' + esc(pl.pacing.level) + '" title="' + esc(pl.pacing.detail) + '">' + esc(pl.pacing.label) + '</span>'
      : '';
    const metaHtml = (metaParts.length > 0 || pacingBadgeHtml)
      ? '<div class="pool-meta">' + (metaParts.length > 0 ? '<span>' + esc(metaParts.join(' · ')) + '</span>' : '') + pacingBadgeHtml + '</div>'
      : '';

    return '<div class="pool-item' + (isFlat ? ' flat-pool' : '') + '" title="' + esc(tooltipParts.join(' | ')) + '">' +
      '<div class="pool-head">' +
        '<div class="pool-name-group">' + providerPill + '<span class="pool-name">' + esc(pl.name) + '</span></div>' +
        '<div class="pool-head-right">' +
          '<span class="pool-val ' + poolTone + (isWarn ? ' warn' : '') + '">' + esc(valText) + '</span>' +
          sbSwitchHtml +
        '</div>' +
      '</div>' +
      '<div class="pool-metrics">' +
        '<div class="pool-primary-col">' + trackHtml + metaHtml + '</div>' +
        donutHtml +
      '</div>' +
    '</div>';
  };

  const isKeyProvider = (id: string): boolean =>
    id === 'openrouter' ||
    id === 'deepseek' ||
    id === 'cline' ||
    id === 'copilot' ||
    id === 'moonshot' ||
    id === 'siliconflow' ||
    id === 'groq';
  const isCustomProvider = (id: string): boolean => id.startsWith('custom:');
  const isLocalProvider = (id: string): boolean =>
    id === 'agy' || id === 'claude' || id === 'codex' || id === 'gemini-cli';
  const isBudgetProvider = (id: string, pools: PoolPayload[]): boolean =>
    id === 'openrouter' ||
    id === 'deepseek' ||
    id === 'cline' ||
    id === 'moonshot' ||
    id === 'siliconflow' ||
    (id.startsWith('custom:') && pools.some((pl) => typeof pl.balanceAmount === 'number'));

  const providerScopedRaw = activeProviderFilter === 'all'
    ? visibleSnapshots
    : visibleSnapshots.filter((s) => s.id === activeProviderFilter);
  const providerScoped = [...providerScopedRaw].sort((a, b) => {
    const ap = pinnedProviders.has(a.id) ? 0 : 1;
    const bp = pinnedProviders.has(b.id) ? 0 : 1;
    return ap - bp;
  });

  const toggleAllBtn = document.getElementById('toggleAllProvidersBtn') as HTMLButtonElement | null;
  const liveScopedIds = providerScoped.filter((s) => s.status === 'live' && s.pools.length > 0).map((s) => s.id);
  if (toggleAllBtn) {
    if (liveScopedIds.length <= 1) {
      toggleAllBtn.style.display = 'none';
    } else {
      toggleAllBtn.style.display = '';
      const allCollapsed = liveScopedIds.every((id) => collapsedProviders.has(id));
      toggleAllBtn.textContent = allCollapsed ? 'Expand All' : 'Collapse All';
      toggleAllBtn.onclick = () => {
        if (allCollapsed) {
          for (const id of liveScopedIds) collapsedProviders.delete(id);
        } else {
          for (const id of liveScopedIds) collapsedProviders.add(id);
        }
        saveViewState({ collapsedProviders: Array.from(collapsedProviders) });
        renderAll();
      };
    }
  }

  const breakdownEl = document.getElementById('quotaBreakdown');
  if (!breakdownEl) return;
  const blocks: string[] = [];

  const appendNonLiveBlock = (p: SnapshotPayload): void => {
    const badge = p.status === 'not_connected'
      ? 'Not connected'
      : (p.status === 'coming_soon' ? 'Coming soon' : 'Unavailable');
    const sub = p.status === 'coming_soon'
      ? 'Not yet configured'
      : (p.note || (p.status === 'not_connected' ? 'Connect API key to enable' : 'Unavailable'));
    const isBusyConnect = Boolean(pendingAction && pendingAction.type === 'connect' && pendingAction.providerId === p.id);
    const canRecheckLocal = p.status === 'unavailable' && isLocalProvider(p.id);
    const actionHtml = (p.requiresConnect || canRecheckLocal)
      ? '<button type="button" class="btn-ghost" data-connect-provider="' + esc(p.id) + '"' + (isBusyConnect ? ' disabled' : '') + '>' + (isBusyConnect ? 'Checking...' : (canRecheckLocal ? 'Re-check' : 'Connect')) + '</button>'
      : '<span class="badge-soon">' + esc(badge) + '</span>';
    blocks.push(
      '<div class="provider-block">' +
        '<div class="provider-row">' +
          '<div class="pr-left">' +
            '<div class="pr-icon">' + esc(p.shortCode) + '</div>' +
            '<div><div class="pr-name">' + esc(p.name) + '</div><div class="pr-sub">' + esc(sub) + '</div></div>' +
          '</div>' +
          actionHtml +
        '</div>' +
      '</div>'
    );
  };

  for (const p of providerScoped) {
    if (p.status !== 'live' || p.pools.length === 0) {
      appendNonLiveBlock(p);
      continue;
    }
    const matchedPools = p.pools;
    const numericPools = matchedPools.filter((pl) => typeof pl.remainingPct === 'number');
    let headVal = '';
    let headWarn = '';
    if (numericPools.length > 0) {
      const avg = Math.round(numericPools.reduce((sum, pl) => sum + (pl.remainingPct ?? 0), 0) / numericPools.length);
      headVal = fmtVal(avg) + (isUsedGlobal ? '% used' : '%');
      headWarn = ' ' + getQuotaTone(avg) + (avg <= lowPct ? ' warn' : '');
    } else if (typeof matchedPools[0].balanceAmount === 'number') {
      headVal = formatMoney(matchedPools[0].balanceAmount, matchedPools[0].balanceCurrency);
      headWarn = matchedPools[0].balanceAmount <= lowBal ? ' tone-low warn' : ' tone-healthy';
    }

    const isBusyDisconnect = Boolean(pendingAction && pendingAction.type === 'disconnect' && pendingAction.providerId === p.id);
    const isBusyRemove = Boolean(pendingAction && pendingAction.type === 'remove' && pendingAction.providerId === p.id);
    const isBusyRefresh = Boolean(pendingAction && pendingAction.type === 'refresh' && pendingAction.providerId === p.id);
    const isPinned = pinnedProviders.has(p.id);
    const menuItems: string[] = [
      '<button type="button" class="pr-dropdown-item" data-refresh-provider="' + esc(p.id) + '"' + (isBusyRefresh ? ' disabled' : '') + '>' + (isBusyRefresh ? 'Refreshing...' : 'Refresh') + '</button>',
      '<button type="button" class="pr-dropdown-item" data-pr-pin="' + esc(p.id) + '">' + (isPinned ? 'Unpin' : 'Pin to Top') + '</button>',
    ];
    if (isBudgetProvider(p.id, p.pools)) {
      menuItems.push(
        '<button type="button" class="pr-dropdown-item" data-set-budget="' + esc(p.id) + '">Set Budget Cap</button>'
      );
    }
    if (isKeyProvider(p.id)) {
      menuItems.push(
        '<button type="button" class="pr-dropdown-item" data-connect-provider="' + esc(p.id) + '">Update Key</button>'
      );
      menuItems.push(
        '<button type="button" class="pr-dropdown-item danger" data-disconnect-provider="' + esc(p.id) + '" title="Remove API key from SecretStorage"' + (isBusyDisconnect ? ' disabled' : '') + '>' + (isBusyDisconnect ? 'Disconnecting...' : 'Disconnect') + '</button>'
      );
    } else if (isCustomProvider(p.id)) {
      menuItems.push(
        '<button type="button" class="pr-dropdown-item" data-edit-custom="' + esc(p.id) + '">Edit Provider</button>'
      );
      menuItems.push(
        '<button type="button" class="pr-dropdown-item" data-test-custom="' + esc(p.id) + '">Test Endpoint</button>'
      );
      menuItems.push(
        '<button type="button" class="pr-dropdown-item danger" data-remove-custom="' + esc(p.id) + '" title="Remove custom provider"' + (isBusyRemove ? ' disabled' : '') + '>' + (isBusyRemove ? 'Removing...' : 'Remove') + '</button>'
      );
    }
    const actionMenuHtml =
      '<div class="pr-menu-wrap">' +
        '<button type="button" class="btn-ghost btn-icon-only pr-more-btn" data-pr-menu-btn="' + esc(p.id) + '" aria-expanded="false" aria-haspopup="true" aria-label="More actions for ' + esc(p.name) + '" title="Provider actions">' +
          '<svg class="btn-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
            '<circle cx="3" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="13" cy="8" r="1.3"/>' +
          '</svg>' +
        '</button>' +
        '<div class="pr-dropdown" data-pr-dropdown="' + esc(p.id) + '" hidden>' +
          menuItems.join('') +
        '</div>' +
      '</div>';
    const isCollapsed = collapsedProviders.has(p.id);
    const toggleBtnHtml =
      '<button type="button" class="btn-ghost btn-icon-only pr-toggle-btn' + (isCollapsed ? ' collapsed-state' : '') + '" data-pr-toggle="' + esc(p.id) + '" aria-expanded="' + (!isCollapsed ? 'true' : 'false') + '" aria-label="Toggle ' + esc(p.name) + '" title="' + (isCollapsed ? 'Expand' : 'Collapse') + '">' +
        '<svg class="chevron-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
          '<path d="M4 10l4-4 4 4"/>' +
        '</svg>' +
      '</button>';
    const poolsHtml = matchedPools.map((pl) => renderPoolItem(p, pl, false)).join('');
    const pinBadgeHtml = isPinned ? '<span class="pin-badge">Pinned</span>' : '';

    blocks.push(
      '<div class="provider-block">' +
        '<div class="provider-row pr-collapsible">' +
          '<div class="pr-left" data-pr-toggle="' + esc(p.id) + '">' +
            '<div class="pr-icon">' + esc(p.shortCode) + '</div>' +
            '<div><div class="pr-name">' + esc(p.name) + pinBadgeHtml + '</div><div class="pr-sub">' + esc(p.sourceKind) + '</div></div>' +
          '</div>' +
          '<div class="pool-head-right">' +
            '<span class="pr-pct' + headWarn + '">' + esc(headVal) + '</span>' +
            actionMenuHtml +
            toggleBtnHtml +
          '</div>' +
        '</div>' +
        '<div class="pool-list' + (isCollapsed ? ' collapsed' : '') + '">' + poolsHtml + '</div>' +
      '</div>'
    );
  }

  if (blocks.length === 0) {
    if (visibleSnapshots.length === 0) {
      breakdownEl.innerHTML = '<div class="empty-state">' +
        '<div>No AI providers detected or connected yet.</div>' +
        '<button type="button" class="btn-ghost" id="emptyAddAgentBtn">+ Add Agent</button>' +
      '</div>';
      document.getElementById('emptyAddAgentBtn')?.addEventListener('click', () => {
        pendingAction = { type: 'add' };
        setAddAgentVisual(true);
        setActionNotice('Opening Add Agent prompt...');
        vscode.postMessage({ command: 'connectProvider' });
      });
    } else {
      breakdownEl.innerHTML = '<div class="empty-state">' +
        '<div>No providers or pools match this filter.</div>' +
        '<button type="button" class="btn-ghost" id="resetFiltersBtn">Reset Filters</button>' +
      '</div>';
      document.getElementById('resetFiltersBtn')?.addEventListener('click', () => {
        activeProviderFilter = 'all';
        saveViewState({ providerFilter: 'all' });
        renderAll();
      });
    }
  } else {
    breakdownEl.innerHTML = blocks.join('');
    breakdownEl.querySelectorAll('[data-sb-toggle]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        const sbKey = btn.getAttribute('data-sb-toggle');
        if (!sbKey) return;
        const current = getActiveSbSet(lastPayload?.config);
        if (current.has(sbKey)) current.delete(sbKey);
        else current.add(sbKey);
        const next = Array.from(current);
        if (lastPayload) {
          lastPayload.config = { ...(lastPayload.config || {}), statusBarProviders: next };
        }
        vscode.postMessage({ command: 'updateConfig', key: 'statusBarProviders', value: next });
        renderAll();
      });
    });
    const closeAllPrMenus = (): void => {
      breakdownEl.querySelectorAll<HTMLElement>('[data-pr-dropdown]').forEach((dd) => {
        dd.hidden = true;
      });
      breakdownEl.querySelectorAll<HTMLElement>('[data-pr-menu-btn]').forEach((b) => {
        b.setAttribute('aria-expanded', 'false');
      });
    };

    breakdownEl.querySelectorAll('[data-refresh-provider]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        const pid = btn.getAttribute('data-refresh-provider');
        if (!pid) return;
        closeAllPrMenus();
        pendingAction = { type: 'refresh', providerId: pid };
        setActionNotice('Refreshing ' + pid + '...');
        vscode.postMessage({ command: 'refreshProvider', providerId: pid });
      });
    });

    breakdownEl.querySelectorAll('[data-set-budget]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        const pid = btn.getAttribute('data-set-budget');
        if (!pid) return;
        closeAllPrMenus();
        setActionNotice('Updating budget cap...');
        vscode.postMessage({ command: 'setBudgetCap', providerId: pid });
      });
    });

    breakdownEl.querySelectorAll('[data-edit-custom]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        const pid = btn.getAttribute('data-edit-custom');
        if (!pid) return;
        closeAllPrMenus();
        setActionNotice('Editing custom provider...');
        vscode.postMessage({ command: 'editCustomProvider', providerId: pid });
      });
    });

    breakdownEl.querySelectorAll('[data-test-custom]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        const pid = btn.getAttribute('data-test-custom');
        if (!pid) return;
        closeAllPrMenus();
        setActionNotice('Testing endpoint...');
        vscode.postMessage({ command: 'testCustomProvider', providerId: pid });
      });
    });

    breakdownEl.querySelectorAll('[data-pr-pin]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        const pid = btn.getAttribute('data-pr-pin');
        if (!pid) return;
        closeAllPrMenus();
        if (pinnedProviders.has(pid)) {
          pinnedProviders.delete(pid);
        } else {
          pinnedProviders.add(pid);
        }
        saveViewState({ pinnedProviders: Array.from(pinnedProviders) });
        renderAll();
      });
    });

    breakdownEl.querySelectorAll('[data-pr-toggle]').forEach((el) => {
      el.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        const pid = el.getAttribute('data-pr-toggle');
        if (!pid) return;
        if (collapsedProviders.has(pid)) {
          collapsedProviders.delete(pid);
        } else {
          collapsedProviders.add(pid);
        }
        saveViewState({ collapsedProviders: Array.from(collapsedProviders) });
        renderAll();
      });
    });

    breakdownEl.querySelectorAll('[data-pr-menu-btn]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        const pid = btn.getAttribute('data-pr-menu-btn');
        if (!pid) return;
        const dd = breakdownEl.querySelector<HTMLElement>('[data-pr-dropdown="' + pid + '"]');
        if (!dd) return;
        const willOpen = dd.hidden;
        closeAllPrMenus();
        if (willOpen) {
          dd.hidden = false;
          btn.setAttribute('aria-expanded', 'true');
        }
      });
    });

    if (!prMenuDocListenerBound && typeof document.addEventListener === 'function') {
      prMenuDocListenerBound = true;
      document.addEventListener('click', () => {
        document.querySelectorAll<HTMLElement>('[data-pr-dropdown]').forEach((dd) => {
          dd.hidden = true;
        });
        document.querySelectorAll<HTMLElement>('[data-pr-menu-btn]').forEach((b) => {
          b.setAttribute('aria-expanded', 'false');
        });
      });
    }

    breakdownEl.querySelectorAll('[data-connect-provider]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-connect-provider');
        if (!pid) return;
        closeAllPrMenus();
        pendingAction = { type: 'connect', providerId: pid };
        (btn as HTMLButtonElement).disabled = true;
        btn.textContent = isLocalProvider(pid) ? 'Checking...' : 'Connecting...';
        setActionNotice((isLocalProvider(pid) ? 'Checking ' : 'Connecting ') + pid + '...');
        vscode.postMessage({ command: 'connectProvider', providerId: pid });
      });
    });
    breakdownEl.querySelectorAll('[data-disconnect-provider]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-disconnect-provider');
        if (!pid) return;
        pendingAction = { type: 'disconnect', providerId: pid };
        (btn as HTMLButtonElement).disabled = true;
        btn.textContent = 'Disconnecting...';
        setActionNotice('Disconnecting ' + pid + '...');
        vscode.postMessage({ command: 'disconnectProvider', providerId: pid });
      });
    });
    breakdownEl.querySelectorAll('[data-remove-custom]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-remove-custom');
        if (!pid) return;
        pendingAction = { type: 'remove', providerId: pid };
        (btn as HTMLButtonElement).disabled = true;
        btn.textContent = 'Removing...';
        setActionNotice('Removing custom provider...');
        vscode.postMessage({ command: 'removeCustomProvider', providerId: pid });
      });
    });
  }

  renderBars(history);
}

window.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data as { command?: string; notice?: string; payload?: DashboardStatePayload } | undefined;
  if (!msg) return;
  if (msg.command === 'actionDone') {
    pendingAction = null;
    setAddAgentVisual(false);
    if (copySummaryBtn) copySummaryBtn.disabled = false;
    if (exportHistoryBtn) exportHistoryBtn.disabled = !lastPayload || lastPayload.history.length === 0;
    if (msg.notice) {
      setActionNotice(msg.notice, 5000);
    } else {
      setActionNotice('');
    }
    if (lastPayload) renderAll();
    return;
  }
  if (msg.command !== 'state' || !msg.payload) return;
  lastPayload = msg.payload;
  renderAll();
});

let resizeBarsTimer: ReturnType<typeof setTimeout> | null = null;
if (typeof window.addEventListener === 'function') {
  window.addEventListener('resize', () => {
    if (resizeBarsTimer) clearTimeout(resizeBarsTimer);
    resizeBarsTimer = setTimeout(() => {
      resizeBarsTimer = null;
      if (lastPayload) renderBars(lastPayload.history);
    }, 100);
  });
}

vscode.postMessage({ command: 'ready' });
