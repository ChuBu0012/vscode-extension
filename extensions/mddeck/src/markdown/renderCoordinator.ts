import * as fs from 'fs';
import * as path from 'path';
import { Worker } from 'worker_threads';
import type { Logger } from '../logger';
import type { RenderOptions, RenderResult } from '../types';
import { renderMarkdown } from './renderer';
import type { RenderWorkerRequest, RenderWorkerResponse } from './renderWorker';
import { rewriteLocalImageSources } from './security';

export const WORKER_THRESHOLD_BYTES = 50 * 1024; // 50 KB (~1,500 lines)

/**
 * Scales typing debounce smoothly with document size to keep the editor responsive.
 */
export function computeAdaptiveDebounceMs(charLength: number): number {
  if (charLength > 150_000) {
    return 500;
  }
  if (charLength > WORKER_THRESHOLD_BYTES) {
    return 350;
  }
  if (charLength > 20_000) {
    return 250;
  }
  return 150;
}

interface PendingJob {
  resolve: (result: RenderResult) => void;
  reject: (err: Error) => void;
}

/**
 * Renders Markdown synchronously for small/medium documents (< 50 KB, < 15ms) and
 * offloads large documents to a reusable Node `worker_threads` worker so the
 * VS Code Extension Host thread never blocks.
 */
export class MarkdownRenderCoordinator {
  private worker: Worker | null = null;
  private workerDisabled = false;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingJob>();

  constructor(
    private readonly workerScriptPath: string,
    private readonly logger?: Logger,
    private readonly workerThresholdBytes = WORKER_THRESHOLD_BYTES
  ) {}

  public async render(markdown: string, options: RenderOptions): Promise<RenderResult> {
    const byteLength = Buffer.byteLength(markdown, 'utf8');
    if (byteLength < this.workerThresholdBytes || this.workerDisabled) {
      return renderMarkdown(markdown, options);
    }

    const worker = this.ensureWorker();
    if (!worker) {
      return renderMarkdown(markdown, options);
    }

    try {
      const { resolveImageUri, ...serializableOptions } = options;
      const result = await this.dispatchToWorker(worker, markdown, serializableOptions);
      if (resolveImageUri) {
        return {
          ...result,
          html: rewriteLocalImageSources(result.html, resolveImageUri),
        };
      }
      return result;
    } catch (err) {
      this.logger?.warn(`Render worker failed; falling back to synchronous render: ${String(err)}`);
      return renderMarkdown(markdown, options);
    }
  }

  public dispose(): void {
    for (const [, job] of this.pending) {
      job.reject(new Error('RenderCoordinator disposed'));
    }
    this.pending.clear();
    if (this.worker) {
      void this.worker.terminate();
      this.worker = null;
    }
  }

  private ensureWorker(): Worker | null {
    if (this.worker) {
      return this.worker;
    }
    if (!fs.existsSync(this.workerScriptPath)) {
      this.workerDisabled = true;
      return null;
    }

    try {
      const worker = new Worker(this.workerScriptPath);
      worker.on('message', (msg: RenderWorkerResponse) => {
        const job = this.pending.get(msg.id);
        if (!job) {
          return;
        }
        this.pending.delete(msg.id);
        if (msg.error || !msg.result) {
          job.reject(new Error(msg.error || 'Worker returned empty render result'));
        } else {
          job.resolve(msg.result);
        }
      });
      worker.on('error', (err) => {
        this.logger?.warn(`Render worker error: ${String(err)}`);
        this.resetWorker(err);
      });
      worker.on('exit', (code) => {
        if (code !== 0) {
          this.resetWorker(new Error(`Render worker exited with code ${code}`));
        }
      });
      this.worker = worker;
      return worker;
    } catch (err) {
      this.logger?.warn(`Failed to spawn render worker: ${String(err)}`);
      this.workerDisabled = true;
      return null;
    }
  }

  private resetWorker(err: Error): void {
    this.worker = null;
    for (const [, job] of this.pending) {
      job.reject(err);
    }
    this.pending.clear();
  }

  private dispatchToWorker(
    worker: Worker,
    markdown: string,
    options: Omit<RenderOptions, 'resolveImageUri'>
  ): Promise<RenderResult> {
    const id = this.nextRequestId++;
    return new Promise<RenderResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const req: RenderWorkerRequest = { id, markdown, options };
      worker.postMessage(req);
    });
  }
}

export function resolveRenderWorkerPath(extensionFsPath: string): string {
  return path.join(extensionFsPath, 'dist', 'renderWorker.js');
}
