import { renderHistoryBars } from './historyChart';
import { buildProviderCardsHtml, isLocalProvider } from './providerCards';
import { DashboardStatePayload, PendingAction, ViewState, VsCodeApi } from './types';
import { buildCompactPollText, esc, formatShortInterval, getActiveSbSet } from './utils';

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
let lastPayload: DashboardStatePayload | null = null;
let currentRange = '24H';
let activeProviderFilter = 'all';
let limitsLayout: 'list' | 'grid' = 'list';
let historyProviderFilter = 'all';
let historyWindowFilter: 'all' | '5h' | 'weekly' = 'all';
let pendingAction: PendingAction | null = null;
let openPrMenuId: string | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let countdownTimer: ReturnType<typeof setInterval> | null = null;

function saveViewState(patch: Partial<ViewState>): void {
  vscode.setState({ ...(vscode.getState() || {}), ...patch });
}

const savedState = vscode.getState() || {};
if (savedState.providerFilter) {
  activeProviderFilter = savedState.providerFilter;
}
if (savedState.limitsLayout === 'grid' || savedState.limitsLayout === 'list') {
  limitsLayout = savedState.limitsLayout;
}
if (savedState.historyProvider) {
  historyProviderFilter = savedState.historyProvider;
}
if (
  savedState.historyWindow === '5h' ||
  savedState.historyWindow === 'weekly' ||
  savedState.historyWindow === 'all'
) {
  historyWindowFilter = savedState.historyWindow;
}

const collapsedProviders = new Set<string>(
  Array.isArray(savedState.collapsedProviders) ? savedState.collapsedProviders : []
);
const pinnedProviders = new Set<string>(
  Array.isArray(savedState.pinnedProviders) ? savedState.pinnedProviders : []
);
let cleanView: boolean = savedState.cleanView === true;

const isSidebarMode = (): boolean =>
  typeof document.body?.classList?.contains === 'function' &&
  document.body.classList.contains('sidebar-mode');

// ---------- UI Helper Updaters ----------

const setActionNotice = (text: string, autoClearMs?: number): void => {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  const el = document.getElementById('actionNotice');
  if (el) {
    el.textContent = text ? `· ${text}` : '';
  }
  if (text && autoClearMs) {
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      if (el) {
        el.textContent = '';
      }
    }, autoClearMs);
  }
};

const setAddAgentVisual = (loading: boolean): void => {
  const btn = document.getElementById('addAgentBtn') as HTMLButtonElement | null;
  const lbl = document.getElementById('addAgentBtnLabel');
  const icon = document.getElementById('addAgentBtnIcon');
  if (btn) {
    btn.disabled = loading;
  }
  if (lbl) {
    lbl.textContent = loading ? 'Adding...' : isSidebarMode() ? '+ Add' : 'Add Agent';
  }
  if (icon) {
    icon.classList.toggle('spin', loading);
  }
};

const setRefreshVisual = (loading: boolean): void => {
  const lbl = document.getElementById('refreshBtnLabel');
  const btn = document.getElementById('refreshBtn');
  const icon = document.getElementById('refreshBtnIcon');
  if (lbl) {
    lbl.textContent = loading ? 'Refreshing...' : 'Refresh';
  } else if (btn) {
    btn.textContent = loading ? 'Refreshing...' : 'Refresh';
  }
  if (icon) {
    icon.classList.toggle('spin', loading);
  }
};

const applyLimitsLayout = (layout: string): void => {
  limitsLayout = layout === 'grid' ? 'grid' : 'list';
  document.getElementById('quotaBreakdown')?.classList.toggle('grid-layout', limitsLayout === 'grid');
  document.getElementById('mainShell')?.classList.toggle('grid-mode', limitsLayout === 'grid');
  document.getElementById('layoutListBtn')?.classList.toggle('active', limitsLayout === 'list');
  document.getElementById('layoutGridBtn')?.classList.toggle('active', limitsLayout === 'grid');
};
applyLimitsLayout(limitsLayout);

