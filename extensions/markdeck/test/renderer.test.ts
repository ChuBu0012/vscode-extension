import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { extractFrontmatter } from '../src/markdown/frontmatter';
import { renderMarkdown } from '../src/markdown/renderer';
import { buildWebviewCsp, isTrustedIframeUrl, sanitizeHostHtml } from '../src/markdown/security';
import { slugifyHeading } from '../src/markdown/sourceMapPlugin';
import { toggleTaskLine } from '../src/markdown/taskListPlugin';
import { buildSelfContainedHtml } from '../src/export/htmlExporter';
import { computeDocumentStats } from '../src/markdown/stats';

const DEFAULT_OPTS = {
  isWorkspaceTrusted: true,
  trustedIframeHosts: ['www.youtube.com', 'codepen.io'],
  allowRemoteImages: true,
};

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
    expect(res.toc[0].line).toBe(3); // 0-based line after 3-line frontmatter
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
    expect(res.html).toContain('class="md-mermaid-card"');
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

describe('Showcase & Self-Contained HTML Export', () => {
  it('renders examples/showcase.md completely and produces self-contained HTML', () => {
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

    const exported = buildSelfContainedHtml({
      title: 'Showcase',
      articleHtml: res.html,
      theme: 'native',
      readingWidth: 'normal',
      fontSize: 17,
      colorThemeKind: 'dark',
      customCss: '',
      extensionDistDir: distDir,
    });
    expect(exported).toContain('<!DOCTYPE html>');
    expect(exported).toContain('data-theme-preset="native"');
    expect(exported).toContain('--md-body-size: 17px;');
    expect(exported).toContain('MarkDeck Feature Showcase');
    expect(res.stats.wordCount).toBeGreaterThan(100);
    expect(res.stats.readingTimeMinutes).toBeGreaterThanOrEqual(1);
  });
});

describe('Document stats (Thai + English)', () => {
  it('counts Thai and English words while excluding code, mermaid, and display math', () => {
    const md = [
      'สวัสดีครับ Hello world from MarkDeck',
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
      '$$',
      '\\int_0^1 x^2 dx',
      '$$',
    ].join('\n');

    const stats = computeDocumentStats(md);
    // Thai ("สวัสดี", "ครับ") + English ("Hello", "world", "from", "MarkDeck")
    expect(stats.wordCount).toBeGreaterThanOrEqual(5);
    expect(stats.wordCount).toBeLessThanOrEqual(8);
    expect(stats.readingTimeMinutes).toBe(1);
  });

  it('returns 0 words and 0 reading time for empty input', () => {
    expect(computeDocumentStats('')).toEqual({ wordCount: 0, readingTimeMinutes: 0 });
  });
});
