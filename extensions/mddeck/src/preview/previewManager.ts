import * as vscode from 'vscode';
import { getMDDeckConfig } from '../config';
import { cleanupTempPrintFiles } from '../export/htmlExporter';
import type { Logger } from '../logger';
import {
  MarkdownRenderCoordinator,
  resolveRenderWorkerPath,
} from '../markdown/renderCoordinator';
import type { MDDeckStateStore } from '../storage/stateStore';
import type { SerializedPreviewState } from '../types';
import { MDDeckPreviewPanel } from './previewPanel';

export class MDDeckPreviewManager implements vscode.WebviewPanelSerializer, vscode.Disposable {
  private activePanel: MDDeckPreviewPanel | null = null;
  private readonly pinnedPanels = new Set<MDDeckPreviewPanel>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly renderCoordinator: MarkdownRenderCoordinator;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly stateStore: MDDeckStateStore,
    private readonly logger: Logger
  ) {
    this.renderCoordinator = new MarkdownRenderCoordinator(
      resolveRenderWorkerPath(extensionUri.fsPath),
      logger
    );
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => this.handleActiveEditorChange(editor)),
      vscode.workspace.onDidChangeTextDocument((event) => this.handleDocumentChange(event)),
      vscode.workspace.onDidSaveTextDocument((doc) => this.handleDocumentSave(doc)),
      vscode.window.onDidChangeTextEditorVisibleRanges((event) =>
        this.handleEditorScroll(event)
      ),
      vscode.window.onDidChangeActiveColorTheme(() => this.broadcastEnvChange(false)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('mddeck')) {
          const cspAffected =
            event.affectsConfiguration('mddeck.allowRemoteImages') ||
            event.affectsConfiguration('mddeck.trustedIframeHosts');
          this.broadcastEnvChange(cspAffected);
        }
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.broadcastEnvChange(true))
    );
  }

  public async deserializeWebviewPanel(
    webviewPanel: vscode.WebviewPanel,
    state: unknown
  ): Promise<void> {
    const parsed = this.parseSerializedState(state);
    if (!parsed?.documentUri) {
      this.logger.warn('Could not restore preview panel: missing serialized documentUri');
      webviewPanel.dispose();
      return;
    }

    try {
      const targetUri = vscode.Uri.parse(parsed.documentUri);
      const doc = await vscode.workspace.openTextDocument(targetUri);
      const restored = new MDDeckPreviewPanel(
        this.extensionUri,
        doc,
        webviewPanel.viewColumn ?? vscode.ViewColumn.Active,
        this.stateStore,
        this.logger,
        {
          onDidDispose: (panel) => this.handlePanelDisposed(panel),
          onPinStateChanged: (panel, pinned) => this.handlePinChanged(panel, pinned),
        },
        {
          existingPanel: webviewPanel,
          initialState: parsed,
        },
        this.renderCoordinator
      );

      if (restored.isPinned || this.activePanel !== null) {
        this.pinnedPanels.add(restored);
      } else {
        this.activePanel = restored;
      }
      this.logger.info(`Restored preview panel for ${parsed.documentUri}`);
    } catch (err) {
      this.logger.warn(
        `Skipped restoring preview for missing/unreadable document "${parsed.documentUri}": ${String(err)}`
      );
      webviewPanel.dispose();
    }
  }

  public async openPreview(viewColumn: vscode.ViewColumn, targetUri?: vscode.Uri): Promise<void> {
    let doc: vscode.TextDocument | undefined;

    if (targetUri instanceof vscode.Uri) {
      try {
        doc = await vscode.workspace.openTextDocument(targetUri);
      } catch (err) {
        this.logger.error(`Failed to open document ${targetUri.toString()}`, err);
        vscode.window.setStatusBarMessage('MDDeck: Unable to open target file', 3000);
        return;
      }
    } else {
      const editor = vscode.window.activeTextEditor;
      if (editor && editor.document.languageId === 'markdown') {
        doc = editor.document;
      }
    }

    if (!doc) {
      vscode.window.setStatusBarMessage('MDDeck: Open a Markdown file to preview', 3000);
      return;
    }

    if (this.activePanel) {
      this.activePanel.setDocument(doc);
      this.activePanel.reveal(viewColumn);
      return;
    }

    const created = new MDDeckPreviewPanel(
      this.extensionUri,
      doc,
      viewColumn,
      this.stateStore,
      this.logger,
      {
        onDidDispose: (panel) => this.handlePanelDisposed(panel),
        onPinStateChanged: (panel, pinned) => this.handlePinChanged(panel, pinned),
      },
      undefined,
      this.renderCoordinator
    );
    this.activePanel = created;
  }

  public togglePinActive(): void {
    const target = this.getFocusedOrActivePanel();
    target?.togglePin();
  }

  public toggleTocActive(): void {
    const target = this.getFocusedOrActivePanel();
    target?.toggleToc();
  }

  public exportActive(mode: 'saveHtml' | 'openBrowser' | 'copyHtml'): void {
    const target = this.getFocusedOrActivePanel();
    if (!target) {
      vscode.window.setStatusBarMessage('MDDeck: No active preview panel to export', 3000);
      return;
    }
    target.requestExport(mode);
  }

  public dispose(): void {
    this.activePanel?.dispose();
    this.activePanel = null;
    for (const panel of Array.from(this.pinnedPanels)) {
      panel.dispose();
    }
    this.pinnedPanels.clear();
    while (this.disposables.length > 0) {
      this.disposables.pop()?.dispose();
    }
    this.renderCoordinator.dispose();
    void cleanupTempPrintFiles();
  }

  private parseSerializedState(state: unknown): Partial<SerializedPreviewState> | null {
    if (!state || typeof state !== 'object') {
      return null;
    }
    const obj = state as Record<string, unknown>;
    return {
      documentUri: typeof obj.documentUri === 'string' ? obj.documentUri : undefined,
      pinned: typeof obj.pinned === 'boolean' ? obj.pinned : false,
      scrollSync: typeof obj.scrollSync === 'boolean' ? obj.scrollSync : undefined,
    };
  }

  private getAllPanels(): MDDeckPreviewPanel[] {
    const list: MDDeckPreviewPanel[] = [];
    if (this.activePanel) {
      list.push(this.activePanel);
    }
    for (const panel of this.pinnedPanels) {
      list.push(panel);
    }
    return list;
  }

  private getFocusedOrActivePanel(): MDDeckPreviewPanel | null {
    for (const panel of this.getAllPanels()) {
      if (panel.isActive) {
        return panel;
      }
    }
    return this.activePanel ?? this.pinnedPanels.values().next().value ?? null;
  }

  private handlePanelDisposed(panel: MDDeckPreviewPanel): void {
    if (this.activePanel === panel) {
      this.activePanel = null;
    }
    this.pinnedPanels.delete(panel);
  }

  private handlePinChanged(panel: MDDeckPreviewPanel, pinned: boolean): void {
    if (pinned) {
      if (this.activePanel === panel) {
        this.activePanel = null;
      }
      this.pinnedPanels.add(panel);
    } else {
      this.pinnedPanels.delete(panel);
      if (this.activePanel && this.activePanel !== panel) {
        this.activePanel.dispose();
      }
      this.activePanel = panel;
    }
  }

  private handleActiveEditorChange(editor: vscode.TextEditor | undefined): void {
    if (!editor || editor.document.languageId !== 'markdown') {
      return;
    }

    if (this.activePanel) {
      this.activePanel.setDocument(editor.document);
      return;
    }

    const cfg = getMDDeckConfig();
    if (cfg.autoOpen) {
      void this.openPreview(vscode.ViewColumn.Beside);
    }
  }

  private handleDocumentChange(event: vscode.TextDocumentChangeEvent): void {
    if (event.document.languageId !== 'markdown' || event.contentChanges.length === 0) {
      return;
    }
    const uriStr = event.document.uri.toString();
    for (const panel of this.getAllPanels()) {
      if (panel.documentUri.toString() === uriStr) {
        panel.scheduleRender();
      }
    }
  }

  private handleDocumentSave(doc: vscode.TextDocument): void {
    if (doc.languageId !== 'markdown') {
      return;
    }
    const uriStr = doc.uri.toString();
    for (const panel of this.getAllPanels()) {
      if (panel.documentUri.toString() === uriStr) {
        void panel.renderNow();
      }
    }
  }

  private handleEditorScroll(event: vscode.TextEditorVisibleRangesChangeEvent): void {
    if (event.textEditor.document.languageId !== 'markdown') {
      return;
    }
    const topLine = event.visibleRanges[0]?.start.line;
    if (topLine === undefined) {
      return;
    }
    const uriStr = event.textEditor.document.uri.toString();
    for (const panel of this.getAllPanels()) {
      if (panel.documentUri.toString() === uriStr) {
        panel.syncScrollFromEditor(topLine);
      }
    }
  }

  private broadcastEnvChange(rebuildShell: boolean): void {
    for (const panel of this.getAllPanels()) {
      void panel.handleEnvironmentChanged(rebuildShell);
    }
  }
}