// ---------- Static Control Bindings ----------

document.getElementById('layoutListBtn')?.addEventListener('click', () => {
  applyLimitsLayout('list');
  saveViewState({ limitsLayout: 'list' });
});

document.getElementById('layoutGridBtn')?.addEventListener('click', () => {
  applyLimitsLayout('grid');
  saveViewState({ limitsLayout: 'grid' });
});

const pollIntervalSelect = document.getElementById('pollIntervalSelect') as HTMLSelectElement | null;
pollIntervalSelect?.addEventListener('change', () => {
  const val = Number(pollIntervalSelect.value);
  if (!Number.isFinite(val) || val < 30) {
    return;
  }
  if (lastPayload) {
    lastPayload.config = { ...(lastPayload.config || {}), pollingIntervalSeconds: val };
  }
  vscode.postMessage({ command: 'updateConfig', key: 'pollingIntervalSeconds', value: val });
});

const smartPollBtn = document.getElementById('smartPollBtn');
smartPollBtn?.addEventListener('click', () => {
  const currentSmart = lastPayload?.config?.smartPolling !== false;
  const nextSmart = !currentSmart;
  if (lastPayload) {
    lastPayload.config = { ...(lastPayload.config || {}), smartPolling: nextSmart };
  }
  vscode.postMessage({ command: 'updateConfig', key: 'smartPolling', value: nextSmart });
  renderAll();
});

const historyProviderSelect = document.getElementById(
  'historyProviderSelect'
) as HTMLSelectElement | null;
historyProviderSelect?.addEventListener('change', () => {
  historyProviderFilter = historyProviderSelect.value || 'all';
  saveViewState({ historyProvider: historyProviderFilter });
  if (lastPayload) {
    renderBarsCurrent();
  }
});

const historyWindowSelect = document.getElementById(
  'historyWindowSelect'
) as HTMLSelectElement | null;
if (historyWindowSelect) {
  historyWindowSelect.value = historyWindowFilter;
  historyWindowSelect.addEventListener('change', () => {
    const val = historyWindowSelect.value;
    historyWindowFilter = val === '5h' || val === 'weekly' ? val : 'all';
    saveViewState({ historyWindow: historyWindowFilter });
    if (lastPayload) {
      renderBarsCurrent();
    }
  });
}

const copySummaryBtn = document.getElementById('copySummaryBtn') as HTMLButtonElement | null;
copySummaryBtn?.addEventListener('click', (ev) => {
  if (ev && typeof ev.stopPropagation === 'function') {
    ev.stopPropagation();
  }
  if (copySummaryBtn.disabled) {
    return;
  }
  copySummaryBtn.disabled = true;
  setActionNotice('Copying summary...');
  vscode.postMessage({ command: 'copySummary' });
});

const settingsMenuWrap = document.getElementById('settingsMenuWrap');
const settingsMenuBtn = document.getElementById('settingsMenuBtn') as HTMLButtonElement | null;
const settingsDropdown = document.getElementById('settingsDropdown');
const warnWeeklyToggle = document.getElementById('warnWeeklyToggle') as HTMLButtonElement | null;
const warnWeeklyDesc = document.getElementById('warnWeeklyDesc');
const cleanViewToggle = document.getElementById('cleanViewToggle') as HTMLButtonElement | null;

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

cleanViewToggle?.addEventListener('click', () => {
  cleanView = !cleanView;
  saveViewState({ cleanView });
  syncCleanViewUi();
});

const setSettingsOpen = (open: boolean): void => {
  if (!settingsDropdown || !settingsMenuBtn) {
    return;
  }
  settingsDropdown.hidden = !open;
  settingsMenuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
};

if (settingsMenuBtn && settingsDropdown) {
  settingsMenuBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setSettingsOpen(settingsDropdown.hidden);
  });
}

