import * as vscode from 'vscode';
import {
  buildStatusBarTagMap,
  normalizeStatusBarEnabledKeys,
  resolveStatusBarKey,
} from '../statusBarTags';
import { formatResetCountdown } from '../timeFormat';
import {
  ModelPoolSnapshot,
  MonitorConfig,
  ProviderSnapshot,
  QuotaDisplayMode,
  formatCurrency,
} from '../types';

export { resolveStatusBarKey };

function renderBlockBar(pct: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

interface StatusPartEntry {
  text: string;
  isLow: boolean;
  isDepleted: boolean;
}

export class StatusBarController implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private lastSummaryText = 'AI: --';
  private lastIcon = '$(pulse)';

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.item.command = 'quotadeck.openDashboard';
    this.item.text = '$(pulse) AI: --';
    this.item.tooltip = 'Click to open QuotaDeck Dashboard';
    this.item.show();
  }

  setLoading(loading: boolean): void {
    this.item.text = loading
      ? `$(sync~spin) ${this.lastSummaryText}`
      : `${this.lastIcon} ${this.lastSummaryText}`;
  }

  update(snapshots: ProviderSnapshot[], config?: MonitorConfig): void {
    const clickAction = config?.statusBarClickAction ?? 'openDashboard';
    this.item.command =
      clickAction === 'quickPick'
        ? 'quotadeck.quickStatus'
        : clickAction === 'openSidebar'
          ? 'quotadeck.sidebarView.focus'
          : 'quotadeck.openDashboard';

    const mode: QuotaDisplayMode = config?.displayMode ?? 'remaining';
    const isUsed = mode === 'used';
    const unit = isUsed ? 'used' : 'left';
    const enabledKeys = normalizeStatusBarEnabledKeys(config?.statusBarProviders);
    const warnOnWeekly = config?.statusBarWarnOnWeekly !== false;
    const lowPct = typeof config?.lowThresholdPct === 'number' ? config.lowThresholdPct : 20;
    const lowBal = typeof config?.lowBalanceUsd === 'number' ? config.lowBalanceUsd : 1;

    const fmtVal = (remaining: number): number => (isUsed ? 100 - remaining : remaining);

    const entries: StatusPartEntry[] = [];
    let hasAnyPctPart = false;
    const liveSnapshots = snapshots.filter((s) => s.status === 'live' && s.pools.length > 0);

    const tagCandidates: Array<{ sbKey: string; shortCode: string; enabled: boolean }> = [];
    for (const snap of liveSnapshots) {
      for (const pool of snap.pools) {
        const sbKey = resolveStatusBarKey(snap.id, pool.id);
        if (sbKey) {
          tagCandidates.push({ sbKey, shortCode: snap.shortCode, enabled: enabledKeys.has(sbKey) });
        }
      }
    }
    const tagMap = buildStatusBarTagMap(tagCandidates, config?.statusBarLabels);

    for (const snap of liveSnapshots) {
      for (const pool of snap.pools) {
        const sbKey = resolveStatusBarKey(snap.id, pool.id);
        if (!sbKey || !enabledKeys.has(sbKey)) {
          continue;
        }
        const tag = tagMap.get(sbKey) ?? snap.shortCode.toUpperCase();
        if (typeof pool.remainingPct === 'number') {
          hasAnyPctPart = true;
          const weeklyLow =
            warnOnWeekly && typeof pool.weeklyPct === 'number' && pool.weeklyPct <= lowPct;
          const showWeeklyBadge =
            weeklyLow &&
            typeof pool.fiveHourPct === 'number' &&
            pool.weeklyPct !== pool.remainingPct;
          const partText = showWeeklyBadge
            ? `${tag} ${fmtVal(pool.remainingPct)}% · W${fmtVal(pool.weeklyPct!)}%`
            : `${tag} ${fmtVal(pool.remainingPct)}%`;
          const isLow = pool.remainingPct <= lowPct || weeklyLow;
          const isDepleted =
            pool.remainingPct === 0 || (warnOnWeekly && pool.weeklyPct === 0);
          entries.push({ text: partText, isLow, isDepleted });
        } else if (typeof pool.balanceAmount === 'number') {
          entries.push({
            text: `${tag} ${formatCurrency(pool.balanceAmount, pool.balanceCurrency)}`,
            isLow: pool.balanceAmount <= lowBal,
            isDepleted: pool.balanceAmount <= 0,
          });
        }
      }
    }

    if (entries.length === 0) {
      this.lastSummaryText = 'AI: --';
      this.lastIcon = '$(pulse)';
      this.item.text = `${this.lastIcon} ${this.lastSummaryText}`;
      this.item.backgroundColor = undefined;
    } else {
      const lowCount = entries.filter((e) => e.isLow).length;
      const anyDepleted = entries.some((e) => e.isDepleted);
      // Tiered Calm Signal:
      // - Escalate whole pill to warningBackground ONLY when a displayed provider is depleted (0%)
      //   OR every displayed provider is low (so there is no healthy fallback left).
      // - When only a subset is low while healthy alternatives remain, mark only the low items subtly with `!`.
      const escalateBackground = anyDepleted || (lowCount > 0 && lowCount === entries.length);
      const formattedParts = entries.map((e) =>
        !escalateBackground && e.isLow ? `${e.text}!` : e.text
      );
      this.lastSummaryText =
        formattedParts.join(' | ') + (isUsed && hasAnyPctPart ? ' (used)' : '');

      if (escalateBackground) {
        this.lastIcon = '$(warning)';
        this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      } else {
        this.lastIcon = '$(pulse)';
        this.item.backgroundColor = undefined;
      }
      this.item.text = `${this.lastIcon} ${this.lastSummaryText}`;
    }

    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = {
      enabledCommands: ['quotadeck.openDashboard', 'quotadeck.refresh', 'quotadeck.quickStatus'],
    };

    const rows: string[] = [];
    const pushPoolRows = (snap: ProviderSnapshot, pool: ModelPoolSnapshot) => {
      const displayTitle =
        snap.pools.length === 1 && pool.name.toLowerCase() === snap.name.toLowerCase()
          ? snap.name
          : snap.pools.length === 1
            ? `${snap.name} · ${pool.name}`
            : `${snap.name} · ${pool.name}`;
      const fiveH = typeof pool.fiveHourPct === 'number' ? fmtVal(pool.fiveHourPct) : null;
      const wk = typeof pool.weeklyPct === 'number' ? fmtVal(pool.weeklyPct) : null;
      const reset5h = pool.fiveHourReset ? formatResetCountdown(pool.fiveHourReset) : '';
      const resetWk = pool.weeklyReset ? formatResetCountdown(pool.weeklyReset) : '';
      const resetWin = pool.windowReset ? formatResetCountdown(pool.windowReset) : '';

      if (fiveH !== null) {
        const wkDetail =
          wk !== null
            ? `W ${wk}%${resetWk && resetWk !== '--' ? ` (${resetWk})` : ''}`
            : '';
        const detail = [
          reset5h && reset5h !== '--' ? `5h ${reset5h}` : '5h',
          wkDetail,
        ]
          .filter(Boolean)
          .join(' · ');
        rows.push(
          `| **${escapeTableCell(displayTitle)}** | \`${renderBlockBar(fiveH)}\` **${fiveH}% ${unit}** | ${escapeTableCell(detail)} |`
        );
        return;
      }

      if (wk !== null) {
        rows.push(
          `| **${escapeTableCell(displayTitle)}** | \`${renderBlockBar(wk)}\` **${wk}% ${unit}** | ${escapeTableCell(resetWk && resetWk !== '--' ? `Weekly ${resetWk}` : 'Weekly')} |`
        );
        return;
      }

      if (typeof pool.remainingPct === 'number') {
        const val = fmtVal(pool.remainingPct);
        const detailParts: string[] = [];
        if (pool.windowLabel) {
          detailParts.push(pool.windowLabel);
        }
        if (resetWin && resetWin !== '--') {
          detailParts.push(resetWin);
        } else if (reset5h && reset5h !== '--') {
          detailParts.push(reset5h);
        }
        if (typeof pool.balanceAmount === 'number' && typeof pool.budgetCapAmount === 'number') {
          detailParts.push(
            `${formatCurrency(pool.balanceAmount, pool.balanceCurrency)} / ${formatCurrency(pool.budgetCapAmount, pool.balanceCurrency)}`
          );
        }
        rows.push(
          `| **${escapeTableCell(displayTitle)}** | \`${renderBlockBar(val)}\` **${val}% ${unit}** | ${escapeTableCell(detailParts.join(' · ') || '—')} |`
        );
        return;
      }

      if (typeof pool.balanceAmount === 'number') {
        rows.push(
          `| **${escapeTableCell(displayTitle)}** | **${escapeTableCell(formatCurrency(pool.balanceAmount, pool.balanceCurrency))}** | remaining |`
        );
      }
    };

    if (liveSnapshots.length > 0) {
      md.appendMarkdown(`**AI Usage** · Showing *${unit}*\n\n`);
      if (entries.length === 0) {
        md.appendMarkdown(
          '*All providers are hidden from the Status Bar. Toggle them in the Dashboard.*\n\n'
        );
      }
      for (const snap of liveSnapshots) {
        for (const pool of snap.pools) {
          pushPoolRows(snap, pool);
        }
      }
      if (rows.length > 0) {
        md.appendMarkdown('| Provider | Quota | Reset / Window |\n| :--- | :--- | :--- |\n');
        md.appendMarkdown(`${rows.join('\n')}\n\n`);
      }
    } else {
      md.appendMarkdown('**AI Usage** — *Unavailable*\n\n');
    }

    md.appendMarkdown(
      '---\n[$(refresh) Refresh](command:quotadeck.refresh) &nbsp;&nbsp; [$(list-ordered) Quick Status](command:quotadeck.quickStatus) &nbsp;&nbsp; [$(graph) Dashboard](command:quotadeck.openDashboard)'
    );
    this.item.tooltip = md;
  }

  dispose(): void {
    this.item.dispose();
  }
}
