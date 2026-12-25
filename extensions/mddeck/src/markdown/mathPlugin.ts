import type MarkdownIt from 'markdown-it';
import katex from 'katex';

type RuleInline = Parameters<MarkdownIt['inline']['ruler']['after']>[2];
type RuleBlock = Parameters<MarkdownIt['block']['ruler']['after']>[2];
type StateInline = Parameters<RuleInline>[0];
type StateBlock = Parameters<RuleBlock>[0];

function isValidDelim(state: StateInline, pos: number): { canOpen: boolean; canClose: boolean } {
  const max = state.posMax;
  const prevChar = pos > 0 ? state.src.charCodeAt(pos - 1) : -1;
  const nextChar = pos + 1 <= max ? state.src.charCodeAt(pos + 1) : -1;

  let canOpen = true;
  let canClose = true;

  // Reject closing delimiter preceded by whitespace or followed by digit (e.g. $5 + $10)
  if (
    prevChar === 0x20 /* space */ ||
    prevChar === 0x09 /* tab */ ||
    (nextChar >= 0x30 /* 0 */ && nextChar <= 0x39 /* 9 */)
  ) {
    canClose = false;
  }
  if (nextChar === 0x20 /* space */ || nextChar === 0x09 /* tab */) {
    canOpen = false;
  }

  return { canOpen, canClose };
}

function mathInline(state: StateInline, silent: boolean): boolean {
  if (state.src[state.pos] !== '$') {
    return false;
  }

  // Do not match $$ inline here if it's empty or block-like without closing
  const isDouble = state.src[state.pos + 1] === '$';
  if (isDouble) {
    const start = state.pos + 2;
    let match = start;
    while ((match = state.src.indexOf('$$', match)) !== -1) {
      // Check not escaped
      let pos = match - 1;
      while (pos >= start && state.src[pos] === '\\') {
        pos -= 1;
      }
      if ((match - pos) % 2 === 1) {
        break;
      }
      match += 2;
    }
    if (match === -1 || match === start) {
      return false;
    }
    if (!silent) {
      const token = state.push('math_inline_display', 'math', 0);
      token.markup = '$$';
      token.content = state.src.slice(start, match).trim();
    }
    state.pos = match + 2;
    return true;
  }

  const res = isValidDelim(state, state.pos);
  if (!res.canOpen) {
    if (!silent) {
      state.pending += '$';
    }
    state.pos += 1;
    return true;
  }

  const start = state.pos + 1;
  let match = start;
  while ((match = state.src.indexOf('$', match)) !== -1) {
    let pos = match - 1;
    while (pos >= start && state.src[pos] === '\\') {
      pos -= 1;
    }
    if ((match - pos) % 2 === 1) {
      break;
    }
    match += 1;
  }

  if (match === -1) {
    if (!silent) {
      state.pending += '$';
    }
    state.pos = start;
    return true;
  }

  if (match - start === 0) {
    if (!silent) {
      state.pending += '$$';
    }
    state.pos = start + 1;
    return true;
  }

  const closeRes = isValidDelim(state, match);
  if (!closeRes.canClose) {
    if (!silent) {
      state.pending += '$';
    }
    state.pos = start;
    return true;
  }

  if (!silent) {
    const token = state.push('math_inline', 'math', 0);
    token.markup = '$';
    token.content = state.src.slice(start, match);
  }

  state.pos = match + 1;
  return true;
}

function mathBlock(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean
): boolean {
  let pos = state.bMarks[startLine] + state.tShift[startLine];
  let max = state.eMarks[startLine];

  if (pos + 2 > max) {
    return false;
  }
  if (state.src.slice(pos, pos + 2) !== '$$') {
    return false;
  }

  pos += 2;
  let firstLine = state.src.slice(pos, max);

  if (silent) {
    return true;
  }

  let found = false;
  let lastLine = '';
  let nextLine = startLine;

  if (firstLine.trim().endsWith('$$') && firstLine.trim().length >= 2) {
    firstLine = firstLine.trim().slice(0, -2);
    found = true;
  }

  while (!found) {
    nextLine += 1;
    if (nextLine >= endLine) {
      break;
    }
    pos = state.bMarks[nextLine] + state.tShift[nextLine];
    max = state.eMarks[nextLine];

    if (pos < max && state.tShift[nextLine] < state.blkIndent) {
      break;
    }

    const lineText = state.src.slice(pos, max);
    if (lineText.trim().endsWith('$$')) {
      const lastPos = state.src.slice(0, max).lastIndexOf('$$');
      lastLine = state.src.slice(pos, lastPos);
      found = true;
    }
  }

  state.line = nextLine + (found ? 1 : 0);

  const token = state.push('math_block', 'math', 0);
  token.block = true;
  token.content =
    (firstLine && firstLine.trim() ? `${firstLine}\n` : '') +
    state.getLines(startLine + 1, nextLine, state.tShift[startLine], true) +
    (lastLine && lastLine.trim() ? lastLine : '');
  token.map = [startLine, state.line];
  token.markup = '$$';

  return true;
}

function renderKatex(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const escaped = tex.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<span class="md-math-error" title="${msg.replace(/"/g, '&quot;')}">${escaped}</span>`;
  }
}

export function katexPlugin(md: MarkdownIt, lineOffset = 0): void {
  md.inline.ruler.after('escape', 'math_inline', mathInline);
  md.block.ruler.after('blockquote', 'math_block', mathBlock, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });

  md.renderer.rules.math_inline = (tokens, idx) => {
    return `<span class="md-math-inline">${renderKatex(tokens[idx].content, false)}</span>`;
  };

  md.renderer.rules.math_inline_display = (tokens, idx) => {
    return `<span class="md-math-inline md-math-display-inline">${renderKatex(tokens[idx].content, true)}</span>`;
  };

  md.renderer.rules.math_block = (tokens, idx) => {
    const token = tokens[idx];
    const startLine = token.map ? token.map[0] + lineOffset : undefined;
    const endLine = token.map ? token.map[1] + lineOffset : undefined;
    const lineAttrs =
      startLine !== undefined ? ` data-line="${startLine}" data-line-end="${endLine ?? startLine}"` : '';
    return `<div class="md-math-block"${lineAttrs}>${renderKatex(token.content.trim(), true)}</div>\n`;
  };
}