if (typeof document.addEventListener === 'function') {
  document.addEventListener('click', (ev) => {
    if (
      settingsDropdown &&
      !settingsDropdown.hidden &&
      settingsMenuWrap &&
      !settingsMenuWrap.contains(ev.target as Node)
    ) {
      setSettingsOpen(false);
    }
    if (openPrMenuId !== null) {
      openPrMenuId = null;
      closeAllPrMenusInDom();
    }
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (settingsDropdown && !settingsDropdown.hidden) {
        setSettingsOpen(false);
      }
      if (openPrMenuId !== null) {
        openPrMenuId = null;
        closeAllPrMenusInDom();
      }
    }
  });
}

warnWeeklyToggle?.addEventListener('click', () => {
  const currentVal = lastPayload?.config?.statusBarWarnOnWeekly !== false;
  const nextVal = !currentVal;
  if (lastPayload) {
    lastPayload.config = { ...(lastPayload.config || {}), statusBarWarnOnWeekly: nextVal };
  }
  warnWeeklyToggle.classList.toggle('active', nextVal);
  warnWeeklyToggle.setAttribute('aria-checked', nextVal ? 'true' : 'false');
  vscode.postMessage({ command: 'updateConfig', key: 'statusBarWarnOnWeekly', value: nextVal });
});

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
  if (!toggleBtn) {
    return;
  }
  toggleBtn.classList.toggle('collapsed-state', collapsed);
  toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  const label = collapsed ? 'Expand Usage History' : 'Collapse Usage History';
  toggleBtn.setAttribute('aria-label', label);
  toggleBtn.setAttribute('title', label);
};

const historyOpenInitial = savedState.historyOpen !== false;
const historyBodyEl = document.getElementById('historyBody');
if (historyBodyEl) {
  historyBodyEl.classList.toggle('collapsed', !historyOpenInitial);
}
syncHistoryToggleUi(!historyOpenInitial);

const toggleHistorySection = (): void => {
  const body = document.getElementById('historyBody');
  if (!body) {
    return;
  }
  const collapsed = body.classList.toggle('collapsed');
  syncHistoryToggleUi(collapsed);
  saveViewState({ historyOpen: !collapsed });
};

document.getElementById('historyToggleBtn')?.addEventListener('click', (ev) => {
  if (ev && typeof ev.stopPropagation === 'function') {
    ev.stopPropagation();
  }
  toggleHistorySection();
});
document.getElementById('historyHeaderBar')?.addEventListener('click', toggleHistorySection);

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
  if (ev && typeof ev.stopPropagation === 'function') {
    ev.stopPropagation();
  }
  vscode.postMessage({ command: 'clearHistory' });
});

const exportHistoryBtn = document.getElementById('exportHistoryBtn') as HTMLButtonElement | null;
exportHistoryBtn?.addEventListener('click', (ev) => {
  if (ev && typeof ev.stopPropagation === 'function') {
    ev.stopPropagation();
  }
  exportHistoryBtn.disabled = true;
  setActionNotice('Exporting history...');
  vscode.postMessage({ command: 'exportHistory' });
});

const setMode = (mode: 'remaining' | 'used'): void => {
  vscode.postMessage({ command: 'updateConfig', key: 'displayMode', value: mode });
};
document.getElementById('modeLeftBtn')?.addEventListener('click', () => setMode('remaining'));
document.getElementById('modeUsedBtn')?.addEventListener('click', () => setMode('used'));

document.querySelectorAll('.range-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    currentRange = btn.getAttribute('data-range') || '24H';
    document.querySelectorAll('.range-tab').forEach((b) => {
      b.classList.remove('active');
    });
    btn.classList.add('active');
    if (lastPayload) {
      renderBarsCurrent();
    }
  });
});

document.querySelector('.chart-area')?.addEventListener('mouseleave', () => {
  document.getElementById('chartPopover')?.classList.remove('visible');
});

// ---------- Single Root Event Delegation (never re-bound per render!) ----------

