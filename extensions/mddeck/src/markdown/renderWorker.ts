import { parentPort } from 'worker_threads';
import type { RenderOptions, RenderResult } from '../types';
import { renderMarkdown } from './renderer';

export interface RenderWorkerRequest {
  id: number;
  markdown: string;
  options: Omit<RenderOptions, 'resolveImageUri'>;
}

export interface RenderWorkerResponse {
  id: number;
  result?: RenderResult;
  error?: string;
}

if (parentPort) {
  parentPort.on('message', (req: RenderWorkerRequest) => {
    try {
      const result = renderMarkdown(req.markdown, req.options);
      const response: RenderWorkerResponse = { id: req.id, result };
      parentPort?.postMessage(response);
    } catch (err) {
      const response: RenderWorkerResponse = {
        id: req.id,
        error: err instanceof Error ? err.message : String(err),
      };
      parentPort?.postMessage(response);
    }
  });
}
