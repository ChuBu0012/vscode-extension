import DOMPurify from 'dompurify';
import type {
  FrontmatterData,
  HostToWebviewMessage,
  ReadingWidth,
  SerializedPreviewState,
  ThemePreset,
  VsCodeColorThemeKind,
  WebviewToHostMessage,
} from '../../types';
import { UnifiedLightbox } from './lightbox';
import { MermaidRenderer } from './mermaidRenderer';
import { ScrollSyncController } from './scrollSync';
import { TocController } from './toc';
import {
  copyRichTextToClipboard,
  copyTextToClipboard,
  decodeBase64Utf8,
  escapeHtml,
} from './utils';

interface VsCodeApi {
  postMessage(message: WebviewToHostMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

interface PersistedWebviewState extends Partial<SerializedPreviewState> {
  tocOpen?: boolean;
}

const vscode = acquireVsCodeApi();
const persisted = vscode.getState<PersistedWebviewState>() ?? {};

const DEFAULT_FONT_SIZE = 15.5;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 22;
const FONT_SIZE_STEP = 0.5;
const MIN_LIGHTBOX_IMG_PX = 48;

// App state
let currentDocumentUri = persisted.documentUri ?? '';
let currentTheme: ThemePreset = 'native';
let currentWidth: ReadingWidth = 'normal';
let currentFontSize = DEFAULT_FONT_SIZE;
let currentCodeWordWrap = false;
let currentScrollSync = persisted.scrollSync ?? true;
let currentPinned = persisted.pinned ?? false;
let currentIsReadOnly = false;
let currentShowHeader = true;
let currentColorKind: VsCodeColorThemeKind = 'dark';
let currentIsTrusted = false;
let currentTrustedHosts: string[] = [];
let currentFileName = 'Markdown';
let tocOpen = Boolean(persisted.tocOpen);
let lastRenderVersion = 0;

// Scroll timers
let scrollRafId: number | null = null;
let saveScrollTimer: number | null = null;

// DOM refs
const appEl = document.getElementById('app') as HTMLDivElement;
const headerEl = document.getElementById('topbar') as HTMLElement;
const fileNameEl = document.getElementById('fileName') as HTMLSpanElement;
const sourceBtn = document.getElementById('sourceBtn') as HTMLButtonElement;
const tocToggleBtn = document.getElementById('tocToggleBtn') as HTMLButtonElement;
const tocCountEl = document.getElementById('tocCount') as HTMLSpanElement;
const pinBtn = document.getElementById('pinBtn') as HTMLButtonElement;
const syncBtn = document.getElementById('syncBtn') as HTMLButtonElement;
const readerBtn = document.getElementById('readerBtn') as HTMLButtonElement;
const readerPopover = document.getElementById('readerPopover') as HTMLDivElement;
const fontDecBtn = document.getElementById('fontDecBtn') as HTMLButtonElement;
const fontIncBtn = document.getElementById('fontIncBtn') as HTMLButtonElement;
const fontResetBtn = document.getElementById('fontResetBtn') as HTMLButtonElement;
const fontSizeValueEl = document.getElementById('fontSizeValue') as HTMLSpanElement;
const themeSegmented = document.getElementById('themeSegmented') as HTMLDivElement;
const widthSegmented = document.getElementById('widthSegmented') as HTMLDivElement;
const exportBtn = document.getElementById('exportBtn') as HTMLButtonElement;
const exportMenu = document.getElementById('exportMenu') as HTMLDivElement;
const tocDrawer = document.getElementById('tocDrawer') as HTMLElement;
const tocList = document.getElementById('tocList') as HTMLUListElement;
const tocStatsEl = document.getElementById('tocStats') as HTMLDivElement;
const scrollContainer = document.getElementById('scrollContainer') as HTMLDivElement;
const frontmatterHost = document.getElementById('frontmatterHost') as HTMLDivElement;
const articleEl = document.getElementById('article') as HTMLElement;
const customCssEl = document.getElementById('mddeckCustomCss') as HTMLStyleElement;
const statusToast = document.getElementById('statusToast') as HTMLDivElement;

let toastTimer: number | null = null;
function showToast(text: string): void {
  statusToast.textContent = text;
  statusToast.classList.add('visible');
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    statusToast.classList.remove('visible');
  }, 1800);
}

