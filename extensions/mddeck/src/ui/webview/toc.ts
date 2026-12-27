import type { DocumentStats, TocItem } from '../../types';
import { escapeHtml } from './utils';

export function formatDocumentStats(stats: DocumentStats): string {
  const wordLabel = stats.wordCount === 1 ? 'word' : 'words';
  const countText = stats.wordCount.toLocaleString();
  if (stats.wordCount === 0) {
    return '0 words · 0 min read';
  }
  return `${countText} ${wordLabel} · ${stats.readingTimeMinutes} min read`;
}

export class TocController {
  private items: TocItem[] = [];

  constructor(
    private readonly tocListEl: HTMLUListElement,
    private readonly tocCountEl: HTMLSpanElement,
    private readonly tocStatsEl: HTMLDivElement,
    private readonly scrollContainer: HTMLDivElement
  ) {}

  public render(toc: TocItem[], stats: DocumentStats): void {
    this.items = toc;
    this.tocCountEl.textContent = String(toc.length);
    this.tocCountEl.hidden = toc.length === 0;
    this.tocStatsEl.textContent = formatDocumentStats(stats);

    if (toc.length === 0) {
      this.tocListEl.innerHTML = '<li class="md-toc-empty">No headings in document</li>';
      return;
    }

    const minLevel = Math.min(...toc.map((item) => item.level));
    this.tocListEl.innerHTML = toc
      .map((item) => {
        const indent = Math.max(0, item.level - minLevel);
        return (
          `<li class="md-toc-item" style="--toc-depth:${indent}">` +
          `<button type="button" class="md-toc-link" data-toc-id="${escapeHtml(item.id)}" data-toc-line="${item.line}">` +
          `${escapeHtml(item.text)}` +
          `</button>` +
          `</li>`
        );
      })
      .join('');
  }

  public updateActiveHeading(tocOpen: boolean): void {
    if (!tocOpen || this.items.length === 0) {
      return;
    }
    const containerTop = this.scrollContainer.getBoundingClientRect().top;
    let activeId = this.items[0].id;

    for (const item of this.items) {
      const heading = document.getElementById(item.id);
      if (!heading) {
        continue;
      }
      const rect = heading.getBoundingClientRect();
      if (rect.top - containerTop <= 40) {
        activeId = item.id;
      } else {
        break;
      }
    }

    this.tocListEl.querySelectorAll<HTMLButtonElement>('.md-toc-link').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tocId === activeId);
    });
  }
}
