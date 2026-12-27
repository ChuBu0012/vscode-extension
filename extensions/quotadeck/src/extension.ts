import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { readMonitorConfig } from './config';
import { formatHistoryCsv, formatHistoryJson } from './export/historyExport';
import { LOCAL_PROVIDER_IDS, createProviderOnboardingFlows } from './flows/providerOnboarding';
import { formatQuotaSummary } from './flows/summaryFormatter';
import { shouldRecordHistoryPoint } from './historyInsights';
import { detectResetReadyProviders, rankBestAvailableAgents } from './intelligence';
import {
  ACTIVE_COOLDOWN_POLLS,
  FOCUS_RETURN_COOLDOWN_MS,
  PollStatusInfo,
  ProviderScheduleState,
  computeQuotaSignature,
  computeSmartPollDelay,
  detectUrgentQuotaOrPace,
  evaluateProviderNextSchedule,
  findEarliestResetMs,
  hasQuotaOrBalanceDrop,
  shouldFetchProviderOnAutoPoll,
} from './pollingPolicy';
import { AntigravityProvider } from './providers/antigravityProvider';
import { ClaudeCodeProvider } from './providers/claudeProvider';
import { ClineProvider } from './providers/clineProvider';
import { CodexProvider } from './providers/codexProvider';
import { GitHubCopilotProvider } from './providers/copilotProvider';
import { fetchCustomProviderSnapshot } from './providers/customProviderRunner';
import { DeepSeekProvider } from './providers/deepSeekProvider';
import { GeminiCliProvider } from './providers/geminiCliProvider';
import { GroqProvider } from './providers/groqProvider';
import { MoonshotProvider } from './providers/moonshotProvider';
import { OpenRouterProvider } from './providers/openRouterProvider';
import { SiliconFlowProvider } from './providers/siliconFlowProvider';
import { VsCodeSecretStore } from './secrets';
import { DEFAULT_MAX_HISTORY_LINES, HistoryStore } from './storage/historyStore';
import { SnapshotCacheStore } from './storage/snapshotCache';
import { ProviderSnapshot, QuotaProvider } from './types';
import { DashboardPanel } from './ui/dashboardPanel';
import { SidebarViewProvider } from './ui/sidebarView';
import { StatusBarController } from './ui/statusBar';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('QuotaDeck');
  context.subscriptions.push(output);

  const secretStore = new VsCodeSecretStore(context.secrets);
  const historyStore = new HistoryStore(context.globalStorageUri.fsPath);
  const snapshotCache = new SnapshotCacheStore(context.globalStorageUri.fsPath);
  const windowId = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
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
    new MoonshotProvider({ secretStore }),
    new SiliconFlowProvider({ secretStore }),
    new GroqProvider({ secretStore }),
  ];

  const statusBar = new StatusBarController();
  context.subscriptions.push(statusBar);

  let latestSnapshots: ProviderSnapshot[] = [];
  const skippedLocalProviderIds = new Set<string>();
  const providerSchedules = new Map<string, ProviderScheduleState>();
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
  let sidebarView: SidebarViewProvider;
  const updateAllViews = (
    snapshots: ProviderSnapshot[],
    history: Awaited<ReturnType<HistoryStore['readRecent']>>,
    config: ReturnType<typeof readMonitorConfig>,
    pollStatus?: PollStatusInfo
  ): void => {
    dashboard.update(snapshots, history, config, pollStatus);
    sidebarView?.update(snapshots, history, config, pollStatus);
  };

  const emitResetReadySignals = (
    prevSnapshots: ProviderSnapshot[],
    nextSnapshots: ProviderSnapshot[],
    config: ReturnType<typeof readMonitorConfig>
  ): void => {
    const recovered = detectResetReadyProviders(prevSnapshots, nextSnapshots);
    if (recovered.length === 0) {
      return;
    }
    const label = recovered
      .map((r) => `${r.providerName} (${r.remainingPct}%)`)
      .join(', ');
    output.appendLine(`[RESET] Quota recovered: ${label}`);
    vscode.window.setStatusBarMessage(`$(check) QuotaDeck: ${label} reset & ready`, 6000);
    if (config.notifyOnReset === true && typeof vscode.window.showInformationMessage === 'function') {
      void vscode.window.showInformationMessage(`QuotaDeck: ${label} reset and ready.`);
    }
  };

  const refreshSingleProvider = async (providerId: string): Promise<string | void> => {
    const config = readMonitorConfig();
    const prevSnapshots = latestSnapshots;
    let nextSnap: ProviderSnapshot | null = null;

    if (providerId.startsWith('custom:')) {
      const customId = providerId.slice('custom:'.length);
      const customCfg = (config.customProviders ?? []).find((c) => c.id === customId);
      if (!customCfg) {
        return;
      }
      nextSnap = await fetchCustomProviderSnapshot(customCfg, { secretStore });
    } else {
      const provider = providers.find((p) => p.id === providerId);
      if (!provider) {
        return;
      }
      skippedLocalProviderIds.delete(providerId);
      nextSnap = await provider.fetchSnapshot(config);
      if (LOCAL_PROVIDER_IDS.has(providerId) && nextSnap.status === 'not_connected') {
        skippedLocalProviderIds.add(providerId);
      }
    }

    if (!nextSnap) {
      return;
    }

    const nowMs = Date.now();
    const prevSnap = prevSnapshots.find((s) => s.id === nextSnap!.id);
    latestSnapshots = prevSnapshots.some((s) => s.id === nextSnap!.id)
      ? prevSnapshots.map((s) => (s.id === nextSnap!.id ? nextSnap! : s))
      : [...prevSnapshots, nextSnap];

    providerSchedules.set(
      nextSnap.id,
      evaluateProviderNextSchedule({
        prevSnapshot: prevSnap,
        nextSnapshot: nextSnap,
        prevSchedule: providerSchedules.get(nextSnap.id),
        baseIntervalSeconds: config.pollingIntervalSeconds,
        smartEnabled: config.smartPolling !== false,
        lowThresholdPct: config.lowThresholdPct,
        lowBalanceUsd: config.lowBalanceUsd,
        nowMs,
      })
    );

    emitResetReadySignals(prevSnapshots, latestSnapshots, config);
    await snapshotCache.writeSnapshots(latestSnapshots, windowId, nowMs).catch(() => undefined);
    statusBar.update(latestSnapshots, config);
    let history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
    if (shouldRecordHistoryPoint(history[history.length - 1], latestSnapshots, { nowMs, isManual: true })) {
      await historyStore.appendSnapshot(latestSnapshots);
      history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
    }
    updateAllViews(latestSnapshots, history, config, latestPollStatus);
    vscode.window.setStatusBarMessage(`QuotaDeck: Refreshed ${nextSnap.name}`, 3000);
    return `Refreshed ${nextSnap.name}`;
  };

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
      let leaseAcquired = false;
      try {
        const shouldRecord = pendingRecordHistory;
        pendingRecordHistory = false;

        const config = readMonitorConfig();
        const checkMs = Date.now();
        const smartEnabled = config.smartPolling !== false;

        // Cross-window deduplication on background auto-polls
        if (!isManual) {
          const cached = await snapshotCache.readCachedSnapshots();
          const freshWindowMs = Math.max(15_000, Math.round(currentPollDelayMs * 0.85));
          if (
            cached &&
            cached.windowId !== windowId &&
            snapshotCache.isCacheFresh(cached, freshWindowMs, checkMs)
          ) {
            const prevSnaps = latestSnapshots;
            latestSnapshots = cached.snapshots;
            lastRefreshCompletedMs = cached.updatedAtMs;
            emitResetReadySignals(prevSnaps, latestSnapshots, config);
            statusBar.update(latestSnapshots, config);
            const history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
            updateAllViews(latestSnapshots, history, config, latestPollStatus);
            output.appendLine('[POLL] Reused fresh cross-window snapshot cache.');
            return;
          }

          leaseAcquired = await snapshotCache.tryAcquirePollLease(windowId, 30_000, checkMs);
          if (!leaseAcquired) {
            output.appendLine('[POLL] Another window holds active poll lease; deferring.');
            return;
          }
        }

        if (isManual) {
          skippedLocalProviderIds.clear();
          providerSchedules.clear();
        }
        const fetchedIds = new Set<string>();
        const builtInPromise = Promise.all(
          providers.map(async (p) => {
            if (!isManual) {
              const prev = latestSnapshots.find((s) => s.id === p.id);
              if (LOCAL_PROVIDER_IDS.has(p.id) && skippedLocalProviderIds.has(p.id) && prev) {
                return prev;
              }
              if (smartEnabled && prev && !shouldFetchProviderOnAutoPoll(providerSchedules.get(p.id), checkMs)) {
                return prev;
              }
            }
            fetchedIds.add(p.id);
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
          customConfigs.map((cfg) => {
            const customId = `custom:${cfg.id}`;
            if (!isManual && smartEnabled) {
              const prev = latestSnapshots.find((s) => s.id === customId);
              if (prev && !shouldFetchProviderOnAutoPoll(providerSchedules.get(customId), checkMs)) {
                return Promise.resolve(prev);
              }
            }
            fetchedIds.add(customId);
            return fetchCustomProviderSnapshot(cfg, { secretStore });
          })
        );
        const prevSnapshots = latestSnapshots;
        const [builtInSnaps, customSnaps] = await Promise.all([builtInPromise, customPromise]);
        latestSnapshots = [...builtInSnaps, ...customSnaps];

        const nowMs = Date.now();
        lastRefreshCompletedMs = nowMs;

        for (const snap of latestSnapshots) {
          if (!fetchedIds.has(snap.id) && providerSchedules.has(snap.id)) {
            continue;
          }
          const prevSnap = prevSnapshots.find((s) => s.id === snap.id);
          const nextSchedule = evaluateProviderNextSchedule({
            prevSnapshot: prevSnap,
            nextSnapshot: snap,
            prevSchedule: providerSchedules.get(snap.id),
            baseIntervalSeconds: config.pollingIntervalSeconds,
            smartEnabled,
            lowThresholdPct: config.lowThresholdPct,
            lowBalanceUsd: config.lowBalanceUsd,
            nowMs,
          });
          providerSchedules.set(snap.id, nextSchedule);
        }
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

        emitResetReadySignals(prevSnapshots, latestSnapshots, config);
        await snapshotCache.writeSnapshots(latestSnapshots, windowId, nowMs).catch(() => undefined);

        statusBar.update(latestSnapshots, config);
        let history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
        if (
          shouldRecord &&
          shouldRecordHistoryPoint(history[history.length - 1], latestSnapshots, { nowMs, isManual })
        ) {
          await historyStore.appendSnapshot(latestSnapshots);
          history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
        }
        updateAllViews(latestSnapshots, history, config, latestPollStatus);
      } catch (err) {
        output.appendLine(`[ERROR] Refresh failed: ${String(err)}`);
      } finally {
        if (leaseAcquired) {
          await snapshotCache.releasePollLease(windowId);
        }
        statusBar.setLoading(false);
        activeRefreshPromise = null;
        scheduleNextPoll();
      }
    })();

    return activeRefreshPromise;
  };

  const exportHistoryFlow = async (): Promise<string | void> => {
    const history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
    if (history.length === 0) {
      vscode.window.setStatusBarMessage('QuotaDeck: No history snapshots to export', 3000);
      return 'No history to export';
    }

    const fmtPick = await vscode.window.showQuickPick(
      [
        { label: 'CSV (.csv)', description: 'Spreadsheet-friendly rows per pool snapshot', format: 'csv' as const },
        { label: 'JSON (.json)', description: 'Structured JSON archive with metadata', format: 'json' as const },
      ],
      { placeHolder: 'Select Usage History export format' }
    );
    if (!fmtPick) {
      return;
    }

    const ext = fmtPick.format;
    const dateStamp = new Date().toISOString().slice(0, 10);
    const defaultDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
    const defaultUri = vscode.Uri.file(path.join(defaultDir, `quotadeck-history-${dateStamp}.${ext}`));
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: ext === 'csv' ? { 'CSV File': ['csv'] } : { 'JSON File': ['json'] },
      title: `Export QuotaDeck History (${ext.toUpperCase()})`,
    });
    if (!saveUri) {
      return;
    }

    const content = ext === 'csv' ? formatHistoryCsv(history) : formatHistoryJson(history);
    await fs.writeFile(saveUri.fsPath, content, 'utf8');
    const msg = `Exported ${history.length} snapshots to ${path.basename(saveUri.fsPath)}`;
    output.appendLine(`[EXPORT] ${msg}`);
    vscode.window.setStatusBarMessage(`QuotaDeck: ${msg}`, 4000);
    return msg;
  };

  const quickStatusFlow = async (): Promise<void> => {
    if (latestSnapshots.length === 0) {
      await refreshAll(true, true);
    }
    const config = readMonitorConfig();
    const ranked = rankBestAvailableAgents(latestSnapshots, config);

    type QuickStatusItem = vscode.QuickPickItem & {
      action: 'dashboard' | 'sidebar' | 'refresh' | 'copy' | 'export' | 'provider';
      providerId?: string;
    };

    const items: QuickStatusItem[] = ranked.map((entry, idx) => ({
      label: `${idx === 0 && entry.status === 'live' ? '$(star-full) ' : ''}${entry.providerName} — ${entry.headline}`,
      description: entry.shortCode,
      detail: entry.detail,
      action: 'provider',
      providerId: entry.providerId,
    }));

    if (items.length === 0) {
      items.push({
        label: '$(info) No live providers yet',
        description: 'Add Agent or Refresh',
        action: 'dashboard',
      });
    }

    items.push(
      { label: '', kind: vscode.QuickPickItemKind.Separator, action: 'dashboard' },
      { label: '$(graph) Open Dashboard', description: 'Full view & usage history', action: 'dashboard' },
      { label: '$(layout-sidebar-left) Focus Sidebar View', description: 'Activity Bar compact view', action: 'sidebar' },
      { label: '$(refresh) Refresh All Providers', description: 'Force live check', action: 'refresh' },
      { label: '$(copy) Copy Quota Summary', description: 'Markdown snapshot to clipboard', action: 'copy' },
      { label: '$(export) Export History (CSV / JSON)', description: 'Save usage history file', action: 'export' }
    );

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Best Available AI Agents (ranked by remaining quota)',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) {
      return;
    }

    if (picked.action === 'dashboard') {
      await vscode.commands.executeCommand('quotadeck.openDashboard');
    } else if (picked.action === 'sidebar') {
      await vscode.commands.executeCommand('quotadeck.sidebarView.focus');
    } else if (picked.action === 'refresh') {
      await refreshAll(true, true);
    } else if (picked.action === 'copy') {
      await vscode.commands.executeCommand('quotadeck.copySummary');
    } else if (picked.action === 'export') {
      await exportHistoryFlow();
    } else if (picked.action === 'provider' && picked.providerId) {
      await refreshSingleProvider(picked.providerId);
    }
  };

  let flows: ReturnType<typeof createProviderOnboardingFlows>;

  const sharedCallbacks: import('./ui/dashboardPanel').DashboardCallbacks = {
    onRefresh: async () => {
      await refreshAll(true, true);
    },
    onRefreshProvider: async (providerId) => refreshSingleProvider(providerId),
    onClearHistory: async () => {
      await historyStore.clear();
      const config = readMonitorConfig();
      updateAllViews(latestSnapshots, [], config);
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
      updateAllViews(latestSnapshots, history, config, latestPollStatus);
    },
    onConnectProvider: async (providerId) => flows.connectProviderFlow(providerId),
    onDisconnectProvider: async (providerId) => flows.disconnectProviderFlow(providerId),
    onRemoveCustomProvider: async (providerId) => flows.removeCustomProviderFlow(providerId),
    onSetBudgetCap: async (providerId) => flows.setBudgetCapFlow(providerId),
    onEditCustomProvider: async (providerId) => flows.editCustomProviderFlow(providerId),
    onTestCustomProvider: async (providerId) => flows.testCustomProviderFlow(providerId),
    onCopySummary: async () => {
      const config = readMonitorConfig();
      const text = formatQuotaSummary(latestSnapshots, config.displayMode);
      await vscode.env.clipboard.writeText(text);
      vscode.window.setStatusBarMessage('QuotaDeck: Copied summary to clipboard', 3500);
      return 'Copied summary to clipboard';
    },
    onExportHistory: async () => exportHistoryFlow(),
  };

  dashboard = new DashboardPanel(sharedCallbacks, context.extensionUri);
  context.subscriptions.push(dashboard);

  if (typeof vscode.window.registerWebviewPanelSerializer === 'function') {
    context.subscriptions.push(
      vscode.window.registerWebviewPanelSerializer('quotadeck.dashboard', {
        deserializeWebviewPanel: async (panel) => {
          const config = readMonitorConfig();
          if (latestSnapshots.length === 0) {
            const cached = await snapshotCache.readCachedSnapshots();
            if (cached?.snapshots.length) {
              latestSnapshots = cached.snapshots;
            }
          }
          const history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
          dashboard.restore(panel, latestSnapshots, history, config, latestPollStatus);
        },
      })
    );
  }

  sidebarView = new SidebarViewProvider(
    {
      ...sharedCallbacks,
      onOpenDashboard: async () => {
        await vscode.commands.executeCommand('quotadeck.openDashboard');
      },
    },
    context.extensionUri
  );
  context.subscriptions.push(sidebarView);
  if (typeof vscode.window.registerWebviewViewProvider === 'function') {
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(SidebarViewProvider.viewType, sidebarView, {
        webviewOptions: { retainContextWhenHidden: true },
      })
    );
  }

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
      updateAllViews(latestSnapshots, [], config);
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
    vscode.commands.registerCommand('quotadeck.quickStatus', async () => {
      await quickStatusFlow();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('quotadeck.exportHistory', async () => {
      await exportHistoryFlow();
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (!state.focused) {
        return;
      }
      const now = Date.now();
      const config = readMonitorConfig();
      const smartEnabled = config.smartPolling !== false;
      const hasUnavailableLocal = latestSnapshots.some(
        (s) => LOCAL_PROVIDER_IDS.has(s.id) && s.status === 'unavailable'
      );
      const elapsed = now - lastRefreshCompletedMs;
      const focusDue = smartEnabled && elapsed >= FOCUS_RETURN_COOLDOWN_MS;
      if (focusDue || elapsed >= currentPollDelayMs || (hasUnavailableLocal && elapsed >= 5000)) {
        if (focusDue) {
          for (const [id, sched] of providerSchedules.entries()) {
            if (sched.depletedUntilMs === null || now >= sched.depletedUntilMs) {
              providerSchedules.set(id, { ...sched, nextDueMs: now });
            }
          }
        }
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
            e.affectsConfiguration('quotadeck.customProviders') ||
            e.affectsConfiguration('quotadeck.groqProbeModel')
          ) {
            unchangedStreak = 0;
            activeBurstRemaining = 0;
            providerSchedules.clear();
            currentPollDelayMs = config.pollingIntervalSeconds * 1000;
            void refreshAll(false, true);
          } else {
            void historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES).then((history) => {
              updateAllViews(latestSnapshots, history, config, latestPollStatus);
            });
          }
        }, 150);
      }
    })
  );

  // Instant startup hydration from shared cache (< 50ms), then live refresh respecting cross-window freshness
  void (async () => {
    try {
      const cached = await snapshotCache.readCachedSnapshots();
      if (cached && cached.snapshots.length > 0 && latestSnapshots.length === 0) {
        const cfg = readMonitorConfig();
        latestSnapshots = cached.snapshots;
        lastRefreshCompletedMs = cached.updatedAtMs;
        statusBar.update(latestSnapshots, cfg);
        const history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
        updateAllViews(latestSnapshots, history, cfg, latestPollStatus);
        output.appendLine(`[CACHE] Hydrated ${cached.snapshots.length} cached snapshots on startup.`);
      }
    } catch {
      // Ignore startup cache read errors
    }
    if (!disposed) {
      await refreshAll(true, false);
    }
  })();
}

export function deactivate(): void {
  // Disposables are managed via context.subscriptions.
}
