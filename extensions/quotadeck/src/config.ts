import * as vscode from 'vscode';
import {
  sanitizeBudgets,
  sanitizeCustomProviders,
  sanitizeLowBalanceUsd,
  sanitizeLowThresholdPct,
  sanitizePollingInterval,
  sanitizeStatusBarLabels,
} from './configValidation';
import { MonitorConfig, QuotaDisplayMode, StatusBarClickAction, StatusBarProviderKey } from './types';

const DEFAULT_STATUS_BAR_PROVIDERS: StatusBarProviderKey[] = ['agy-gemini', 'claude', 'codex'];

/**
 * Reads an application-scoped setting strictly from User Global configuration,
 * ignoring workspace and workspace-folder overrides (.vscode/settings.json).
 */
export function getApplicationSetting<T>(
  cfg: vscode.WorkspaceConfiguration,
  key: string,
  fallback: T
): T {
  if (typeof cfg.inspect === 'function') {
    const inspected = cfg.inspect<T>(key);
    if (inspected) {
      if (inspected.globalValue !== undefined) {
        return inspected.globalValue;
      }
      if (inspected.defaultValue !== undefined) {
        return inspected.defaultValue;
      }
      return fallback;
    }
  }
  return cfg.get<T>(key, fallback);
}

export function readMonitorConfig(): MonitorConfig {
  const cfg = vscode.workspace.getConfiguration('quotadeck');
  const rawMode = cfg.get<unknown>('displayMode', 'remaining');
  const displayMode: QuotaDisplayMode = rawMode === 'used' ? 'used' : 'remaining';

  const rawProviders = cfg.get<unknown>('statusBarProviders', DEFAULT_STATUS_BAR_PROVIDERS);
  const statusBarProviders: StatusBarProviderKey[] = Array.isArray(rawProviders)
    ? rawProviders.filter((k): k is StatusBarProviderKey => typeof k === 'string' && k.trim().length > 0)
    : DEFAULT_STATUS_BAR_PROVIDERS;

  const rawSmart = cfg.get<unknown>('smartPolling', true);
  const smartPolling = typeof rawSmart === 'boolean' ? rawSmart : true;

  const rawWarnWeekly = cfg.get<unknown>('statusBarWarnOnWeekly', true);
  const statusBarWarnOnWeekly = typeof rawWarnWeekly === 'boolean' ? rawWarnWeekly : true;

  const rawClickAction = cfg.get<unknown>('statusBarClickAction', 'openDashboard');
  const statusBarClickAction: StatusBarClickAction =
    rawClickAction === 'quickPick' || rawClickAction === 'openSidebar'
      ? rawClickAction
      : 'openDashboard';

  const rawNotifyReset = cfg.get<unknown>('notifyOnReset', false);
  const notifyOnReset = typeof rawNotifyReset === 'boolean' ? rawNotifyReset : false;

  const rawGroqModel = getApplicationSetting<unknown>(cfg, 'groqProbeModel', '');
  const groqProbeModel =
    typeof rawGroqModel === 'string' && rawGroqModel.trim() ? rawGroqModel.trim() : undefined;

  const rawGroqAutoProbe = getApplicationSetting<unknown>(cfg, 'groqAutoProbe', false);
  const groqAutoProbe = typeof rawGroqAutoProbe === 'boolean' ? rawGroqAutoProbe : false;

  const rawCustomProviders = getApplicationSetting<unknown>(cfg, 'customProviders', []);

  return {
    pollingIntervalSeconds: sanitizePollingInterval(cfg.get<unknown>('pollingIntervalSeconds', 300), 300),
    smartPolling,
    displayMode,
    statusBarProviders,
    statusBarLabels: sanitizeStatusBarLabels(cfg.get<unknown>('statusBarLabels', {})),
    statusBarWarnOnWeekly,
    statusBarClickAction,
    notifyOnReset,
    groqProbeModel,
    groqAutoProbe,
    lowThresholdPct: sanitizeLowThresholdPct(cfg.get<unknown>('lowThresholdPct', 20), 20),
    lowBalanceUsd: sanitizeLowBalanceUsd(cfg.get<unknown>('lowBalanceUsd', 1), 1),
    budgets: sanitizeBudgets(cfg.get<unknown>('budgets', {})),
    customProviders: sanitizeCustomProviders(rawCustomProviders),
  };
}
