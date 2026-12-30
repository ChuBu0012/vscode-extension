import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { Logger } from '../logger';
import type { ReadingWidth, ThemePreset, VsCodeColorThemeKind } from '../types';

export const DEFAULT_MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB safety cap per image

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
  /** Map from webview-resolved img src (or raw relative path) -> absolute local filesystem path */
  localImageMap?: ReadonlyMap<string, string>;
  maxInlineImageBytes?: number;
  logger?: Logger;
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

const cachedStaticCss = new Map<string, { baseCss: string; katexCss: string }>();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function sanitizeStyleTagContent(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function inlineKatexCssWithFonts(katexDir: string): Promise<string> {
  const cssPath = path.join(katexDir, 'katex.min.css');
  if (!(await fileExists(cssPath))) {
    return '';
  }

  const rawCss = await fs.readFile(cssPath, 'utf8');
  const fontsDir = path.join(katexDir, 'fonts');
  const fontUrlRe = /url\(fonts\/([^)]+)\)/g;

  const uniqueFiles = new Set<string>();
  for (const match of rawCss.matchAll(fontUrlRe)) {
    const cleanName = match[1].replace(/['"]/g, '');
    if (cleanName.endsWith('.woff2')) {
      uniqueFiles.add(cleanName);
    }
  }

  const encodedFonts = new Map<string, string>();
  await Promise.all(
    Array.from(uniqueFiles).map(async (fontFile) => {
      const fullPath = path.join(fontsDir, fontFile);
      try {
        const buf = await fs.readFile(fullPath);
        encodedFonts.set(fontFile, `url(data:font/woff2;base64,${buf.toString('base64')})`);
      } catch {
        // Ignore missing font
      }
    })
  );

  return rawCss.replace(fontUrlRe, (fullMatch, fontFile: string) => {
    const cleanName = fontFile.replace(/['"]/g, '');
    return encodedFonts.get(cleanName) ?? fullMatch;
  });
}

async function loadStaticExportStyles(
  extensionDistDir: string
): Promise<{ baseCss: string; katexCss: string }> {
  const cached = cachedStaticCss.get(extensionDistDir);
  if (cached) {
    return cached;
  }

  const stylesPath = path.join(extensionDistDir, 'webview.css');
  const [baseCss, katexCss] = await Promise.all([
    (await fileExists(stylesPath)) ? fs.readFile(stylesPath, 'utf8') : Promise.resolve(''),
    inlineKatexCssWithFonts(path.join(extensionDistDir, 'katex')),
  ]);

  const result = { baseCss, katexCss };
  cachedStaticCss.set(extensionDistDir, result);
  return result;
}

/**
 * Replaces local image `src` URLs (matched via `localImageMap`) with inline base64 data URIs
 * up to `maxBytes` per file so exported HTML remains 100% self-contained offline.
 */
export async function inlineLocalImages(
  articleHtml: string,
  localImageMap: ReadonlyMap<string, string>,
  maxBytes = DEFAULT_MAX_INLINE_IMAGE_BYTES,
  logger?: Logger
): Promise<string> {
  if (localImageMap.size === 0) {
    return articleHtml;
  }

  const imgSrcRe = /(<img\b[^>]*?\bsrc\s*=\s*)(?:"([^"]+)"|'([^']+)')/gi;
  const matchedSources = new Set<string>();
  for (const m of articleHtml.matchAll(imgSrcRe)) {
    const src = (m[2] ?? m[3] ?? '').replace(/&amp;/g, '&');
    if (localImageMap.has(src)) {
      matchedSources.add(src);
    }
  }

  if (matchedSources.size === 0) {
    return articleHtml;
  }

  const dataUriBySrc = new Map<string, string>();
  await Promise.all(
    Array.from(matchedSources).map(async (src) => {
      const fsPath = localImageMap.get(src);
      if (!fsPath) {
        return;
      }
      const ext = path.extname(fsPath).toLowerCase();
      const mime = MIME_BY_EXT[ext];
      if (!mime) {
        logger?.warn(`Export: unsupported local image extension skipped (${path.basename(fsPath)})`);
        return;
      }
      try {
        const stat = await fs.stat(fsPath);
        if (!stat.isFile()) {
          return;
        }
        if (stat.size > maxBytes) {
          logger?.warn(
            `Export: skipped inlining ${path.basename(fsPath)} (${(stat.size / (1024 * 1024)).toFixed(1)} MB exceeds ${(maxBytes / (1024 * 1024)).toFixed(1)} MB cap)`
          );
          return;
        }
        const buf = await fs.readFile(fsPath);
        dataUriBySrc.set(src, `data:${mime};base64,${buf.toString('base64')}`);
      } catch (err) {
        logger?.warn(`Export: failed to read local image ${fsPath}: ${String(err)}`);
      }
    })
  );

  if (dataUriBySrc.size === 0) {
    return articleHtml;
  }

  return articleHtml.replace(
    imgSrcRe,
    (fullMatch, prefix: string, doubleVal?: string, singleVal?: string) => {
      const rawSrc = (doubleVal ?? singleVal ?? '').replace(/&amp;/g, '&');
      const dataUri = dataUriBySrc.get(rawSrc);
      if (!dataUri) {
        return fullMatch;
      }
      return `${prefix}"${dataUri}"`;
    }
  );
}

export async function buildSelfContainedHtml(opts: SelfContainedHtmlOptions): Promise<string> {
  const { baseCss, katexCss } = await loadStaticExportStyles(opts.extensionDistDir);

  const inlinedArticleHtml = opts.localImageMap
    ? await inlineLocalImages(
        opts.articleHtml,
        opts.localImageMap,
        opts.maxInlineImageBytes ?? DEFAULT_MAX_INLINE_IMAGE_BYTES,
        opts.logger
      )
    : opts.articleHtml;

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

  const safeCustomCss = opts.customCss ? sanitizeStyleTagContent(opts.customCss) : '';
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
  ${safeCustomCss ? `<style>${safeCustomCss}</style>` : ''}
</head>
<body data-theme-preset="${escapeHtml(opts.theme)}" data-reading-width="${escapeHtml(opts.readingWidth)}" data-color-kind="${escapeHtml(opts.colorThemeKind)}">
  <main class="md-export-container">
    ${inlinedArticleHtml}
  </main>
  ${printTriggerScript}
</body>
</html>
`;
}

const TEMP_PRINT_PREFIX = 'mddeck-print-';
const STALE_TEMP_PRINT_MS = 30 * 60 * 1000; // 30 minutes
const trackedTempPrintFiles = new Set<string>();

/**
 * Removes stale `mddeck-print-*.html` files older than `maxAgeMs` in `tmpDir`
 * so temporary print exports do not leak on disk or leave sensitive docs behind.
 */
export async function sweepStaleTempPrintFiles(
  tmpDir = os.tmpdir(),
  maxAgeMs = STALE_TEMP_PRINT_MS,
  nowMs = Date.now()
): Promise<number> {
  let removed = 0;
  try {
    const entries = await fs.readdir(tmpDir);
    await Promise.all(
      entries
        .filter((name) => name.startsWith(TEMP_PRINT_PREFIX) && name.endsWith('.html'))
        .map(async (name) => {
          const fullPath = path.join(tmpDir, name);
          try {
            const stat = await fs.stat(fullPath);
            if (stat.isFile() && nowMs - stat.mtimeMs >= maxAgeMs) {
              await fs.rm(fullPath, { force: true });
              trackedTempPrintFiles.delete(fullPath);
              removed += 1;
            }
          } catch {
            // Ignore race if file disappeared
          }
        })
    );
  } catch {
    // Ignore tmpDir scan errors
  }
  return removed;
}

/**
 * Cleans up temporary print files created during the current session.
 */
export async function cleanupTempPrintFiles(): Promise<void> {
  const paths = Array.from(trackedTempPrintFiles);
  trackedTempPrintFiles.clear();
  await Promise.all(paths.map((p) => fs.rm(p, { force: true }).catch(() => undefined)));
}

export async function writeTempPrintHtml(
  fileName: string,
  html: string,
  tmpDir = os.tmpdir()
): Promise<string> {
  await sweepStaleTempPrintFiles(tmpDir);
  const safeBase = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.[^.]+$/, '') || 'mddeck';
  const outPath = path.join(tmpDir, `${TEMP_PRINT_PREFIX}${safeBase}-${Date.now()}.html`);
  await fs.writeFile(outPath, html, 'utf8');
  trackedTempPrintFiles.add(outPath);
  return outPath;
}
