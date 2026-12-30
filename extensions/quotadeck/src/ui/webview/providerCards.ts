import { buildStatusBarTagMap, resolveStatusBarKey } from '../../statusBarTags';
import { DashboardStatePayload, PendingAction, PoolPayload, SnapshotPayload } from './types';
import { esc, formatMoney, formatPctValue, getActiveSbSet, getQuotaTone } from './utils';

export const isKeyProvider = (id: string): boolean =>
  id === 'openrouter' ||
  id === 'deepseek' ||
  id === 'cline' ||
  id === 'copilot' ||
  id === 'moonshot' ||
  id === 'siliconflow' ||
  id === 'groq';

export const isCustomProvider = (id: string): boolean => id.startsWith('custom:');

export const isLocalProvider = (id: string): boolean =>
  id === 'agy' || id === 'claude' || id === 'codex' || id === 'gemini-cli';

const isBudgetProvider = (id: string, pools: PoolPayload[]): boolean =>
  id === 'openrouter' ||
  id === 'deepseek' ||
  id === 'cline' ||
  id === 'moonshot' ||
  id === 'siliconflow' ||
  (id.startsWith('custom:') && pools.some((pl) => typeof pl.balanceAmount === 'number'));

/**
 * Formats an optional concise sub-label for single-pool cards, stripping redundant provider name
 * prefixes so cards never repeat "OpenRouter / OpenRouter" or "Claude Code / Claude".
 */
export function formatSinglePoolSublabel(providerName: string, poolName: string): string {
  const pTrim = providerName.trim();
  const plTrim = poolName.trim();
  if (!plTrim || plTrim.toLowerCase() === pTrim.toLowerCase()) {
    return '';
  }

  // "Claude (Max)" under "Claude Code" or "Codex (Plus)" under "Codex" -> "Max" / "Plus"
  const firstWord = pTrim.split(/\s+/)[0]?.toLowerCase() ?? '';
  const parenMatch = /^([a-z0-9-]+)\s*\(([^)]+)\)$/i.exec(plTrim);
  if (parenMatch && parenMatch[1].toLowerCase() === firstWord) {
    return parenMatch[2].trim();
  }

  // "OpenRouter Credits" under "OpenRouter" -> "Credits"
  if (plTrim.toLowerCase().startsWith(`${pTrim.toLowerCase()} `)) {
    return plTrim.slice(pTrim.length).trim();
  }

  // "Copilot Premium" under "GitHub Copilot" -> "Premium"
  const lastWord = pTrim.split(/\s+/).pop()?.toLowerCase() ?? '';
  if (lastWord && plTrim.toLowerCase().startsWith(`${lastWord} `)) {
    return plTrim.slice(lastWord.length).trim();
  }

  return plTrim;
}

/**
 * Only displays a compact status pill when the snapshot is NOT a normal live Exact reading
 * (suppresses zero-entropy "Exact" repetition across every card).
 */
function renderStatusPill(p: SnapshotPayload): string {
  if (p.note) {
    const lower = p.note.toLowerCase();
    if (lower.includes('cached')) {
      return `<span class="pr-status-pill warn" title="${esc(p.note)}">Cached</span>`;
    }
    if (lower.includes('manual')) {
      return `<span class="pr-status-pill" title="${esc(p.note)}">Manual</span>`;
    }
  }
  if (p.sourceKind && p.sourceKind !== 'Exact') {
    return `<span class="pr-status-pill">${esc(p.sourceKind)}</span>`;
  }
  return '';
}

export interface ProviderCardsContext {
  payload: DashboardStatePayload;
  visibleSnapshots: SnapshotPayload[];
  activeProviderFilter: string;
  collapsedProviders: Set<string>;
  pinnedProviders: Set<string>;
  pendingAction: PendingAction | null;
  openPrMenuId: string | null;
}

export interface ProviderCardsResult {
  html: string;
  collapsibleIds: string[];
}