const mermaidRenderer = new MermaidRenderer();
const scrollSync = new ScrollSyncController(scrollContainer, articleEl);
const tocController = new TocController(tocList, tocCountEl, tocStatsEl, scrollContainer);
const lightbox = new UnifiedLightbox({
  getColorKind: () => currentColorKind,
  getFileName: () => currentFileName,
  showToast,
  onSavePng: (dataUrl, suggestedName) => {
    vscode.postMessage({ type: 'savePng', dataUrl, suggestedName });
  },
});

function persistWebviewState(): void {
  vscode.setState<PersistedWebviewState>({
    documentUri: currentDocumentUri,
    pinned: currentPinned,
    scrollSync: currentScrollSync,
    tocOpen,
  });
}

function clampFontSize(size: number): number {
  const clamped = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size));
  return Math.round(clamped * 2) / 2;
}

function setFontSize(nextSize: number, persist = true): void {
  const normalized = clampFontSize(nextSize);
  if (normalized === currentFontSize && persist) {
    return;
  }
  currentFontSize = normalized;
  applyAppearance();
  scrollSync.invalidate();
  if (persist) {
    vscode.postMessage({ type: 'setFontSize', fontSize: currentFontSize });
  }
}

function isAllowedIframeUrl(rawUrl: string): boolean {
  if (!currentIsTrusted) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    return currentTrustedHosts.some((allowed) => {
      const norm = allowed.trim().toLowerCase();
      return Boolean(norm) && (hostname === norm || hostname.endsWith(`.${norm}`));
    });
  } catch {
    return false;
  }
}

DOMPurify.addHook('uponSanitizeElement', (node) => {
  if (node instanceof HTMLIFrameElement) {
    const src = node.getAttribute('src') ?? '';
    if (!isAllowedIframeUrl(src)) {
      node.remove();
    }
  }
});

function sanitizeHtmlForWebview(rawHtml: string): string {
  return DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
    ADD_TAGS: ['iframe', 'details', 'summary', 'input', 'mark', 'abbr', 'kbd', 'sub', 'sup'],
    ADD_ATTR: [
      'data-line',
      'data-line-end',
      'data-task-line',
      'data-mermaid-hash',
      'data-mermaid-src',
      'data-copy-code',
      'data-copy-anchor',
      'data-action',
      'target',
      'rel',
      'checked',
      'disabled',
      'type',
      'aria-label',
      'aria-hidden',
      'aria-pressed',
      'sandbox',
      'allowfullscreen',
      'referrerpolicy',
      'loading',
      'open',
      'hidden',
      'title',
      'align',
      'width',
      'height',
    ],
    FORBID_TAGS: ['script', 'style', 'object', 'embed', 'form', 'base', 'meta', 'link'],
  });
}

function closePopovers(): void {
  if (!readerPopover.hidden) {
    readerPopover.hidden = true;
    readerBtn.classList.remove('active');
    readerBtn.setAttribute('aria-expanded', 'false');
  }
  if (!exportMenu.hidden) {
    exportMenu.hidden = true;
    exportBtn.classList.remove('active');
    exportBtn.setAttribute('aria-expanded', 'false');
  }
}

