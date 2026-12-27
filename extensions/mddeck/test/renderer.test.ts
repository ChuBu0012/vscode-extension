import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildSelfContainedHtml,
  inlineLocalImages,
  sanitizeStyleTagContent,
} from '../src/export/htmlExporter';
import { extractFrontmatter } from '../src/markdown/frontmatter';
import { parseHighlightLines, renderMarkdown } from '../src/markdown/renderer';
import { buildWebviewCsp, isTrustedIframeUrl, sanitizeHostHtml } from '../src/markdown/security';
import { slugifyHeading } from '../src/markdown/sourceMapPlugin';
import { computeDocumentStats } from '../src/markdown/stats';
import { toggleTaskLine } from '../src/markdown/taskListPlugin';
import { MAX_FILE_ENTRIES, MDDeckStateStore, type MementoLike } from '../src/storage/stateStore';

const DEFAULT_OPTS = {
  isWorkspaceTrusted: true,
  trustedIframeHosts: ['www.youtube.com', 'codepen.io'],
  allowRemoteImages: true,
};

function createMemoryMemento(): MementoLike {
  const store = new Map<string, unknown>();
  return {
    get<T>(key: string): T | undefined {
      return store.get(key) as T | undefined;
    },
    async update(key: string, value: unknown): Promise<void> {
      store.set(key, value);
    },
  };
}

describe('Frontmatter extraction', () => {
  it('parses YAML frontmatter and calculates exact line offset', () => {
    const md = ['---', 'title: Spec', 'tags:', '  - a', '  - b', '---', '# Heading'].join('\n');
    const res = extractFrontmatter(md);
    expect(res.frontmatter?.format).toBe('yaml');
    expect(res.frontmatter?.fields.length).toBe(2);
    expect(res.frontmatter?.fields[1]).toEqual({
      key: 'tags',
      value: 'a, b',
      isList: true,
      items: ['a', 'b'],
    });
    expect(res.lineOffset).toBe(6);
    expect(res.body).toBe('# Heading');
  });

  it('parses TOML frontmatter', () => {
    const md = ['+++', 'title = "Demo"', 'tags = ["x", "y"]', '+++', 'Body text'].join('\n');
    const res = extractFrontmatter(md);
    expect(res.frontmatter?.format).toBe('toml');
    expect(res.frontmatter?.fields[0]).toEqual({ key: 'title', value: 'Demo' });
    expect(res.frontmatter?.fields[1].items).toEqual(['x', 'y']);
    expect(res.lineOffset).toBe(4);
  });
});

