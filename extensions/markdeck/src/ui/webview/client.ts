import DOMPurify from 'dompurify';
import type {
  DocumentStats,
  FrontmatterData,
  HostToWebviewMessage,
  ReadingWidth,
  ThemePreset,
  TocItem,
  VsCodeColorThemeKind,
  WebviewToHostMessage,
} from '../../types';

interface VsCodeApi {
  postMessage(message: WebviewToHostMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

interface MermaidApi {
  initialize(config: Record<string, unknown>): void;
  render(id: string, definition: string): Promise<{ svg: string }>;
}

declare function acquireVsCodeApi(): VsCodeApi;
declare global {
  interface Window {
    mermaid?: MermaidApi;
  }
}

interface PersistedViewState {
  tocOpen?: boolean;
}

const vscode = acquireVsCodeApi();
const persisted = vscode.getState<PersistedViewState>() ?? {};

const DEFAULT_FONT_SIZE = 15.5;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 22;
const FONT_SIZE_STEP = 0.5;

// App state
let currentDocumentUri = '';
let currentTheme: ThemePreset = 'native';
let currentWidth: ReadingWidth = 'normal';
let currentFontSize = DEFAULT_FONT_SIZE;
let currentScrollSync = true;
let currentPinned = false;
let currentShowHeader = true;
let currentColorKind: VsCodeColorThemeKind = 'dark';
let currentIsTrusted = false;
let currentTrustedHosts: string[] = [];
let currentFileName = 'Markdown';
let currentToc: TocItem[] = [];
let tocOpen = Boolean(persisted.tocOpen);
let lastRenderVersion = 0;

// Scroll sync & persistence timers
let suppressOutgoingScrollUntil = 0;
let scrollRafId: number | null = null;
let saveScrollTimer: number | null = null;

// Mermaid SVG cache keyed by `${mermaidTheme}:${hash}`
const mermaidSvgCache = new Map<string, string>();
let mermaidRenderCounter = 0;
let lastMermaidTheme = '';

// Lightbox state
let lightboxScale = 1;
let lightboxFitScale = 1;
let lightboxBaseWidth = 600;
let lightboxBaseHeight = 400;
let lightboxPanX = 0;
let lightboxPanY = 0;
let lightboxDragging = false;
let lightboxDragStartX = 0;
let lightboxDragStartY = 0;
let lightboxActiveSvg = '';
let lightboxActiveSource = '';
let lightboxShowingSource = false;

// DOM refs
const appEl = document.getElementById('app') as HTMLDivElement;
const headerEl = document.getElementById('topbar') as HTMLElement;
const fileNameEl = document.getElementById('fileName') as HTMLSpanElement;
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
const customCssEl = document.getElementById('markdeckCustomCss') as HTMLStyleElement;
const statusToast = document.getElementById('statusToast') as HTMLDivElement;

// Lightbox DOM refs
const lightboxEl = document.getElementById('mermaidLightbox') as HTMLDivElement;
const lightboxViewport = document.getElementById('lightboxViewport') as HTMLDivElement;
const lightboxCanvas = document.getElementById('lightboxCanvas') as HTMLDivElement;
const lightboxSourcePre = document.getElementById('lightboxSource') as HTMLPreElement;
const lightboxZoomLabel = document.getElementById('lightboxZoomLabel') as HTMLSpanElement;
const lightboxSourceBtn = document.getElementById('lightboxSourceBtn') as HTMLButtonElement;

function decodeBase64Utf8(encoded: string): string {
  try {
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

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

// Configure DOMPurify hook once for iframe allowlist enforcement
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
      'data-action',
      'target',
      'rel',
      'checked',
      'type',
      'aria-label',
      'aria-hidden',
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
  if (persist) {
    vscode.postMessage({ type: 'setFontSize', fontSize: currentFontSize });
  }
}

function formatDocumentStats(stats: DocumentStats): string {
  const wordLabel = stats.wordCount === 1 ? 'word' : 'words';
  const countText = stats.wordCount.toLocaleString();
  if (stats.wordCount === 0) {
    return '0 words · 0 min read';
  }
  return `${countText} ${wordLabel} · ${stats.readingTimeMinutes} min read`;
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
  pinBtn.classList.toggle('active', currentPinned);
  pinBtn.textContent = currentPinned ? 'Pinned' : 'Pin';
  syncBtn.classList.toggle('active', currentScrollSync);

  fontSizeValueEl.textContent = `${currentFontSize}px`;
  fontDecBtn.disabled = currentFontSize <= MIN_FONT_SIZE;
  fontIncBtn.disabled = currentFontSize >= MAX_FONT_SIZE;

  themeSegmented.querySelectorAll<HTMLButtonElement>('[data-theme-option]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeOption === currentTheme);
  });
  widthSegmented.querySelectorAll<HTMLButtonElement>('[data-width-option]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.widthOption === currentWidth);
  });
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

function renderToc(toc: TocItem[]): void {
  currentToc = toc;
  tocCountEl.textContent = String(toc.length);
  tocCountEl.hidden = toc.length === 0;

  if (toc.length === 0) {
    tocList.innerHTML = '<li class="md-toc-empty">No headings in document</li>';
    return;
  }

  const minLevel = Math.min(...toc.map((item) => item.level));
  tocList.innerHTML = toc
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

function getMermaidThemeName(): string {
  return currentColorKind === 'light' ? 'default' : 'dark';
}

function ensureMermaidInitialized(): string {
  const mermaidTheme = getMermaidThemeName();
  if (window.mermaid && lastMermaidTheme !== mermaidTheme) {
    window.mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: mermaidTheme,
      fontFamily:
        '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", "Noto Sans Thai", sans-serif',
      flowchart: { useMaxWidth: true, htmlLabels: true },
      sequence: { useMaxWidth: true },
      gantt: { useMaxWidth: true },
    });
    lastMermaidTheme = mermaidTheme;
  }
  return mermaidTheme;
}

async function renderMermaidDiagrams(expectedVersion: number): Promise<void> {
  const cards = Array.from(articleEl.querySelectorAll<HTMLDivElement>('.md-mermaid-card'));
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

  const mermaidTheme = ensureMermaidInitialized();

  for (const card of cards) {
    if (expectedVersion !== lastRenderVersion) {
      return;
    }

    const hash = card.dataset.mermaidHash ?? '';
    const encoded = card.dataset.mermaidSrc ?? '';
    const stage = card.querySelector<HTMLDivElement>('.md-mermaid-stage');
    if (!stage) {
      continue;
    }

    const cacheKey = `${mermaidTheme}:${hash}`;
    const cachedSvg = mermaidSvgCache.get(cacheKey);
    if (cachedSvg) {
      stage.innerHTML = cachedSvg;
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
      mermaidRenderCounter += 1;
      const renderId = `md-mermaid-${mermaidRenderCounter}-${hash}`;
      const result = await window.mermaid.render(renderId, source);
      if (expectedVersion !== lastRenderVersion) {
        return;
      }
      mermaidSvgCache.set(cacheKey, result.svg);
      stage.innerHTML = result.svg;
      card.dataset.mermaidStatus = 'ok';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Clean up any stray Mermaid error SVG appended to document.body
      document.querySelectorAll('body > [id^="dmd-mermaid-"]').forEach((el) => el.remove());
      stage.innerHTML =
        `<div class="md-mermaid-error">` +
        `<div class="md-mermaid-error-title">Mermaid syntax error</div>` +
        `<pre class="md-mermaid-error-msg">${escapeHtml(message)}</pre>` +
        `</div>`;
      card.dataset.mermaidStatus = 'error';
    }
  }
}

// ---------- Lightbox (Zoom / Pan / SVG / PNG / Source) ----------

function readSvgIntrinsicSize(svgEl: SVGSVGElement): { width: number; height: number } {
  const vb = svgEl.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) {
    return { width: vb.width, height: vb.height };
  }
  const viewBoxAttr = svgEl.getAttribute('viewBox');
  if (viewBoxAttr) {
    const parts = viewBoxAttr
      .trim()
      .split(/[\s,]+/)
      .map((n) => Number.parseFloat(n));
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] };
    }
  }
  const rect = svgEl.getBoundingClientRect();
  return {
    width: Math.max(200, Math.round(rect.width || 600)),
    height: Math.max(120, Math.round(rect.height || 400)),
  };
}

