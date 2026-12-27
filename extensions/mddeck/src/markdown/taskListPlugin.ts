import type MarkdownIt from 'markdown-it';

const TASK_PREFIX_RE = /^\[([ xX])\]\s+/;

interface TaskRenderEnv {
  lineOffset?: number;
  isReadOnly?: boolean;
}

/**
 * Renders GFM task list items (`- [ ] Task` / `- [x] Done`) as interactive
 * checkboxes carrying exact 0-based source line numbers (`data-task-line`).
 * Automatically disables interaction on read-only documents (e.g. git diffs).
 */
export function taskListPlugin(md: MarkdownIt): void {
  md.core.ruler.after('inline', 'mddeck_task_lists', (state) => {
    const env = (state.env ?? {}) as TaskRenderEnv;
    const lineOffset = env.lineOffset ?? 0;
    const isReadOnly = Boolean(env.isReadOnly);
    const tokens = state.tokens;

    for (let i = 2; i < tokens.length; i += 1) {
      const inlineToken = tokens[i];
      const paraOpen = tokens[i - 1];
      const liOpen = tokens[i - 2];

      if (
        inlineToken.type !== 'inline' ||
        paraOpen.type !== 'paragraph_open' ||
        liOpen.type !== 'list_item_open'
      ) {
        continue;
      }

      const match = inlineToken.content.match(TASK_PREFIX_RE);
      if (!match) {
        continue;
      }

      const checked = match[1].toLowerCase() === 'x';
      const sourceLine = (liOpen.map ? liOpen.map[0] : paraOpen.map?.[0] ?? 0) + lineOffset;

      liOpen.attrJoin('class', 'md-task-item');
      if (checked) {
        liOpen.attrJoin('class', 'md-task-checked');
      }

      for (let k = i - 3; k >= 0; k -= 1) {
        if (tokens[k].type === 'bullet_list_open' || tokens[k].type === 'ordered_list_open') {
          if (tokens[k].level === liOpen.level - 1) {
            tokens[k].attrJoin('class', 'md-task-list');
            break;
          }
        }
      }

      const children = inlineToken.children;
      if (children && children.length > 0 && children[0].type === 'text') {
        children[0].content = children[0].content.replace(TASK_PREFIX_RE, '');

        const checkboxToken = new state.Token('html_inline', '', 0);
        const checkedAttr = checked ? ' checked' : '';
        const disabledAttr = isReadOnly ? ' disabled' : '';
        checkboxToken.content =
          `<input type="checkbox" class="md-task-checkbox" data-task-line="${sourceLine}"${checkedAttr}${disabledAttr} aria-label="Toggle task item">`;
        children.unshift(checkboxToken);
      }
    }
  });
}

/**
 * Pure helper to toggle a markdown task checkbox on a specific 0-based line.
 * Returns the updated line text or null if the line is not a task list item.
 */
export function toggleTaskLine(lineText: string, checked: boolean): string | null {
  const match = lineText.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+.*)$/);
  if (!match) {
    return null;
  }
  const mark = checked ? 'x' : ' ';
  return `${match[1]}${mark}${match[3]}`;
}
