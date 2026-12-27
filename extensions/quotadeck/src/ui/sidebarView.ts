import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { PollStatusInfo } from '../pollingPolicy';
import { HistoryPoint, MonitorConfig, ProviderSnapshot } from '../types';
import {
  DashboardCallbacks,
  buildDashboardStatePayload,
  isAllowedExternalUrl,
} from './dashboardPanel';

export interface SidebarViewCallbacks extends DashboardCallbacks {
  onOpenDashboard: () => Promise<void>;
}

export class SidebarViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewType = 'quotadeck.sidebarView';

  private view: vscode.WebviewView | undefined;
  private viewDisposables: vscode.Disposable[] = [];
  private latestSnapshots: ProviderSnapshot[] = [];
  private latestHistory: HistoryPoint[] = [];
  private latestConfig: MonitorConfig | undefined;
  private latestPollStatus: PollStatusInfo | undefined;

  constructor(
    private readonly callbacks: SidebarViewCallbacks,
    private readonly extensionUri?: vscode.Uri
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.disposeViewResources();
    this.view = webviewView;

    const localResourceRoots = this.extensionUri
      ? [vscode.Uri.joinPath(this.extensionUri, 'dist')]
      : [];

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots,
    };

    const nonce = crypto.randomBytes(16).toString('hex');
    webviewView.webview.html = this.buildHtml(webviewView.webview, nonce);

    this.viewDisposables.push(
      webviewView.webview.onDidReceiveMessage(async (msg) => {
        if (!msg || typeof msg !== 'object') {
          return;
        }
        const message = msg as Record<string, unknown>;
        if (message.command === 'refresh') {
          await this.callbacks.onRefresh();
        } else if (message.command === 'refreshProvider') {
          let notice: string | void = undefined;
          try {
            if (typeof message.providerId === 'string' && this.callbacks.onRefreshProvider) {
              notice = await this.callbacks.onRefreshProvider(message.providerId);
            }
          } finally {
            this.postActionDone(typeof notice === 'string' ? notice : undefined);
          }
        } else if (message.command === 'openDashboard') {
          await this.callbacks.onOpenDashboard();
        } else if (message.command === 'updateConfig') {
          const key = message.key;
          if (
            (key === 'displayMode' ||
              key === 'statusBarProviders' ||
              key === 'statusBarWarnOnWeekly' ||
              key === 'pollingIntervalSeconds' ||
              key === 'smartPolling') &&
            this.callbacks.onUpdateConfig
          ) {
            await this.callbacks.onUpdateConfig(key, message.value);
          }
        } else if (message.command === 'connectProvider') {
          let notice: string | void = undefined;
          try {
            if (this.callbacks.onConnectProvider) {
              notice = await this.callbacks.onConnectProvider(
                typeof message.providerId === 'string' ? message.providerId : undefined
              );
            }
          } finally {
            this.postActionDone(typeof notice === 'string' ? notice : undefined);
          }
        } else if (message.command === 'disconnectProvider') {
          try {
            if (typeof message.providerId === 'string' && this.callbacks.onDisconnectProvider) {
              await this.callbacks.onDisconnectProvider(message.providerId);
            }
          } finally {
            this.postActionDone();
          }
        } else if (message.command === 'removeCustomProvider') {
          try {
            if (typeof message.providerId === 'string' && this.callbacks.onRemoveCustomProvider) {
              await this.callbacks.onRemoveCustomProvider(message.providerId);
            }
          } finally {
            this.postActionDone();
          }
        } else if (message.command === 'setBudgetCap') {
          let notice: string | void = undefined;
          try {
            if (typeof message.providerId === 'string' && this.callbacks.onSetBudgetCap) {
              notice = await this.callbacks.onSetBudgetCap(message.providerId);
            }
          } finally {
            this.postActionDone(typeof notice === 'string' ? notice : undefined);
          }
        } else if (message.command === 'editCustomProvider') {
          let notice: string | void = undefined;
          try {
            if (typeof message.providerId === 'string' && this.callbacks.onEditCustomProvider) {
              notice = await this.callbacks.onEditCustomProvider(message.providerId);
            }
          } finally {
            this.postActionDone(typeof notice === 'string' ? notice : undefined);
          }
        } else if (message.command === 'testCustomProvider') {
          let notice: string | void = undefined;
          try {
            if (typeof message.providerId === 'string' && this.callbacks.onTestCustomProvider) {
              notice = await this.callbacks.onTestCustomProvider(message.providerId);
            }
          } finally {
            this.postActionDone(typeof notice === 'string' ? notice : undefined);
          }
        } else if (message.command === 'openExternal') {
          if (typeof message.url === 'string' && isAllowedExternalUrl(message.url)) {
            await vscode.env.openExternal(vscode.Uri.parse(message.url));
          }
        } else if (message.command === 'ready') {
          this.postState();
        }
      })
    );

    this.viewDisposables.push(
      webviewView.onDidDispose(() => {
        this.disposeViewResources();
      })
    );

    this.postState();
  }

  update(
    snapshots: ProviderSnapshot[],
    history: HistoryPoint[],
    config: MonitorConfig,
    pollStatus?: PollStatusInfo
  ): void {
    this.latestSnapshots = snapshots;
    this.latestHistory = history;
    this.latestConfig = config;
    if (pollStatus) {
      this.latestPollStatus = pollStatus;
    }
    if (this.view) {
      this.postState();
    }
  }

  private postActionDone(notice?: string): void {
    this.view?.webview.postMessage({ command: 'actionDone', notice });
  }

  private postState(): void {
    if (!this.view || !this.latestConfig) {
      return;
    }
    void this.view.webview.postMessage({
      command: 'state',
      payload: buildDashboardStatePayload(
        this.latestSnapshots,
        this.latestHistory,
        this.latestConfig,
        this.latestPollStatus
      ),
    });
  }

  private disposeViewResources(): void {
    this.view = undefined;
    for (const d of this.viewDisposables.splice(0)) {
      d.dispose();
    }
  }

  dispose(): void {
    this.disposeViewResources();
  }

  private resolveAssetUri(webview: vscode.Webview, filename: string): string {
    if (this.extensionUri) {
      const diskUri = vscode.Uri.joinPath(this.extensionUri, 'dist', filename);
      if (typeof webview.asWebviewUri === 'function') {
        return String(webview.asWebviewUri(diskUri));
      }
      return String(diskUri);
    }
    return `dist/${filename}`;
  }

  private buildHtml(webview: vscode.Webview, nonce: string): string {
    const styleUri = this.resolveAssetUri(webview, 'webview.css');
    const scriptUri = this.resolveAssetUri(webview, 'webview.js');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>QuotaDeck</title>
  <link rel="stylesheet" href="${styleUri}">
</head>
<body class="sidebar-mode">
  <div class="sidebar-bar">
    <span class="meta-time" id="updatedAt">Loading...</span>
    <span class="meta-time" id="actionNotice" aria-live="polite"></span>
    <div class="sidebar-actions">
      <button type="button" class="btn-ghost" id="addAgentBtn" title="Add Agent / Provider API Key"><span id="addAgentBtnLabel">+ Add</span></button>
      <button type="button" class="btn-ghost" id="openFullDashboardBtn" title="Open Full QuotaDeck Dashboard">Full View</button>
    </div>
  </div>
  <main class="main-shell sidebar-shell" id="mainShell">
    <div class="provider-stack" id="quotaBreakdown"></div>
  </main>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
