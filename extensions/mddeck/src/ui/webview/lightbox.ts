import type { VsCodeColorThemeKind } from '../../types';
import { copyTextToClipboard, decodeBase64Utf8 } from './utils';

export interface LightboxCallbacks {
  getColorKind: () => VsCodeColorThemeKind;
  getFileName: () => string;
  showToast: (text: string) => void;
  onSavePng: (dataUrl: string, suggestedName: string) => void;
}

type LightboxMode = 'mermaid' | 'image';

/**
 * Unified Zoom/Pan Lightbox supporting both Mermaid SVG diagrams (true vector scaling,
 * SVG/PNG export, source toggle) and Markdown images (alt caption + dimensions),
 * with zoom-to-cursor and keyboard shortcuts (+, -, 0, S, Esc).
 */
export class UnifiedLightbox {
  private mode: LightboxMode = 'mermaid';
  private scale = 1;
  private fitScale = 1;
  private baseWidth = 600;
  private baseHeight = 400;
  private panX = 0;
  private panY = 0;
  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private activeSvg = '';
  private showingSource = false;
  private previouslyFocusedEl: HTMLElement | null = null;

  private readonly root: HTMLDivElement;
  private readonly titleEl: HTMLSpanElement;
  private readonly viewport: HTMLDivElement;
  private readonly canvas: HTMLDivElement;
  private readonly sourcePre: HTMLPreElement;
  private readonly captionEl: HTMLDivElement;
  private readonly zoomLabel: HTMLSpanElement;
  private readonly sourceBtn: HTMLButtonElement;
  private readonly copySvgBtn: HTMLButtonElement;
  private readonly savePngBtn: HTMLButtonElement;

  constructor(private readonly callbacks: LightboxCallbacks) {
    this.root = document.getElementById('mermaidLightbox') as HTMLDivElement;
    this.titleEl = document.getElementById('lightboxTitle') as HTMLSpanElement;
    this.viewport = document.getElementById('lightboxViewport') as HTMLDivElement;
    this.canvas = document.getElementById('lightboxCanvas') as HTMLDivElement;
    this.sourcePre = document.getElementById('lightboxSource') as HTMLPreElement;
    this.captionEl = document.getElementById('lightboxCaption') as HTMLDivElement;
    this.zoomLabel = document.getElementById('lightboxZoomLabel') as HTMLSpanElement;
    this.sourceBtn = document.getElementById('lightboxSourceBtn') as HTMLButtonElement;
    this.copySvgBtn = document.getElementById('lightboxCopySvgBtn') as HTMLButtonElement;
    this.savePngBtn = document.getElementById('lightboxSavePngBtn') as HTMLButtonElement;

    this.bindEvents();
  }

  public get isOpen(): boolean {
    return !this.root.hidden;
  }

  public openMermaid(card: HTMLDivElement): void {
    const stage = card.querySelector<HTMLDivElement>('.md-mermaid-stage');
    const svgEl = stage?.querySelector<SVGSVGElement>('svg');
    const source = decodeBase64Utf8(card.dataset.mermaidSrc ?? '');

    if (!svgEl) {
      this.callbacks.showToast('Diagram is not rendered yet');
      return;
    }

    this.mode = 'mermaid';
    this.activeSvg = svgEl.outerHTML;
    this.showingSource = false;

    this.titleEl.textContent = 'Mermaid Diagram';
    this.sourceBtn.hidden = false;
    this.copySvgBtn.hidden = false;
    this.savePngBtn.hidden = false;
    this.captionEl.hidden = true;
    this.captionEl.textContent = '';

    this.canvas.innerHTML = this.activeSvg;
    const clonedSvg = this.canvas.querySelector<SVGSVGElement>('svg');
    if (clonedSvg) {
      const intrinsic = this.readSvgIntrinsicSize(clonedSvg);
      this.baseWidth = intrinsic.width;
      this.baseHeight = intrinsic.height;
      clonedSvg.removeAttribute('width');
      clonedSvg.removeAttribute('height');
      clonedSvg.style.maxWidth = 'none';
      clonedSvg.style.display = 'block';
    }

    this.sourcePre.textContent = source;
    this.sourcePre.hidden = true;
    this.viewport.hidden = false;
    this.sourceBtn.classList.remove('active');

    this.showAndFit();
  }

