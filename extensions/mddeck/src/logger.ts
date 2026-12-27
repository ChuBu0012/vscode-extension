import * as vscode from 'vscode';

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, err?: unknown): void;
}

export class MDDeckLogger implements Logger, vscode.Disposable {
  private readonly channel: vscode.OutputChannel;

  constructor() {
    this.channel = vscode.window.createOutputChannel('MDDeck');
  }

  public info(message: string): void {
    this.channel.appendLine(`[${this.timestamp()}] [INFO] ${message}`);
  }

  public warn(message: string): void {
    this.channel.appendLine(`[${this.timestamp()}] [WARN] ${message}`);
  }

  public error(message: string, err?: unknown): void {
    const detail = err instanceof Error ? err.stack ?? err.message : err ? String(err) : '';
    this.channel.appendLine(
      `[${this.timestamp()}] [ERROR] ${message}${detail ? `\n${detail}` : ''}`
    );
  }

  public dispose(): void {
    this.channel.dispose();
  }

  private timestamp(): string {
    return new Date().toISOString();
  }
}
