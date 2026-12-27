import type MarkdownIt from 'markdown-it';
import type { TocItem } from '../types';

interface SourceMapEnv {
  lineOffset?: number;
  toc?: TocItem[];
}

export function slugifyHeading(text: string): string {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return slug || 'section';
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Injects 0-based `data-line` and `data-line-end` attributes on block tokens
 * (offset by frontmatter line count), assigns unique heading IDs, populates `env.toc`,
 * and appends a subtle hover-only `#` anchor copy button on headings.
 */
export function sourceMapAndTocPlugin(md: MarkdownIt): void {
  md.core.ruler.after('inline', 'mddeck_sourcemap_toc', (state) => {
    const env = (state.env ?? {}) as SourceMapEnv;
    const lineOffset = env.lineOffset ?? 0;
    const tocOut = env.toc;
    const slugCounts = new Map<string, number>();
    const tokens = state.tokens;

    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];

      if (token.map && token.nesting >= 0 && token.type !== 'inline') {
        const startLine = token.map[0] + lineOffset;
        const endLine = Math.max(startLine, token.map[1] - 1 + lineOffset);
        token.attrSet('data-line', String(startLine));
        token.attrSet('data-line-end', String(endLine));
      }

      if (token.type === 'heading_open') {
        const level = Number.parseInt(token.tag.slice(1), 10) || 1;
        const inlineToken = tokens[i + 1];
        const rawText = inlineToken && inlineToken.type === 'inline' ? inlineToken.content : '';
        const plainText = rawText
          .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
          .replace(/`([^`]+)`/g, '$1')
          .replace(/[*_~]/g, '')
          .trim();

        const baseSlug = slugifyHeading(plainText);
        const seen = slugCounts.get(baseSlug) ?? 0;
        slugCounts.set(baseSlug, seen + 1);
        const id = seen === 0 ? baseSlug : `${baseSlug}-${seen}`;

        token.attrSet('id', id);
        token.attrJoin('class', 'md-heading');
        const closeToken = tokens[i + 2];
        if (closeToken && closeToken.type === 'heading_close') {
          closeToken.meta = { headingId: id };
        }

        const line = (token.map ? token.map[0] : 0) + lineOffset;
        tocOut?.push({
          id,
          level,
          text: plainText || id,
          line,
        });
      }
    }
  });

  const defaultHeadingClose = md.renderer.rules.heading_close;
  md.renderer.rules.heading_close = (tokens, idx, options, env, self) => {
    const meta = tokens[idx].meta as { headingId?: string } | undefined;
    const closeHtml = defaultHeadingClose
      ? defaultHeadingClose(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options);

    if (!meta?.headingId) {
      return closeHtml;
    }
    const safeId = escapeAttr(meta.headingId);
    const anchorBtn = `<button type="button" class="md-heading-anchor" data-copy-anchor="${safeId}" title="Copy link to heading" aria-label="Copy link to heading">#</button>`;
    return `${anchorBtn}${closeHtml}`;
  };
}