function applyLightboxTransform(): void {
  const svgEl = lightboxCanvas.querySelector<SVGSVGElement>('svg');
  if (svgEl) {
    svgEl.style.width = `${Math.round(lightboxBaseWidth * lightboxScale)}px`;
    svgEl.style.height = `${Math.round(lightboxBaseHeight * lightboxScale)}px`;
  }
  lightboxCanvas.style.transform = `translate(${Math.round(lightboxPanX)}px, ${Math.round(lightboxPanY)}px)`;
  lightboxZoomLabel.textContent = `${Math.round(lightboxScale * 100)}%`;
}

function resetLightboxView(): void {
  lightboxScale = lightboxFitScale;
  lightboxPanX = 0;
  lightboxPanY = 0;
  applyLightboxTransform();
}

function openLightbox(card: HTMLDivElement): void {
  const stage = card.querySelector<HTMLDivElement>('.md-mermaid-stage');
  const svgEl = stage?.querySelector<SVGSVGElement>('svg');
  const source = decodeBase64Utf8(card.dataset.mermaidSrc ?? '');

  if (!svgEl) {
    showToast('Diagram is not rendered yet');
    return;
  }

  lightboxActiveSvg = svgEl.outerHTML;
  lightboxActiveSource = source;
  lightboxShowingSource = false;

  lightboxCanvas.innerHTML = lightboxActiveSvg;
  const clonedSvg = lightboxCanvas.querySelector<SVGSVGElement>('svg');
  if (clonedSvg) {
    const intrinsic = readSvgIntrinsicSize(clonedSvg);
    lightboxBaseWidth = intrinsic.width;
    lightboxBaseHeight = intrinsic.height;
    clonedSvg.removeAttribute('width');
    clonedSvg.removeAttribute('height');
    clonedSvg.style.maxWidth = 'none';
    clonedSvg.style.display = 'block';
  }

  lightboxSourcePre.textContent = source;
  lightboxSourcePre.hidden = true;
  lightboxViewport.hidden = false;
  lightboxSourceBtn.classList.remove('active');

  lightboxEl.hidden = false;
  document.body.classList.add('lightbox-open');

  // Fit comfortably inside viewport on open while keeping crisp 1:1 for smaller diagrams
  const vw = Math.max(200, lightboxViewport.clientWidth - 48);
  const vh = Math.max(200, lightboxViewport.clientHeight - 48);
  const fitRatio = Math.min(vw / lightboxBaseWidth, vh / lightboxBaseHeight);
  lightboxFitScale = Math.min(1.25, Math.max(0.25, fitRatio));

  resetLightboxView();
}

