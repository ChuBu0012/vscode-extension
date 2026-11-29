import * as vscode from 'vscode';
import { readMonitorConfig } from './config';
import { LOCAL_PROVIDER_IDS, createProviderOnboardingFlows } from './flows/providerOnboarding';
import { formatQuotaSummary } from './flows/summaryFormatter';
import { shouldRecordHistoryPoint } from './historyInsights';
import {
  ACTIVE_COOLDOWN_POLLS,
  PollStatusInfo,
  computeQuotaSignature,
  computeSmartPollDelay,
  detectUrgentQuotaOrPace,
  findEarliestResetMs,
  hasQuotaOrBalanceDrop,
} from './pollingPolicy';
import { AntigravityProvider } from './providers/antigravityProvider';
import { ClaudeCodeProvider } from './providers/claudeProvider';
import { ClineProvider } from './providers/clineProvider';
import { CodexProvider } from './providers/codexProvider';
import { GitHubCopilotProvider } from './providers/copilotProvider';
import { fetchCustomProviderSnapshot } from './providers/customProviderRunner';
import { DeepSeekProvider } from './providers/deepSeekProvider';
import { GeminiCliProvider } from './providers/geminiCliProvider';
import { OpenRouterProvider } from './providers/openRouterProvider';
import { VsCodeSecretStore } from './secrets';
import { DEFAULT_MAX_HISTORY_LINES, HistoryStore } from './storage/historyStore';
import { ProviderSnapshot, QuotaProvider } from './types';
import { DashboardPanel } from './ui/dashboardPanel';
import { StatusBarController } from './ui/statusBar';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('QuotaDeck');
  context.subscriptions.push(output);

  const secretStore = new VsCodeSecretStore(context.secrets);
  const historyStore = new HistoryStore(context.globalStorageUri.fsPath);
  const providers: QuotaProvider[] = [
    new AntigravityProvider(),
    new ClaudeCodeProvider(),
    new CodexProvider(),
    new GitHubCopilotProvider({
      secretStore,
      getVscodeGitHubSession: async (interactive) => {
        if (typeof vscode.authentication?.getSession !== 'function') {
          return undefined;
        }
        try {
          const session = await vscode.authentication.getSession('github', ['read:user'], {
            createIfNone: interactive,
          });
          return session?.accessToken;
        } catch {
          return undefined;
        }
      },
    }),
    new GeminiCliProvider(),
    new OpenRouterProvider({ secretStore }),
    new DeepSeekProvider({ secretStore }),
    new ClineProvider({ secretStore }),
  ];

  const statusBar = new StatusBarController();
  context.subscriptions.push(statusBar);

  let latestSnapshots: ProviderSnapshot[] = [];
  const skippedLocalProviderIds = new Set<string>();
  let activeRefreshPromise: Promise<void> | null = null;
  let pendingRecordHistory = false;
  let lastRefreshCompletedMs = 0;
  let lastQuotaSignature = '';
  let unchangedStreak = 0;
  let activeBurstRemaining = 0;
  const initialConfig = readMonitorConfig();
  let currentPollDelayMs = initialConfig.pollingIntervalSeconds * 1000;
  let latestPollStatus: PollStatusInfo = {
    mode: initialConfig.smartPolling !== false ? 'auto' : 'fixed',
    intervalSeconds: initialConfig.pollingIntervalSeconds,
    baseSeconds: initialConfig.pollingIntervalSeconds,
    smartEnabled: initialConfig.smartPolling !== false,
    activeRemainingCooldown: 0,
  };
  let pollingTimer: ReturnType<typeof setTimeout> | undefined;
  let configDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const scheduleNextPoll = () => {
    if (disposed) {
      return;
    }
    if (pollingTimer) {
      clearTimeout(pollingTimer);
    }
    pollingTimer = setTimeout(() => {
      pollingTimer = undefined;
      if (disposed) {
        return;
      }
      if (vscode.window.state.focused) {
        void refreshAll(true, false);
      } else {
        scheduleNextPoll();
      }
    }, currentPollDelayMs);
  };

  let dashboard: DashboardPanel;

  const refreshAll = async (recordHistory: boolean, isManual = false): Promise<void> => {
    if (recordHistory) {
      pendingRecordHistory = true;
    }
    if (activeRefreshPromise) {
      if (isManual) {
        skippedLocalProviderIds.clear();
        await activeRefreshPromise;
        if (!disposed) {
          return refreshAll(recordHistory, true);
        }
      }
      return activeRefreshPromise;
    }

    activeRefreshPromise = (async () => {
      statusBar.setLoading(true);
      try {
        const shouldRecord = pendingRecordHistory;
        pendingRecordHistory = false;

        const config = readMonitorConfig();
        if (isManual) {
          skippedLocalProviderIds.clear();
        }
        const builtInPromise = Promise.all(
          providers.map(async (p) => {
            if (!isManual && LOCAL_PROVIDER_IDS.has(p.id) && skippedLocalProviderIds.has(p.id)) {
              const prev = latestSnapshots.find((s) => s.id === p.id);
              if (prev) {
                return prev;
              }
            }
            const snap = await p.fetchSnapshot(config);
            if (LOCAL_PROVIDER_IDS.has(p.id)) {
              if (snap.status === 'not_connected') {
                skippedLocalProviderIds.add(p.id);
              } else {
                skippedLocalProviderIds.delete(p.id);
              }
            }
            return snap;
          })
        );
        const customConfigs = config.customProviders ?? [];
        const customPromise = Promise.all(
          customConfigs.map((cfg) => fetchCustomProviderSnapshot(cfg, { secretStore }))
        );
        const prevSnapshots = latestSnapshots;
        const [builtInSnaps, customSnaps] = await Promise.all([builtInPromise, customPromise]);
        latestSnapshots = [...builtInSnaps, ...customSnaps];

        const nowMs = Date.now();
        lastRefreshCompletedMs = nowMs;

        const smartEnabled = config.smartPolling !== false;
        const sig = computeQuotaSignature(latestSnapshots);
        const dropped = smartEnabled && hasQuotaOrBalanceDrop(prevSnapshots, latestSnapshots);

        if (dropped) {
          activeBurstRemaining = ACTIVE_COOLDOWN_POLLS;
          unchangedStreak = 0;
          output.appendLine('[POLL] Usage drop detected — switching to active 1m polling.');
        } else if (isManual || lastQuotaSignature === '' || sig !== lastQuotaSignature) {
          if (unchangedStreak > 0 && sig !== lastQuotaSignature) {
            output.appendLine('[POLL] Quota changed — resetting polling interval to baseline.');
          }
          unchangedStreak = 0;
        } else if (activeBurstRemaining > 0) {
          activeBurstRemaining -= 1;
          unchangedStreak = 0;
          if (activeBurstRemaining === 0) {
            output.appendLine('[POLL] Active cooldown complete — returning to baseline interval.');
          }
        } else {
          unchangedStreak += 1;
        }
        lastQuotaSignature = sig;

        const earliestResetMs = findEarliestResetMs(latestSnapshots, nowMs);
        const urgencyReason = smartEnabled
          ? detectUrgentQuotaOrPace(latestSnapshots, {
              lowThresholdPct: config.lowThresholdPct,
              lowBalanceUsd: config.lowBalanceUsd,
              nowMs,
            })
          : null;
        const computed = computeSmartPollDelay({
          baseIntervalSeconds: config.pollingIntervalSeconds,
          smartEnabled,
          activeBurstRemaining,
          unchangedStreak,
          nowMs,
          earliestResetMs,
          urgencyReason,
        });
        const nextDelayMs = computed.delayMs;
        latestPollStatus = computed.status;
        if (nextDelayMs !== currentPollDelayMs) {
          output.appendLine(
            `[POLL] Mode=${latestPollStatus.mode}${latestPollStatus.urgencyReason ? ` (${latestPollStatus.urgencyReason})` : ''}; next refresh in ${Math.round(nextDelayMs / 1000)}s.`
          );
        }
        currentPollDelayMs = nextDelayMs;

        statusBar.update(latestSnapshots, config);
        let history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
        if (
          shouldRecord &&
          shouldRecordHistoryPoint(history[history.length - 1], latestSnapshots, { nowMs, isManual })
        ) {
          await historyStore.appendSnapshot(latestSnapshots);
          history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
        }
        dashboard.update(latestSnapshots, history, config, latestPollStatus);
      } catch (err) {
        output.appendLine(`[ERROR] Refresh failed: ${String(err)}`);
      } finally {
        statusBar.setLoading(false);
        activeRefreshPromise = null;
        scheduleNextPoll();
      }
    })();

    return activeRefreshPromise;
  };

  let flows: ReturnType<typeof createProviderOnboardingFlows>;

  dashboard = new DashboardPanel(
    {
      onRefresh: async () => {
        await refreshAll(true, true);
      },
      onClearHistory: async () => {
        await historyStore.clear();
        const config = readMonitorConfig();
        dashboard.update(latestSnapshots, [], config);
      },
      onUpdateConfig: async (key, value) => {
        await vscode.workspace
          .getConfiguration('quotadeck')
          .update(key, value, vscode.ConfigurationTarget.Global);
        const config = readMonitorConfig();
        statusBar.update(latestSnapshots, config);
        if (key === 'pollingIntervalSeconds' || key === 'smartPolling') {
          unchangedStreak = 0;
          activeBurstRemaining = 0;
          const nowMs = Date.now();
          const smartEnabled = config.smartPolling !== false;
          const recomputed = computeSmartPollDelay({
            baseIntervalSeconds: config.pollingIntervalSeconds,
            smartEnabled,
            activeBurstRemaining: 0,
            unchangedStreak: 0,
            nowMs,
            earliestResetMs: findEarliestResetMs(latestSnapshots, nowMs),
            urgencyReason: smartEnabled
              ? detectUrgentQuotaOrPace(latestSnapshots, {
                  lowThresholdPct: config.lowThresholdPct,
                  lowBalanceUsd: config.lowBalanceUsd,
                  nowMs,
                })
              : null,
          });
          currentPollDelayMs = recomputed.delayMs;
          latestPollStatus = recomputed.status;
          scheduleNextPoll();
        }
        const history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
        dashboard.update(latestSnapshots, history, config, latestPollStatus);
      },
      onConnectProvider: async (providerId) => flows.connectProviderFlow(providerId),
      onDisconnectProvider: async (providerId) => flows.disconnectProviderFlow(providerId),
      onRemoveCustomProvider: async (providerId) => flows.removeCustomProviderFlow(providerId),
      onCopySummary: async () => {
        const config = readMonitorConfig();
        const text = formatQuotaSummary(latestSnapshots, config.displayMode);
        await vscode.env.clipboard.writeText(text);
        vscode.window.setStatusBarMessage('QuotaDeck: Copied summary to clipboard', 3500);
        return 'Copied summary to clipboard';
      },
    },
    context.extensionUri
  );
  context.subscriptions.push(dashboard);

  flows = createProviderOnboardingFlows({
    providers,
    secretStore,
    historyStore,
    statusBar,
    dashboard,
    output,
    skippedLocalProviderIds,
    getLatestSnapshots: () => latestSnapshots,
    setLatestSnapshots: (snapshots) => {
      latestSnapshots = snapshots;
    },
    refreshAll,
  });

  context.subscriptions.push(
    vscode.commands.registerCommand('quotadeck.openDashboard', async () => {
      if (latestSnapshots.length === 0) {
        await refreshAll(true, true);
      }
      const config = readMonitorConfig();
      const history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
      dashboard.show(latestSnapshots, history, config, latestPollStatus);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('quotadeck.refresh', async () => {
      await refreshAll(true, true);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('quotadeck.clearHistory', async () => {
      await historyStore.clear();
      const config = readMonitorConfig();
      dashboard.update(latestSnapshots, [], config);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('quotadeck.connectProvider', async () => {
      await flows.connectProviderFlow();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('quotadeck.disconnectProvider', async () => {
      await flows.disconnectProviderFlow();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('quotadeck.copySummary', async () => {
      const config = readMonitorConfig();
      const text = formatQuotaSummary(latestSnapshots, config.displayMode);
      await vscode.env.clipboard.writeText(text);
      vscode.window.setStatusBarMessage('QuotaDeck: Copied summary to clipboard', 3500);
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (!state.focused) {
        return;
      }
      const hasUnavailableLocal = latestSnapshots.some(
        (s) => LOCAL_PROVIDER_IDS.has(s.id) && s.status === 'unavailable'
      );
      const elapsed = Date.now() - lastRefreshCompletedMs;
      if (elapsed >= currentPollDelayMs || (hasUnavailableLocal && elapsed >= 5000)) {
        void refreshAll(true, false);
      }
    })
  );

  context.subscriptions.push({
    dispose: () => {
      disposed = true;
      if (pollingTimer) {
        clearTimeout(pollingTimer);
        pollingTimer = undefined;
      }
      if (configDebounceTimer) {
        clearTimeout(configDebounceTimer);
        configDebounceTimer = undefined;
      }
    },
  });

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('quotadeck')) {
        if (configDebounceTimer) {
          clearTimeout(configDebounceTimer);
        }
        configDebounceTimer = setTimeout(() => {
          configDebounceTimer = undefined;
          const config = readMonitorConfig();
          statusBar.update(latestSnapshots, config);
          if (
            e.affectsConfiguration('quotadeck.pollingIntervalSeconds') ||
            e.affectsConfiguration('quotadeck.smartPolling') ||
            e.affectsConfiguration('quotadeck.budgets') ||
            e.affectsConfiguration('quotadeck.customProviders')
          ) {
            unchangedStreak = 0;
            activeBurstRemaining = 0;
            currentPollDelayMs = config.pollingIntervalSeconds * 1000;
            void refreshAll(false, true);
          } else {
            void historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES).then((history) => {
              dashboard.update(latestSnapshots, history, config, latestPollStatus);
            });
          }
        }, 150);
      }
    })
  );

  void refreshAll(true, true);
}

export function deactivate(): void {
  // Disposables are managed via context.subscriptions.
}
