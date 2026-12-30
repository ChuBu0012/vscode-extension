import type { VsCodeColorThemeKind } from '../../types';
import { decodeBase64Utf8, escapeHtml } from './utils';

interface MermaidApi {
  initialize(config: Record<string, unknown>): void;
  render(id: string, definition: string): Promise<{ svg: string }>;
}

declare global {
  interface Window {
    mermaid?: MermaidApi;
  }
}

export class MermaidRenderer {
  private readonly svgCache = new Map<string, string>();
  private renderCounter = 0;
  private lastTheme = '';

  public async renderAll(
    container: HTMLElement,
    colorKind: VsCodeColorThemeKind,
    isCurrentVersion: () => boolean
  ): Promise<void> {
    const cards = Array.from(container.querySelectorAll<HTMLDivElement>('.md-mermaid-card'));
    if (cards.length === 0) {
      return;
    }

    if (!window.mermaid) {
      for (const card of cards) {
        const stage = card.querySelector('.md-mermaid-stage');
        if (stage) {
          stage.innerHTML = '<div class="md-mermaid-error">Mermaid runtime failed to load.</div>';
        }
      }
      return;
    }

    const themeName = this.ensureInitialized(colorKind);

    for (const card of cards) {
      if (!isCurrentVersion()) {
        return;
      }

      const hash = card.dataset.mermaidHash ?? '';
      const encoded = card.dataset.mermaidSrc ?? '';
      const stage = card.querySelector<HTMLDivElement>('.md-mermaid-stage');
      if (!stage) {
        continue;
      }

      const cacheKey = `${themeName}:${hash}`;
      const cachedSvg = this.svgCache.get(cacheKey);
      if (cachedSvg) {
        stage.innerHTML = cachedSvg;
        this.declutterGanttTicks(stage);
        card.dataset.mermaidStatus = 'ok';
        continue;
      }

      const source = decodeBase64Utf8(encoded);
      if (!source.trim()) {
        stage.innerHTML = '<div class="md-mermaid-error">Empty Mermaid block.</div>';
        card.dataset.mermaidStatus = 'error';
        continue;
      }

      try {
        this.renderCounter += 1;
        const renderId = `md-mermaid-${this.renderCounter}-${hash}`;
        const result = await window.mermaid.render(renderId, source);
        if (!isCurrentVersion()) {
          return;
        }
        this.svgCache.set(cacheKey, result.svg);
        stage.innerHTML = result.svg;
        this.declutterGanttTicks(stage);
        card.dataset.mermaidStatus = 'ok';
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        document.querySelectorAll('body > [id^="dmd-mermaid-"]').forEach((el) => {
          el.remove();
        });
        stage.innerHTML =
          `<div class="md-mermaid-error">` +
          `<div class="md-mermaid-error-title">Mermaid syntax error</div>` +
          `<pre class="md-mermaid-error-msg">${escapeHtml(message)}</pre>` +
          `</div>`;
        card.dataset.mermaidStatus = 'error';
      }
    }
  }

  public declutterAllGanttTicks(container: HTMLElement): void {
    container.querySelectorAll<HTMLElement>('.md-mermaid-stage').forEach((stage) => {
      this.declutterGanttTicks(stage);
    });
  }

  /**
   * Prevents overlapping X-axis date labels on Mermaid Gantt charts by hiding
   * colliding tick `<text>` elements while keeping vertical gridlines intact.
   */
  public declutterGanttTicks(stage: HTMLElement): void {
    const svg = stage.querySelector<SVGSVGElement>('svg');
    if (!svg) {
      return;
    }
    const tickTexts = Array.from(svg.querySelectorAll<SVGTextElement>('.grid .tick text'));
    if (tickTexts.length < 2) {
      return;
    }

    // Reset visibility first in case of re-evaluation
    for (const el of tickTexts) {
      el.style.display = '';
    }

    const minGapPx = 10;
    let lastRight = -Infinity;
    for (const textEl of tickTexts) {
      const rect = textEl.getBoundingClientRect();
      if (rect.width === 0) {
        continue;
      }
      if (rect.left < lastRight + minGapPx) {
        textEl.style.display = 'none';
      } else {
        lastRight = rect.right;
      }
    }
  }

  private ensureInitialized(colorKind: VsCodeColorThemeKind): string {
    const themeName = colorKind === 'light' ? 'default' : 'dark';
    if (window.mermaid && this.lastTheme !== themeName) {
      window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: themeName,
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", "Thonburi", "Noto Sans Thai", sans-serif',
        flowchart: { useMaxWidth: true, htmlLabels: true },
        sequence: { useMaxWidth: true },
        gantt: {
          useMaxWidth: true,
          axisFormat: '%b %d',
          barHeight: 24,
          fontSize: 12,
          leftPadding: 90,
          rightPadding: 75,
        },
      });
      this.lastTheme = themeName;
    }
    return themeName;
  }
}