function closeLightbox(): void {
  lightboxEl.hidden = true;
  document.body.classList.remove('lightbox-open');
}

function zoomLightbox(factor: number): void {
  lightboxScale = Math.min(5, Math.max(0.2, lightboxScale * factor));
  applyLightboxTransform();
}

async function copyTextToClipboard(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    showToast('Clipboard copy failed');
  }
}

function exportLightboxPng(): void {
  const svgEl = lightboxCanvas.querySelector('svg');
  if (!svgEl) {
    showToast('No SVG available to export');
    return;
  }

  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const width = Math.max(100, Math.ceil(lightboxBaseWidth));
  const height = Math.max(100, Math.ceil(lightboxBaseHeight));
  clone.style.width = '';
  clone.style.height = '';

  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  const svgString = new XMLSerializer().serializeToString(clone);
  const svgBase64 = btoa(unescape(encodeURIComponent(svgString)));
  const imgSrc = `data:image/svg+xml;base64,${svgBase64}`;

  const img = new Image();
  img.onload = () => {
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      showToast('Canvas export unavailable');
      return;
    }
    ctx.fillStyle = currentColorKind === 'light' ? '#ffffff' : '#0e1726';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);

    const pngDataUrl = canvas.toDataURL('image/png');
    const baseName = currentFileName.replace(/\.[^.]+$/, '') || 'diagram';
    vscode.postMessage({
      type: 'savePng',
      dataUrl: pngDataUrl,
      suggestedName: `${baseName}-mermaid.png`,
    });
  };
  img.onerror = () => {
    showToast('Failed to rasterize SVG to PNG');
  };
  img.src = imgSrc;
}

// ---------- Scroll Sync & TOC Scrollspy ----------

function getLineAnchors(): Array<{ line: number; top: number }> {
  const containerRect = scrollContainer.getBoundingClientRect();
  const scrollTop = scrollContainer.scrollTop;
  const elements = Array.from(articleEl.querySelectorAll<HTMLElement>('[data-line]'));
  const anchors: Array<{ line: number; top: number }> = [];

  for (const el of elements) {
    const line = Number.parseInt(el.dataset.line ?? '', 10);
    if (Number.isNaN(line)) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    const top = rect.top - containerRect.top + scrollTop;
    anchors.push({ line, top });
  }

  anchors.sort((a, b) => a.line - b.line);
  return anchors;
}

