import crypto from 'crypto';
import MarkdownIt from 'markdown-it';
import markdownItAbbr from 'markdown-it-abbr';
import markdownItContainer from 'markdown-it-container';
import markdownItDeflist from 'markdown-it-deflist';
import { full as markdownItEmoji } from 'markdown-it-emoji';
import markdownItFootnote from 'markdown-it-footnote';
import markdownItMark from 'markdown-it-mark';
import markdownItSub from 'markdown-it-sub';
import markdownItSup from 'markdown-it-sup';
import hljs from 'highlight.js';

import type { RenderOptions, RenderResult, TocItem } from '../types';
import { extractFrontmatter } from './frontmatter';
import { katexPlugin } from './mathPlugin';
import { githubAlertsPlugin, getAlertIcon, type AlertType } from './alertsPlugin';
import { taskListPlugin } from './taskListPlugin';
import { sourceMapAndTocPlugin } from './sourceMapPlugin';
import { rewriteLocalImageSources, sanitizeHostHtml } from './security';
import { computeDocumentStats } from './stats';

interface RenderEnv {
  lineOffset: number;
  toc: TocItem[];
  mermaidCount: number;
  isReadOnly: boolean;
  codeWordWrap: boolean;
}

const ADMONITION_MAP: Record<string, { alertType: AlertType; defaultTitle: string }> = {
  note: { alertType: 'note', defaultTitle: 'Note' },
  info: { alertType: 'note', defaultTitle: 'Info' },
  tip: { alertType: 'tip', defaultTitle: 'Tip' },
  important: { alertType: 'important', defaultTitle: 'Important' },
  warning: { alertType: 'warning', defaultTitle: 'Warning' },
  caution: { alertType: 'caution', defaultTitle: 'Caution' },
  danger: { alertType: 'caution', defaultTitle: 'Danger' },
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function hashContent(value: string): string {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, 12);
}

/**
 * Parses fence line-highlight specs such as `{1,3-5,8}` into a 1-based line Set.
 */
export function parseHighlightLines(fenceInfo: string): Set<number> {
  const result = new Set<number>();
  const match = fenceInfo.match(/\{([0-9,\s-]+)\}/);
  if (!match) {
    return result;
  }

  for (const part of match[1].split(',')) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const rangeMatch = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = Number.parseInt(rangeMatch[1], 10);
      const end = Number.parseInt(rangeMatch[2], 10);
      if (start > 0 && end >= start && end - start <= 500) {
        for (let line = start; line <= end; line += 1) {
          result.add(line);
        }
      }
    } else if (/^\d+$/.test(trimmed)) {
      const num = Number.parseInt(trimmed, 10);
      if (num > 0) {
        result.add(num);
      }
    }
  }

  return result;
}

/**
 * Wraps Highlight.js HTML into per-line spans while safely balancing any open
 * `<span ...>` tags across line boundaries (e.g. multi-line comments/strings).
 */
function wrapHighlightedLines(highlightedHtml: string, highlightedLines: Set<number>): string {
  const rawLines = highlightedHtml.replace(/\n$/, '').split('\n');
  const openSpanStack: string[] = [];

  return rawLines
    .map((line, index) => {
      const lineNumber = index + 1;
      const prefix = openSpanStack.join('');

      // Track open/close <span> tags within this line so next line inherits active spans
      const tagRe = /<\/?span\b[^>]*>/gi;
      let tagMatch: RegExpExecArray | null;
      while ((tagMatch = tagRe.exec(line)) !== null) {
        const tag = tagMatch[0];
        if (tag.startsWith('</')) {
          openSpanStack.pop();
        } else {
          openSpanStack.push(tag);
        }
      }

      const suffix = '</span>'.repeat(openSpanStack.length);
      const isHighlighted = highlightedLines.has(lineNumber);
      const cls = isHighlighted ? 'md-code-line md-code-line-hl' : 'md-code-line';
      return `<span class="${cls}">${prefix}${line || ' '}${suffix}</span>`;
    })
    .join('\n');
}