function applyAppearance(): void {
  document.body.dataset.themePreset = currentTheme;
  document.body.dataset.readingWidth = currentWidth;
  document.body.dataset.colorKind = currentColorKind;
  document.body.style.setProperty('--md-body-size', `${currentFontSize}px`);

  headerEl.hidden = !currentShowHeader;
  appEl.classList.toggle('toc-open', tocOpen);
  tocDrawer.hidden = !tocOpen;

  tocToggleBtn.classList.toggle('active', tocOpen);
  tocToggleBtn.setAttribute('aria-expanded', String(tocOpen));
  pinBtn.classList.toggle('active', currentPinned);
  const pinLabel = document.getElementById('pinBtnLabel');
  if (pinLabel) {
    pinLabel.textContent = currentPinned ? 'Pinned' : 'Pin';
  } else {
    pinBtn.textContent = currentPinned ? 'Pinned' : 'Pin';
  }
  pinBtn.setAttribute('aria-pressed', String(currentPinned));
  syncBtn.classList.toggle('active', currentScrollSync);
  syncBtn.setAttribute('aria-pressed', String(currentScrollSync));

  fontSizeValueEl.textContent = `${currentFontSize}px`;
  fontDecBtn.disabled = currentFontSize <= MIN_FONT_SIZE;
  fontIncBtn.disabled = currentFontSize >= MAX_FONT_SIZE;

  themeSegmented.querySelectorAll<HTMLButtonElement>('[data-theme-option]').forEach((btn) => {
    const active = btn.dataset.themeOption === currentTheme;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  widthSegmented.querySelectorAll<HTMLButtonElement>('[data-width-option]').forEach((btn) => {
    const active = btn.dataset.widthOption === currentWidth;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function applyCodeWordWrapToAll(enabled: boolean): void {
  articleEl.querySelectorAll<HTMLDivElement>('.md-code-block').forEach((block) => {
    block.classList.toggle('md-code-wrapped', enabled);
    const btn = block.querySelector<HTMLButtonElement>('[data-action="code-wrap"]');
    if (btn) {
      btn.classList.toggle('active', enabled);
      btn.setAttribute('aria-pressed', String(enabled));
    }
  });
  scrollSync.invalidate();
}

function renderFrontmatter(frontmatter: FrontmatterData | null): void {
  if (!frontmatter || frontmatter.fields.length === 0) {
    frontmatterHost.innerHTML = '';
    frontmatterHost.hidden = true;
    return;
  }

  const rowsHtml = frontmatter.fields
    .map((field) => {
      const valueHtml =
        field.isList && field.items && field.items.length > 0
          ? `<div class="md-fm-tags">${field.items.map((item) => `<span class="md-fm-tag">${escapeHtml(item)}</span>`).join('')}</div>`
          : `<span class="md-fm-value">${escapeHtml(field.value)}</span>`;

      return `<div class="md-fm-row"><span class="md-fm-key">${escapeHtml(field.key)}</span>${valueHtml}</div>`;
    })
    .join('');

  frontmatterHost.innerHTML =
    `<details class="md-fm-card" open>` +
    `<summary class="md-fm-header">` +
    `<span class="md-fm-badge">${frontmatter.format.toUpperCase()} Frontmatter</span>` +
    `<span class="md-fm-count">${frontmatter.fields.length} ${frontmatter.fields.length === 1 ? 'field' : 'fields'}</span>` +
    `</summary>` +
    `<div class="md-fm-grid">${rowsHtml}</div>` +
    `</details>`;
  frontmatterHost.hidden = false;
}

function isZoomableImage(img: HTMLImageElement): boolean {
  if (img.closest('a')) {
    return false;
  }
  const rect = img.getBoundingClientRect();
  const w = rect.width || img.naturalWidth;
  const h = rect.height || img.naturalHeight;
  return w >= MIN_LIGHTBOX_IMG_PX && h >= MIN_LIGHTBOX_IMG_PX;
}

function enhanceArticleImages(): void {
  articleEl.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
    const evaluate = () => {
      const zoomable = isZoomableImage(img);
      img.classList.toggle('md-img-zoomable', zoomable);
      if (zoomable && !img.title) {
        img.title = 'Click to expand image';
      }
      scrollSync.invalidate();
    };
    if (img.complete) {
      evaluate();
    } else {
      img.addEventListener('load', evaluate, { once: true });
    }
  });
}

function scrollToAnchorId(rawAnchor: string): boolean {
  const id = decodeURIComponent(rawAnchor.replace(/^#/, ''));
  if (!id) {
    return false;
  }
  const target = document.getElementById(id);
  if (!target) {
    return false;
  }
  scrollSync.suppressOutgoing(300);
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return true;
}

function buildCleanExportHtml(): string {
  const wrapper = document.createElement('div');
  if (!frontmatterHost.hidden && frontmatterHost.innerHTML) {
    wrapper.innerHTML += frontmatterHost.innerHTML;
  }

  const clone = articleEl.cloneNode(true) as HTMLElement;
  clone
    .querySelectorAll(
      '.md-mermaid-toolbar, .md-mermaid-source, .md-code-actions, .md-heading-anchor'
    )
    .forEach((el) => {
      el.remove();
    });
  clone.querySelectorAll('.md-mermaid-stage').forEach((el) => {
    el.removeAttribute('data-action');
    el.removeAttribute('title');
  });
  clone.querySelectorAll('img.md-img-zoomable').forEach((el) => {
    el.classList.remove('md-img-zoomable');
  });

  wrapper.appendChild(clone);
  return wrapper.innerHTML;
}

// ---------- Event Listeners ----------

tocToggleBtn.addEventListener('click', () => {
  tocOpen = !tocOpen;
  persistWebviewState();
  applyAppearance();
  tocController.updateActiveHeading(tocOpen);
  scrollSync.invalidate();
  vscode.postMessage({ type: 'setTocOpen', open: tocOpen });
});

sourceBtn.addEventListener('click', () => {
  vscode.postMessage({ type: 'openSource' });
});

pinBtn.addEventListener('click', () => {
  vscode.postMessage({ type: 'togglePin' });
});

syncBtn.addEventListener('click', () => {
  currentScrollSync = !currentScrollSync;
  persistWebviewState();
  applyAppearance();
  vscode.postMessage({ type: 'toggleScrollSync', enabled: currentScrollSync });
});

readerBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  const nextOpen = readerPopover.hidden;
  closePopovers();
  if (nextOpen) {
    readerPopover.hidden = false;
    readerBtn.classList.add('active');
    readerBtn.setAttribute('aria-expanded', 'true');
  }
});

fontDecBtn.addEventListener('click', () => setFontSize(currentFontSize - FONT_SIZE_STEP));
fontIncBtn.addEventListener('click', () => setFontSize(currentFontSize + FONT_SIZE_STEP));
fontResetBtn.addEventListener('click', () => setFontSize(DEFAULT_FONT_SIZE));

themeSegmented.addEventListener('click', (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-theme-option]');
  if (!btn) {
    return;
  }
  const val = btn.dataset.themeOption;
  if (val === 'native' || val === 'github' || val === 'editorial') {
    currentTheme = val;
    applyAppearance();
    scrollSync.invalidate();
    vscode.postMessage({ type: 'setTheme', theme: currentTheme });
  }
});

widthSegmented.addEventListener('click', (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-width-option]');
  if (!btn) {
    return;
  }
  const val = btn.dataset.widthOption;
  if (val === 'normal' || val === 'wide') {
    currentWidth = val;
    applyAppearance();
    scrollSync.invalidate();
    window.requestAnimationFrame(() => mermaidRenderer.declutterAllGanttTicks(articleEl));
    vscode.postMessage({ type: 'setReadingWidth', width: currentWidth });
  }
});

exportBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  const nextOpen = exportMenu.hidden;
  closePopovers();
  if (nextOpen) {
    exportMenu.hidden = false;
    exportBtn.classList.add('active');
    exportBtn.setAttribute('aria-expanded', 'true');
  }
});

