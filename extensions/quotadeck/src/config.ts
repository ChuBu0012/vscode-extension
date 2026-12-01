import * as vscode from 'vscode';
import {
  sanitizeBudgets,
  sanitizeCustomProviders,
  sanitizeLowBalanceUsd,
  sanitizeLowThresholdPct,
  sanitizePollingInterval,
  sanitizeStatusBarLabels,
} from './configValidation';
import { MonitorConfig, QuotaDisplayMode, StatusBarProviderKey } from './types';

const DEFAULT_STATUS_BAR_PROVIDERS: StatusBarProviderKey[] = ['agy-gemini', 'claude', 'codex'];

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

  const rawGroqModel = cfg.get<unknown>('groqProbeModel', '');
  const groqProbeModel = typeof rawGroqModel === 'string' && rawGroqModel.trim() ? rawGroqModel.trim() : undefined;

  return {
    pollingIntervalSeconds: sanitizePollingInterval(cfg.get<unknown>('pollingIntervalSeconds', 300), 300),
    smartPolling,
    displayMode,
    statusBarProviders,
    statusBarLabels: sanitizeStatusBarLabels(cfg.get<unknown>('statusBarLabels', {})),
    statusBarWarnOnWeekly,
    groqProbeModel,
    lowThresholdPct: sanitizeLowThresholdPct(cfg.get<unknown>('lowThresholdPct', 20), 20),
    lowBalanceUsd: sanitizeLowBalanceUsd(cfg.get<unknown>('lowBalanceUsd', 1), 1),
    budgets: sanitizeBudgets(cfg.get<unknown>('budgets', {})),
    customProviders: sanitizeCustomProviders(cfg.get<unknown>('customProviders', [])),
  };
}
