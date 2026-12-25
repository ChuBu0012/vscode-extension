import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { getColorThemeKind, getMarkDeckConfig, normalizeFontSize } from '../config';
import { buildSelfContainedHtml, writeTempPrintHtml } from '../export/htmlExporter';
import { renderMarkdown } from '../markdown/renderer';
import { buildWebviewCsp, createNonce } from '../markdown/security';
import { toggleTaskLine } from '../markdown/taskListPlugin';
import type { MarkDeckStateStore } from '../storage/stateStore';
import type {
  HostToWebviewMessage,
  MarkDeckConfig,
  ReadingWidth,
  ThemePreset,
  WebviewToHostMessage,
} from '../types';

export interface PreviewPanelCallbacks {
  onDidDispose: (panel: MarkDeckPreviewPanel) => void;
  onPinStateChanged: (panel: MarkDeckPreviewPanel, pinned: boolean) => void;
}

export class MarkDeckPreviewPanel implements vscode.Disposable {
  public readonly panel: vscode.WebviewPanel;
  private document: vscode.TextDocument;
  private pinned = false;
  private scrollSync: boolean;
  private theme: ThemePreset;
  private readingWidth: ReadingWidth;
  private fontSize: number;
  private renderVersion = 0;
  private webviewReady = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressEditorSyncUntil = 0;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly pendingExports = new Map<
    string,
    { mode: 'saveHtml' | 'openBrowser' | 'copyHtml' }
  >();

  constructor(
    private readonly extensionUri: vscode.Uri,
    document: vscode.TextDocument,
    viewColumn: vscode.ViewColumn,
    private readonly stateStore: MarkDeckStateStore,
    private readonly callbacks: PreviewPanelCallbacks
  ) {
    this.document = document;
    const cfg = getMarkDeckConfig();
    const globalPrefs = this.stateStore.getGlobalPrefs();
    this.scrollSync = cfg.scrollSync;
    this.theme = globalPrefs.theme ?? cfg.theme;
    this.readingWidth = globalPrefs.readingWidth ?? cfg.readingWidth;
    this.fontSize = globalPrefs.fontSize ?? cfg.fontSize;

    const preserveFocus = viewColumn === vscode.ViewColumn.Beside;
    this.panel = vscode.window.createWebviewPanel(
      'markdeck.preview',
      this.formatTitle(document),
      { viewColumn, preserveFocus },
      {
        enableScripts: true,
        enableFindWidget: true,
        retainContextWhenHidden: true,
        localResourceRoots: this.computeLocalResourceRoots(document),
      }
    );

    this.panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'resources', 'icon.svg');
    this.panel.webview.html = this.buildWebviewShell(cfg);