function scrollToSourceLine(targetLine: number): void {
  const anchors = getLineAnchors();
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

  suppressOutgoingScrollUntil = Date.now() + 250;
  scrollContainer.scrollTo({
    top: Math.max(0, targetTop - 16),
    behavior: 'auto',
  });
  updateTocActiveHeading();
}

function computeTopVisibleLine(): number | null {
  const anchors = getLineAnchors();
  if (anchors.length === 0) {
    return null;
  }

  const currentTop = scrollContainer.scrollTop + 20;
  let prev = anchors[0];
  let next = anchors[anchors.length - 1];

  for (const anchor of anchors) {
    if (anchor.top <= currentTop) {
      prev = anchor;
    }
    if (anchor.top >= currentTop) {
      next = anchor;
      break;
    }
  }

  if (next.top > prev.top) {
    const ratio = (currentTop - prev.top) / (next.top - prev.top);
    return Math.round(prev.line + ratio * (next.line - prev.line));
  }
  return prev.line;
}

function updateTocActiveHeading(): void {
  if (!tocOpen || currentToc.length === 0) {
    return;
  }
  const containerTop = scrollContainer.getBoundingClientRect().top;
  let activeId = currentToc[0].id;

  for (const item of currentToc) {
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

  tocList.querySelectorAll<HTMLButtonElement>('.md-toc-link').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tocId === activeId);
  });
}

// ---------- Export Snapshot Collector ----------

function buildCleanExportHtml(): string {
  const wrapper = document.createElement('div');
  if (!frontmatterHost.hidden && frontmatterHost.innerHTML) {
    wrapper.innerHTML += frontmatterHost.innerHTML;
  }

  const clone = articleEl.cloneNode(true) as HTMLElement;
  // Strip interactive-only controls from exported HTML
  clone.querySelectorAll('.md-mermaid-toolbar, .md-mermaid-source, .md-copy-btn').forEach((el) => {
    el.remove();
  });
  clone.querySelectorAll('.md-mermaid-stage').forEach((el) => {
    el.removeAttribute('data-action');
    el.removeAttribute('title');
  });

  wrapper.appendChild(clone);
  return wrapper.innerHTML;
}

// ---------- Event Listeners ----------

tocToggleBtn.addEventListener('click', () => {
  tocOpen = !tocOpen;
  vscode.setState<PersistedViewState>({ tocOpen });
  applyAppearance();
  updateTocActiveHeading();
  vscode.postMessage({ type: 'setTocOpen', open: tocOpen });
});

pinBtn.addEventListener('click', () => {
  vscode.postMessage({ type: 'togglePin' });
});

syncBtn.addEventListener('click', () => {
  currentScrollSync = !currentScrollSync;
  applyAppearance();
  vscode.postMessage({ type: 'toggleScrollSync', enabled: currentScrollSync });
});

readerBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  const nextOpen = readerPopover.hidden;
  exportMenu.hidden = true;
  readerPopover.hidden = !nextOpen;
  readerBtn.classList.toggle('active', nextOpen);
  readerBtn.setAttribute('aria-expanded', String(nextOpen));
});

fontDecBtn.addEventListener('click', () => {
  setFontSize(currentFontSize - FONT_SIZE_STEP);
});

fontIncBtn.addEventListener('click', () => {
  setFontSize(currentFontSize + FONT_SIZE_STEP);
});

fontResetBtn.addEventListener('click', () => {
  setFontSize(DEFAULT_FONT_SIZE);
});

themeSegmented.addEventListener('click', (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-theme-option]');
  if (!btn) {
    return;
  }
  const val = btn.dataset.themeOption;
  if (val === 'native' || val === 'github' || val === 'editorial') {
    currentTheme = val;
    applyAppearance();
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
    vscode.postMessage({ type: 'setReadingWidth', width: currentWidth });
  }
});

exportBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  readerPopover.hidden = true;
  readerBtn.classList.remove('active');
  readerBtn.setAttribute('aria-expanded', 'false');
  exportMenu.hidden = !exportMenu.hidden;
});

