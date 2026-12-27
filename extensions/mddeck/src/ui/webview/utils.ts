export function decodeBase64Utf8(encoded: string): string {
  try {
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function copyTextToClipboard(
  text: string,
  onSuccess: () => void,
  onError: () => void
): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    onSuccess();
  } catch {
    onError();
  }
}

/**
 * Copies rendered HTML + plain-text fallback to the system clipboard so pasting
 * into Google Docs, Notion, Slack, or Email preserves headings, tables, and formatting.
 */
export async function copyRichTextToClipboard(
  html: string,
  plainText: string,
  onSuccess: () => void,
  onError: () => void
): Promise<void> {
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plainText], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      onSuccess();
      return;
    }
    await navigator.clipboard.writeText(plainText);
    onSuccess();
  } catch {
    try {
      await navigator.clipboard.writeText(plainText);
      onSuccess();
    } catch {
      onError();
    }
  }
}
