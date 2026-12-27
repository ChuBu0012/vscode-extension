interface LineAnchor {
  line: number;
  top: number;
}

/**
 * Bidirectional scroll-sync controller with cached `[data-line]` offsets so scrolling
 * stays 60fps with zero per-frame `getBoundingClientRect()` layout thrashing.
 */
export class ScrollSyncController {
  private anchors: LineAnchor[] = [];
  private anchorsDirty = true;
  private suppressOutgoingUntil = 0;

  constructor(
    private readonly scrollContainer: HTMLDivElement,
    private readonly articleEl: HTMLElement
  ) {
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => this.invalidate());
      observer.observe(this.articleEl);
      observer.observe(this.scrollContainer);
    }
    window.addEventListener('resize', () => this.invalidate());
  }

  public invalidate(): void {
    this.anchorsDirty = true;
  }

  public suppressOutgoing(durationMs = 260): void {
    this.suppressOutgoingUntil = Date.now() + durationMs;
  }

  public isOutgoingSuppressed(): boolean {
    return Date.now() < this.suppressOutgoingUntil;
  }

  public scrollToSourceLine(targetLine: number): void {
    const anchors = this.getAnchors();
    if (anchors.length === 0) {
      return;
    }

    let prev = anchors[0];
    let next = anchors[anchors.length - 1];

    for (const anchor of anchors) {
      if (anchor.line <= targetLine) {
        prev = anchor;
      }
      if (anchor.line >= targetLine) {
        next = anchor;
        break;
      }
    }

    let targetTop = prev.top;
    if (next.line > prev.line) {
      const ratio = (targetLine - prev.line) / (next.line - prev.line);
      targetTop = prev.top + ratio * (next.top - prev.top);
    }

    this.suppressOutgoing(250);
    this.scrollContainer.scrollTo({
      top: Math.max(0, targetTop - 16),
      behavior: 'auto',
    });
  }

  public computeTopVisibleLine(): number | null {
    const anchors = this.getAnchors();
    if (anchors.length === 0) {
      return null;
    }

    const currentTop = this.scrollContainer.scrollTop + 20;
    let lo = 0;
    let hi = anchors.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (anchors[mid].top <= currentTop) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }

    const prev = anchors[lo];
    const next = anchors[Math.min(lo + 1, anchors.length - 1)];

    if (next.top > prev.top) {
      const ratio = (currentTop - prev.top) / (next.top - prev.top);
      return Math.round(prev.line + ratio * (next.line - prev.line));
    }
    return prev.line;
  }

  private getAnchors(): LineAnchor[] {
    if (!this.anchorsDirty) {
      return this.anchors;
    }

    const containerRect = this.scrollContainer.getBoundingClientRect();
    const scrollTop = this.scrollContainer.scrollTop;
    const elements = this.articleEl.querySelectorAll<HTMLElement>('[data-line]');
    const nextAnchors: LineAnchor[] = [];

    for (const el of elements) {
      const line = Number.parseInt(el.dataset.line ?? '', 10);
      if (Number.isNaN(line)) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      nextAnchors.push({
        line,
        top: rect.top - containerRect.top + scrollTop,
      });
    }

    nextAnchors.sort((a, b) => a.line - b.line);
    this.anchors = nextAnchors;
    this.anchorsDirty = false;
    return this.anchors;
  }
}