document.addEventListener('click', (event) => {
  const target = event.target as Node;
  if (!exportMenu.hidden && !exportMenu.contains(target) && target !== exportBtn) {
    exportMenu.hidden = true;
  }
  if (!readerPopover.hidden && !readerPopover.contains(target) && target !== readerBtn) {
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
  const mode = btn.dataset.exportMode as 'saveHtml' | 'openBrowser' | 'copyHtml' | undefined;
  exportMenu.hidden = true;
  if (mode) {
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
    const target = document.getElementById(id);
    if (target) {
      suppressOutgoingScrollUntil = Date.now() + 300;
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
  if (!Number.isNaN(line) && currentScrollSync) {
    vscode.postMessage({ type: 'revealLine', line });
  }
});

scrollContainer.addEventListener('scroll', () => {
  updateTocActiveHeading();

  if (saveScrollTimer !== null) {
    window.clearTimeout(saveScrollTimer);
  }
  saveScrollTimer = window.setTimeout(() => {
    saveScrollTimer = null;
    vscode.postMessage({ type: 'saveScrollPosition', scrollTop: scrollContainer.scrollTop });
  }, 250);

  if (!currentScrollSync || Date.now() < suppressOutgoingScrollUntil) {
    return;
  }
  if (scrollRafId !== null) {
    return;
  }
  scrollRafId = window.requestAnimationFrame(() => {
    scrollRafId = null;
    if (!currentScrollSync || Date.now() < suppressOutgoingScrollUntil) {
      return;
    }
    const line = computeTopVisibleLine();
    if (line !== null) {
      vscode.postMessage({ type: 'revealLine', line });
    }
  });
});

// Article click delegation: checkboxes, copy code, mermaid actions, links
articleEl.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;

  // 1. Task list checkbox toggle
  if (target instanceof HTMLInputElement && target.classList.contains('md-task-checkbox')) {
    const line = Number.parseInt(target.dataset.taskLine ?? '', 10);
    if (!Number.isNaN(line)) {
      const li = target.closest('.md-task-item');
      li?.classList.toggle('md-task-checked', target.checked);
      vscode.postMessage({ type: 'toggleTask', line, checked: target.checked });
    }
    return;
  }

  // 2. Code block copy button
  const copyBtn = target.closest<HTMLButtonElement>('.md-copy-btn');
  if (copyBtn) {
    const code = decodeBase64Utf8(copyBtn.dataset.copyCode ?? '');
    void copyTextToClipboard(code, 'Code copied');
    const prev = copyBtn.textContent;
    copyBtn.textContent = 'Copied';
    window.setTimeout(() => {
      copyBtn.textContent = prev || 'Copy';
    }, 1200);
    return;
  }

  // 3. Mermaid card actions
  const mermaidActionEl = target.closest<HTMLElement>('[data-action^="mermaid-"]');
  if (mermaidActionEl) {
    const card = mermaidActionEl.closest<HTMLDivElement>('.md-mermaid-card');
    if (!card) {
      return;
    }
    const action = mermaidActionEl.dataset.action;
    if (action === 'mermaid-expand') {
      openLightbox(card);
    } else if (action === 'mermaid-source') {
      const srcPre = card.querySelector<HTMLPreElement>('.md-mermaid-source');
      if (srcPre) {
        srcPre.hidden = !srcPre.hidden;
        mermaidActionEl.classList.toggle('active', !srcPre.hidden);
      }
    } else if (action === 'mermaid-copy-svg') {
      const svg = card.querySelector('.md-mermaid-stage svg');
      if (svg) {
        void copyTextToClipboard(svg.outerHTML, 'SVG copied');
      } else {
        showToast('Diagram SVG not ready');
      }
    }
    return;
  }

  // 4. Link navigation
  const anchor = target.closest<HTMLAnchorElement>('a[href]');
  if (anchor) {
    const href = anchor.getAttribute('href') ?? '';
    if (!href) {
      return;
    }
    event.preventDefault();
    if (href.startsWith('#')) {
      const targetId = decodeURIComponent(href.slice(1));
      const el = document.getElementById(targetId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    vscode.postMessage({ type: 'openLink', href });
  }
});

// Double-click to jump to exact source line in Editor
articleEl.addEventListener('dblclick', (event) => {
  const target = event.target as HTMLElement;
  if (
    target.closest('button') ||
    target.closest('a') ||
    target.closest('input') ||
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

// Lightbox controls
document.getElementById('lightboxCloseBtn')?.addEventListener('click', closeLightbox);
document.getElementById('lightboxZoomInBtn')?.addEventListener('click', () => zoomLightbox(1.2));
document.getElementById('lightboxZoomOutBtn')?.addEventListener('click', () => zoomLightbox(1 / 1.2));
document.getElementById('lightboxResetBtn')?.addEventListener('click', resetLightboxView);
document.getElementById('lightboxCopySvgBtn')?.addEventListener('click', () => {
  void copyTextToClipboard(lightboxActiveSvg, 'SVG copied');
});
document.getElementById('lightboxSavePngBtn')?.addEventListener('click', exportLightboxPng);

lightboxSourceBtn.addEventListener('click', () => {
  lightboxShowingSource = !lightboxShowingSource;
  lightboxSourcePre.hidden = !lightboxShowingSource;
  lightboxViewport.hidden = lightboxShowingSource;
  lightboxSourceBtn.classList.toggle('active', lightboxShowingSource);
});

lightboxEl.addEventListener('click', (event) => {
  if (event.target === lightboxEl) {
    closeLightbox();
  }
});

lightboxViewport.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    zoomLightbox(factor);
  },
  { passive: false }
);

lightboxViewport.addEventListener('pointerdown', (event) => {
  lightboxDragging = true;
  lightboxDragStartX = event.clientX - lightboxPanX;
  lightboxDragStartY = event.clientY - lightboxPanY;
  lightboxViewport.setPointerCapture(event.pointerId);
  lightboxViewport.classList.add('dragging');
});

lightboxViewport.addEventListener('pointermove', (event) => {
  if (!lightboxDragging) {
    return;
  }
  lightboxPanX = event.clientX - lightboxDragStartX;
  lightboxPanY = event.clientY - lightboxDragStartY;
  applyLightboxTransform();
});

lightboxViewport.addEventListener('pointerup', () => {
  lightboxDragging = false;
  lightboxViewport.classList.remove('dragging');
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!lightboxEl.hidden) {
      closeLightbox();
      return;
    }
    if (!readerPopover.hidden) {
      readerPopover.hidden = true;
      readerBtn.classList.remove('active');
      readerBtn.setAttribute('aria-expanded', 'false');
    }
    if (!exportMenu.hidden) {
      exportMenu.hidden = true;
    }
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
      currentScrollSync = p.scrollSync;
      currentPinned = p.pinned;
      currentShowHeader = p.showHeader;
      currentColorKind = p.colorThemeKind;
      currentIsTrusted = p.isWorkspaceTrusted;
      currentTrustedHosts = p.trustedIframeHosts;
      if (isNewDocument) {
        tocOpen = p.tocOpen;
        vscode.setState<PersistedViewState>({ tocOpen });
      }

      fileNameEl.textContent = p.fileName;
      customCssEl.textContent = p.customCss;
      tocStatsEl.textContent = formatDocumentStats(p.stats);

      applyAppearance();
      renderFrontmatter(p.frontmatter);
      renderToc(p.toc);

      const safeHtml = sanitizeHtmlForWebview(p.html);
      articleEl.innerHTML = safeHtml;
      void renderMermaidDiagrams(p.version).then(() => {
        if (isNewDocument && p.restoreScrollTop !== null && p.restoreScrollTop > 0) {
          suppressOutgoingScrollUntil = Date.now() + 250;
          scrollContainer.scrollTop = p.restoreScrollTop;
          updateTocActiveHeading();
        }
      });

      if (isNewDocument && p.restoreScrollTop !== null && p.restoreScrollTop > 0) {
        suppressOutgoingScrollUntil = Date.now() + 250;
        scrollContainer.scrollTop = p.restoreScrollTop;
        updateTocActiveHeading();
      } else if (isNewDocument) {
        scrollContainer.scrollTop = 0;
      }
      break;
    }

    case 'scrollToLine': {
      if (currentScrollSync) {
        scrollToSourceLine(msg.line);
      }
      break;
    }

    case 'toggleToc': {
      tocOpen = !tocOpen;
      vscode.setState<PersistedViewState>({ tocOpen });
      applyAppearance();
      updateTocActiveHeading();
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
      if (s.showHeader !== undefined) {
        currentShowHeader = s.showHeader;
      }
      if (s.colorThemeKind !== undefined) {
        currentColorKind = s.colorThemeKind;
      }
      if (s.customCss !== undefined) {
        customCssEl.textContent = s.customCss;
      }
      applyAppearance();
      if (colorChanged) {
        void renderMermaidDiagrams(lastRenderVersion);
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

// Handshake with host
applyAppearance();
vscode.postMessage({ type: 'ready' });
