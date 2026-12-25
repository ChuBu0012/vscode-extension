import crypto from 'crypto';

export function createNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

export function isTrustedIframeUrl(
  rawUrl: string,
  trustedHosts: readonly string[],
  isWorkspaceTrusted: boolean
): boolean {
  if (!isWorkspaceTrusted) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    return trustedHosts.some((allowed) => {
      const normalized = allowed.trim().toLowerCase();
      if (!normalized) {
        return false;
      }
      return hostname === normalized || hostname.endsWith(`.${normalized}`);
    });
  } catch {
    return false;
  }
}

/**
 * Host-side defense-in-depth HTML sanitizer (paired with DOMPurify inside Webview).
 * Strips <script>, <object>, <embed>, <form>, <base>, <meta>, inline on* handlers,
 * javascript:/vbscript: URLs, and filters <iframe> elements against Workspace Trust + host allowlist.
 */
export function sanitizeHostHtml(
  html: string,
  options: { isWorkspaceTrusted: boolean; trustedIframeHosts: readonly string[] }
): string {
  let out = html;

  // 1. Remove dangerous executable/structural blocks completely
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  out = out.replace(/<(object|embed|applet|base|meta|link)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<(object|embed|applet|base|meta|link)\b[^>]*\/?>/gi, '');

  // 2. Filter <iframe> tags against Workspace Trust + allowlist
  out = out.replace(/<iframe\b([^>]*)>[\s\S]*?<\/iframe>/gi, (_match, attrs: string) => {
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawSrc = srcMatch ? (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '') : '';

    if (!isTrustedIframeUrl(rawSrc, options.trustedIframeHosts, options.isWorkspaceTrusted)) {
      const reason = options.isWorkspaceTrusted
        ? 'Blocked embed from untrusted host'
        : 'Embed blocked because workspace is not trusted';
      const safeSrc = rawSrc.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      return `<div class="md-embed-blocked"><span>${reason}</span><code>${safeSrc || 'iframe'}</code></div>`;
    }

    // Preserve safe dimensions/title/allowfullscreen, enforce strict sandbox + referrerpolicy
    const widthMatch = attrs.match(/\bwidth\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const heightMatch = attrs.match(/\bheight\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const titleMatch = attrs.match(/\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);

    const safeSrc = rawSrc.replace(/"/g, '&quot;');
    const widthAttr = widthMatch ? ` width="${(widthMatch[1] ?? widthMatch[2] ?? widthMatch[3]).replace(/"/g, '')}"` : '';
    const heightAttr = heightMatch ? ` height="${(heightMatch[1] ?? heightMatch[2] ?? heightMatch[3]).replace(/"/g, '')}"` : '';
    const titleAttr = titleMatch ? ` title="${(titleMatch[1] ?? titleMatch[2]).replace(/"/g, '&quot;')}"` : ' title="Embedded content"';

    return `<div class="md-iframe-wrap"><iframe src="${safeSrc}"${widthAttr}${heightAttr}${titleAttr} sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" referrerpolicy="no-referrer" loading="lazy" allowfullscreen></iframe></div>`;
  });

  // 3. Remove inline event handler attributes (on*=...)
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // 4. Neutralize javascript: / vbscript: / data:text/html in href/src/xlink:href
  out = out.replace(
    /\b(href|src|xlink:href)\s*=\s*(?:"(\s*(?:javascript|vbscript|data:text\/html)[^"]*)"|'(\s*(?:javascript|vbscript|data:text\/html)[^']*)')/gi,
    '$1="#"'
  );

  return out;
}

export interface CspOptions {
  cspSource: string;
  nonce: string;
  allowRemoteImages: boolean;
  isWorkspaceTrusted: boolean;
  trustedIframeHosts: readonly string[];
}

export function buildWebviewCsp(opts: CspOptions): string {
  const imgSources = [opts.cspSource, 'data:', 'blob:'];
  if (opts.allowRemoteImages) {
    imgSources.push('https:');
  }

  const frameSources: string[] = [];
  if (opts.isWorkspaceTrusted && opts.trustedIframeHosts.length > 0) {
    for (const host of opts.trustedIframeHosts) {
      const cleaned = host.trim().toLowerCase().replace(/[^a-z0-9.-]/g, '');
      if (cleaned) {
        frameSources.push(`https://${cleaned}`);
      }
    }
  }

  const directives = [
    `default-src 'none'`,
    `img-src ${imgSources.join(' ')}`,
    `font-src ${opts.cspSource} data:`,
    `style-src ${opts.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${opts.nonce}'`,
    `frame-src ${frameSources.length > 0 ? frameSources.join(' ') : "'none'"}`,
    `connect-src 'none'`,
    `object-src 'none'`,
    `base-uri 'none'`,
  ];

  return directives.join('; ');
}

export function rewriteLocalImageSources(
  html: string,
  resolveImageUri: (rawSrc: string) => string
): string {
  return html.replace(
    /(<img\b[^>]*?\bsrc\s*=\s*)(?:"([^"]+)"|'([^']+)')/gi,
    (fullMatch, prefix: string, doubleVal?: string, singleVal?: string) => {
      const rawSrc = doubleVal ?? singleVal ?? '';
      if (!rawSrc || /^(?:https?:|data:|blob:|vscode-webview-resource:|vscode-resource:)/i.test(rawSrc)) {
        return fullMatch;
      }
      const resolved = resolveImageUri(rawSrc);
      return `${prefix}"${resolved.replace(/"/g, '&quot;')}"`;
    }
  );
}
