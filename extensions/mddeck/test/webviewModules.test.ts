import { describe, expect, it } from 'bun:test';
import { MermaidRenderer } from '../src/ui/webview/mermaidRenderer';
import { ScrollSyncController } from '../src/ui/webview/scrollSync';
import { TocController, formatDocumentStats } from '../src/ui/webview/toc';
import { UnifiedLightbox } from '../src/ui/webview/lightbox';

describe('MDDeck Webview Modules (TOC, ScrollSync, MermaidRenderer, Lightbox)', () => {
  it('TocController formats stats, computes indentation from minLevel, and handles empty TOC', () => {
    expect(formatDocumentStats({ wordCount: 0, readingTimeMinutes: 0 })).toBe('0 words · 0 min read');
    expect(formatDocumentStats({ wordCount: 1, readingTimeMinutes: 1 })).toBe('1 word · 1 min read');
    expect(formatDocumentStats({ wordCount: 1200, readingTimeMinutes: 6 })).toContain('6 min read');

    const tocList = { innerHTML: '', querySelectorAll: () => [] };
    const tocCount = { textContent: '', hidden: false };
    const tocStats = { textContent: '' };
    const scrollContainer = { getBoundingClientRect: () => ({ top: 0 }) };

    const ctrl = new TocController(
      tocList as never,
      tocCount as never,
      tocStats as never,
      scrollContainer as never
    );

    ctrl.render([], { wordCount: 0, readingTimeMinutes: 0 });
    expect(tocCount.hidden).toBe(true);
    expect(tocList.innerHTML).toContain('No headings in document');

    ctrl.render(
      [
        { id: 'intro', level: 2, text: 'Intro', line: 0 },
        { id: 'details', level: 3, text: 'Details', line: 10 },
      ],
      { wordCount: 300, readingTimeMinutes: 2 }
    );
    expect(tocCount.hidden).toBe(false);
    expect(tocCount.textContent).toBe('2');
    expect(tocList.innerHTML).toContain('--toc-depth:0');
    expect(tocList.innerHTML).toContain('--toc-depth:1');
  });

  it('ScrollSyncController interpolates editor lines and preview scroll offsets accurately', () => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { addEventListener: () => {} };

    try {
      let scrolledToTop = -1;
      const scrollContainer = {
        scrollTop: 0,
        getBoundingClientRect: () => ({ top: 0 }),
        scrollTo: (opts: { top: number }) => {
          scrolledToTop = opts.top;
          scrollContainer.scrollTop = opts.top;
        },
      };
      const anchors = [
        { dataset: { line: '0' }, getBoundingClientRect: () => ({ top: 0 }) },
        { dataset: { line: '20' }, getBoundingClientRect: () => ({ top: 200 }) },
        { dataset: { line: '40' }, getBoundingClientRect: () => ({ top: 600 }) },
      ];
      const articleEl = {
        querySelectorAll: () => anchors,
      };

      const sync = new ScrollSyncController(scrollContainer as never, articleEl as never);
      sync.scrollToSourceLine(10);
      // Line 10 is halfway between line 0 (top 0) and line 20 (top 200) -> top 100 - 16 = 84
      expect(scrolledToTop).toBe(84);
      expect(sync.isOutgoingSuppressed()).toBe(true);

      // Scroll to top 380 (+20 offset = 400 -> halfway between top 200 line 20 and top 600 line 40 -> line 30)
      scrollContainer.scrollTop = 380;
      expect(sync.computeTopVisibleLine()).toBe(30);
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });

  it('MermaidRenderer caches rendered SVGs by theme+hash and declutters colliding Gantt ticks', async () => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    let renderCalls = 0;
    (globalThis as Record<string, unknown>).window = {
      mermaid: {
        initialize: () => {},
        render: async (_id: string, def: string) => {
          renderCalls += 1;
          if (def.includes('INVALID')) {
            throw new Error('Parse error');
          }
          return { svg: `<svg><g>${def}</g></svg>` };
        },
      },
    };
    const prevDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = { querySelectorAll: () => [] };

    try {
      const renderer = new MermaidRenderer();
      const makeCard = (hash: string, src: string) => {
        const stage = { innerHTML: '', querySelector: () => null };
        return {
          dataset: {
            mermaidHash: hash,
            mermaidSrc: Buffer.from(src, 'utf8').toString('base64'),
            mermaidStatus: '',
          },
          querySelector: () => stage,
          stage,
        };
      };

      const card1 = makeCard('h1', 'graph TD; A-->B;');
      const cardBad = makeCard('h2', 'INVALID SYNTAX');
      const container = { querySelectorAll: () => [card1, cardBad] };

      await renderer.renderAll(container as never, 'dark', () => true);
      expect(renderCalls).toBe(2);
      expect(card1.dataset.mermaidStatus).toBe('ok');
      expect(cardBad.dataset.mermaidStatus).toBe('error');
      expect(cardBad.stage.innerHTML).toContain('Mermaid syntax error');

      // Re-rendering same card on same theme uses cache (no extra mermaid.render call)
      await renderer.renderAll({ querySelectorAll: () => [card1] } as never, 'dark', () => true);
      expect(renderCalls).toBe(2);

      // Gantt tick decluttering hides overlapping labels and keeps spaced ones
      const ticks = [
        { style: { display: '' }, getBoundingClientRect: () => ({ left: 0, right: 40, width: 40 }) },
        { style: { display: '' }, getBoundingClientRect: () => ({ left: 35, right: 75, width: 40 }) }, // overlaps tick 0!
        { style: { display: '' }, getBoundingClientRect: () => ({ left: 60, right: 100, width: 40 }) }, // clear (> 40 + 10)
      ];
      const stageWithGantt = {
        querySelector: () => ({
          querySelectorAll: () => ticks,
        }),
      };
      renderer.declutterGanttTicks(stageWithGantt as never);
      expect(ticks[0].style.display).toBe('');
      expect(ticks[1].style.display).toBe('none');
      expect(ticks[2].style.display).toBe('');
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });

  it('UnifiedLightbox traps Tab focus inside modal and restores focus on close', () => {
    const prevDocument = (globalThis as Record<string, unknown>).document;
    let activeEl: unknown = null;
    const focusLog: string[] = [];

    const makeEl = (id: string) => {
      const el = {
        id,
        hidden: false,
        textContent: '',
        innerHTML: '',
        offsetParent: {},
        clientWidth: 1000,
        clientHeight: 800,
        style: {} as Record<string, string>,
        firstElementChild: null as unknown,
        classList: {
          add: () => {},
          remove: () => {},
          toggle: () => {},
        },
        addEventListener: () => {},
        appendChild: (child: unknown) => {
          el.firstElementChild = child;
        },
        querySelector: () => null,
        querySelectorAll: () => [] as unknown[],
        contains: (target: unknown) => target === btnZoomOut || target === btnClose,
        focus: () => {
          activeEl = el;
          focusLog.push(id);
        },
      };
      return el;
    };

    const triggerEl = makeEl('triggerImg');
    const root = makeEl('mermaidLightbox');
    root.hidden = true;
    const btnZoomOut = makeEl('lightboxZoomOutBtn');
    const btnClose = makeEl('lightboxCloseBtn');
    root.querySelectorAll = () => [btnZoomOut, btnClose];

    const elMap = new Map<string, ReturnType<typeof makeEl>>([
      ['mermaidLightbox', root],
      ['lightboxTitle', makeEl('lightboxTitle')],
      ['lightboxViewport', makeEl('lightboxViewport')],
      ['lightboxCanvas', makeEl('lightboxCanvas')],
      ['lightboxSource', makeEl('lightboxSource')],
      ['lightboxCaption', makeEl('lightboxCaption')],
      ['lightboxZoomLabel', makeEl('lightboxZoomLabel')],
      ['lightboxSourceBtn', makeEl('lightboxSourceBtn')],
      ['lightboxCopySvgBtn', makeEl('lightboxCopySvgBtn')],
      ['lightboxSavePngBtn', makeEl('lightboxSavePngBtn')],
      ['lightboxCloseBtn', btnClose],
      ['lightboxZoomInBtn', makeEl('lightboxZoomInBtn')],
      ['lightboxZoomOutBtn', btnZoomOut],
      ['lightboxResetBtn', makeEl('lightboxResetBtn')],
    ]);

    activeEl = triggerEl;
    (globalThis as Record<string, unknown>).document = {
      get activeElement() {
        return activeEl;
      },
      body: { classList: { add: () => {}, remove: () => {} } },
      getElementById: (id: string) => elMap.get(id) ?? null,
      createElement: () => ({ style: {}, setAttribute: () => {} }),
    };

    try {
      const lb = new UnifiedLightbox({
        getColorKind: () => 'dark',
        getFileName: () => 'spec.md',
        showToast: () => {},
        onSavePng: () => {},
      });

      lb.openImage({
        currentSrc: 'https://example.com/pic.png',
        naturalWidth: 800,
        naturalHeight: 600,
        getAttribute: () => 'Architecture',
        getBoundingClientRect: () => ({ width: 800, height: 600 }),
      } as never);

      expect(lb.isOpen).toBe(true);
      expect(activeEl).toBe(btnClose);

      // Tab at last focusable wraps around to first focusable (btnZoomOut)
      let prevented = false;
      lb.handleKeydown({
        key: 'Tab',
        shiftKey: false,
        preventDefault: () => {
          prevented = true;
        },
      } as never);
      expect(prevented).toBe(true);
      expect(activeEl).toBe(btnZoomOut);

      // Shift+Tab at first focusable wraps back to last focusable (btnClose)
      lb.handleKeydown({
        key: 'Tab',
        shiftKey: true,
        preventDefault: () => {},
      } as never);
      expect(activeEl).toBe(btnClose);

      // Escape closes modal and restores focus to triggerEl
      lb.handleKeydown({ key: 'Escape', preventDefault: () => {} } as never);
      expect(lb.isOpen).toBe(false);
      expect(activeEl).toBe(triggerEl);
      expect(focusLog[focusLog.length - 1]).toBe('triggerImg');
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });
});