  public openImage(imgEl: HTMLImageElement): void {
    const src = imgEl.currentSrc || imgEl.getAttribute('src') || '';
    if (!src) {
      return;
    }

    this.mode = 'image';
    this.activeSvg = '';
    this.showingSource = false;

    const alt = imgEl.getAttribute('alt')?.trim() ?? '';
    const natW = imgEl.naturalWidth || Math.round(imgEl.getBoundingClientRect().width) || 600;
    const natH = imgEl.naturalHeight || Math.round(imgEl.getBoundingClientRect().height) || 400;
    this.baseWidth = Math.max(48, natW);
    this.baseHeight = Math.max(48, natH);

    this.titleEl.textContent = alt || 'Image Preview';
    this.sourceBtn.hidden = true;
    this.copySvgBtn.hidden = true;
    this.savePngBtn.hidden = true;
    this.sourcePre.hidden = true;
    this.viewport.hidden = false;

    const cloned = document.createElement('img');
    cloned.src = src;
    cloned.alt = alt;
    cloned.className = 'md-lightbox-img';
    cloned.draggable = false;

    this.canvas.innerHTML = '';
    this.canvas.appendChild(cloned);

    const dims = `${this.baseWidth} × ${this.baseHeight}`;
    this.captionEl.textContent = alt ? `${alt}  ·  ${dims}` : dims;
    this.captionEl.hidden = false;

    this.showAndFit();
  }

  public close(): void {
    this.root.hidden = true;
    document.body.classList.remove('lightbox-open');
    const restoreTarget = this.previouslyFocusedEl;
    this.previouslyFocusedEl = null;
    if (restoreTarget && typeof restoreTarget.focus === 'function') {
      restoreTarget.focus();
    }
  }