describe('Markdown rendering pipeline', () => {
  it('renders GFM, extended plugins, alerts, admonitions, math, code, and mermaid', () => {
    const md = [
      '---',
      'title: Test Doc',
      '---',
      '# หัวข้อหลัก',
      '',
      'H~2~O and 2^10^ and ==highlight== and :rocket: and $x^2 + 1$',
      '',
      'Price is $100 + $200.',
      '',
      '$$',
      'a^2 + b^2 = c^2',
      '$$',
      '',
      '> [!WARNING]',
      '> Watch out',
      '',
      ':::tip Custom Tip',
      'Inside admonition',
      ':::',
      '',
      '- [ ] First task',
      '- [x] Done task',
      '',
      '```ts title="demo.ts"',
      'const n: number = 42;',
      '```',
      '',
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
    ].join('\n');

    const res = renderMarkdown(md, DEFAULT_OPTS);

    expect(res.frontmatter?.format).toBe('yaml');
    expect(res.toc.length).toBe(1);
    expect(res.toc[0].text).toBe('หัวข้อหลัก');
    expect(res.toc[0].line).toBe(3);
    expect(res.mermaidCount).toBe(1);

    expect(res.html).toContain('<sub>2</sub>');
    expect(res.html).toContain('<sup>10</sup>');
    expect(res.html).toContain('<mark>highlight</mark>');
    expect(res.html).toContain('🚀');
    expect(res.html).toContain('class="katex"');
    expect(res.html).toContain('Price is $100 + $200.');
    expect(res.html).toContain('md-alert-warning');
    expect(res.html).toContain('Custom Tip');
    expect(res.html).toContain('class="md-task-checkbox"');
    expect(res.html).toContain('demo.ts · ts');
    expect(res.html).toContain('data-action="code-wrap"');
    expect(res.html).toContain('data-copy-anchor="หัวข้อหลัก"');
    expect(res.html).toContain('class="md-mermaid-card"');
  });

  it('supports LaTeX \\(...\\) inline and \\[...\\] display math delimiters', () => {
    const md = [
      'Inline \\(E = mc^2\\) and single-line \\[a + b = c\\].',
      '',
      '\\[',
      '\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}',
      '\\]',
    ].join('\n');

    const res = renderMarkdown(md, DEFAULT_OPTS);
    expect(res.html).toContain('class="md-math-inline"');
    expect(res.html).toContain('class="md-math-block"');
    expect(res.html).toContain('class="katex"');
    expect(res.html).not.toContain('\\(E = mc^2\\)');
  });

  it('supports code line highlighting {1,3-5} and default codeWordWrap', () => {
    expect(Array.from(parseHighlightLines('ts {1,3-5}'))).toEqual([1, 3, 4, 5]);
    expect(Array.from(parseHighlightLines('js{2}'))).toEqual([2]);

    const md = [
      '```ts {2,4-5}',
      'const a = 1;',
      'const b = 2;',
      'const c = 3;',
      'const d = 4;',
      'const e = 5;',
      '```',
    ].join('\n');

    const res = renderMarkdown(md, { ...DEFAULT_OPTS, codeWordWrap: true });
    expect(res.html).toContain('md-code-wrapped');
    expect(res.html).toContain('md-code-has-hl');
    const hlMatches = res.html.match(/md-code-line-hl/g) ?? [];
    expect(hlMatches.length).toBe(3);
  });

  it('disables task checkboxes when document is read-only', () => {
    const res = renderMarkdown('- [ ] Read-only item', { ...DEFAULT_OPTS, isReadOnly: true });
    expect(res.html).toContain('class="md-task-checkbox"');
    expect(res.html).toContain(' disabled');
  });

  it('keeps cached MarkdownIt singleton stateless across consecutive renders', () => {
    const first = renderMarkdown('# Intro\n\n# Intro', DEFAULT_OPTS);
    const second = renderMarkdown('# Intro', DEFAULT_OPTS);
    expect(first.toc.map((t) => t.id)).toEqual(['intro', 'intro-1']);
    expect(second.toc.map((t) => t.id)).toEqual(['intro']);
  });

  it('toggles task list lines cleanly without disturbing indentation or markers', () => {
    expect(toggleTaskLine('- [ ] Todo item', true)).toBe('- [x] Todo item');
    expect(toggleTaskLine('  * [x] Nested done', false)).toBe('  * [ ] Nested done');
    expect(toggleTaskLine('1. [ ] Ordered task', true)).toBe('1. [x] Ordered task');
    expect(toggleTaskLine('Regular paragraph', true)).toBeNull();
  });

  it('slugifies Unicode/Thai headings cleanly', () => {
    expect(slugifyHeading('5. Mermaid Diagrams (Offline)')).toBe('5-mermaid-diagrams-offline');
    expect(slugifyHeading('หัวข้อ ภาษาไทย')).toBe('หัวข้อ-ภาษาไทย');
  });

  it('rewrites relative local image sources while leaving remote URLs untouched', () => {
    const md = '![local](./img/pic.png) ![remote](https://example.com/a.png)';
    const res = renderMarkdown(md, {
      ...DEFAULT_OPTS,
      resolveImageUri: (src) => `vscode-webview://resolved/${src}`,
    });
    expect(res.html).toContain('src="vscode-webview://resolved/./img/pic.png"');
    expect(res.html).toContain('src="https://example.com/a.png"');
  });
});