document.addEventListener('click', (event) => {
  const target = event.target as Node;
  if (
    !exportMenu.hidden &&
    !exportMenu.contains(target) &&
    target !== exportBtn &&
    !exportBtn.contains(target)
  ) {
    exportMenu.hidden = true;
    exportBtn.classList.remove('active');
    exportBtn.setAttribute('aria-expanded', 'false');
  }
  if (
    !readerPopover.hidden &&
    !readerPopover.contains(target) &&
    target !== readerBtn &&
    !readerBtn.contains(target)
  ) {
    readerPopover.hidden = true;
    readerBtn.classList.remove('active');
    readerBtn.setAttribute('aria-expanded', 'false');
  }
});

exportMenu.addEventListener('click', (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-export-mode]');
  if (!btn) {
    return;
  }
  const mode = btn.dataset.exportMode;
  closePopovers();

  if (mode === 'copyRichText') {
    const cleanHtml = buildCleanExportHtml();
    const plainText = articleEl.innerText;
    void copyRichTextToClipboard(
      cleanHtml,
      plainText,
      () => showToast('Rich text copied'),
      () => showToast('Clipboard copy failed')
    );
    return;
  }

  if (mode === 'saveHtml' || mode === 'openBrowser' || mode === 'copyHtml') {
    vscode.postMessage({ type: 'requestExport', mode });
  }
});