  public handleKeydown(event: KeyboardEvent): boolean {
    if (!this.isOpen) {
      return false;
    }
    if (event.key === 'Tab') {
      const focusable = this.getFocusableControls();
      if (focusable.length > 0) {
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey && (active === first || !this.root.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !this.root.contains(active))) {
          event.preventDefault();
          first.focus();
        }
      } else {
        event.preventDefault();
      }
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return true;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      this.zoomBy(1.2);
      return true;
    }
    if (event.key === '-') {
      event.preventDefault();
      this.zoomBy(1 / 1.2);
      return true;
    }
    if (event.key === '0') {
      event.preventDefault();
      this.resetView();
      return true;
    }
    if ((event.key === 's' || event.key === 'S') && this.mode === 'mermaid') {
      event.preventDefault();
      this.toggleSource();
      return true;
    }
    return false;
  }

  private getFocusableControls(): HTMLElement[] {
    return Array.from(
      this.root.querySelectorAll<HTMLElement>(
        'button:not([disabled]):not([hidden]), [href], [tabindex]:not([tabindex="-1"])'
      )
    ).filter((el) => !el.hidden && el.offsetParent !== null);
  }

  private showAndFit(): void {
    this.previouslyFocusedEl = document.activeElement as HTMLElement | null;
    this.root.hidden = false;
    document.body.classList.add('lightbox-open');

    const vw = Math.max(200, this.viewport.clientWidth - 48);
    const vh = Math.max(200, this.viewport.clientHeight - 48);
    const fitRatio = Math.min(vw / this.baseWidth, vh / this.baseHeight);
    this.fitScale =
      this.mode === 'image'
        ? Math.min(1, Math.max(0.15, fitRatio))
        : Math.min(1.25, Math.max(0.25, fitRatio));

    this.resetView();
    const closeBtn = document.getElementById('lightboxCloseBtn');
    if (closeBtn && typeof closeBtn.focus === 'function') {
      closeBtn.focus();
    }
  }

  private applyTransform(): void {
    const w = Math.round(this.baseWidth * this.scale);
    const h = Math.round(this.baseHeight * this.scale);

    const mediaEl = this.canvas.firstElementChild as HTMLElement | SVGElement | null;
    if (mediaEl) {
      mediaEl.style.width = `${w}px`;
      mediaEl.style.height = `${h}px`;
    }

    this.canvas.style.transform = `translate(${Math.round(this.panX)}px, ${Math.round(this.panY)}px)`;
    this.zoomLabel.textContent = `${Math.round(this.scale * 100)}%`;
  }

  private resetView(): void {
    this.scale = this.fitScale;
    this.panX = 0;
    this.panY = 0;
    this.applyTransform();
  }

  private zoomBy(factor: number, clientX?: number, clientY?: number): void {
    const prevScale = this.scale;
    const nextScale = Math.min(5, Math.max(0.15, prevScale * factor));
    if (nextScale === prevScale) {
      return;
    }

    // Zoom-to-cursor: preserve pointer position relative to viewport center
    if (clientX !== undefined && clientY !== undefined) {
      const rect = this.viewport.getBoundingClientRect();
      const pointerX = clientX - (rect.left + rect.width / 2);
      const pointerY = clientY - (rect.top + rect.height / 2);
      const ratio = nextScale / prevScale;
      this.panX = pointerX - (pointerX - this.panX) * ratio;
      this.panY = pointerY - (pointerY - this.panY) * ratio;
    }

    this.scale = nextScale;
    this.applyTransform();
  }

  private toggleSource(): void {
    if (this.mode !== 'mermaid') {
      return;
    }
    this.showingSource = !this.showingSource;
    this.sourcePre.hidden = !this.showingSource;
    this.viewport.hidden = this.showingSource;
    this.sourceBtn.classList.toggle('active', this.showingSource);
  }

  private readSvgIntrinsicSize(svgEl: SVGSVGElement): { width: number; height: number } {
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

  private exportPng(): void {
    if (this.mode !== 'mermaid') {
      return;
    }
    const svgEl = this.canvas.querySelector<SVGSVGElement>('svg');
    if (!svgEl) {
      this.callbacks.showToast('No SVG available to export');
      return;
    }

    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    const width = Math.max(100, Math.ceil(this.baseWidth));
    const height = Math.max(100, Math.ceil(this.baseHeight));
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
      const dpiScale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = width * dpiScale;
      canvas.height = height * dpiScale;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        this.callbacks.showToast('Canvas export unavailable');
        return;
      }
      ctx.fillStyle = this.callbacks.getColorKind() === 'light' ? '#ffffff' : '#0e1726';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(dpiScale, dpiScale);
      ctx.drawImage(img, 0, 0, width, height);

      const pngDataUrl = canvas.toDataURL('image/png');
      const baseName = this.callbacks.getFileName().replace(/\.[^.]+$/, '') || 'diagram';
      this.callbacks.onSavePng(pngDataUrl, `${baseName}-mermaid.png`);
    };
    img.onerror = () => {
      this.callbacks.showToast('Failed to rasterize SVG to PNG');
    };
    img.src = imgSrc;
  }

  private bindEvents(): void {
    document.getElementById('lightboxCloseBtn')?.addEventListener('click', () => this.close());
    document.getElementById('lightboxZoomInBtn')?.addEventListener('click', () => this.zoomBy(1.2));
    document
      .getElementById('lightboxZoomOutBtn')
      ?.addEventListener('click', () => this.zoomBy(1 / 1.2));
    document.getElementById('lightboxResetBtn')?.addEventListener('click', () => this.resetView());
    this.sourceBtn.addEventListener('click', () => this.toggleSource());
    this.copySvgBtn.addEventListener('click', () => {
      void copyTextToClipboard(
        this.activeSvg,
        () => this.callbacks.showToast('SVG copied'),
        () => this.callbacks.showToast('Clipboard copy failed')
      );
    });
    this.savePngBtn.addEventListener('click', () => this.exportPng());

    this.root.addEventListener('click', (event) => {
      if (event.target === this.root) {
        this.close();
      }
    });

    this.viewport.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.zoomBy(factor, event.clientX, event.clientY);
      },
      { passive: false }
    );

    this.viewport.addEventListener('pointerdown', (event) => {
      this.dragging = true;
      this.dragStartX = event.clientX - this.panX;
      this.dragStartY = event.clientY - this.panY;
      this.viewport.setPointerCapture(event.pointerId);
      this.viewport.classList.add('dragging');
    });

    this.viewport.addEventListener('pointermove', (event) => {
      if (!this.dragging) {
        return;
      }
      this.panX = event.clientX - this.dragStartX;
      this.panY = event.clientY - this.dragStartY;
      this.applyTransform();
    });

    const stopDrag = () => {
      this.dragging = false;
      this.viewport.classList.remove('dragging');
    };
    this.viewport.addEventListener('pointerup', stopDrag);
    this.viewport.addEventListener('pointercancel', stopDrag);
  }
}
