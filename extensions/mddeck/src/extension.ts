import * as vscode from 'vscode';
import { MDDeckLogger } from './logger';
import { MDDeckPreviewManager } from './preview/previewManager';
import { MDDeckStateStore } from './storage/stateStore';

export function activate(context: vscode.ExtensionContext): void {
  const logger = new MDDeckLogger();
  const stateStore = new MDDeckStateStore(context.workspaceState);
  const manager = new MDDeckPreviewManager(context.extensionUri, stateStore, logger);

  context.subscriptions.push(
    logger,
    manager,
    vscode.window.registerWebviewPanelSerializer('mddeck.preview', manager),
    vscode.commands.registerCommand('mddeck.openPreviewToSide', (uri?: vscode.Uri) => {
      void manager.openPreview(vscode.ViewColumn.Beside, uri);
    }),
    vscode.commands.registerCommand('mddeck.openPreview', (uri?: vscode.Uri) => {
      void manager.openPreview(vscode.ViewColumn.Active, uri);
    }),
    vscode.commands.registerCommand('mddeck.togglePin', () => {
      manager.togglePinActive();
    }),
    vscode.commands.registerCommand('mddeck.toggleToc', () => {
      manager.toggleTocActive();
    }),
    vscode.commands.registerCommand('mddeck.exportHtml', () => {
      manager.exportActive('saveHtml');
    }),
    vscode.commands.registerCommand('mddeck.openInBrowser', () => {
      manager.exportActive('openBrowser');
    }),
    vscode.commands.registerCommand('mddeck.copyHtml', () => {
      manager.exportActive('copyHtml');
    })
  );
}

export function deactivate(): void {
  // All disposables are cleaned up via context.subscriptions
}