    this.panel.onDidDispose(() => this.handleDispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (msg: WebviewToHostMessage) => void this.handleMessage(msg),
      null,
      this.disposables
    );
  }

  public get documentUri(): vscode.Uri {
    return this.document.uri;
  }

  public get isPinned(): boolean {
    return this.pinned;
  }

  public get isActive(): boolean {
    return this.panel.active;
  }

  public reveal(viewColumn?: vscode.ViewColumn): void {
    const preserveFocus = viewColumn === vscode.ViewColumn.Beside;
    this.panel.reveal(viewColumn, preserveFocus);
  }

  public setDocument(document: vscode.TextDocument): void {
    const changed = document.uri.toString() !== this.document.uri.toString();
    this.document = document;
    this.panel.title = this.formatTitle(document);
    if (changed) {
      this.panel.webview.options = {
        ...this.panel.webview.options,
        localResourceRoots: this.computeLocalResourceRoots(document),
      };
    }
    this.renderNow();
  }

  public scheduleRender(delayMs = 150): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.renderNow();
    }, delayMs);
  }

  public renderNow(): void {
    if (!this.webviewReady) {
      return;
    }
    const cfg = getMarkDeckConfig();
    const docDir = path.dirname(this.document.uri.fsPath);
    const result = renderMarkdown(this.document.getText(), {
      isWorkspaceTrusted: vscode.workspace.isTrusted,
      trustedIframeHosts: cfg.trustedIframeHosts,
      allowRemoteImages: cfg.allowRemoteImages,
      resolveImageUri: (rawSrc) => this.resolveLocalUri(rawSrc, docDir),
    });

    this.renderVersion += 1;
    const docUriStr = this.document.uri.toString();
    const fileState = this.stateStore.getFileState(docUriStr);

    this.postMessage({
      type: 'render',
      payload: {
        documentUri: docUriStr,
        fileName: path.basename(this.document.uri.fsPath || this.document.fileName),
        html: result.html,
        toc: result.toc,
        frontmatter: result.frontmatter,
        stats: result.stats,
        lineCount: result.lineCount,
        theme: this.theme,
        readingWidth: this.readingWidth,
        fontSize: this.fontSize,
        scrollSync: this.scrollSync,
        pinned: this.pinned,
        tocOpen: Boolean(fileState?.tocOpen),
        restoreScrollTop:
          typeof fileState?.scrollTop === 'number' && Number.isFinite(fileState.scrollTop)
            ? fileState.scrollTop
            : null,
        showHeader: cfg.showHeader,
        colorThemeKind: getColorThemeKind(),
        isWorkspaceTrusted: vscode.workspace.isTrusted,
        trustedIframeHosts: cfg.trustedIframeHosts,
        customCss: this.loadCustomCss(cfg),
        version: this.renderVersion,
      },
    });
  }

  public syncScrollFromEditor(topLine: number): void {
    if (!this.scrollSync || !this.webviewReady) {
      return;
    }
    if (Date.now() < this.suppressEditorSyncUntil) {
      return;
    }
    this.postMessage({ type: 'scrollToLine', line: topLine });
  }

  public togglePin(): void {
    this.pinned = !this.pinned;
    this.panel.title = this.formatTitle(this.document);
    this.postMessage({ type: 'updateState', payload: { pinned: this.pinned } });
    this.callbacks.onPinStateChanged(this, this.pinned);
  }

  public toggleToc(): void {
    this.postMessage({ type: 'toggleToc' });
  }

  public requestExport(mode: 'saveHtml' | 'openBrowser' | 'copyHtml'): void {
    const requestId = `exp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.pendingExports.set(requestId, { mode });
    this.postMessage({ type: 'requestExportSnapshot', requestId, mode });
  }

  public handleEnvironmentChanged(rebuildShell: boolean): void {
    const cfg = getMarkDeckConfig();
    if (rebuildShell) {
      this.webviewReady = false;
      this.panel.webview.html = this.buildWebviewShell(cfg);
      return;
    }
    this.postMessage({
      type: 'updateState',
      payload: {
        showHeader: cfg.showHeader,
        colorThemeKind: getColorThemeKind(),
        customCss: this.loadCustomCss(cfg),
      },
    });
  }

  public dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.panel.dispose();
  }

  private handleDispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    while (this.disposables.length > 0) {
      this.disposables.pop()?.dispose();
    }
    this.callbacks.onDidDispose(this);
  }

  private formatTitle(doc: vscode.TextDocument): string {
    const base = path.basename(doc.uri.fsPath || doc.fileName);
    return this.pinned ? `[Pinned] ${base}` : `Preview ${base}`;
  }

  private computeLocalResourceRoots(doc: vscode.TextDocument): vscode.Uri[] {
    const roots: vscode.Uri[] = [vscode.Uri.joinPath(this.extensionUri, 'dist')];
    if (doc.uri.scheme === 'file') {
      roots.push(vscode.Uri.file(path.dirname(doc.uri.fsPath)));
    }
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      roots.push(folder.uri);
    }
    return roots;
  }

  private resolveLocalUri(rawSrc: string, docDir: string): string {
    try {
      const cleaned = decodeURIComponent(rawSrc.split('#')[0].split('?')[0]);
      let targetUri: vscode.Uri;
      if (path.isAbsolute(cleaned)) {
        const wsFolder = vscode.workspace.getWorkspaceFolder(this.document.uri);
        if (wsFolder && !fs.existsSync(cleaned)) {
          targetUri = vscode.Uri.file(path.join(wsFolder.uri.fsPath, cleaned));
        } else {
          targetUri = vscode.Uri.file(cleaned);
        }
      } else {
        targetUri = vscode.Uri.file(path.resolve(docDir, cleaned));
      }
      return this.panel.webview.asWebviewUri(targetUri).toString();
    } catch {
      return rawSrc;
    }
  }

  private loadCustomCss(cfg: MarkDeckConfig): string {
    const chunks: string[] = [];
    if (cfg.customCssPath) {
      try {
        const wsFolder = vscode.workspace.getWorkspaceFolder(this.document.uri);
        const resolved = path.isAbsolute(cfg.customCssPath)
          ? cfg.customCssPath
          : wsFolder
            ? path.resolve(wsFolder.uri.fsPath, cfg.customCssPath)
            : path.resolve(path.dirname(this.document.uri.fsPath), cfg.customCssPath);
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          chunks.push(fs.readFileSync(resolved, 'utf8'));
        }
      } catch {
        // Ignore unreadable custom CSS path
      }
    }
    if (cfg.customCss) {
      chunks.push(cfg.customCss);
    }
    return chunks.join('\n');
  }

  private postMessage(message: HostToWebviewMessage): void {
    void this.panel.webview.postMessage(message);
  }

  private async handleMessage(msg: WebviewToHostMessage): Promise<void> {
    switch (msg.type) {
      case 'ready': {
        this.webviewReady = true;
        this.renderNow();
        break;
      }

      case 'revealLine': {
        if (!this.scrollSync) {
          return;
        }
        const editor = this.findMatchingEditor();
        if (!editor) {
          return;
        }
        const safeLine = Math.max(0, Math.min(msg.line, editor.document.lineCount - 1));
        this.suppressEditorSyncUntil = Date.now() + 260;
        const range = new vscode.Range(safeLine, 0, safeLine, 0);
        editor.revealRange(range, vscode.TextEditorRevealType.AtTop);
        break;
      }

      case 'jumpToLine': {
        const editor =
          this.findMatchingEditor() ??
          (await vscode.window.showTextDocument(this.document, {
            viewColumn: vscode.ViewColumn.One,
            preserveFocus: false,
          }));
        const safeLine = Math.max(0, Math.min(msg.line, editor.document.lineCount - 1));
        const pos = new vscode.Position(safeLine, 0);
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        break;
      }

      case 'toggleTask': {
        await this.applyTaskToggle(msg.line, msg.checked);
        break;
      }

      case 'openLink': {
        await this.handleOpenLink(msg.href);
        break;
      }

      case 'togglePin': {
        this.togglePin();
        break;
      }

      case 'toggleScrollSync': {
        this.scrollSync = msg.enabled;
        break;
      }

      case 'setTheme': {
        this.theme = msg.theme;
        await this.stateStore.updateGlobalPrefs({ theme: this.theme });
        break;
      }

      case 'setReadingWidth': {
        this.readingWidth = msg.width;
        await this.stateStore.updateGlobalPrefs({ readingWidth: this.readingWidth });
        break;
      }

      case 'setFontSize': {
        this.fontSize = normalizeFontSize(msg.fontSize);
        await this.stateStore.updateGlobalPrefs({ fontSize: this.fontSize });
        break;
      }

      case 'setTocOpen': {
        await this.stateStore.updateFileState(this.document.uri.toString(), {
          tocOpen: msg.open,
        });
        break;
      }

      case 'saveScrollPosition': {
        if (Number.isFinite(msg.scrollTop) && msg.scrollTop >= 0) {
          await this.stateStore.updateFileState(this.document.uri.toString(), {
            scrollTop: Math.round(msg.scrollTop),
          });
        }
        break;
      }

      case 'requestExport': {
        this.requestExport(msg.mode);
        break;
      }

      case 'exportSnapshot': {
        await this.handleExportSnapshot(msg.requestId, msg.mode, msg.articleHtml);
        break;
      }

      case 'savePng': {
        await this.handleSavePng(msg.dataUrl, msg.suggestedName);
        break;
      }
    }
  }

  private findMatchingEditor(): vscode.TextEditor | undefined {
    const targetUri = this.document.uri.toString();
    return vscode.window.visibleTextEditors.find(
      (editor) => editor.document.uri.toString() === targetUri
    );
  }

  private async applyTaskToggle(lineIndex: number, checked: boolean): Promise<void> {
    if (lineIndex < 0 || lineIndex >= this.document.lineCount) {
      return;
    }
    const line = this.document.lineAt(lineIndex);
    const updated = toggleTaskLine(line.text, checked);
    if (updated === null || updated === line.text) {
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(this.document.uri, line.range, updated);
    await vscode.workspace.applyEdit(edit);
  }

  private async handleOpenLink(href: string): Promise<void> {
    const trimmed = href.trim();
    if (/^(?:https?:|mailto:)/i.test(trimmed)) {
      await vscode.env.openExternal(vscode.Uri.parse(trimmed));
      return;
    }

    // Relative workspace / local file link
    const [rawPath] = trimmed.split('#');
    if (!rawPath) {
      return;
    }
    const docDir = path.dirname(this.document.uri.fsPath);
    const targetPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(docDir, decodeURIComponent(rawPath));
    if (!fs.existsSync(targetPath)) {
      vscode.window.setStatusBarMessage(`MarkDeck: File not found (${rawPath})`, 3000);
      return;
    }

    const targetUri = vscode.Uri.file(targetPath);
    const doc = await vscode.workspace.openTextDocument(targetUri);
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One });
    if (!this.pinned && doc.languageId === 'markdown') {
      this.setDocument(doc);
    }
  }

  private async handleExportSnapshot(
    requestId: string,
    mode: 'saveHtml' | 'openBrowser' | 'copyHtml',
    articleHtml: string
  ): Promise<void> {
    this.pendingExports.delete(requestId);
    const cfg = getMarkDeckConfig();
    const fileName = path.basename(this.document.uri.fsPath || this.document.fileName);
    const distDir = path.join(this.extensionUri.fsPath, 'dist');

    if (mode === 'copyHtml') {
      await vscode.env.clipboard.writeText(articleHtml);
      vscode.window.setStatusBarMessage('MarkDeck: Rendered HTML copied to clipboard', 2500);
      return;
    }

    const fullHtml = buildSelfContainedHtml({
      title: fileName.replace(/\.[^.]+$/, ''),
      articleHtml,
      theme: this.theme,
      readingWidth: this.readingWidth,
      fontSize: this.fontSize,
      colorThemeKind: mode === 'openBrowser' ? 'light' : getColorThemeKind(),
      customCss: this.loadCustomCss(cfg),
      extensionDistDir: distDir,
      forPrint: mode === 'openBrowser',
    });

    if (mode === 'openBrowser') {
      const tmpPath = writeTempPrintHtml(fileName, fullHtml);
      await vscode.env.openExternal(vscode.Uri.file(tmpPath));
      vscode.window.setStatusBarMessage('MarkDeck: Opened print-ready HTML in browser', 3000);
      return;
    }

    const defaultUri = vscode.Uri.file(
      path.join(
        path.dirname(this.document.uri.fsPath),
        `${fileName.replace(/\.[^.]+$/, '')}.html`
      )
    );
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'HTML Document': ['html', 'htm'] },
      title: 'Export Self-Contained HTML',
    });
    if (!saveUri) {
      return;
    }
    fs.writeFileSync(saveUri.fsPath, fullHtml, 'utf8');
    vscode.window.setStatusBarMessage(`MarkDeck: Exported ${path.basename(saveUri.fsPath)}`, 3000);
  }

  private async handleSavePng(dataUrl: string, suggestedName: string): Promise<void> {
    const prefix = 'data:image/png;base64,';
    if (!dataUrl.startsWith(prefix)) {
      return;
    }
    const defaultUri = vscode.Uri.file(
      path.join(path.dirname(this.document.uri.fsPath), suggestedName)
    );
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'PNG Image': ['png'] },
      title: 'Save Mermaid Diagram as PNG',
    });
    if (!saveUri) {
      return;
    }
    const buffer = Buffer.from(dataUrl.slice(prefix.length), 'base64');
    fs.writeFileSync(saveUri.fsPath, buffer);
    vscode.window.setStatusBarMessage(`MarkDeck: Saved ${path.basename(saveUri.fsPath)}`, 3000);
  }

  private buildWebviewShell(cfg: MarkDeckConfig): string {
    const webview = this.panel.webview;
    const nonce = createNonce();
    const csp = buildWebviewCsp({
      cspSource: webview.cspSource,
      nonce,
      allowRemoteImages: cfg.allowRemoteImages,
      isWorkspaceTrusted: vscode.workspace.isTrusted,
      trustedIframeHosts: cfg.trustedIframeHosts,
    });

    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.css')
    );
    const katexCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'katex', 'katex.min.css')
    );
    const mermaidJsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'mermaid.min.js')
    );
    const clientJsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js')
    );

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>MarkDeck Preview</title>
  <link rel="stylesheet" href="${katexCssUri}">
  <link rel="stylesheet" href="${styleUri}">
  <style id="markdeckCustomCss"></style>
</head>
<body data-theme-preset="${this.theme}" data-reading-width="${this.readingWidth}" data-color-kind="${getColorThemeKind()}" style="--md-body-size: ${this.fontSize}px;">
  <div id="app" class="md-app">
    <header id="topbar" class="md-topbar">
      <div class="md-topbar-left">
        <button id="tocToggleBtn" type="button" class="md-btn" title="Toggle Table of Contents">
          <span>TOC</span>
          <span id="tocCount" class="md-badge-count" hidden>0</span>
        </button>
        <span id="fileName" class="md-filename">Markdown</span>
      </div>
      <div class="md-topbar-right">
        <button id="pinBtn" type="button" class="md-btn" title="Pin preview to this file">Pin</button>
        <button id="syncBtn" type="button" class="md-btn active" title="Toggle bidirectional scroll sync">Sync</button>
        <div class="md-dropdown">
          <button id="readerBtn" type="button" class="md-btn md-btn-aa" title="Reading settings (Font size, Theme, Width)" aria-haspopup="true" aria-expanded="false">Aa</button>
          <div id="readerPopover" class="md-dropdown-menu md-reader-popover" hidden>
            <div class="md-popover-section">
              <div class="md-popover-label">Font Size</div>
              <div class="md-fontsize-controls">
                <button id="fontDecBtn" type="button" class="md-seg-btn" title="Decrease font size (Cmd+-)">A-</button>
                <span id="fontSizeValue" class="md-fontsize-value">${this.fontSize}px</span>
                <button id="fontIncBtn" type="button" class="md-seg-btn" title="Increase font size (Cmd+=)">A+</button>
                <button id="fontResetBtn" type="button" class="md-seg-btn" title="Reset font size (Cmd+0)">Reset</button>
              </div>
            </div>
            <div class="md-popover-section">
              <div class="md-popover-label">Theme</div>
              <div class="md-segmented" id="themeSegmented" role="group" aria-label="Theme preset">
                <button type="button" class="md-seg-btn" data-theme-option="native">Native</button>
                <button type="button" class="md-seg-btn" data-theme-option="github">GitHub</button>
                <button type="button" class="md-seg-btn" data-theme-option="editorial">Editorial</button>
              </div>
            </div>
            <div class="md-popover-section">
              <div class="md-popover-label">Width</div>
              <div class="md-segmented" id="widthSegmented" role="group" aria-label="Reading width">
                <button type="button" class="md-seg-btn" data-width-option="normal">Normal</button>
                <button type="button" class="md-seg-btn" data-width-option="wide">Wide</button>
              </div>
            </div>
          </div>
        </div>
        <div class="md-dropdown">
          <button id="exportBtn" type="button" class="md-btn" title="Export options">Export</button>
          <div id="exportMenu" class="md-dropdown-menu" hidden>
            <button type="button" class="md-dropdown-item" data-export-mode="saveHtml">Export Self-Contained HTML</button>
            <button type="button" class="md-dropdown-item" data-export-mode="openBrowser">Open in Browser (Print / PDF)</button>
            <button type="button" class="md-dropdown-item" data-export-mode="copyHtml">Copy Rendered HTML</button>
          </div>
        </div>
      </div>
    </header>

    <div class="md-workspace">
      <aside id="tocDrawer" class="md-toc-drawer" hidden>
        <div class="md-toc-header">Contents</div>
        <ul id="tocList" class="md-toc-list"></ul>
        <div id="tocStats" class="md-toc-footer">0 words · 0 min read</div>
      </aside>
      <div id="scrollContainer" class="md-scroll-container">
        <div class="md-content-column">
          <div id="frontmatterHost" hidden></div>
          <article id="article" class="md-article"></article>
        </div>
      </div>
    </div>
  </div>

  <!-- Mermaid Fullscreen Lightbox -->
  <div id="mermaidLightbox" class="md-lightbox" hidden role="dialog" aria-modal="true" aria-label="Mermaid Diagram Viewer">
    <div class="md-lightbox-dialog">
      <div class="md-lightbox-bar">
        <span class="md-mermaid-label">Mermaid Diagram</span>
        <div class="md-lightbox-controls">
          <button id="lightboxZoomOutBtn" type="button" class="md-icon-btn" title="Zoom out">-</button>
          <span id="lightboxZoomLabel" class="md-zoom-label">100%</span>
          <button id="lightboxZoomInBtn" type="button" class="md-icon-btn" title="Zoom in">+</button>
          <button id="lightboxResetBtn" type="button" class="md-icon-btn" title="Reset zoom and pan">Reset</button>
          <button id="lightboxSourceBtn" type="button" class="md-icon-btn" title="Toggle Mermaid source">Source</button>
          <button id="lightboxCopySvgBtn" type="button" class="md-icon-btn" title="Copy SVG">Copy SVG</button>
          <button id="lightboxSavePngBtn" type="button" class="md-icon-btn" title="Save as PNG">Save PNG</button>
          <button id="lightboxCloseBtn" type="button" class="md-icon-btn" title="Close (Esc)">Close</button>
        </div>
      </div>
      <div id="lightboxViewport" class="md-lightbox-viewport">
        <div id="lightboxCanvas" class="md-lightbox-canvas"></div>
      </div>
      <pre id="lightboxSource" class="md-lightbox-source" hidden></pre>
    </div>
  </div>

  <div id="statusToast" class="md-toast" role="status" aria-live="polite"></div>

  <script nonce="${nonce}" src="${mermaidJsUri}"></script>
  <script nonce="${nonce}" src="${clientJsUri}"></script>
</body>
</html>`;
  }
}