tocList.addEventListener('click', (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('.md-toc-link');
  if (!btn) {
    return;
  }
  const id = btn.dataset.tocId;
  const line = Number.parseInt(btn.dataset.tocLine ?? '', 10);
  if (id) {
    scrollToAnchorId(id);
  }
  if (!Number.isNaN(line) && currentScrollSync) {
    vscode.postMessage({ type: 'revealLine', line });
  }
});

scrollContainer.addEventListener('scroll', () => {
  tocController.updateActiveHeading(tocOpen);

  if (saveScrollTimer !== null) {
    window.clearTimeout(saveScrollTimer);
  }
  saveScrollTimer = window.setTimeout(() => {
    saveScrollTimer = null;
    vscode.postMessage({ type: 'saveScrollPosition', scrollTop: scrollContainer.scrollTop });
  }, 250);

  if (!currentScrollSync || scrollSync.isOutgoingSuppressed()) {
    return;
  }
  if (scrollRafId !== null) {
    return;
  }
  scrollRafId = window.requestAnimationFrame(() => {
    scrollRafId = null;
    if (!currentScrollSync || scrollSync.isOutgoingSuppressed()) {
      return;
    }
    const line = scrollSync.computeTopVisibleLine();
    if (line !== null) {
      vscode.postMessage({ type: 'revealLine', line });
    }
  });
});

// Article click delegation
articleEl.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;

  // 1. Task checkbox toggle (blocked on read-only documents)
  if (target instanceof HTMLInputElement && target.classList.contains('md-task-checkbox')) {
    if (currentIsReadOnly || target.disabled) {
      event.preventDefault();
      return;
    }
    const line = Number.parseInt(target.dataset.taskLine ?? '', 10);
    if (!Number.isNaN(line)) {
      const li = target.closest('.md-task-item');
      li?.classList.toggle('md-task-checked', target.checked);
      vscode.postMessage({ type: 'toggleTask', line, checked: target.checked });
    }
    return;
  }

  // 2. Hover # heading anchor copy
  const anchorCopyBtn = target.closest<HTMLButtonElement>('[data-copy-anchor]');
  if (anchorCopyBtn) {
    const slug = anchorCopyBtn.dataset.copyAnchor ?? '';
    if (slug) {
      void copyTextToClipboard(
        `#${slug}`,
        () => showToast(`Link copied (#${slug})`),
        () => showToast('Clipboard copy failed')
      );
    }
    return;
  }

  // 3. Code block Wrap toggle
  const wrapBtn = target.closest<HTMLButtonElement>('[data-action="code-wrap"]');
  if (wrapBtn) {
    const block = wrapBtn.closest<HTMLDivElement>('.md-code-block');
    if (block) {
      const wrapped = block.classList.toggle('md-code-wrapped');
      wrapBtn.classList.toggle('active', wrapped);
      wrapBtn.setAttribute('aria-pressed', String(wrapped));
      scrollSync.invalidate();
    }
    return;
  }

  // 4. Code block Copy button
  const copyBtn = target.closest<HTMLButtonElement>('.md-copy-btn');
  if (copyBtn) {
    const code = decodeBase64Utf8(copyBtn.dataset.copyCode ?? '');
    void copyTextToClipboard(
      code,
      () => showToast('Code copied'),
      () => showToast('Clipboard copy failed')
    );
    const prev = copyBtn.textContent;
    copyBtn.textContent = 'Copied';
    window.setTimeout(() => {
      copyBtn.textContent = prev || 'Copy';
    }, 1200);
    return;
  }

  // 5. Mermaid card actions
  const mermaidActionEl = target.closest<HTMLElement>('[data-action^="mermaid-"]');
  if (mermaidActionEl) {
    const card = mermaidActionEl.closest<HTMLDivElement>('.md-mermaid-card');
    if (!card) {
      return;
    }
    const action = mermaidActionEl.dataset.action;
    if (action === 'mermaid-expand') {
      lightbox.openMermaid(card);
    } else if (action === 'mermaid-source') {
      const srcPre = card.querySelector<HTMLPreElement>('.md-mermaid-source');
      if (srcPre) {
        srcPre.hidden = !srcPre.hidden;
        mermaidActionEl.classList.toggle('active', !srcPre.hidden);
        scrollSync.invalidate();
      }
    } else if (action === 'mermaid-copy-svg') {
      const svg = card.querySelector('.md-mermaid-stage svg');
      if (svg) {
        void copyTextToClipboard(
          svg.outerHTML,
          () => showToast('SVG copied'),
          () => showToast('Clipboard copy failed')
        );
      } else {
        showToast('Diagram SVG not ready');
      }
    }
    return;
  }

  // 6. Link navigation (check BEFORE image lightbox so linked badges/images follow links!)
  const anchor = target.closest<HTMLAnchorElement>('a[href]');
  if (anchor) {
    const href = anchor.getAttribute('href') ?? '';
    if (!href) {
      return;
    }
    event.preventDefault();
    if (href.startsWith('#')) {
      scrollToAnchorId(href);
      return;
    }
    vscode.postMessage({ type: 'openLink', href });
    return;
  }

  // 7. Image Lightbox (non-linked content images >= 48px)
  if (target instanceof HTMLImageElement && isZoomableImage(target)) {
    lightbox.openImage(target);
  }
});