export function buildProviderCardsHtml(ctx: ProviderCardsContext): ProviderCardsResult {
  const { payload, visibleSnapshots, activeProviderFilter, collapsedProviders, pinnedProviders, pendingAction, openPrMenuId } = ctx;
  const { snapshots, config } = payload;
  const isUsedGlobal = Boolean(config && config.displayMode === 'used');
  const fmtVal = (remaining: unknown): number => formatPctValue(remaining, isUsedGlobal);
  const activeSb = getActiveSbSet(config);
  const lowPct = typeof config?.lowThresholdPct === 'number' ? config.lowThresholdPct : 20;
  const medPct = Math.min(85, Math.max(lowPct + 10, Math.round(lowPct * 2.5)));
  const lowBal = typeof config?.lowBalanceUsd === 'number' ? config.lowBalanceUsd : 1;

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
    if (!sbKey) {
      return '';
    }
    const isOn = activeSb.has(sbKey);
    const tag = sbTagMap.get(sbKey) || shortCode.toUpperCase();
    const valStr =
      typeof pool.remainingPct === 'number'
        ? `${fmtVal(pool.remainingPct)}%`
        : typeof pool.balanceAmount === 'number'
          ? formatMoney(pool.balanceAmount, pool.balanceCurrency)
          : '';
    const tip = isOn
      ? `Shown in Status Bar as "${tag} ${valStr}" (click to hide)`
      : `Hidden from Status Bar (click to show as "${tag}")`;
    return (
      `<button type="button" class="sb-switch-btn${isOn ? ' active' : ''}" role="switch" aria-checked="${isOn ? 'true' : 'false'}" aria-label="Show ${esc(pool.name)} in Status Bar" title="${esc(tip)}" data-sb-toggle="${esc(sbKey)}">` +
      `<span class="sb-switch-label">Bar</span>` +
      `<span class="sb-switch-track"><span class="sb-switch-thumb"></span></span>` +
      `</button>`
    );
  };

  const renderWeeklyDonut = (pl: PoolPayload): string => {
    if (typeof pl.weeklyPct !== 'number' || !Number.isFinite(pl.weeklyPct)) {
      return '';
    }
    const remWeekly = Math.max(0, Math.min(100, pl.weeklyPct));
    const shownWeekly = fmtVal(remWeekly);
    const tone = getQuotaTone(remWeekly, lowPct, medPct);
    const radius = 9;
    const circ = 2 * Math.PI * radius;
    const arcLen = Math.max(
      shownWeekly > 0 || !isUsedGlobal ? 2.4 : 0,
      (shownWeekly / 100) * circ
    );
    const resetSub =
      pl.weeklyResetLabel && pl.weeklyResetLabel !== '--' ? pl.weeklyResetLabel : '';
    const valStr = `${shownWeekly}${isUsedGlobal ? '% used' : '%'}`;
    return (
      `<div class="weekly-mini ${tone}" data-weekly-donut="${esc(pl.id)}" title="Weekly limit: ${remWeekly}% left (${100 - remWeekly}% used)${resetSub ? ` · Resets ${esc(resetSub)}` : ''}">` +
      `<svg class="weekly-mini-svg" viewBox="0 0 24 24" aria-hidden="true">` +
      `<circle class="weekly-mini-bg" cx="12" cy="12" r="9"/>` +
      `<circle class="weekly-mini-fg" cx="12" cy="12" r="9" transform="rotate(-90 12 12)" stroke-dasharray="${arcLen.toFixed(2)} ${circ.toFixed(2)}"/>` +
      `</svg>` +
      `<span class="weekly-mini-label">Weekly <span class="weekly-mini-val">${esc(valStr)}</span></span>` +
      `</div>`
    );
  };

  const buildPoolMetricsParts = (s: SnapshotPayload, pl: PoolPayload) => {
    const hasPct = typeof pl.remainingPct === 'number';
    const hasBal = typeof pl.balanceAmount === 'number';
    const barVal = hasPct ? fmtVal(pl.remainingPct) : 0;
    const valText = hasPct
      ? `${barVal}${isUsedGlobal ? '% used' : '%'}`
      : hasBal
        ? formatMoney(pl.balanceAmount, pl.balanceCurrency)
        : '--';
    const sbKey = resolveStatusBarKey(s.id, pl.id);
    const sbSwitchHtml = renderSbSwitch(sbKey, pl, s.shortCode);
    const isWarn = hasPct ? pl.remainingPct! <= lowPct : hasBal && pl.balanceAmount! <= lowBal;
    const poolTone = hasPct ? getQuotaTone(pl.remainingPct, lowPct, medPct) : isWarn ? 'tone-low' : '';

    const hasFiveH = typeof pl.fiveHourPct === 'number';
    const hasWeekly = typeof pl.weeklyPct === 'number';
    const primaryRem = hasFiveH && hasWeekly ? pl.fiveHourPct : pl.remainingPct;
    const primaryFillVal = typeof primaryRem === 'number' ? fmtVal(primaryRem) : barVal;
    const primaryTone =
      typeof primaryRem === 'number' ? getQuotaTone(primaryRem, lowPct, medPct) : poolTone;
    const primaryWarn = typeof primaryRem === 'number' ? primaryRem <= lowPct : isWarn;

    const winTags: string[] = [];
    if (pl.weeklyPct === 0 && hasFiveH && pl.fiveHourPct! > 0) {
      winTags.push('Weekly cap');
    }
    if (hasFiveH && pl.fiveHourPct !== pl.remainingPct) {
      winTags.push(`5h ${fmtVal(pl.fiveHourPct)}%`);
    } else if (hasFiveH) {
      winTags.push('5h');
    } else if (pl.windowLabel) {
      winTags.push(pl.windowLabel);
    }
    if (hasBal && typeof pl.budgetCapAmount === 'number') {
      winTags.push(
        `${formatMoney(pl.balanceAmount, pl.balanceCurrency)} / ${formatMoney(pl.budgetCapAmount, pl.balanceCurrency)} cap`
      );
    } else if (hasBal && !hasPct) {
      winTags.push(`${pl.balanceCurrency || 'USD'} balance`);
    }

    const resetLbl =
      hasFiveH && pl.fiveHourResetLabel && pl.fiveHourResetLabel !== '--'
        ? pl.fiveHourResetLabel
        : pl.windowResetLabel && pl.windowResetLabel !== '--'
          ? pl.windowResetLabel
          : pl.nextResetLabel && pl.nextResetLabel !== '--'
            ? pl.nextResetLabel
            : pl.fiveHourReset || pl.windowReset || pl.weeklyResetLabel || pl.weeklyReset || '';

    const tooltipParts = [`${s.name} · ${pl.name}`];
    if (hasFiveH) {
      tooltipParts.push(`5h: ${pl.fiveHourPct}% left (${100 - pl.fiveHourPct!}% used)`);
    }
    if (pl.windowLabel && hasPct) {
      tooltipParts.push(`${pl.windowLabel}: ${pl.remainingPct}% left`);
    }
    if (hasWeekly) {
      tooltipParts.push(`Weekly: ${pl.weeklyPct}% left (${100 - pl.weeklyPct!}% used)`);
    }
    if (hasBal) {
      tooltipParts.push(`Balance: ${formatMoney(pl.balanceAmount, pl.balanceCurrency)}`);
    }
    if (pl.fiveHourReset) {
      tooltipParts.push(`5h reset: ${pl.fiveHourReset}`);
    }
    if (pl.windowReset) {
      tooltipParts.push(`${pl.windowLabel || 'Window'} reset: ${pl.windowReset}`);
    }
    if (pl.weeklyReset) {
      tooltipParts.push(`Weekly reset: ${pl.weeklyReset}`);
    }
    if (pl.fiveHourPacing?.detail) {
      tooltipParts.push(`5h Pace: ${pl.fiveHourPacing.detail}`);
    }
    if (pl.weeklyPacing?.detail) {
      tooltipParts.push(`Weekly Pace: ${pl.weeklyPacing.detail}`);
    }
    if (!pl.fiveHourPacing?.detail && !pl.weeklyPacing?.detail && pl.pacing?.detail) {
      tooltipParts.push(`Pace: ${pl.pacing.detail}`);
    }

    const trackHtml = hasPct
      ? `<div class="q-track"><div class="q-fill ${primaryTone}${primaryWarn ? ' warn' : ''}" style="width:${primaryFillVal}%"></div></div>`
      : '';
    const donutHtml = renderWeeklyDonut(pl);
    const pacingBadgeHtml = pl.pacing
      ? `<span class="pacing-badge ${esc(pl.pacing.level)}" title="${esc(pl.pacing.detail)}">${esc(pl.pacing.label)}</span>`
      : '';

    const metaNodes: string[] = [];
    if (winTags.length > 0) {
      metaNodes.push(`<span class="pool-win-tag">${esc(winTags.join(' · '))}</span>`);
    }
    if (resetLbl && resetLbl !== '--') {
      metaNodes.push(`<span class="pool-reset">Resets ${esc(resetLbl)}</span>`);
    }
    if (pacingBadgeHtml) {
      metaNodes.push(pacingBadgeHtml);
    }

    const metaHtml =
      metaNodes.length > 0 ? `<div class="pool-meta">${metaNodes.join('')}</div>` : '';

    return {
      valText,
      sbSwitchHtml,
      poolTone,
      isWarn,
      trackHtml,
      donutHtml,
      metaHtml,
      tooltip: tooltipParts.join(' | '),
    };
  };

  const renderPoolItem = (s: SnapshotPayload, pl: PoolPayload): string => {
    const m = buildPoolMetricsParts(s, pl);
    return (
      `<div class="pool-item" title="${esc(m.tooltip)}">` +
      `<div class="pool-head">` +
      `<div class="pool-name-group"><span class="pool-name">${esc(pl.name)}</span></div>` +
      `<div class="pool-head-right">` +
      `<span class="pool-val ${m.poolTone}${m.isWarn ? ' warn' : ''}">${esc(m.valText)}</span>` +
      m.sbSwitchHtml +
      `</div>` +
      `</div>` +
      `<div class="pool-metrics">` +
      `<div class="pool-primary-col">${m.trackHtml}${m.metaHtml}</div>` +
      m.donutHtml +
      `</div>` +
      `</div>`
    );
  };

  const renderActionMenu = (p: SnapshotPayload): string => {
    const isBusyDisconnect = Boolean(
      pendingAction && pendingAction.type === 'disconnect' && pendingAction.providerId === p.id
    );
    const isBusyRemove = Boolean(
      pendingAction && pendingAction.type === 'remove' && pendingAction.providerId === p.id
    );
    const isBusyRefresh = Boolean(
      pendingAction && pendingAction.type === 'refresh' && pendingAction.providerId === p.id
    );
    const isPinned = pinnedProviders.has(p.id);
    const isOpen = openPrMenuId === p.id;
    const menuItems: string[] = [
      `<button type="button" class="pr-dropdown-item" data-refresh-provider="${esc(p.id)}"${isBusyRefresh ? ' disabled' : ''}>${isBusyRefresh ? 'Refreshing...' : 'Refresh'}</button>`,
      `<button type="button" class="pr-dropdown-item" data-pr-pin="${esc(p.id)}">${isPinned ? 'Unpin' : 'Pin to Top'}</button>`,
    ];
    if (isBudgetProvider(p.id, p.pools)) {
      menuItems.push(
        `<button type="button" class="pr-dropdown-item" data-set-budget="${esc(p.id)}">Set Budget Cap</button>`
      );
    }
    if (isKeyProvider(p.id)) {
      menuItems.push(
        `<button type="button" class="pr-dropdown-item" data-connect-provider="${esc(p.id)}">Update Key</button>`
      );
      menuItems.push(
        `<button type="button" class="pr-dropdown-item danger" data-disconnect-provider="${esc(p.id)}" title="Remove API key from SecretStorage"${isBusyDisconnect ? ' disabled' : ''}>${isBusyDisconnect ? 'Disconnecting...' : 'Disconnect'}</button>`
      );
    } else if (isCustomProvider(p.id)) {
      menuItems.push(
        `<button type="button" class="pr-dropdown-item" data-edit-custom="${esc(p.id)}">Edit Provider</button>`
      );
      menuItems.push(
        `<button type="button" class="pr-dropdown-item" data-test-custom="${esc(p.id)}">Test Endpoint</button>`
      );
      menuItems.push(
        `<button type="button" class="pr-dropdown-item danger" data-remove-custom="${esc(p.id)}" title="Remove custom provider"${isBusyRemove ? ' disabled' : ''}>${isBusyRemove ? 'Removing...' : 'Remove'}</button>`
      );
    }
    return (
      `<div class="pr-menu-wrap">` +
      `<button type="button" class="btn-ghost btn-icon-only pr-more-btn" data-pr-menu-btn="${esc(p.id)}" aria-expanded="${isOpen ? 'true' : 'false'}" aria-haspopup="true" aria-label="More actions for ${esc(p.name)}" title="Provider actions">` +
      `<svg class="btn-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">` +
      `<circle cx="3" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="13" cy="8" r="1.3"/>` +
      `</svg>` +
      `</button>` +
      `<div class="pr-dropdown" data-pr-dropdown="${esc(p.id)}"${isOpen ? '' : ' hidden'}>` +
      menuItems.join('') +
      `</div>` +
      `</div>`
    );
  };

  const providerScopedRaw =
    activeProviderFilter === 'all'
      ? visibleSnapshots
      : visibleSnapshots.filter((s) => s.id === activeProviderFilter);
  const providerScoped = [...providerScopedRaw].sort((a, b) => {
    const ap = pinnedProviders.has(a.id) ? 0 : 1;
    const bp = pinnedProviders.has(b.id) ? 0 : 1;
    return ap - bp;
  });

  const collapsibleIds = providerScoped
    .filter((s) => s.status === 'live' && s.pools.length > 1)
    .map((s) => s.id);

  const blocks: string[] = [];

  for (const p of providerScoped) {
    if (p.status !== 'live' || p.pools.length === 0) {
      const badge =
        p.status === 'not_connected'
          ? 'Not connected'
          : p.status === 'coming_soon'
            ? 'Coming soon'
            : 'Unavailable';
      const sub =
        p.status === 'coming_soon'
          ? 'Not yet configured'
          : p.note || (p.status === 'not_connected' ? 'Connect API key to enable' : 'Unavailable');
      const isBusyConnect = Boolean(
        pendingAction && pendingAction.type === 'connect' && pendingAction.providerId === p.id
      );
      const canRecheckLocal = p.status === 'unavailable' && isLocalProvider(p.id);
      const isManualGroq = p.status === 'unavailable' && p.id === 'groq';
      const actionHtml = isManualGroq
        ? `<button type="button" class="btn-ghost" data-refresh-provider="groq">Refresh</button>`
        : p.requiresConnect || canRecheckLocal
          ? `<button type="button" class="btn-ghost" data-connect-provider="${esc(p.id)}"${isBusyConnect ? ' disabled' : ''}>${isBusyConnect ? 'Checking...' : canRecheckLocal ? 'Re-check' : 'Connect'}</button>`
          : `<span class="badge-soon">${esc(badge)}</span>`;
      blocks.push(
        `<div class="provider-block">` +
          `<div class="provider-row">` +
          `<div class="pr-left">` +
          `<div class="pr-icon">${esc(p.shortCode)}</div>` +
          `<div><div class="pr-name">${esc(p.name)}</div><div class="pr-sub">${esc(sub)}</div></div>` +
          `</div>` +
          actionHtml +
          `</div>` +
          `</div>`
      );
      continue;
    }

    const isPinned = pinnedProviders.has(p.id);
    const pinBadgeHtml = isPinned ? '<span class="pin-badge">Pinned</span>' : '';
    const statusPillHtml = renderStatusPill(p);
    const actionMenuHtml = renderActionMenu(p);

    // 1. Inline Single-Pool Card (no duplicated title or duplicated percentage!)
    if (p.pools.length === 1) {
      const pl = p.pools[0];
      const m = buildPoolMetricsParts(p, pl);
      const sublabel = formatSinglePoolSublabel(p.name, pl.name);
      const sublabelHtml = sublabel
        ? `<span class="pr-pool-sub" title="${esc(pl.name)}">· ${esc(sublabel)}</span>`
        : '';

      blocks.push(
        `<div class="provider-block single-pool" title="${esc(m.tooltip)}">` +
          `<div class="provider-row">` +
          `<div class="pr-left">` +
          `<div class="pr-icon">${esc(p.shortCode)}</div>` +
          `<div class="pr-name">${esc(p.name)}${sublabelHtml}${pinBadgeHtml}${statusPillHtml}</div>` +
          `</div>` +
          `<div class="pool-head-right">` +
          `<span class="pool-val ${m.poolTone}${m.isWarn ? ' warn' : ''}">${esc(m.valText)}</span>` +
          m.sbSwitchHtml +
          actionMenuHtml +
          `</div>` +
          `</div>` +
          `<div class="single-pool-body">` +
          `<div class="pool-metrics">` +
          `<div class="pool-primary-col">${m.trackHtml}${m.metaHtml}</div>` +
          m.donutHtml +
          `</div>` +
          `</div>` +
          `</div>`
      );
      continue;
    }

    // 2. Multi-Pool Card: hide aggregate % when expanded, show Bottleneck (Min) ONLY when collapsed
    const isCollapsed = collapsedProviders.has(p.id);
    let collapsedMinHtml = '';
    if (isCollapsed) {
      const numericPools = p.pools.filter((pl) => typeof pl.remainingPct === 'number');
      if (numericPools.length > 0) {
        const minRem = Math.min(...numericPools.map((pl) => pl.remainingPct ?? 100));
        const shown = `${fmtVal(minRem)}${isUsedGlobal ? '% used' : '%'}`;
        const tone = getQuotaTone(minRem, lowPct, medPct);
        const warnCls = minRem <= lowPct ? ' warn' : '';
        collapsedMinHtml = `<span class="pr-pct pr-min-pct ${tone}${warnCls}" title="Tightest pool remaining (${minRem}%)">Min ${esc(shown)}</span>`;
      } else if (typeof p.pools[0].balanceAmount === 'number') {
        const bal = p.pools[0].balanceAmount;
        const cls = bal <= lowBal ? ' tone-low warn' : ' tone-healthy';
        collapsedMinHtml = `<span class="pr-pct${cls}">${esc(formatMoney(bal, p.pools[0].balanceCurrency))}</span>`;
      }
    }

    const toggleBtnHtml =
      `<button type="button" class="btn-ghost btn-icon-only pr-toggle-btn${isCollapsed ? ' collapsed-state' : ''}" data-pr-toggle="${esc(p.id)}" aria-expanded="${!isCollapsed ? 'true' : 'false'}" aria-label="Toggle ${esc(p.name)}" title="${isCollapsed ? 'Expand' : 'Collapse'}">` +
      `<svg class="chevron-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">` +
      `<path d="M4 10l4-4 4 4"/>` +
      `</svg>` +
      `</button>`;
    const poolsHtml = p.pools.map((pl) => renderPoolItem(p, pl)).join('');

    blocks.push(
      `<div class="provider-block multi-pool">` +
        `<div class="provider-row pr-collapsible">` +
        `<div class="pr-left" data-pr-toggle="${esc(p.id)}">` +
        `<div class="pr-icon">${esc(p.shortCode)}</div>` +
        `<div class="pr-name">${esc(p.name)}${pinBadgeHtml}${statusPillHtml}</div>` +
        `</div>` +
        `<div class="pool-head-right">` +
        collapsedMinHtml +
        actionMenuHtml +
        toggleBtnHtml +
        `</div>` +
        `</div>` +
        `<div class="pool-list${isCollapsed ? ' collapsed' : ''}">${poolsHtml}</div>` +
        `</div>`
    );
  }

  if (blocks.length === 0) {
    if (visibleSnapshots.length === 0) {
      return {
        html:
          `<div class="empty-state">` +
          `<div>No AI providers detected or connected yet.</div>` +
          `<button type="button" class="btn-ghost" data-empty-add="true" id="emptyAddAgentBtn">+ Add Agent</button>` +
          `</div>`,
        collapsibleIds,
      };
    }
    return {
      html:
        `<div class="empty-state">` +
        `<div>No providers or pools match this filter.</div>` +
        `<button type="button" class="btn-ghost" data-reset-filters="true" id="resetFiltersBtn">Reset Filters</button>` +
        `</div>`,
      collapsibleIds,
    };
  }

  return {
    html: blocks.join(''),
    collapsibleIds,
  };
}
