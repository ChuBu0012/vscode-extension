import { normalizeStatusBarEnabledKeys } from '../../statusBarTags';
import { DashboardStatePayload, PollStatusPayload } from './types';

export function esc(str: unknown): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatCountdownSec(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  if (safe < 60) {
    return `${safe}s`;
  }
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return s > 0 && m < 5 ? `${m}m ${s}s` : `${m}m`;
}

export function formatShortInterval(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) {
    return '5m';
  }
  return sec >= 60 ? `${Math.round(sec / 60)}m` : `${sec}s`;
}

export function formatMoney(amount?: number, currency?: string): string {
  const safe = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  const cur = (currency || 'USD').toUpperCase();
  const sym =
    cur === 'CNY' || cur === 'RMB' ? '¥' : cur === 'EUR' ? '€' : cur === 'GBP' ? '£' : '$';
  return sym + safe.toFixed(2);
}

export function getActiveSbSet(cfg?: DashboardStatePayload['config']): Set<string> {
  return normalizeStatusBarEnabledKeys(
    cfg && Array.isArray(cfg.statusBarProviders) ? cfg.statusBarProviders : undefined
  );
}

export function formatPctValue(remaining: unknown, isUsedGlobal: boolean): number {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(remaining) || 0)));
  return isUsedGlobal ? 100 - clamped : clamped;
}

export function getQuotaTone(remainingPct: unknown, lowPct: number, medPct: number): string {
  if (typeof remainingPct !== 'number' || !Number.isFinite(remainingPct)) {
    return '';
  }
  if (remainingPct <= lowPct) {
    return 'tone-low';
  }
  if (remainingPct <= medPct) {
    return 'tone-medium';
  }
  return 'tone-healthy';
}

function formatShortUrgency(reason: PollStatusPayload['urgencyReason']): string {
  if (reason === 'fast_pace') {
    return 'fast';
  }
  if (reason === 'reset_soon') {
    return 'reset';
  }
  return reason || 'smart';
}

export interface CompactPollText {
  line: string;
  title: string;
}

/**
 * Produces a concise, non-truncating status line for both Dashboard header and compact Sidebar,
 * while preserving the complete explanation in the hover tooltip.
 */
export function buildCompactPollText(opts: {
  updatedAt: string;
  pollStatus?: PollStatusPayload;
  pollSec: number;
  smartEnabled: boolean;
  isSidebar: boolean;
  nowMs?: number;
}): CompactPollText {
  const nowMs = opts.nowMs ?? Date.now();
  const shortTime = opts.updatedAt.length >= 5 ? opts.updatedAt.slice(0, 5) : opts.updatedAt;
  const ps = opts.pollStatus;

  const nextMs = ps?.nextPollAtMs;
  const remSec = typeof nextMs === 'number' ? Math.max(0, Math.ceil((nextMs - nowMs) / 1000)) : 0;
  const nextPart = remSec > 0 ? (opts.isSidebar ? ` · ${formatCountdownSec(remSec)}` : ` · Next ${formatCountdownSec(remSec)}`) : '';

  if (ps) {
    const curLabel = formatShortInterval(ps.intervalSeconds);
    const baseLabel = formatShortInterval(ps.baseSeconds);
    if (ps.mode === 'active') {
      const shortReason = formatShortUrgency(ps.urgencyReason);
      const modeStr = opts.isSidebar
        ? ` · ${curLabel}`
        : ` · Active ${curLabel} (${shortReason})`;
      return {
        line: `${shortTime}${modeStr}${nextPart}`,
        title: `Updated ${opts.updatedAt} · Checking every ${curLabel} (${ps.urgencyReason ? ps.urgencyReason.replace('_', ' ') : 'smart'}, baseline ${baseLabel}, ${ps.activeRemainingCooldown} quiet checks to cooldown)`,
      };
    }
    if (ps.mode === 'idle') {
      return {
        line: `${shortTime} · ${opts.isSidebar ? curLabel : `Idle ${curLabel}`}${nextPart}`,
        title: `Updated ${opts.updatedAt} · Quota unchanged — backed off to ${curLabel} (baseline ${baseLabel})`,
      };
    }
    if (ps.mode === 'fixed') {
      return {
        line: `${shortTime} · ${opts.isSidebar ? curLabel : `Fixed ${curLabel}`}${nextPart}`,
        title: `Updated ${opts.updatedAt} · Smart polling off — fixed reload every ${curLabel}`,
      };
    }
    return {
      line: `${shortTime} · ${opts.isSidebar ? curLabel : `Auto ${curLabel}`}${nextPart}`,
      title: `Updated ${opts.updatedAt} · Auto-reload every ${baseLabel} (Smart mode speeds up on usage drop, low quota, or imminent reset)`,
    };
  }

  const lbl = formatShortInterval(opts.pollSec);
  return {
    line: `${shortTime} · ${opts.isSidebar ? lbl : (opts.smartEnabled ? `Auto ${lbl}` : `Fixed ${lbl}`)}${nextPart}`,
    title: opts.smartEnabled
      ? `Updated ${opts.updatedAt} · Baseline ${lbl} (Smart auto-detect active)`
      : `Updated ${opts.updatedAt} · Fixed reload every ${lbl}`,
  };
}