function registerAdmonitions(md: MarkdownIt): void {
  for (const [name, meta] of Object.entries(ADMONITION_MAP)) {
    md.use(markdownItContainer, name, {
      validate(params: string) {
        return params.trim().toLowerCase().startsWith(name);
      },
      render(tokens: MarkdownIt.Token[], idx: number) {
        const token = tokens[idx];
        if (token.nesting === 1) {
          const rest = token.info.trim().slice(name.length).trim();
          const title = escapeHtml(rest || meta.defaultTitle);
          const lineAttr = token.attrGet('data-line')
            ? ` data-line="${token.attrGet('data-line')}"`
            : '';
          return (
            `<div class="md-alert md-alert-${meta.alertType}"${lineAttr}>` +
            `<div class="md-alert-title">${getAlertIcon(meta.alertType)}<span>${title}</span></div>` +
            `<div class="md-alert-body">\n`
          );
        }
        return '</div></div>\n';
      },
    });
  }

  md.use(markdownItContainer, 'details', {
    validate(params: string) {
      return params.trim().toLowerCase().startsWith('details');
    },
    render(tokens: MarkdownIt.Token[], idx: number) {
      const token = tokens[idx];
      if (token.nesting === 1) {
        const title = escapeHtml(token.info.trim().slice('details'.length).trim() || 'Details');
        const lineAttr = token.attrGet('data-line')
          ? ` data-line="${token.attrGet('data-line')}"`
          : '';
        return `<details class="md-details"${lineAttr}><summary>${title}</summary><div class="md-details-body">\n`;
      }
      return '</div></details>\n';
    },
  });
}

function highlightCode(code: string, lang: string): { html: string; resolvedLang: string } {
  const cleanLang = lang.trim().toLowerCase();
  if (cleanLang && hljs.getLanguage(cleanLang)) {
    try {
      const result = hljs.highlight(code, { language: cleanLang, ignoreIllegals: true });
      return { html: result.value, resolvedLang: cleanLang };
    } catch {
      // Fallback to escaped code
    }
  }
  return { html: escapeHtml(code), resolvedLang: cleanLang || 'text' };
}

let cachedMarkdownEngine: MarkdownIt | null = null;