// Double-click to jump to exact source line in Editor
articleEl.addEventListener('dblclick', (event) => {
  const target = event.target as HTMLElement;
  if (
    target.closest('button') ||
    target.closest('a') ||
    target.closest('input') ||
    target.closest('img') ||
    target.closest('.md-mermaid-card')
  ) {
    return;
  }
  const block = target.closest<HTMLElement>('[data-line]');
  if (!block) {
    return;
  }
  const line = Number.parseInt(block.dataset.line ?? '', 10);
  if (!Number.isNaN(line)) {
    vscode.postMessage({ type: 'jumpToLine', line });
  }
});

document.addEventListener('keydown', (event) => {
  if (lightbox.handleKeydown(event)) {
    return;
  }

  if (event.key === 'Escape') {
    closePopovers();
    return;
  }

  // Font size shortcuts: Cmd/Ctrl + (= / + / - / 0)
  if ((event.metaKey || event.ctrlKey) && !event.altKey) {
    if (event.key === '=' || event.key === '+') {
      event.preventDefault();
      setFontSize(currentFontSize + FONT_SIZE_STEP);
      showToast(`Font size ${currentFontSize}px`);
    } else if (event.key === '-') {
      event.preventDefault();
      setFontSize(currentFontSize - FONT_SIZE_STEP);
      showToast(`Font size ${currentFontSize}px`);
    } else if (event.key === '0') {
      event.preventDefault();
      setFontSize(DEFAULT_FONT_SIZE);
      showToast(`Font size reset (${currentFontSize}px)`);
    }
  }
});

