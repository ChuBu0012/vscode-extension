import * as vscode from 'vscode';
import { MarkDeckPreviewManager } from './preview/previewManager';
import { MarkDeckStateStore } from './storage/stateStore';

export function activate(context: vscode.ExtensionContext): void {
  const stateStore = new MarkDeckStateStore(context.globalState, context.workspaceState);
  const manager = new MarkDeckPreviewManager(context.extensionUri, stateStore);

  context.subscriptions.push(
    manager,
    vscode.commands.registerCommand('markdeck.openPreviewToSide', (uri?: vscode.Uri) => {
      void manager.openPreview(vscode.ViewColumn.Beside, uri);
    }),
    vscode.commands.registerCommand('markdeck.openPreview', (uri?: vscode.Uri) => {
      void manager.openPreview(vscode.ViewColumn.Active, uri);
    }),
    vscode.commands.registerCommand('markdeck.togglePin', () => {
      manager.togglePinActive();
    }),
    vscode.commands.registerCommand('markdeck.toggleToc', () => {
      manager.toggleTocActive();
    }),
    vscode.commands.registerCommand('markdeck.exportHtml', () => {
      manager.exportActive('saveHtml');
    }),
    vscode.commands.registerCommand('markdeck.openInBrowser', () => {
      manager.exportActive('openBrowser');
    }),
    vscode.commands.registerCommand('markdeck.copyHtml', () => {
      manager.exportActive('copyHtml');
    })
  );
}

export function deactivate(): void {
  // All disposables are cleaned up via context.subscriptions
}
