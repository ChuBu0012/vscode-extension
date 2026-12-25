import type MarkdownIt from 'markdown-it';

export type AlertType = 'note' | 'tip' | 'important' | 'warning' | 'caution';

const ALERT_TITLES: Record<AlertType, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

const ALERT_ICONS: Record<AlertType, string> = {
  note: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.4"/><path d="M8 7.2V11.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="4.8" r="0.9" fill="currentColor"/></svg>',
  tip: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.2a4.3 4.3 0 0 0-2.4 7.86c.4.28.65.72.65 1.2v.44h3.5v-.44c0-.48.25-.92.65-1.2A4.3 4.3 0 0 0 8 2.2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6.5 13.5h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  important: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 3.5h11v8.2h-5.8L4.8 14v-2.3H2.5V3.5Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 5.6v2.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="10" r="0.8" fill="currentColor"/></svg>',
  warning: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.3 14 13.2H2L8 2.3Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.2v3.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11.3" r="0.8" fill="currentColor"/></svg>',
  caution: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5.4 2.2h5.2l3.2 3.2v5.2l-3.2 3.2H5.4l-3.2-3.2V5.4l3.2-3.2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 5.2v3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="10.8" r="0.8" fill="currentColor"/></svg>',
};

const ALERT_MARKER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i;

export function getAlertIcon(type: AlertType): string {
  return ALERT_ICONS[type];
}

export function getAlertTitle(type: AlertType): string {
  return ALERT_TITLES[type];
}

/**
 * Transforms GitHub-style Alerts:
 * > [!NOTE]
 * > Body content
 */
export function githubAlertsPlugin(md: MarkdownIt): void {
  md.core.ruler.after('block', 'github_alerts', (state) => {
    const tokens = state.tokens;

    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i].type !== 'blockquote_open') {
        continue;
      }

      // Find matching blockquote_close
      let depth = 0;
      let closeIdx = -1;
      for (let j = i; j < tokens.length; j += 1) {
        if (tokens[j].type === 'blockquote_open') {
          depth += 1;
        } else if (tokens[j].type === 'blockquote_close') {
          depth -= 1;
          if (depth === 0) {
            closeIdx = j;
            break;
          }
        }
      }
      if (closeIdx === -1) {
        continue;
      }

      // Inspect first inline token inside the first paragraph
      const firstPara = tokens[i + 1];
      const firstInline = tokens[i + 2];
      if (
        !firstPara ||
        firstPara.type !== 'paragraph_open' ||
        !firstInline ||
        firstInline.type !== 'inline'
      ) {
        continue;
      }

      const match = firstInline.content.match(ALERT_MARKER_RE);
      if (!match) {
        continue;
      }

      const alertType = match[1].toLowerCase() as AlertType;

      // Strip the [!TYPE] marker from the inline token
      firstInline.content = firstInline.content.slice(match[0].length);
      if (firstInline.children && firstInline.children.length > 0) {
        let remaining = match[0].length;
        const newChildren: MarkdownIt.Token[] = [];
        for (const child of firstInline.children) {
          if (remaining <= 0) {
            newChildren.push(child);
            continue;
          }
          if (child.type === 'softbreak' || child.type === 'hardbreak') {
            remaining -= 1;
            continue;
          }
          if (child.content.length <= remaining) {
            remaining -= child.content.length;
            continue;
          }
          child.content = child.content.slice(remaining);
          remaining = 0;
          newChildren.push(child);
        }
        firstInline.children = newChildren;
      }

      // Replace blockquote_open and blockquote_close with semantic alert tokens
      const openToken = tokens[i];
      openToken.type = 'github_alert_open';
      openToken.tag = 'div';
      openToken.meta = { alertType };
      openToken.attrSet('class', `md-alert md-alert-${alertType}`);

      const closeToken = tokens[closeIdx];
      closeToken.type = 'github_alert_close';
      closeToken.tag = 'div';
    }
  });

  md.renderer.rules.github_alert_open = (tokens, idx, _options, _env, self) => {
    const token = tokens[idx];
    const alertType = ((token.meta as { alertType?: AlertType } | undefined)?.alertType ?? 'note');
    const attrs = self.renderAttrs(token);
    return (
      `<div${attrs}>` +
      `<div class="md-alert-title">${ALERT_ICONS[alertType]}<span>${ALERT_TITLES[alertType]}</span></div>` +
      `<div class="md-alert-body">\n`
    );
  };

  md.renderer.rules.github_alert_close = () => `</div></div>\n`;
}
