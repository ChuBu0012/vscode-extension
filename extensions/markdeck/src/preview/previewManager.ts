import * as vscode from 'vscode';
import { getMarkDeckConfig } from '../config';
import type { MarkDeckStateStore } from '../storage/stateStore';
import { MarkDeckPreviewPanel } from './previewPanel';

export class MarkDeckPreviewManager implements vscode.Disposable {
  private activePanel: MarkDeckPreviewPanel | null = null;
  private readonly pinnedPanels = new Set<MarkDeckPreviewPanel>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly stateStore: MarkDeckStateStore
  ) {
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => this.handleActiveEditorChange(editor)),
      vscode.workspace.onDidChangeTextDocument((event) => this.handleDocumentChange(event)),
      vscode.workspace.onDidSaveTextDocument((doc) => this.handleDocumentSave(doc)),
      vscode.window.onDidChangeTextEditorVisibleRanges((event) =>
        this.handleEditorScroll(event)
      ),
      vscode.window.onDidChangeActiveColorTheme(() => this.broadcastEnvChange(false)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('markdeck')) {
          const cspAffected =
            event.affectsConfiguration('markdeck.allowRemoteImages') ||
            event.affectsConfiguration('markdeck.trustedIframeHosts');
          this.broadcastEnvChange(cspAffected);
        }
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.broadcastEnvChange(true))
    );
  }

  public async openPreview(viewColumn: vscode.ViewColumn, targetUri?: vscode.Uri): Promise<void> {
    let doc: vscode.TextDocument | undefined;

    if (targetUri instanceof vscode.Uri) {
      doc = await vscode.workspace.openTextDocument(targetUri);
    } else {
      const editor = vscode.window.activeTextEditor;
      if (editor && editor.document.languageId === 'markdown') {
        doc = editor.document;
      }
    }

    if (!doc) {
      vscode.window.setStatusBarMessage('MarkDeck: Open a Markdown file to preview', 3000);
      return;
    }

    // If an unpinned active panel already exists, reuse and reveal it
    if (this.activePanel) {
      this.activePanel.setDocument(doc);
      this.activePanel.reveal(viewColumn);
      return;
    }

    const created = new MarkDeckPreviewPanel(
      this.extensionUri,
      doc,
      viewColumn,
      this.stateStore,
      {
        onDidDispose: (panel) => this.handlePanelDisposed(panel),
        onPinStateChanged: (panel, pinned) => this.handlePinChanged(panel, pinned),
      }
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
      vscode.window.setStatusBarMessage('MarkDeck: No active preview panel to export', 3000);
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
  }

  private getAllPanels(): MarkDeckPreviewPanel[] {
    const list: MarkDeckPreviewPanel[] = [];
    if (this.activePanel) {
      list.push(this.activePanel);
    }
    for (const panel of this.pinnedPanels) {
      list.push(panel);
    }
    return list;
  }

  private getFocusedOrActivePanel(): MarkDeckPreviewPanel | null {
    for (const panel of this.getAllPanels()) {
      if (panel.isActive) {
        return panel;
      }
    }
    return this.activePanel ?? this.pinnedPanels.values().next().value ?? null;
  }

  private handlePanelDisposed(panel: MarkDeckPreviewPanel): void {
    if (this.activePanel === panel) {
      this.activePanel = null;
    }
    this.pinnedPanels.delete(panel);
  }

  private handlePinChanged(panel: MarkDeckPreviewPanel, pinned: boolean): void {
    if (pinned) {
      if (this.activePanel === panel) {
        this.activePanel = null;
      }
      this.pinnedPanels.add(panel);
    } else {
      this.pinnedPanels.delete(panel);
      if (this.activePanel && this.activePanel !== panel) {
        // Keep previous active panel pinned or replace active slot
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

    const cfg = getMarkDeckConfig();
    if (cfg.autoOpen) {
      this.openPreview(vscode.ViewColumn.Beside);
    }
  }

  private handleDocumentChange(event: vscode.TextDocumentChangeEvent): void {
    if (event.document.languageId !== 'markdown' || event.contentChanges.length === 0) {
      return;
    }
    const uriStr = event.document.uri.toString();
    for (const panel of this.getAllPanels()) {
      if (panel.documentUri.toString() === uriStr) {
        panel.scheduleRender(150);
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
        panel.renderNow();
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
      panel.handleEnvironmentChanged(rebuildShell);
    }
  }
}