describe('Security & Workspace Trust', () => {
  it('strips scripts, inline handlers, and javascript URLs', () => {
    const dirty =
      '<p onclick="alert(1)">Hello</p><script>evil()</script><a href="javascript:alert(2)">Click</a>';
    const clean = sanitizeHostHtml(dirty, {
      isWorkspaceTrusted: true,
      trustedIframeHosts: ['www.youtube.com'],
    });
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onclick=');
    expect(clean).not.toContain('javascript:');
  });

  it('allows sandboxed iframe only when workspace is trusted AND host is allowlisted', () => {
    const yt = '<iframe src="https://www.youtube.com/embed/abc"></iframe>';
    const evil = '<iframe src="https://evil.example/x"></iframe>';

    expect(isTrustedIframeUrl('https://www.youtube.com/embed/abc', ['www.youtube.com'], true)).toBe(
      true
    );
    expect(
      isTrustedIframeUrl('https://www.youtube.com/embed/abc', ['www.youtube.com'], false)
    ).toBe(false);
    expect(isTrustedIframeUrl('http://www.youtube.com/embed/abc', ['www.youtube.com'], true)).toBe(
      false
    );

    const trustedOut = sanitizeHostHtml(yt, {
      isWorkspaceTrusted: true,
      trustedIframeHosts: ['www.youtube.com'],
    });
    expect(trustedOut).toContain('<iframe src="https://www.youtube.com/embed/abc"');
    expect(trustedOut).toContain('sandbox=');

    const untrustedOut = sanitizeHostHtml(yt, {
      isWorkspaceTrusted: false,
      trustedIframeHosts: ['www.youtube.com'],
    });
    expect(untrustedOut).not.toContain('<iframe');
    expect(untrustedOut).toContain('md-embed-blocked');

    const badHostOut = sanitizeHostHtml(evil, {
      isWorkspaceTrusted: true,
      trustedIframeHosts: ['www.youtube.com'],
    });
    expect(badHostOut).not.toContain('<iframe');
    expect(badHostOut).toContain('md-embed-blocked');
  });

  it('builds strict CSP respecting allowRemoteImages and workspace trust', () => {
    const strictCsp = buildWebviewCsp({
      cspSource: 'vscode-webview://123',
      nonce: 'abc',
      allowRemoteImages: false,
      isWorkspaceTrusted: false,
      trustedIframeHosts: ['www.youtube.com'],
    });
    expect(strictCsp).not.toContain('https:');
    expect(strictCsp).toContain("frame-src 'none'");
    expect(strictCsp).toContain("script-src 'nonce-abc'");

    const trustedCsp = buildWebviewCsp({
      cspSource: 'vscode-webview://123',
      nonce: 'xyz',
      allowRemoteImages: true,
      isWorkspaceTrusted: true,
      trustedIframeHosts: ['www.youtube.com'],
    });
    expect(trustedCsp).toContain('img-src vscode-webview://123 data: blob: https:');
    expect(trustedCsp).toContain('frame-src https://www.youtube.com');
  });
});

describe('Per-file StateStore (LRU)', () => {
  it('persists per-file state and evicts oldest entries past MAX_FILE_ENTRIES', async () => {
    const store = new MDDeckStateStore(createMemoryMemento());
    for (let i = 0; i < MAX_FILE_ENTRIES + 5; i += 1) {
      await store.updateFileState(`file:///doc-${i}.md`, { tocOpen: i % 2 === 0, scrollTop: i * 10 }, 1000 + i);
    }

    // Oldest 5 entries should be evicted
    expect(store.getFileState('file:///doc-0.md')).toBeUndefined();
    expect(store.getFileState('file:///doc-4.md')).toBeUndefined();
    // Newest entry should be retained accurately
    const latest = store.getFileState(`file:///doc-${MAX_FILE_ENTRIES + 4}.md`);
    expect(latest?.scrollTop).toBe((MAX_FILE_ENTRIES + 4) * 10);
  });
});