// ---------- Messages from Extension Host ----------

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') {
    return;
  }

  switch (msg.type) {
    case 'render': {
      const p = msg.payload;
      const isNewDocument = p.documentUri !== currentDocumentUri;
      lastRenderVersion = p.version;
      currentDocumentUri = p.documentUri;
      currentFileName = p.fileName;
      currentTheme = p.theme;
      currentWidth = p.readingWidth;
      currentFontSize = clampFontSize(p.fontSize);
      currentCodeWordWrap = p.codeWordWrap;
      currentScrollSync = p.scrollSync;
      currentPinned = p.pinned;
      currentIsReadOnly = p.isReadOnly;
      currentShowHeader = p.showHeader;
      currentColorKind = p.colorThemeKind;
      currentIsTrusted = p.isWorkspaceTrusted;
      currentTrustedHosts = p.trustedIframeHosts;

      if (isNewDocument) {
        tocOpen = p.tocOpen;
      }
      persistWebviewState();

      fileNameEl.textContent = p.fileName;
      fileNameEl.title = p.fileName;
      customCssEl.textContent = p.customCss;

      applyAppearance();
      renderFrontmatter(p.frontmatter);
      tocController.render(p.toc, p.stats);

      const safeHtml = sanitizeHtmlForWebview(p.html);
      articleEl.innerHTML = safeHtml;
      enhanceArticleImages();
      scrollSync.invalidate();

      const applyPostRenderScroll = () => {
        scrollSync.invalidate();
        if (p.pendingAnchor) {
          scrollToAnchorId(p.pendingAnchor);
          tocController.updateActiveHeading(tocOpen);
          return;
        }
        if (isNewDocument && p.restoreScrollTop !== null && p.restoreScrollTop > 0) {
          scrollSync.suppressOutgoing(250);
          scrollContainer.scrollTop = p.restoreScrollTop;
          tocController.updateActiveHeading(tocOpen);
        }
      };

      void mermaidRenderer
        .renderAll(articleEl, currentColorKind, () => p.version === lastRenderVersion)
        .then(applyPostRenderScroll);

      if (p.pendingAnchor) {
        scrollToAnchorId(p.pendingAnchor);
      } else if (isNewDocument && p.restoreScrollTop !== null && p.restoreScrollTop > 0) {
        scrollSync.suppressOutgoing(250);
        scrollContainer.scrollTop = p.restoreScrollTop;
        tocController.updateActiveHeading(tocOpen);
      } else if (isNewDocument) {
        scrollContainer.scrollTop = 0;
      }
      break;
    }

    case 'scrollToLine': {
      if (currentScrollSync) {
        scrollSync.scrollToSourceLine(msg.line);
        tocController.updateActiveHeading(tocOpen);
      }
      break;
    }

    case 'scrollToAnchor': {
      scrollToAnchorId(msg.anchor);
      tocController.updateActiveHeading(tocOpen);
      break;
    }

    case 'toggleToc': {
      tocOpen = !tocOpen;
      persistWebviewState();
      applyAppearance();
      tocController.updateActiveHeading(tocOpen);
      scrollSync.invalidate();
      vscode.postMessage({ type: 'setTocOpen', open: tocOpen });
      break;
    }

    case 'updateState': {
      const s = msg.payload;
      const colorChanged =
        s.colorThemeKind !== undefined && s.colorThemeKind !== currentColorKind;
      if (s.pinned !== undefined) {
        currentPinned = s.pinned;
      }
      if (s.scrollSync !== undefined) {
        currentScrollSync = s.scrollSync;
      }
      if (s.theme !== undefined) {
        currentTheme = s.theme;
      }
      if (s.readingWidth !== undefined) {
        currentWidth = s.readingWidth;
      }
      if (s.fontSize !== undefined) {
        currentFontSize = clampFontSize(s.fontSize);
      }
      if (s.codeWordWrap !== undefined && s.codeWordWrap !== currentCodeWordWrap) {
        currentCodeWordWrap = s.codeWordWrap;
        applyCodeWordWrapToAll(currentCodeWordWrap);
      }
      if (s.showHeader !== undefined) {
        currentShowHeader = s.showHeader;
      }
      if (s.colorThemeKind !== undefined) {
        currentColorKind = s.colorThemeKind;
      }
      if (s.customCss !== undefined) {
        customCssEl.textContent = s.customCss;
      }
      persistWebviewState();
      applyAppearance();
      scrollSync.invalidate();
      if (colorChanged) {
        const versionAtStart = lastRenderVersion;
        void mermaidRenderer
          .renderAll(articleEl, currentColorKind, () => versionAtStart === lastRenderVersion)
          .then(() => scrollSync.invalidate());
      }
      break;
    }

    case 'requestExportSnapshot': {
      const articleHtml = buildCleanExportHtml();
      vscode.postMessage({
        type: 'exportSnapshot',
        requestId: msg.requestId,
        mode: msg.mode,
        articleHtml,
      });
      break;
    }
  }
});

applyAppearance();
let resizeDeclutterTimer: number | null = null;
window.addEventListener('resize', () => {
  if (resizeDeclutterTimer !== null) {
    window.clearTimeout(resizeDeclutterTimer);
  }
  resizeDeclutterTimer = window.setTimeout(() => {
    resizeDeclutterTimer = null;
    mermaidRenderer.declutterAllGanttTicks(articleEl);
  }, 120);
});
vscode.postMessage({ type: 'ready' });
