import type MarkdownIt from 'markdown-it';
import katex from 'katex';

type RuleInline = Parameters<MarkdownIt['inline']['ruler']['after']>[2];
type RuleBlock = Parameters<MarkdownIt['block']['ruler']['after']>[2];
type StateInline = Parameters<RuleInline>[0];
type StateBlock = Parameters<RuleBlock>[0];

interface MathRenderEnv {
  lineOffset?: number;
}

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

/**
 * Matches LaTeX inline delimiters `\(...\)` and single-line `\[...\]` before markdown-it's escape rule.
 */
function latexParenInline(state: StateInline, silent: boolean): boolean {
  if (state.src[state.pos] !== '\\') {
    return false;
  }
  const next = state.src[state.pos + 1];
  if (next !== '(' && next !== '[') {
    return false;
  }

  const isDisplay = next === '[';
  const closeDelim = isDisplay ? '\\]' : '\\)';
  const start = state.pos + 2;
  let match = state.src.indexOf(closeDelim, start);

  while (match !== -1) {
    // Ensure backslash before closing delim is not itself escaped
    let backslashes = 0;
    let pos = match - 1;
    while (pos >= start && state.src[pos] === '\\') {
      backslashes += 1;
      pos -= 1;
    }
    if (backslashes % 2 === 0) {
      break;
    }
    match = state.src.indexOf(closeDelim, match + 2);
  }

  if (match === -1) {
    return false;
  }

  const content = state.src.slice(start, match).trim();
  if (!content) {
    return false;
  }

  if (!silent) {
    const token = state.push(isDisplay ? 'math_inline_display' : 'math_inline', 'math', 0);
    token.markup = isDisplay ? '\\[' : '\\(';
    token.content = content;
  }

  state.pos = match + 2;
  return true;
}

function mathInline(state: StateInline, silent: boolean): boolean {
  if (state.src[state.pos] !== '$') {
    return false;
  }

  const isDouble = state.src[state.pos + 1] === '$';
  if (isDouble) {
    const start = state.pos + 2;
    let match = state.src.indexOf('$$', start);
    while (match !== -1) {
      let pos = match - 1;
      while (pos >= start && state.src[pos] === '\\') {
        pos -= 1;
      }
      if ((match - pos) % 2 === 1) {
        break;
      }
      match = state.src.indexOf('$$', match + 2);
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
  let match = state.src.indexOf('$', start);
  while (match !== -1) {
    let pos = match - 1;
    while (pos >= start && state.src[pos] === '\\') {
      pos -= 1;
    }
    if ((match - pos) % 2 === 1) {
      break;
    }
    match = state.src.indexOf('$', match + 1);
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

function parseDelimitedMathBlock(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
  openDelim: string,
  closeDelim: string
): boolean {
  let pos = state.bMarks[startLine] + state.tShift[startLine];
  let max = state.eMarks[startLine];

  if (pos + openDelim.length > max) {
    return false;
  }
  if (state.src.slice(pos, pos + openDelim.length) !== openDelim) {
    return false;
  }

  pos += openDelim.length;
  let firstLine = state.src.slice(pos, max);

  if (silent) {
    return true;
  }

  let found = false;
  let lastLine = '';
  let nextLine = startLine;

  if (firstLine.trim().endsWith(closeDelim) && firstLine.trim().length >= closeDelim.length) {
    firstLine = firstLine.trim().slice(0, -closeDelim.length);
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
    if (lineText.trim().endsWith(closeDelim)) {
      const lastPos = state.src.slice(0, max).lastIndexOf(closeDelim);
      lastLine = state.src.slice(pos, lastPos);
      found = true;
    }
  }

  if (!found && openDelim === '\\[') {
    return false;
  }

  state.line = nextLine + (found ? 1 : 0);

  const token = state.push('math_block', 'math', 0);
  token.block = true;
  token.content =
    (firstLine && firstLine.trim() ? `${firstLine}\n` : '') +
    state.getLines(startLine + 1, nextLine, state.tShift[startLine], true) +
    (lastLine && lastLine.trim() ? lastLine : '');
  token.map = [startLine, state.line];
  token.markup = openDelim;

  return true;
}

function mathBlock(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean
): boolean {
  return (
    parseDelimitedMathBlock(state, startLine, endLine, silent, '$$', '$$') ||
    parseDelimitedMathBlock(state, startLine, endLine, silent, '\\[', '\\]')
  );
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

export function katexPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('escape', 'math_latex_inline', latexParenInline);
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

  md.renderer.rules.math_block = (tokens, idx, _options, env) => {
    const token = tokens[idx];
    const lineOffset = (env as MathRenderEnv | undefined)?.lineOffset ?? 0;
    const startLine = token.map ? token.map[0] + lineOffset : undefined;
    const endLine = token.map ? token.map[1] + lineOffset : undefined;
    const lineAttrs =
      startLine !== undefined
        ? ` data-line="${startLine}" data-line-end="${endLine ?? startLine}"`
        : '';
    return `<div class="md-math-block"${lineAttrs}>${renderKatex(token.content.trim(), true)}</div>\n`;
  };
}
