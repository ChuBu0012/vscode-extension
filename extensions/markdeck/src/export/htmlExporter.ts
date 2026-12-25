import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ReadingWidth, ThemePreset, VsCodeColorThemeKind } from '../types';

export interface SelfContainedHtmlOptions {
  title: string;
  articleHtml: string;
  theme: ThemePreset;
  readingWidth: ReadingWidth;
  fontSize?: number;
  colorThemeKind: VsCodeColorThemeKind;
  customCss: string;
  extensionDistDir: string;
  forPrint?: boolean;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inlineKatexCssWithFonts(katexDir: string): string {
  const cssPath = path.join(katexDir, 'katex.min.css');
  if (!fs.existsSync(cssPath)) {
    return '';
  }
  const rawCss = fs.readFileSync(cssPath, 'utf8');
  const fontsDir = path.join(katexDir, 'fonts');

  // Inline .woff2 font files as data URIs and drop legacy .woff/.ttf fallbacks for compactness
  return rawCss.replace(
    /url\(fonts\/([^)]+)\)/g,
    (match, fontFile: string) => {
      const cleanName = fontFile.replace(/['"]/g, '');
      if (!cleanName.endsWith('.woff2')) {
        return match;
      }
      const fullPath = path.join(fontsDir, cleanName);
      if (!fs.existsSync(fullPath)) {
        return match;
      }
      const b64 = fs.readFileSync(fullPath).toString('base64');
      return `url(data:font/woff2;base64,${b64})`;
    }
  );
}

export function buildSelfContainedHtml(opts: SelfContainedHtmlOptions): string {
  const stylesPath = path.join(opts.extensionDistDir, 'webview.css');
  const baseCss = fs.existsSync(stylesPath) ? fs.readFileSync(stylesPath, 'utf8') : '';
  const katexCss = inlineKatexCssWithFonts(path.join(opts.extensionDistDir, 'katex'));

  const fontSizeOverride =
    typeof opts.fontSize === 'number' && Number.isFinite(opts.fontSize)
      ? `:root, body { --md-body-size: ${opts.fontSize}px; }`
      : '';

  const exportOverrides = `
${fontSizeOverride}
html, body {
  height: auto !important;
  overflow: auto !important;
}
.md-export-container {
  max-width: var(--md-content-max-width);
  margin: 0 auto;
  padding: 36px 28px 72px;
}
@media print {
  .md-export-container {
    max-width: 100%;
    padding: 0;
  }
}
`;

  const printTriggerScript = opts.forPrint
    ? `<script>window.addEventListener('load', function () { setTimeout(function () { window.print(); }, 250); });</script>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(opts.title)}</title>
  <style>${katexCss}</style>
  <style>${baseCss}</style>
  <style>${exportOverrides}</style>
  ${opts.customCss ? `<style>${opts.customCss}</style>` : ''}
</head>
<body data-theme-preset="${escapeHtml(opts.theme)}" data-reading-width="${escapeHtml(opts.readingWidth)}" data-color-kind="${escapeHtml(opts.colorThemeKind)}">
  <main class="md-export-container">
    ${opts.articleHtml}
  </main>
  ${printTriggerScript}
</body>
</html>
`;
}

export function writeTempPrintHtml(fileName: string, html: string): string {
  const safeBase = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.[^.]+$/, '') || 'markdeck';
  const outPath = path.join(os.tmpdir(), `markdeck-print-${safeBase}-${Date.now()}.html`);
  fs.writeFileSync(outPath, html, 'utf8');
  return outPath;
}
