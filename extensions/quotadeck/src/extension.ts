import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { readMonitorConfig } from './config';
import { formatHistoryCsv, formatHistoryJson } from './export/historyExport';
import { createProviderOnboardingFlows } from './flows/providerOnboarding';
import { formatQuotaSummary } from './flows/summaryFormatter';
import { rankBestAvailableAgents } from './intelligence';
import { QuotaMonitorService } from './monitorService';
import { AntigravityProvider } from './providers/antigravityProvider';
import { ClaudeCodeProvider } from './providers/claudeProvider';
import { ClineProvider } from './providers/clineProvider';
import { CodexProvider } from './providers/codexProvider';
import { GitHubCopilotProvider } from './providers/copilotProvider';
import { DeepSeekProvider } from './providers/deepSeekProvider';
import { GeminiCliProvider } from './providers/geminiCliProvider';
import { GroqProvider } from './providers/groqProvider';
import { MoonshotProvider } from './providers/moonshotProvider';
import { OpenRouterProvider } from './providers/openRouterProvider';
import { SiliconFlowProvider } from './providers/siliconFlowProvider';
import { VsCodeSecretStore } from './secrets';
import { DEFAULT_MAX_HISTORY_LINES, HistoryStore } from './storage/historyStore';
import { SnapshotCacheStore } from './storage/snapshotCache';
import { QuotaProvider } from './types';
import { DashboardCallbacks, DashboardPanel } from './ui/dashboardPanel';
import { SidebarViewProvider } from './ui/sidebarView';
import { StatusBarController } from './ui/statusBar';

export interface ActivateOverrides {
  providers?: QuotaProvider[];
}

