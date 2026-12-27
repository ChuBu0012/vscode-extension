import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  getColorThemeKind,
  getMDDeckConfig,
  normalizeFontSize,
  updateUserSetting,
} from '../config';
import { buildSelfContainedHtml, writeTempPrintHtml } from '../export/htmlExporter';
import type { Logger } from '../logger';
import { renderMarkdown } from '../markdown/renderer';
import { buildWebviewCsp, createNonce } from '../markdown/security';
import { toggleTaskLine } from '../markdown/taskListPlugin';
import type { MDDeckStateStore } from '../storage/stateStore';
import type {
  HostToWebviewMessage,
  MarkDeckConfig,
  SerializedPreviewState,
  WebviewToHostMessage,
} from '../types';

export interface PreviewPanelCallbacks {
  onDidDispose: (panel: MDDeckPreviewPanel) => void;
  onPinStateChanged: (panel: MDDeckPreviewPanel, pinned: boolean) => void;
}

export interface PreviewPanelInitOptions {
  existingPanel?: vscode.WebviewPanel;
  initialState?: Partial<SerializedPreviewState>;
}

function isDocumentReadOnly(doc: vscode.TextDocument): boolean {
  return doc.uri.scheme !== 'file' && doc.uri.scheme !== 'untitled';
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export class MDDeckPreviewPanel implements vscode.Disposable {
  public readonly panel: vscode.WebviewPanel;
  private document: vscode.TextDocument;
  private pinned: boolean;
  private scrollSync: boolean;
  private renderVersion = 0;
  private webviewReady = false;
  private pendingAnchor: string | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressEditorSyncUntil = 0;
  private cssWatcher: vscode.FileSystemWatcher | null = null;
  private watchedCssPath = '';
  private readonly localImageMap = new Map<string, string>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly pendingExports = new Map<
    string,
    { mode: 'saveHtml' | 'openBrowser' | 'copyHtml' }
  >();

  constructor(
    private readonly extensionUri: vscode.Uri,
    document: vscode.TextDocument,
    viewColumn: vscode.ViewColumn,
    private readonly stateStore: MDDeckStateStore,
    private readonly logger: Logger,
    private readonly callbacks: PreviewPanelCallbacks,
    init?: PreviewPanelInitOptions
  ) {
    this.document = document;
    const cfg = getMDDeckConfig();
    this.pinned = Boolean(init?.initialState?.pinned);
    this.scrollSync = init?.initialState?.scrollSync ?? cfg.scrollSync;

    if (init?.existingPanel) {
      this.panel = init.existingPanel;
      this.panel.title = this.formatTitle(document);
      this.panel.webview.options = {
        enableScripts: true,
        localResourceRoots: this.computeLocalResourceRoots(document),
      };
    } else {
      const preserveFocus = viewColumn === vscode.ViewColumn.Beside;
      this.panel = vscode.window.createWebviewPanel(
        'mddeck.preview',
        this.formatTitle(document),
        { viewColumn, preserveFocus },
        {
          enableScripts: true,
          enableFindWidget: true,
          retainContextWhenHidden: true,
          localResourceRoots: this.computeLocalResourceRoots(document),
        }
      );
    }

    this.panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'resources', 'icon.svg');
    this.panel.webview.html = this.buildWebviewShell(cfg);
    this.refreshCustomCssWatcher(cfg);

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

  public setDocument(document: vscode.TextDocument, anchor?: string | null): void {
    const changed = document.uri.toString() !== this.document.uri.toString();
    this.document = document;
    this.pendingAnchor = anchor ?? null;
    this.panel.title = this.formatTitle(document);
    if (changed) {
      this.panel.webview.options = {
        ...this.panel.webview.options,
        localResourceRoots: this.computeLocalResourceRoots(document),
      };
      this.refreshCustomCssWatcher(getMDDeckConfig());
    }
    void this.renderNow();
  }

  public scheduleRender(delayMs = 150): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.renderNow();
    }, delayMs);
  }

  public async renderNow(): Promise<void> {
    if (!this.webviewReady) {
      return;
    }

    const cfg = getMDDeckConfig();
    const isFileScheme = this.document.uri.scheme === 'file';
    const docDir = isFileScheme ? path.dirname(this.document.uri.fsPath) : null;
    const isReadOnly = isDocumentReadOnly(this.document);
    this.localImageMap.clear();

    const result = renderMarkdown(this.document.getText(), {
      isWorkspaceTrusted: vscode.workspace.isTrusted,
      trustedIframeHosts: cfg.trustedIframeHosts,
      allowRemoteImages: cfg.allowRemoteImages,
      isReadOnly,
      codeWordWrap: cfg.codeWordWrap,
      resolveImageUri: (rawSrc) => this.resolveLocalUri(rawSrc, docDir),
    });

    const customCss = await this.loadCustomCss(cfg);
    this.renderVersion += 1;
    const docUriStr = this.document.uri.toString();
    const fileState = this.stateStore.getFileState(docUriStr);
    const anchor = this.pendingAnchor;
    this.pendingAnchor = null;

    this.postMessage({
      type: 'render',
      payload: {
        documentUri: docUriStr,
        fileName: this.formatFileName(this.document),
        html: result.html,
        toc: result.toc,
        frontmatter: result.frontmatter,
        stats: result.stats,
        lineCount: result.lineCount,
        theme: cfg.theme,
        readingWidth: cfg.readingWidth,
        fontSize: cfg.fontSize,
        codeWordWrap: cfg.codeWordWrap,
        scrollSync: this.scrollSync,
        pinned: this.pinned,
        isReadOnly,
        tocOpen: Boolean(fileState?.tocOpen),
        restoreScrollTop:
          typeof fileState?.scrollTop === 'number' && Number.isFinite(fileState.scrollTop)
            ? fileState.scrollTop
            : null,
        pendingAnchor: anchor,
        showHeader: cfg.showHeader,
        colorThemeKind: getColorThemeKind(),
        isWorkspaceTrusted: vscode.workspace.isTrusted,
        trustedIframeHosts: cfg.trustedIframeHosts,
        customCss,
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

  public async handleEnvironmentChanged(rebuildShell: boolean): Promise<void> {
    const cfg = getMDDeckConfig();
    this.refreshCustomCssWatcher(cfg);

    if (rebuildShell) {
      this.webviewReady = false;
      this.panel.webview.html = this.buildWebviewShell(cfg);
      return;
    }

    const customCss = await this.loadCustomCss(cfg);
    this.postMessage({
      type: 'updateState',
      payload: {
        theme: cfg.theme,
        readingWidth: cfg.readingWidth,
        fontSize: cfg.fontSize,
        codeWordWrap: cfg.codeWordWrap,
        showHeader: cfg.showHeader,
        colorThemeKind: getColorThemeKind(),
        customCss,
      },
    });
  }

  public dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.disposeCssWatcher();
    this.panel.dispose();
  }

  private handleDispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.disposeCssWatcher();
    while (this.disposables.length > 0) {
      this.disposables.pop()?.dispose();
    }
    this.callbacks.onDidDispose(this);
  }

  private formatFileName(doc: vscode.TextDocument): string {
    if (doc.uri.scheme === 'untitled') {
      return path.basename(doc.fileName || 'Untitled.md');
    }
    return path.basename(doc.uri.fsPath || doc.fileName || 'Markdown');
  }

  private formatTitle(doc: vscode.TextDocument): string {
    const base = this.formatFileName(doc);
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

  private resolveDefaultExportDir(): string {
    if (this.document.uri.scheme === 'file') {
      return path.dirname(this.document.uri.fsPath);
    }
    const firstWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    return firstWorkspace ?? os.homedir();
  }

  private resolveCustomCssPath(cfg: MarkDeckConfig): string | null {
    if (!cfg.customCssPath) {
      return null;
    }
    if (path.isAbsolute(cfg.customCssPath)) {
      return cfg.customCssPath;
    }
    const wsFolder = vscode.workspace.getWorkspaceFolder(this.document.uri);
    if (wsFolder) {
      return path.resolve(wsFolder.uri.fsPath, cfg.customCssPath);
    }
    if (this.document.uri.scheme === 'file') {
      return path.resolve(path.dirname(this.document.uri.fsPath), cfg.customCssPath);
    }
    const fallbackWs = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    return fallbackWs ? path.resolve(fallbackWs, cfg.customCssPath) : null;
  }

  private disposeCssWatcher(): void {
    this.cssWatcher?.dispose();
    this.cssWatcher = null;
    this.watchedCssPath = '';
  }

  private refreshCustomCssWatcher(cfg: MarkDeckConfig): void {
    const resolved = this.resolveCustomCssPath(cfg) ?? '';
    if (resolved === this.watchedCssPath) {
      return;
    }
    this.disposeCssWatcher();
    if (!resolved) {
      return;
    }

    try {
      const pattern = new vscode.RelativePattern(
        vscode.Uri.file(path.dirname(resolved)),
        path.basename(resolved)
      );
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      const onCssChange = () => void this.handleEnvironmentChanged(false);
      watcher.onDidChange(onCssChange);
      watcher.onDidCreate(onCssChange);
      watcher.onDidDelete(onCssChange);
      this.cssWatcher = watcher;
      this.watchedCssPath = resolved;
    } catch (err) {
      this.logger.warn(`Failed to watch customCssPath "${resolved}": ${String(err)}`);
    }
  }

  private resolveLocalUri(rawSrc: string, docDir: string | null): string {
    try {
      const cleaned = decodeURIComponent(rawSrc.split('#')[0].split('?')[0]);
      let absPath: string | null = null;
      if (path.isAbsolute(cleaned)) {
        const wsFolder = vscode.workspace.getWorkspaceFolder(this.document.uri);
        absPath = wsFolder ? path.join(wsFolder.uri.fsPath, cleaned) : cleaned;
      } else if (docDir) {
        absPath = path.resolve(docDir, cleaned);
      } else {
        const firstWs = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (firstWs) {
          absPath = path.resolve(firstWs, cleaned);
        }
      }

      if (!absPath) {
        return rawSrc;
      }

      const webviewUri = this.panel.webview.asWebviewUri(vscode.Uri.file(absPath)).toString();
      this.localImageMap.set(webviewUri, absPath);
      return webviewUri;
    } catch (err) {
      this.logger.warn(`Failed to resolve local image "${rawSrc}": ${String(err)}`);
      return rawSrc;
    }
  }

  private async loadCustomCss(cfg: MarkDeckConfig): Promise<string> {
    const chunks: string[] = [];
    const resolved = this.resolveCustomCssPath(cfg);
    if (resolved) {
      try {
        const stat = await fs.stat(resolved);
        if (stat.isFile()) {
          chunks.push(await fs.readFile(resolved, 'utf8'));
        }
      } catch (err) {
        this.logger.warn(`Could not read customCssPath "${resolved}": ${String(err)}`);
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
    try {
      switch (msg.type) {
        case 'ready': {
          this.webviewReady = true;
          await this.renderNow();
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
          const editor = await this.revealSourceEditor();
          const safeLine = Math.max(0, Math.min(msg.line, editor.document.lineCount - 1));
          const pos = new vscode.Position(safeLine, 0);
          editor.selection = new vscode.Selection(pos, pos);
          editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
          break;
        }

        case 'openSource': {
          await this.revealSourceEditor();
          break;
        }

        case 'toggleTask': {
          if (isDocumentReadOnly(this.document)) {
            return;
          }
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
          await updateUserSetting('theme', msg.theme);
          break;
        }

        case 'setReadingWidth': {
          await updateUserSetting('readingWidth', msg.width);
          break;
        }

        case 'setFontSize': {
          await updateUserSetting('fontSize', normalizeFontSize(msg.fontSize));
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
    } catch (err) {
      this.logger.error(`Error handling webview message "${msg.type}"`, err);
    }
  }

  private findMatchingEditor(): vscode.TextEditor | undefined {
    const targetUri = this.document.uri.toString();
    return vscode.window.visibleTextEditors.find(
      (editor) => editor.document.uri.toString() === targetUri
    );
  }

  private async revealSourceEditor(): Promise<vscode.TextEditor> {
    const existing = this.findMatchingEditor();
    if (existing) {
      return vscode.window.showTextDocument(existing.document, {
        viewColumn: existing.viewColumn,
        preserveFocus: false,
      });
    }
    return vscode.window.showTextDocument(this.document, {
      viewColumn: vscode.ViewColumn.One,
      preserveFocus: false,
    });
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

    const hashIdx = trimmed.indexOf('#');
    const rawPath = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const rawAnchor = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';

    if (!rawPath) {
      if (rawAnchor) {
        this.postMessage({ type: 'scrollToAnchor', anchor: rawAnchor });
      }
      return;
    }

    const baseDir = this.resolveDefaultExportDir();
    const targetPath = path.isAbsolute(rawPath)
      ? rawPath
      : path.resolve(baseDir, decodeURIComponent(rawPath));

    if (!(await fileExists(targetPath))) {
      this.logger.warn(`Relative link target not found: ${targetPath}`);
      vscode.window.setStatusBarMessage(`MDDeck: File not found (${rawPath})`, 3000);
      return;
    }

    const targetUri = vscode.Uri.file(targetPath);
    const doc = await vscode.workspace.openTextDocument(targetUri);
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One });
    if (!this.pinned && doc.languageId === 'markdown') {
      this.setDocument(doc, rawAnchor || null);
    }
  }

  private async handleExportSnapshot(
    requestId: string,
    mode: 'saveHtml' | 'openBrowser' | 'copyHtml',
    articleHtml: string
  ): Promise<void> {
    this.pendingExports.delete(requestId);
    const cfg = getMDDeckConfig();
    const fileName = this.formatFileName(this.document);
    const distDir = path.join(this.extensionUri.fsPath, 'dist');

    if (mode === 'copyHtml') {
      await vscode.env.clipboard.writeText(articleHtml);
      vscode.window.setStatusBarMessage('MDDeck: Rendered HTML copied to clipboard', 2500);
      return;
    }

    const fullHtml = await buildSelfContainedHtml({
      title: fileName.replace(/\.[^.]+$/, ''),
      articleHtml,
      theme: cfg.theme,
      readingWidth: cfg.readingWidth,
      fontSize: cfg.fontSize,
      colorThemeKind: mode === 'openBrowser' ? 'light' : getColorThemeKind(),
      customCss: await this.loadCustomCss(cfg),
      extensionDistDir: distDir,
      forPrint: mode === 'openBrowser',
      localImageMap: this.localImageMap,
      logger: this.logger,
    });

    if (mode === 'openBrowser') {
      const tmpPath = await writeTempPrintHtml(fileName, fullHtml);
      await vscode.env.openExternal(vscode.Uri.file(tmpPath));
      vscode.window.setStatusBarMessage('MDDeck: Opened print-ready HTML in browser', 3000);
      return;
    }

    const defaultUri = vscode.Uri.file(
      path.join(this.resolveDefaultExportDir(), `${fileName.replace(/\.[^.]+$/, '')}.html`)
    );
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'HTML Document': ['html', 'htm'] },
      title: 'Export Self-Contained HTML',
    });
    if (!saveUri) {
      return;
    }
    await fs.writeFile(saveUri.fsPath, fullHtml, 'utf8');
    vscode.window.setStatusBarMessage(`MDDeck: Exported ${path.basename(saveUri.fsPath)}`, 3000);
  }

  private async handleSavePng(dataUrl: string, suggestedName: string): Promise<void> {
    const prefix = 'data:image/png;base64,';
    if (!dataUrl.startsWith(prefix)) {
      return;
    }
    const defaultUri = vscode.Uri.file(path.join(this.resolveDefaultExportDir(), suggestedName));
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'PNG Image': ['png'] },
      title: 'Save Mermaid Diagram as PNG',
    });
    if (!saveUri) {
      return;
    }
    const buffer = Buffer.from(dataUrl.slice(prefix.length), 'base64');
    await fs.writeFile(saveUri.fsPath, buffer);
    vscode.window.setStatusBarMessage(`MDDeck: Saved ${path.basename(saveUri.fsPath)}`, 3000);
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
  <title>MDDeck Preview</title>
  <link rel="stylesheet" href="${katexCssUri}">
  <link rel="stylesheet" href="${styleUri}">
  <style id="mddeckCustomCss"></style>
