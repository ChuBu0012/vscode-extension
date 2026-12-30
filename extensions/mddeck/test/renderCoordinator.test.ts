import { describe, expect, it } from 'bun:test';
import * as path from 'path';
import {
  MarkdownRenderCoordinator,
  computeAdaptiveDebounceMs,
  resolveRenderWorkerPath,
} from '../src/markdown/renderCoordinator';

describe('MarkdownRenderCoordinator & adaptive debounce', () => {
  it('scales debounce delay smoothly by document character length', () => {
    expect(computeAdaptiveDebounceMs(1000)).toBe(150);
    expect(computeAdaptiveDebounceMs(25_000)).toBe(250);
    expect(computeAdaptiveDebounceMs(80_000)).toBe(350);
    expect(computeAdaptiveDebounceMs(200_000)).toBe(500);
  });

  it('renders small docs synchronously and offloads large docs to worker_threads with image URI rewriting', async () => {
    const extRoot = path.resolve(__dirname, '..');
    const workerPath = resolveRenderWorkerPath(extRoot);
    // Use small threshold (100 bytes) to exercise real compiled worker_threads path
    const coordinator = new MarkdownRenderCoordinator(workerPath, undefined, 100);
    try {
      const smallRes = await coordinator.render('# Small', {
        isWorkspaceTrusted: true,
        trustedIframeHosts: [],
        allowRemoteImages: true,
      });
      expect(smallRes.html).toContain('Small');

      const largeMd = [
        '# Worker Heading',
        '',
        '![Diagram](./images/arch.png)',
        '',
        '```dockerfile',
        'FROM oven/bun:1',
        'WORKDIR /app',
        '```',
        '',
        'Lorem ipsum dolor sit amet. '.repeat(20),
      ].join('\n');

      const workerRes = await coordinator.render(largeMd, {
        isWorkspaceTrusted: true,
        trustedIframeHosts: [],
        allowRemoteImages: true,
        resolveImageUri: (raw) => `vscode-webview://resolved/${raw.replace(/^\.\//, '')}`,
      });
      expect(workerRes.html).toContain('Worker Heading');
      expect(workerRes.html).toContain('vscode-webview://resolved/images/arch.png');
      expect(workerRes.html).toContain('language-dockerfile');
      expect(workerRes.toc).toHaveLength(1);
    } finally {
      coordinator.dispose();
    }
  });

  it('falls back gracefully to synchronous render when worker script path is absent', async () => {
    const coordinator = new MarkdownRenderCoordinator('/nonexistent/renderWorker.js', undefined, 1);
    try {
      const res = await coordinator.render('# Fallback Title\n\nParagraph text', {
        isWorkspaceTrusted: false,
        trustedIframeHosts: [],
        allowRemoteImages: false,
      });
      expect(res.html).toContain('Fallback Title');
    } finally {
      coordinator.dispose();
    }
  });
});