describe('Showcase & Self-Contained HTML Export', () => {
  it('renders examples/showcase.md completely and produces self-contained HTML', async () => {
    const showcasePath = path.join(__dirname, '..', 'examples', 'showcase.md');
    const distDir = path.join(__dirname, '..', 'dist');
    const markdown = fs.readFileSync(showcasePath, 'utf8');

    const res = renderMarkdown(markdown, DEFAULT_OPTS);
    expect(res.frontmatter?.format).toBe('yaml');
    expect(res.mermaidCount).toBe(6);
    expect(res.toc.length).toBeGreaterThanOrEqual(8);
    expect(res.html).toContain('md-alert-note');
    expect(res.html).toContain('md-alert-caution');
    expect(res.html).toContain('md-task-checkbox');
    expect(res.html).toContain('class="katex"');
    expect(res.html).toContain('md-embed-blocked');
    expect(res.html).toContain('md-code-line-hl');

    const exported = await buildSelfContainedHtml({
      title: 'Showcase',
      articleHtml: res.html,
      theme: 'native',
      readingWidth: 'normal',
      fontSize: 17,
      colorThemeKind: 'dark',
      customCss: 'body { color: red; }</style><script>evil()</script>',
      extensionDistDir: distDir,
    });
    expect(exported).toContain('<!DOCTYPE html>');
    expect(exported).toContain('data-theme-preset="native"');
    expect(exported).toContain('--md-body-size: 17px;');
    expect(exported).toContain('MDDeck Feature Showcase');
    expect(exported).not.toContain('</style><script>evil()');
    expect(sanitizeStyleTagContent('</STYLE>')).toBe('<\\/style>');
    expect(res.stats.wordCount).toBeGreaterThan(100);
    expect(res.stats.readingTimeMinutes).toBeGreaterThanOrEqual(1);
  });

  it('inlines local images as base64 data URIs and respects max size cap', async () => {
    const tmpImg = path.join(os.tmpdir(), `mddeck-test-${Date.now()}.png`);
    const sampleBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(tmpImg, sampleBytes);

    try {
      const fakeWebviewUri = 'https://file+.vscode-resource.vscode-cdn.net/tmp/test.png';
      const html = `<p><img src="${fakeWebviewUri}" alt="demo"></p>`;
      const map = new Map([[fakeWebviewUri, tmpImg]]);

      const inlined = await inlineLocalImages(html, map, 1024);
      expect(inlined).toContain(`src="data:image/png;base64,${sampleBytes.toString('base64')}"`);

      // When size exceeds cap, leave original src untouched
      const skipped = await inlineLocalImages(html, map, 2);
      expect(skipped).toContain(`src="${fakeWebviewUri}"`);
    } finally {
      fs.rmSync(tmpImg, { force: true });
    }
  });
});

describe('Document stats (Thai + English)', () => {
  it('counts Thai and English words while excluding code, mermaid, and display math', () => {
    const md = [
      'สวัสดีครับ Hello world from MDDeck \\(a+b\\)',
      '',
      '```ts',
      'const ignored = 12345;',
      '```',
      '',
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
      '',
      '\\[',
      '\\int_0^1 x^2 dx',
      '\\]',
    ].join('\n');

    const stats = computeDocumentStats(md);
    expect(stats.wordCount).toBeGreaterThanOrEqual(5);
    expect(stats.wordCount).toBeLessThanOrEqual(8);
    expect(stats.readingTimeMinutes).toBe(1);
  });

  it('returns 0 words and 0 reading time for empty input', () => {
    expect(computeDocumentStats('')).toEqual({ wordCount: 0, readingTimeMinutes: 0 });
  });
});