</head>
<body data-theme-preset="${cfg.theme}" data-reading-width="${cfg.readingWidth}" data-color-kind="${getColorThemeKind()}" style="--md-body-size: ${cfg.fontSize}px;">
  <div id="app" class="md-app">
    <header id="topbar" class="md-topbar">
      <div class="md-topbar-left">
        <button id="tocToggleBtn" type="button" class="md-btn" title="Toggle Table of Contents" aria-expanded="false">
          <span>TOC</span>
          <span id="tocCount" class="md-badge-count" hidden>0</span>
        </button>
        <span id="fileName" class="md-filename">Markdown</span>
        <button id="sourceBtn" type="button" class="md-btn md-btn-source" title="Open source Markdown file">Source</button>
      </div>
      <div class="md-topbar-right">
        <button id="pinBtn" type="button" class="md-btn" title="Pin preview to this file" aria-pressed="false">Pin</button>
        <button id="syncBtn" type="button" class="md-btn active" title="Toggle bidirectional scroll sync" aria-pressed="true">Sync</button>
        <div class="md-dropdown">
          <button id="readerBtn" type="button" class="md-btn md-btn-aa" title="Reading settings (Font size, Theme, Width)" aria-haspopup="true" aria-expanded="false">Aa</button>
          <div id="readerPopover" class="md-dropdown-menu md-reader-popover" hidden>
            <div class="md-popover-section">
              <div class="md-popover-label">Font Size</div>
              <div class="md-fontsize-controls">
                <button id="fontDecBtn" type="button" class="md-seg-btn" title="Decrease font size (Cmd+-)">A-</button>
                <span id="fontSizeValue" class="md-fontsize-value">${cfg.fontSize}px</span>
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
          <button id="exportBtn" type="button" class="md-btn" title="Export options" aria-haspopup="true" aria-expanded="false">Export</button>
          <div id="exportMenu" class="md-dropdown-menu" hidden>
            <button type="button" class="md-dropdown-item" data-export-mode="saveHtml">Export Self-Contained HTML</button>
            <button type="button" class="md-dropdown-item" data-export-mode="openBrowser">Open in Browser (Print / PDF)</button>
            <button type="button" class="md-dropdown-item" data-export-mode="copyRichText">Copy as Rich Text</button>
            <button type="button" class="md-dropdown-item" data-export-mode="copyHtml">Copy Rendered HTML</button>
          </div>
        </div>
      </div>
    </header>

    <div class="md-workspace">
      <aside id="tocDrawer" class="md-toc-drawer" hidden aria-label="Table of Contents">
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

  <!-- Unified Lightbox (Mermaid SVG + Markdown Images) -->
  <div id="mermaidLightbox" class="md-lightbox" hidden role="dialog" aria-modal="true" aria-label="Media Viewer">
    <div class="md-lightbox-dialog">
      <div class="md-lightbox-bar">
        <span id="lightboxTitle" class="md-mermaid-label">Mermaid Diagram</span>
        <div class="md-lightbox-controls">
          <button id="lightboxZoomOutBtn" type="button" class="md-icon-btn" title="Zoom out (-)">-</button>
          <span id="lightboxZoomLabel" class="md-zoom-label">100%</span>
          <button id="lightboxZoomInBtn" type="button" class="md-icon-btn" title="Zoom in (+)">+</button>
          <button id="lightboxResetBtn" type="button" class="md-icon-btn" title="Reset zoom and pan (0)">Reset</button>
          <button id="lightboxSourceBtn" type="button" class="md-icon-btn" title="Toggle Mermaid source (S)">Source</button>
          <button id="lightboxCopySvgBtn" type="button" class="md-icon-btn" title="Copy SVG">Copy SVG</button>
          <button id="lightboxSavePngBtn" type="button" class="md-icon-btn" title="Save as PNG">Save PNG</button>
          <button id="lightboxCloseBtn" type="button" class="md-icon-btn" title="Close (Esc)">Close</button>
        </div>
      </div>
      <div id="lightboxViewport" class="md-lightbox-viewport">
        <div id="lightboxCanvas" class="md-lightbox-canvas"></div>
      </div>
      <pre id="lightboxSource" class="md-lightbox-source" hidden></pre>
      <div id="lightboxCaption" class="md-lightbox-caption" hidden></div>
    </div>
  </div>

  <div id="statusToast" class="md-toast" role="status" aria-live="polite"></div>

  <script nonce="${nonce}" src="${mermaidJsUri}"></script>
  <script nonce="${nonce}" src="${clientJsUri}"></script>
</body>
</html>`;
  }
}
