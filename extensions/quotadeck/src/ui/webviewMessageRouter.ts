import * as vscode from 'vscode';
import { DashboardConfigKey } from './dashboardPanel';

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'marketplace.visualstudio.com',
  'open-vsx.org',
  'github.com',
]);

export function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function resolveWebviewAssetUri(
  webview: vscode.Webview,
  extensionUri: vscode.Uri | undefined,
  filename: string
): string {
  if (extensionUri) {
    const diskUri = vscode.Uri.joinPath(extensionUri, 'dist', filename);
    if (typeof webview.asWebviewUri === 'function') {
      return String(webview.asWebviewUri(diskUri));
    }
    return String(diskUri);
  }
  return `dist/${filename}`;
}

export interface WebviewRouterCallbacks {
  onRefresh: () => Promise<void>;
  onRefreshProvider?: (providerId: string) => Promise<string | void>;
  onClearHistory?: () => Promise<void>;
  onUpdateConfig?: (key: DashboardConfigKey, value: unknown) => Promise<void>;
  onConnectProvider?: (providerId?: string) => Promise<string | void>;
  onDisconnectProvider?: (providerId: string) => Promise<void>;
  onRemoveCustomProvider?: (providerId: string) => Promise<void>;
  onSetBudgetCap?: (providerId: string) => Promise<string | void>;
  onEditCustomProvider?: (providerId: string) => Promise<string | void>;
  onTestCustomProvider?: (providerId: string) => Promise<string | void>;
  onCopySummary?: () => Promise<string | void>;
  onExportHistory?: () => Promise<string | void>;
  onOpenDashboard?: () => Promise<void>;
}

const VALID_CONFIG_KEYS = new Set<DashboardConfigKey>([
  'displayMode',
  'statusBarProviders',
  'statusBarWarnOnWeekly',
  'pollingIntervalSeconds',
  'smartPolling',
]);

/**
 * Unified Webview -> Extension Host message dispatcher shared by DashboardPanel and SidebarViewProvider.
 */
export function attachWebviewMessageRouter(
  webview: vscode.Webview,
  callbacks: WebviewRouterCallbacks,
  hooks: {
    postState: () => void;
    postActionDone: (notice?: string) => void;
  }
): vscode.Disposable {
  const runActionWithNotice = async (fn: () => Promise<string | void>): Promise<void> => {
    let notice: string | void = undefined;
    try {
      notice = await fn();
    } finally {
      hooks.postActionDone(typeof notice === 'string' ? notice : undefined);
    }
  };

  return webview.onDidReceiveMessage(async (msg) => {
    if (!msg || typeof msg !== 'object') {
      return;
    }
    const message = msg as Record<string, unknown>;
    const command = message.command;
    const providerId = typeof message.providerId === 'string' ? message.providerId : undefined;

    switch (command) {
      case 'ready':
        hooks.postState();
        break;
      case 'refresh':
        await callbacks.onRefresh();
        break;
      case 'refreshProvider':
        await runActionWithNotice(async () =>
          providerId && callbacks.onRefreshProvider
            ? callbacks.onRefreshProvider(providerId)
            : undefined
        );
        break;
      case 'clearHistory':
        if (callbacks.onClearHistory) {
          await callbacks.onClearHistory();
        }
        break;
      case 'openDashboard':
        if (callbacks.onOpenDashboard) {
          await callbacks.onOpenDashboard();
        }
        break;
      case 'updateConfig': {
        const key = message.key as DashboardConfigKey;
        if (VALID_CONFIG_KEYS.has(key) && callbacks.onUpdateConfig) {
          await callbacks.onUpdateConfig(key, message.value);
        }
        break;
      }
      case 'connectProvider':
        await runActionWithNotice(async () =>
          callbacks.onConnectProvider ? callbacks.onConnectProvider(providerId) : undefined
        );
        break;
      case 'disconnectProvider':
        await runActionWithNotice(async () => {
          if (providerId && callbacks.onDisconnectProvider) {
            await callbacks.onDisconnectProvider(providerId);
          }
        });
        break;
      case 'removeCustomProvider':
        await runActionWithNotice(async () => {
          if (providerId && callbacks.onRemoveCustomProvider) {
            await callbacks.onRemoveCustomProvider(providerId);
          }
        });
        break;
      case 'setBudgetCap':
        await runActionWithNotice(async () =>
          providerId && callbacks.onSetBudgetCap ? callbacks.onSetBudgetCap(providerId) : undefined
        );
        break;
      case 'editCustomProvider':
        await runActionWithNotice(async () =>
          providerId && callbacks.onEditCustomProvider
            ? callbacks.onEditCustomProvider(providerId)
            : undefined
        );
        break;
      case 'testCustomProvider':
        await runActionWithNotice(async () =>
          providerId && callbacks.onTestCustomProvider
            ? callbacks.onTestCustomProvider(providerId)
            : undefined
        );
        break;
      case 'copySummary':
        await runActionWithNotice(async () =>
          callbacks.onCopySummary ? callbacks.onCopySummary() : undefined
        );
        break;
      case 'exportHistory':
        await runActionWithNotice(async () =>
          callbacks.onExportHistory ? callbacks.onExportHistory() : undefined
        );
        break;
      case 'openExternal':
        if (typeof message.url === 'string' && isAllowedExternalUrl(message.url)) {
          await vscode.env.openExternal(vscode.Uri.parse(message.url));
        }
        break;
    }
  });
}