function closeAllPrMenusInDom(): void {
  const breakdownEl = document.getElementById('quotaBreakdown');
  if (!breakdownEl) {
    return;
  }
  breakdownEl.querySelectorAll<HTMLElement>('[data-pr-dropdown]').forEach((dd) => {
    dd.hidden = true;
  });
  breakdownEl.querySelectorAll<HTMLElement>('[data-pr-menu-btn]').forEach((b) => {
    b.setAttribute('aria-expanded', 'false');
  });
}

function findDelegatedTarget(ev: Event, selector: string): HTMLElement | null {
  const target = ev.target as HTMLElement | null;
  if (!target) {
    return null;
  }
  if (typeof target.closest === 'function') {
    return target.closest<HTMLElement>(selector);
  }
  const attrMatch = /^\[([a-zA-Z0-9-]+)\]$/.exec(selector);
  if (attrMatch && target.getAttribute(attrMatch[1]) !== null) {
    return target;
  }
  return null;
}

const providerFilterTabsEl = document.getElementById('providerFilterTabs');
providerFilterTabsEl?.addEventListener('click', (ev) => {
  const tab = findDelegatedTarget(ev, '[data-provider]');
  if (!tab) {
    return;
  }
  activeProviderFilter = tab.getAttribute('data-provider') || 'all';
  saveViewState({ providerFilter: activeProviderFilter });
  renderAll();
});