function getMarkdownEngine(): MarkdownIt {
  if (cachedMarkdownEngine) {
    return cachedMarkdownEngine;
  }

  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: true,
    breaks: false,
  });

  md.use(markdownItFootnote);
  md.use(markdownItDeflist);
  md.use(markdownItAbbr);
  md.use(markdownItSub);
  md.use(markdownItSup);
  md.use(markdownItMark);
  md.use(markdownItEmoji);
  registerAdmonitions(md);
  katexPlugin(md);
  githubAlertsPlugin(md);
  taskListPlugin(md);
  sourceMapAndTocPlugin(md);

  md.renderer.rules.fence = (tokens, idx, _options, env) => {
    const renderEnv = env as RenderEnv;
    const token = tokens[idx];
    const info = token.info.trim();
    // Support both ```ts {1,3} and ```ts{1,3}
    const langToken = info.split(/[\s{]+/)[0]?.toLowerCase() ?? '';
    const rawCode = token.content;
    const lineOffset = renderEnv.lineOffset ?? 0;
    const startLine = token.map ? token.map[0] + lineOffset : undefined;
    const endLine = token.map ? Math.max(startLine ?? 0, token.map[1] - 1 + lineOffset) : undefined;
    const lineAttrs =
      startLine !== undefined
        ? ` data-line="${startLine}" data-line-end="${endLine ?? startLine}"`
        : '';

    if (langToken === 'mermaid') {
      renderEnv.mermaidCount += 1;
      const hash = hashContent(rawCode.trim());
      const encoded = Buffer.from(rawCode.trim(), 'utf8').toString('base64');
      return (
        `<div class="md-mermaid-card" data-mermaid-hash="${hash}" data-mermaid-src="${encoded}"${lineAttrs}>` +
        `<div class="md-mermaid-toolbar">` +
        `<span class="md-mermaid-label">Mermaid</span>` +
        `<div class="md-mermaid-actions">` +
        `<button type="button" class="md-icon-btn" data-action="mermaid-expand" title="Expand diagram (Zoom & Pan)">Expand</button>` +
        `<button type="button" class="md-icon-btn" data-action="mermaid-source" title="Toggle Mermaid source">Source</button>` +
        `<button type="button" class="md-icon-btn" data-action="mermaid-copy-svg" title="Copy SVG">Copy SVG</button>` +
        `</div>` +
        `</div>` +
        `<div class="md-mermaid-stage" data-action="mermaid-expand" title="Click to open in Lightbox">` +
        `<div class="md-mermaid-loading">Rendering diagram...</div>` +
        `</div>` +
        `<pre class="md-mermaid-source" hidden><code>${escapeHtml(rawCode)}</code></pre>` +
        `</div>\n`
      );
    }

    const titleMatch = info.match(/(?:title|file)=["']([^"']+)["']/i);
    const filename = titleMatch ? escapeHtml(titleMatch[1]) : '';
    const highlightedLines = parseHighlightLines(info);
    const { html: rawHighlighted, resolvedLang } = highlightCode(rawCode, langToken);
    const codeInnerHtml =
      highlightedLines.size > 0
        ? wrapHighlightedLines(rawHighlighted, highlightedLines)
        : rawHighlighted;
    const encodedCode = Buffer.from(rawCode, 'utf8').toString('base64');
    const wrappedClass = renderEnv.codeWordWrap ? ' md-code-wrapped' : '';
    const wrapBtnActive = renderEnv.codeWordWrap ? ' active' : '';
    const hasHlClass = highlightedLines.size > 0 ? ' md-code-has-hl' : '';

    return (
      `<div class="md-code-block${wrappedClass}${hasHlClass}"${lineAttrs}>` +
      `<div class="md-code-header">` +
      `<span class="md-code-lang">${filename ? `${filename} · ` : ''}${escapeHtml(resolvedLang)}</span>` +
      `<div class="md-code-actions">` +
      `<button type="button" class="md-code-action-btn${wrapBtnActive}" data-action="code-wrap" title="Toggle line wrap" aria-pressed="${renderEnv.codeWordWrap ? 'true' : 'false'}">Wrap</button>` +
      `<button type="button" class="md-copy-btn" data-copy-code="${encodedCode}" title="Copy code">Copy</button>` +
      `</div>` +
      `</div>` +
      `<pre class="hljs"><code class="language-${escapeHtml(resolvedLang)}">${codeInnerHtml}</code></pre>` +
      `</div>\n`
    );
  };

  const defaultTableOpen = md.renderer.rules.table_open;
  const defaultTableClose = md.renderer.rules.table_close;
  md.renderer.rules.table_open = (tokens, idx, opts, env, self) => {
    const inner = defaultTableOpen
      ? defaultTableOpen(tokens, idx, opts, env, self)
      : self.renderToken(tokens, idx, opts);
    return `<div class="md-table-wrap">${inner}`;
  };
  md.renderer.rules.table_close = (tokens, idx, opts, env, self) => {
    const inner = defaultTableClose
      ? defaultTableClose(tokens, idx, opts, env, self)
      : self.renderToken(tokens, idx, opts);
    return `${inner}</div>`;
  };

  cachedMarkdownEngine = md;
  return md;
}

export function renderMarkdown(markdown: string, options: RenderOptions): RenderResult {
  const { frontmatter, body, lineOffset } = extractFrontmatter(markdown);
  const env: RenderEnv = {
    lineOffset,
    toc: [],
    mermaidCount: 0,
    isReadOnly: Boolean(options.isReadOnly),
    codeWordWrap: Boolean(options.codeWordWrap),
  };

  const md = getMarkdownEngine();
  let html = md.render(body, env);

  html = sanitizeHostHtml(html, {
    isWorkspaceTrusted: options.isWorkspaceTrusted,
    trustedIframeHosts: options.trustedIframeHosts,
  });

  if (options.resolveImageUri) {
    html = rewriteLocalImageSources(html, options.resolveImageUri);
  }

  const lineCount = markdown.split(/\r?\n/).length;
  const stats = computeDocumentStats(body);

  return {
    html,
    toc: env.toc,
    frontmatter,
    stats,
    lineCount,
    mermaidCount: env.mermaidCount,
  };
}