export function activate(context: vscode.ExtensionContext, overrides?: ActivateOverrides): void {
  const output = vscode.window.createOutputChannel('QuotaDeck');
  context.subscriptions.push(output);

  const secretStore = new VsCodeSecretStore(context.secrets);
  const historyStore = new HistoryStore(context.globalStorageUri.fsPath);
  const snapshotCache = new SnapshotCacheStore(context.globalStorageUri.fsPath);
  const providers: QuotaProvider[] = overrides?.providers ?? [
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

  let dashboard: DashboardPanel;
  let sidebarView: SidebarViewProvider;

  const monitor = new QuotaMonitorService({
    providers,
    secretStore,
    historyStore,
    snapshotCache,
    statusBar,
    output,
    onViewsUpdate: (snapshots, history, config, pollStatus) => {
      dashboard?.update(snapshots, history, config, pollStatus);
      sidebarView?.update(snapshots, history, config, pollStatus);
    },
  });
  context.subscriptions.push(monitor);

  const exportHistoryFlow = async (): Promise<string | void> => {
    const history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
    if (history.length === 0) {
      vscode.window.setStatusBarMessage('QuotaDeck: No history snapshots to export', 3000);
      return 'No history to export';
    }

    const fmtPick = await vscode.window.showQuickPick(
      [
        {
          label: 'CSV (.csv)',
          description: 'Spreadsheet-friendly rows per pool snapshot',
          format: 'csv' as const,
        },
        {
          label: 'JSON (.json)',
          description: 'Structured JSON archive with metadata',
          format: 'json' as const,
        },
      ],
      { placeHolder: 'Select Usage History export format' }
    );
    if (!fmtPick) {
      return;
    }

    const ext = fmtPick.format;
    const dateStamp = new Date().toISOString().slice(0, 10);
    const defaultDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
    const defaultUri = vscode.Uri.file(
      path.join(defaultDir, `quotadeck-history-${dateStamp}.${ext}`)
    );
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
    if (monitor.getLatestSnapshots().length === 0) {
      await monitor.refreshAll(true, true);
    }
    const config = readMonitorConfig();
    const ranked = rankBestAvailableAgents(monitor.getLatestSnapshots(), config);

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
      placeHolder: 'Best Available AI Agents (ranked by highest remaining pool)',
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
      await monitor.refreshAll(true, true);
    } else if (picked.action === 'copy') {
      await vscode.commands.executeCommand('quotadeck.copySummary');
    } else if (picked.action === 'export') {
      await exportHistoryFlow();
    } else if (picked.action === 'provider' && picked.providerId) {
      await monitor.refreshSingleProvider(picked.providerId);
    }
  };

  let flows: ReturnType<typeof createProviderOnboardingFlows>;

  const sharedCallbacks: DashboardCallbacks = {
    onRefresh: async () => {
      await monitor.refreshAll(true, true);
    },
    onRefreshProvider: async (providerId) => monitor.refreshSingleProvider(providerId),
    onClearHistory: async () => {
      await historyStore.clear();
      const config = readMonitorConfig();
      const snapshots = monitor.getLatestSnapshots();
      dashboard.update(snapshots, [], config);
      sidebarView.update(snapshots, [], config);
    },
    onUpdateConfig: async (key, value) => monitor.updateConfigAndRefreshViews(key, value),
    onConnectProvider: async (providerId) => flows.connectProviderFlow(providerId),
    onDisconnectProvider: async (providerId) => flows.disconnectProviderFlow(providerId),
    onRemoveCustomProvider: async (providerId) => flows.removeCustomProviderFlow(providerId),
    onSetBudgetCap: async (providerId) => flows.setBudgetCapFlow(providerId),
    onEditCustomProvider: async (providerId) => flows.editCustomProviderFlow(providerId),
    onTestCustomProvider: async (providerId) => flows.testCustomProviderFlow(providerId),
    onCopySummary: async () => {
      const config = readMonitorConfig();
      const text = formatQuotaSummary(monitor.getLatestSnapshots(), config.displayMode);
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
          await monitor.ensureHydratedFromCache();
          const history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
          dashboard.restore(
            panel,
            monitor.getLatestSnapshots(),
            history,
            config,
            monitor.getLatestPollStatus()
          );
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
    skippedLocalProviderIds: monitor.skippedLocalProviderIds,
    getLatestSnapshots: () => monitor.getLatestSnapshots(),
    setLatestSnapshots: (snapshots) => monitor.setLatestSnapshots(snapshots),
    refreshAll: (recordHistory, isManual) => monitor.refreshAll(recordHistory, isManual),
  });

  context.subscriptions.push(
    vscode.commands.registerCommand('quotadeck.openDashboard', async () => {
      if (monitor.getLatestSnapshots().length === 0) {
        await monitor.refreshAll(true, true);
      }
      const config = readMonitorConfig();
      const history = await historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
      dashboard.show(monitor.getLatestSnapshots(), history, config, monitor.getLatestPollStatus());
    }),
    vscode.commands.registerCommand('quotadeck.refresh', async () => {
      await monitor.refreshAll(true, true);
    }),
    vscode.commands.registerCommand('quotadeck.clearHistory', async () => {
      await historyStore.clear();
      const config = readMonitorConfig();
      const snapshots = monitor.getLatestSnapshots();
      dashboard.update(snapshots, [], config);
      sidebarView.update(snapshots, [], config);
    }),
    vscode.commands.registerCommand('quotadeck.connectProvider', async () => {
      await flows.connectProviderFlow();
    }),
    vscode.commands.registerCommand('quotadeck.disconnectProvider', async () => {
      await flows.disconnectProviderFlow();
    }),
    vscode.commands.registerCommand('quotadeck.copySummary', async () => {
      const config = readMonitorConfig();
      const text = formatQuotaSummary(monitor.getLatestSnapshots(), config.displayMode);
      await vscode.env.clipboard.writeText(text);
      vscode.window.setStatusBarMessage('QuotaDeck: Copied summary to clipboard', 3500);
    }),
    vscode.commands.registerCommand('quotadeck.quickStatus', async () => {
      await quickStatusFlow();
    }),
    vscode.commands.registerCommand('quotadeck.exportHistory', async () => {
      await exportHistoryFlow();
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        monitor.handleWindowFocus();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      monitor.handleConfigChanged(e);
    })
  );

  void monitor.hydrateAndStart();
}

export function deactivate(): void {
  // Disposables are managed via context.subscriptions.
}