const breakdownRootEl = document.getElementById('quotaBreakdown');
breakdownRootEl?.addEventListener('click', (ev) => {
  const sbBtn = findDelegatedTarget(ev, '[data-sb-toggle]');
  if (sbBtn) {
    if (typeof ev.stopPropagation === 'function') {
      ev.stopPropagation();
    }
    const sbKey = sbBtn.getAttribute('data-sb-toggle');
    if (!sbKey) {
      return;
    }
    const current = getActiveSbSet(lastPayload?.config);
    if (current.has(sbKey)) {
      current.delete(sbKey);
    } else {
      current.add(sbKey);
    }
    const next = Array.from(current);
    if (lastPayload) {
      lastPayload.config = { ...(lastPayload.config || {}), statusBarProviders: next };
    }
    vscode.postMessage({ command: 'updateConfig', key: 'statusBarProviders', value: next });
    renderAll();
    return;
  }

  const menuBtn = findDelegatedTarget(ev, '[data-pr-menu-btn]');
  if (menuBtn) {
    if (typeof ev.stopPropagation === 'function') {
      ev.stopPropagation();
    }
    const pid = menuBtn.getAttribute('data-pr-menu-btn');
    if (!pid) {
      return;
    }
    const willOpen = openPrMenuId !== pid;
    openPrMenuId = willOpen ? pid : null;
    closeAllPrMenusInDom();
    if (willOpen) {
      const dd = breakdownRootEl.querySelector<HTMLElement>(`[data-pr-dropdown="${pid}"]`);
      if (dd) {
        dd.hidden = false;
      }
      menuBtn.setAttribute('aria-expanded', 'true');
    }
    return;
  }

  const refreshBtn = findDelegatedTarget(ev, '[data-refresh-provider]');
  if (refreshBtn) {
    if (typeof ev.stopPropagation === 'function') {
      ev.stopPropagation();
    }
    const pid = refreshBtn.getAttribute('data-refresh-provider');
    if (!pid) {
      return;
    }
    openPrMenuId = null;
    closeAllPrMenusInDom();
    pendingAction = { type: 'refresh', providerId: pid };
    setActionNotice(`Refreshing ${pid}...`);
    vscode.postMessage({ command: 'refreshProvider', providerId: pid });
    return;
  }

  const budgetBtn = findDelegatedTarget(ev, '[data-set-budget]');
  if (budgetBtn) {
    if (typeof ev.stopPropagation === 'function') {
      ev.stopPropagation();
    }
    const pid = budgetBtn.getAttribute('data-set-budget');
    if (!pid) {
      return;
    }
    openPrMenuId = null;
    closeAllPrMenusInDom();
    setActionNotice('Updating budget cap...');
    vscode.postMessage({ command: 'setBudgetCap', providerId: pid });
    return;
  }

  const editBtn = findDelegatedTarget(ev, '[data-edit-custom]');
  if (editBtn) {
    if (typeof ev.stopPropagation === 'function') {
      ev.stopPropagation();
    }
    const pid = editBtn.getAttribute('data-edit-custom');
    if (!pid) {
      return;
    }
    openPrMenuId = null;
    closeAllPrMenusInDom();
    setActionNotice('Editing custom provider...');
    vscode.postMessage({ command: 'editCustomProvider', providerId: pid });
    return;
  }

  const testBtn = findDelegatedTarget(ev, '[data-test-custom]');
  if (testBtn) {
    if (typeof ev.stopPropagation === 'function') {
      ev.stopPropagation();
    }
    const pid = testBtn.getAttribute('data-test-custom');
    if (!pid) {
      return;
    }
    openPrMenuId = null;
    closeAllPrMenusInDom();
    setActionNotice('Testing endpoint...');
    vscode.postMessage({ command: 'testCustomProvider', providerId: pid });
    return;
  }

  const pinBtn = findDelegatedTarget(ev, '[data-pr-pin]');
  if (pinBtn) {
    if (typeof ev.stopPropagation === 'function') {
      ev.stopPropagation();
    }
    const pid = pinBtn.getAttribute('data-pr-pin');
    if (!pid) {
      return;
    }
    openPrMenuId = null;
    if (pinnedProviders.has(pid)) {
      pinnedProviders.delete(pid);
    } else {
      pinnedProviders.add(pid);
    }
    saveViewState({ pinnedProviders: Array.from(pinnedProviders) });
    renderAll();
    return;
  }

  const toggleEl = findDelegatedTarget(ev, '[data-pr-toggle]');
  if (toggleEl) {
    if (typeof ev.stopPropagation === 'function') {
      ev.stopPropagation();
    }
    const pid = toggleEl.getAttribute('data-pr-toggle');
    if (!pid) {
      return;
    }
    if (collapsedProviders.has(pid)) {
      collapsedProviders.delete(pid);
    } else {
      collapsedProviders.add(pid);
    }
    saveViewState({ collapsedProviders: Array.from(collapsedProviders) });
    renderAll();
    return;
  }

  const connectBtn = findDelegatedTarget(ev, '[data-connect-provider]');
  if (connectBtn) {
    const pid = connectBtn.getAttribute('data-connect-provider');
    if (!pid) {
      return;
    }
    openPrMenuId = null;
    closeAllPrMenusInDom();
    pendingAction = { type: 'connect', providerId: pid };
    (connectBtn as HTMLButtonElement).disabled = true;
    connectBtn.textContent = isLocalProvider(pid) ? 'Checking...' : 'Connecting...';
    setActionNotice(`${isLocalProvider(pid) ? 'Checking ' : 'Connecting '}${pid}...`);
    vscode.postMessage({ command: 'connectProvider', providerId: pid });
    return;
  }

  const disconnectBtn = findDelegatedTarget(ev, '[data-disconnect-provider]');
  if (disconnectBtn) {
    const pid = disconnectBtn.getAttribute('data-disconnect-provider');
    if (!pid) {
      return;
    }
    openPrMenuId = null;
    pendingAction = { type: 'disconnect', providerId: pid };
    (disconnectBtn as HTMLButtonElement).disabled = true;
    disconnectBtn.textContent = 'Disconnecting...';
    setActionNotice(`Disconnecting ${pid}...`);
    vscode.postMessage({ command: 'disconnectProvider', providerId: pid });
    return;
  }

  const removeBtn = findDelegatedTarget(ev, '[data-remove-custom]');
  if (removeBtn) {
    const pid = removeBtn.getAttribute('data-remove-custom');
    if (!pid) {
      return;
    }
    openPrMenuId = null;
    pendingAction = { type: 'remove', providerId: pid };
    (removeBtn as HTMLButtonElement).disabled = true;
    removeBtn.textContent = 'Removing...';
    setActionNotice('Removing custom provider...');
    vscode.postMessage({ command: 'removeCustomProvider', providerId: pid });
    return;
  }

  if (findDelegatedTarget(ev, '[data-empty-add]')) {
    pendingAction = { type: 'add' };
    setAddAgentVisual(true);
    setActionNotice('Opening Add Agent prompt...');
    vscode.postMessage({ command: 'connectProvider' });
    return;
  }

  if (findDelegatedTarget(ev, '[data-reset-filters]')) {
    activeProviderFilter = 'all';
    saveViewState({ providerFilter: 'all' });
    renderAll();
  }
});

