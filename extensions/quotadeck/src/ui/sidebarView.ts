import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { PollStatusInfo } from '../pollingPolicy';
import { HistoryPoint, MonitorConfig, ProviderSnapshot } from '../types';
import { DashboardCallbacks, buildDashboardStatePayload } from './dashboardPanel';
import { attachWebviewMessageRouter, resolveWebviewAssetUri } from './webviewMessageRouter';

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
      attachWebviewMessageRouter(webviewView.webview, this.callbacks, {
        postState: () => this.postState(),
        postActionDone: (notice) => this.postActionDone(notice),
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

  private buildHtml(webview: vscode.Webview, nonce: string): string {
    const styleUri = resolveWebviewAssetUri(webview, this.extensionUri, 'webview.css');
    const scriptUri = resolveWebviewAssetUri(webview, this.extensionUri, 'webview.js');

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
