import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const EXT_DIR = path.join(REPO_ROOT, 'extensions/mddeck');
const DIST_DIR = path.join(EXT_DIR, 'dist');
const OUT_DIR = path.join(REPO_ROOT, 'docs/screenshots/mddeck');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

fs.mkdirSync(OUT_DIR, { recursive: true });

// Use the real compiled renderEngine.js so screenshots render authentic MDDeck output
const { renderMarkdown } = require(path.join(DIST_DIR, 'renderEngine.js'));
const showcaseMd = fs.readFileSync(path.join(EXT_DIR, 'examples/showcase.md'), 'utf8');
const rendered = renderMarkdown(showcaseMd, {
  isWorkspaceTrusted: true,
  trustedIframeHosts: ['www.youtube.com'],
  allowRemoteImages: true,
  isReadOnly: false,
  codeWordWrap: false,
});

const panelSrc = fs.readFileSync(path.join(EXT_DIR, 'src/preview/previewPanel.ts'), 'utf8');
const bodyMatch = panelSrc.match(/<div id="app" class="md-app">([\s\S]*?)<script nonce=/);
if (!bodyMatch) {
  throw new Error('Could not extract HTML body from previewPanel.ts');
}
const shellInner = `<div id="app" class="md-app">${bodyMatch[1]}`;

const darkVars = `
  :root {
    --vscode-editor-background: #0d1117;
    --vscode-sideBar-background: #161b22;
    --vscode-input-background: #0d1117;
    --vscode-editor-foreground: #e6edf3;
    --vscode-descriptionForeground: #8b949e;
    --vscode-panel-border: rgba(240, 246, 252, 0.14);
    --vscode-textLink-foreground: #58a6ff;
    --vscode-button-background: #2f81f7;
    --vscode-button-foreground: #ffffff;
    --vscode-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --vscode-editor-font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
  }
`;

const lightVars = `
  :root {
    --vscode-editor-background: #ffffff;
    --vscode-sideBar-background: #f6f8fa;
    --vscode-input-background: #ffffff;
    --vscode-editor-foreground: #1f2328;
    --vscode-descriptionForeground: #656d76;
    --vscode-panel-border: rgba(31, 35, 40, 0.14);
    --vscode-textLink-foreground: #0969da;
    --vscode-button-background: #0969da;
    --vscode-button-foreground: #ffffff;
    --vscode-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --vscode-editor-font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
  }
`;

function buildPageHtml({
  theme = 'native',
  readingWidth = 'normal',
  colorThemeKind = 'dark',
  tocOpen = false,
  postRenderScript = '',
}) {
  const vars = colorThemeKind === 'light' ? lightVars : darkVars;
  const payload = {
    documentUri: 'file:///workspace/examples/showcase.md',
    fileName: 'showcase.md',
    html: rendered.html,
    toc: rendered.toc,
    frontmatter: rendered.frontmatter,
    stats: rendered.stats,
    lineCount: rendered.lineCount,
    theme,
    readingWidth,
    fontSize: 15,
    codeWordWrap: false,
    scrollSync: true,
    pinned: false,
    isReadOnly: false,
    tocOpen,
    restoreScrollTop: null,
    pendingAnchor: null,
    showHeader: true,
    colorThemeKind,
    isWorkspaceTrusted: true,
    trustedIframeHosts: ['www.youtube.com'],
    customCss: '',
    version: 1,
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <style>${vars}</style>
  <link rel="stylesheet" href="file://${path.join(DIST_DIR, 'katex/katex.min.css')}">
  <link rel="stylesheet" href="file://${path.join(DIST_DIR, 'webview.css')}">
  <style id="mddeckCustomCss"></style>
  <script>
    window.acquireVsCodeApi = () => ({
      postMessage: (msg) => {
        if (msg && msg.type === 'ready') {
          setTimeout(() => {
            window.dispatchEvent(new MessageEvent('message', {
              data: { type: 'render', payload: ${JSON.stringify(payload)} }
            }));
            setTimeout(() => { ${postRenderScript} }, 750);
          }, 30);
        }
      },
      getState: () => ({ tocOpen: ${tocOpen} }),
      setState: () => {}
    });
  </script>
</head>
<body data-theme-preset="${theme}" data-reading-width="${readingWidth}" data-color-kind="${colorThemeKind}" style="--md-body-size: 15px;">
  ${shellInner}
  <script src="file://${path.join(DIST_DIR, 'mermaid.min.js')}"></script>
  <script src="file://${path.join(DIST_DIR, 'webview.js')}"></script>
</body>
</html>`;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mddeck-shots-'));
const shots = [
  {
    name: 'preview-dark.png',
    size: '1120,820',
    html: buildPageHtml({
      theme: 'native',
      colorThemeKind: 'dark',
      tocOpen: true,
      postRenderScript: `document.getElementById('scrollContainer').scrollTop = 180;`,
    }),
  },
  {
    name: 'preview-light-editorial.png',
    size: '1120,820',
    html: buildPageHtml({
      theme: 'editorial',
      colorThemeKind: 'light',
      tocOpen: false,
      postRenderScript: `
        const h = Array.from(document.querySelectorAll('h2')).find((el) => el.textContent.includes('Math'));
        if (h) h.scrollIntoView({ behavior: 'instant', block: 'start' });
      `,
    }),
  },
  {
    name: 'mermaid-lightbox.png',
    size: '1120,760',
    html: buildPageHtml({
      theme: 'native',
      colorThemeKind: 'dark',
      tocOpen: false,
      postRenderScript: `
        const btn = document.querySelector('[data-action="mermaid-expand"]');
        if (btn) btn.click();
      `,
    }),
  },
  {
    name: 'reader-popover.png',
    size: '1040,680',
    html: buildPageHtml({
      theme: 'github',
      colorThemeKind: 'dark',
      tocOpen: true,
      postRenderScript: `
        const btn = document.getElementById('readerBtn');
        if (btn) btn.click();
      `,
    }),
  },
];

try {
  for (const s of shots) {
    const htmlPath = path.join(tmpDir, s.name.replace('.png', '.html'));
    const outPath = path.join(OUT_DIR, s.name);
    fs.writeFileSync(htmlPath, s.html, 'utf8');
    execFileSync(
      CHROME,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        `--window-size=${s.size}`,
        '--force-device-scale-factor=2',
        '--virtual-time-budget=3500',
        `--screenshot=${outPath}`,
        `file://${htmlPath}`,
      ],
      { stdio: 'inherit' }
    );
    console.log(`Generated ${outPath}`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