// ---------- Render Orchestration ----------

function renderBarsCurrent(): void {
  if (!lastPayload) {
    return;
  }
  renderHistoryBars({
    history: lastPayload.history,
    payload: lastPayload,
    currentRange,
    historyProviderFilter,
    historyWindowFilter,
  });
}

function renderAll(): void {
  if (!lastPayload) {
    return;
  }
  const { snapshots, history, config, updatedAt } = lastPayload;
  const isUsedGlobal = Boolean(config && config.displayMode === 'used');
  const visibleSnapshots = snapshots.filter((s) => s.status !== 'not_connected');

  if (
    activeProviderFilter !== 'all' &&
    !visibleSnapshots.some((s) => s.id === activeProviderFilter)
  ) {
    activeProviderFilter = 'all';
  }
  if (
    historyProviderFilter !== 'all' &&
    !visibleSnapshots.some((s) => s.id === historyProviderFilter)
  ) {
    historyProviderFilter = 'all';
  }

  const mLeft = document.getElementById('modeLeftBtn');
  const mUsed = document.getElementById('modeUsedBtn');
  if (mLeft && mUsed) {
    mLeft.classList.toggle('active', !isUsedGlobal);
    mUsed.classList.toggle('active', isUsedGlobal);
  }

  setRefreshVisual(false);
  const pollSec =
    config && typeof config.pollingIntervalSeconds === 'number'
      ? config.pollingIntervalSeconds
      : 300;
  const smartEnabled = config?.smartPolling !== false;
  if (pollIntervalSelect) {
    const secStr = String(pollSec);
    if (!['30', '60', '300', '600'].includes(secStr)) {
      const existingCustom = Array.from(pollIntervalSelect.options || []).some(
        (o) => o.value === secStr
      );
      if (!existingCustom && typeof document.createElement === 'function') {
        const opt = document.createElement('option');
        opt.value = secStr;
        opt.textContent = `Reload: ${formatShortInterval(pollSec)}`;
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
  const updatedAtEl = document.getElementById('updatedAt');
  const renderUpdatedAtLine = (): void => {
    if (!updatedAtEl) {
      return;
    }
    const { line, title } = buildCompactPollText({
      updatedAt,
      pollStatus: ps,
      pollSec,
      smartEnabled,
      isSidebar: isSidebarMode(),
    });
    updatedAtEl.textContent = line;
    updatedAtEl.setAttribute('title', title);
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

  const historyMetaEl = document.getElementById('historyMeta');
  if (historyMetaEl) {
    historyMetaEl.textContent = `${history.length} snapshots`;
  }

  const clearBtn = document.getElementById('clearHistoryBtn') as HTMLButtonElement | null;
  if (clearBtn) {
    clearBtn.disabled = history.length === 0;
  }
  if (exportHistoryBtn) {
    exportHistoryBtn.disabled = history.length === 0;
  }

  const creditsRollupEl = document.getElementById('creditsRollup');
  if (creditsRollupEl) {
    const rollup = Array.isArray(lastPayload.creditsRollup) ? lastPayload.creditsRollup : [];
    if (rollup.length === 0) {
      creditsRollupEl.hidden = true;
      creditsRollupEl.innerHTML = '';
    } else {
      const totalProviders = rollup.reduce((sum, r) => sum + r.providerCount, 0);
      const parts = rollup
        .map(
          (r) =>
            `<span class="rollup-val">${esc(r.formatted)}</span> <span class="rollup-cur">${esc(r.currency)}</span>`
        )
        .join('<span class="rollup-sep">·</span>');
      creditsRollupEl.innerHTML =
        `<span class="rollup-label">Credits Balance</span>` +
        `<span class="rollup-values">${parts}</span>` +
        `<span class="rollup-count">${totalProviders} ${totalProviders === 1 ? 'provider' : 'providers'}</span>`;
      creditsRollupEl.hidden = false;
    }
  }

  if (historyProviderSelect) {
    historyProviderSelect.innerHTML = ['<option value="all">All Providers</option>']
      .concat(
        visibleSnapshots.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`)
      )
      .join('');
    historyProviderSelect.value = historyProviderFilter;
  }

  if (providerFilterTabsEl) {
    const filterItems = [{ id: 'all', label: `All (${visibleSnapshots.length})`, status: 'all' }].concat(
      visibleSnapshots.map((s) => ({ id: s.id, label: s.name, status: s.status }))
    );
    providerFilterTabsEl.innerHTML = filterItems
      .map((item) => {
        const dot =
          item.id === 'all'
            ? ''
            : `<span class="status-dot${item.status === 'live' ? ' live' : item.status === 'unavailable' ? ' warn' : ''}"></span>`;
        return `<button type="button" class="filter-tab${activeProviderFilter === item.id ? ' active' : ''}" data-provider="${esc(item.id)}">${dot}<span>${esc(item.label)}</span></button>`;
      })
      .join('');
  }

  if (breakdownRootEl) {
    const { html, collapsibleIds } = buildProviderCardsHtml({
      payload: lastPayload,
      visibleSnapshots,
      activeProviderFilter,
      collapsedProviders,
      pinnedProviders,
      pendingAction,
      openPrMenuId,
    });
    breakdownRootEl.innerHTML = html;

    const toggleAllBtn = document.getElementById('toggleAllProvidersBtn') as HTMLButtonElement | null;
    if (toggleAllBtn) {
      if (collapsibleIds.length === 0) {
        toggleAllBtn.style.display = 'none';
      } else {
        toggleAllBtn.style.display = '';
        const allCollapsed = collapsibleIds.every((id) => collapsedProviders.has(id));
        toggleAllBtn.textContent = allCollapsed ? 'Expand All' : 'Collapse All';
        toggleAllBtn.onclick = () => {
          if (allCollapsed) {
            for (const id of collapsibleIds) {
              collapsedProviders.delete(id);
            }
          } else {
            for (const id of collapsibleIds) {
              collapsedProviders.add(id);
            }
          }
          saveViewState({ collapsedProviders: Array.from(collapsedProviders) });
          renderAll();
        };
      }
    }
  }

  renderBarsCurrent();
}

window.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data as
    | { command?: string; notice?: string; payload?: DashboardStatePayload }
    | undefined;
  if (!msg) {
    return;
  }
  if (msg.command === 'actionDone') {
    pendingAction = null;
    setAddAgentVisual(false);
    if (copySummaryBtn) {
      copySummaryBtn.disabled = false;
    }
    if (exportHistoryBtn) {
      exportHistoryBtn.disabled = !lastPayload || lastPayload.history.length === 0;
    }
    if (msg.notice) {
      setActionNotice(msg.notice, 5000);
    } else {
      setActionNotice('');
    }
    if (lastPayload) {
      renderAll();
    }
    return;
  }
  if (msg.command !== 'state' || !msg.payload) {
    return;
  }
  lastPayload = msg.payload;
  renderAll();
});

let resizeBarsTimer: ReturnType<typeof setTimeout> | null = null;
if (typeof window.addEventListener === 'function') {
  window.addEventListener('resize', () => {
    if (resizeBarsTimer) {
      clearTimeout(resizeBarsTimer);
    }
    resizeBarsTimer = setTimeout(() => {
      resizeBarsTimer = null;
      if (lastPayload) {
        renderBarsCurrent();
      }
    }, 100);
  });
}

vscode.postMessage({ command: 'ready' });
