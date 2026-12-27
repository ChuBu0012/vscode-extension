import type { DocumentStats } from '../types';

const WORDS_PER_MINUTE = 220;

const wordSegmenter: Intl.Segmenter | null =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('th', { granularity: 'word' })
    : null;

/**
 * Computes word count and reading time for prose content (Thai + English),
 * excluding fenced code blocks, Mermaid diagrams, LaTeX math, and raw HTML tags.
 */
export function computeDocumentStats(markdownBody: string): DocumentStats {
  let text = markdownBody;

  // Strip fenced code blocks (including mermaid)
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/~~~[\s\S]*?~~~/g, ' ');

  // Strip display math blocks ($$...$$ and \[...\])
  text = text.replace(/\$\$[\s\S]*?\$\$/g, ' ');
  text = text.replace(/\\\[[\s\S]*?\\\]/g, ' ');

  // Strip HTML comments and tags
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<[^>]+>/g, ' ');

  // Strip markdown images, keep link label text
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

  // Strip URLs
  text = text.replace(/https?:\/\/\S+/gi, ' ');

  // Strip inline code markers while keeping text
  text = text.replace(/`([^`]*)`/g, '$1');

  // Strip inline math delimiters ($...$ and \(...\))
  text = text.replace(/\$[^$\n]+\$/g, ' ');
  text = text.replace(/\\\([^)\n]+\\\)/g, ' ');

  // Strip footnote markers, alert markers, and container fences
  text = text.replace(/\[\^[^\]]+\]/g, ' ');
  text = text.replace(/\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/gi, ' ');
  text = text.replace(/^:::\w*.*$/gm, ' ');

  let wordCount = 0;

  if (wordSegmenter) {
    for (const segment of wordSegmenter.segment(text)) {
      if (segment.isWordLike) {
        wordCount += 1;
      }
    }
  } else {
    const tokens = text
      .replace(/[^\p{L}\p{M}\p{N}\s'-]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);
    wordCount = tokens.length;
  }

  const readingTimeMinutes = wordCount === 0 ? 0 : Math.max(1, Math.ceil(wordCount / WORDS_PER_MINUTE));
  return { wordCount, readingTimeMinutes };
}
