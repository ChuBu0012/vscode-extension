import crypto from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

export function createNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

/**
 * Checks whether `candidatePath` resolves strictly inside `rootDir` (or equals `rootDir`).
 */
export function isPathInsideRoot(candidatePath: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Checks containment against any of `allowedRoots`, resolving symlinks via `fs.realpath`
 * when paths exist on disk so symlink escapes cannot bypass workspace boundaries.
 */
export async function isRealPathInsideAnyRoot(
  candidatePath: string,
  allowedRoots: readonly string[]
): Promise<boolean> {
  if (allowedRoots.length === 0) {
    return false;
  }
  const lexicalOk = allowedRoots.some((root) => isPathInsideRoot(candidatePath, root));
  if (!lexicalOk) {
    return false;
  }

  let realCandidate: string;
  try {
    realCandidate = await fs.realpath(candidatePath);
  } catch {
    // File does not exist yet — lexical check already passed
    return true;
  }

  for (const root of allowedRoots) {
    try {
      const realRoot = await fs.realpath(root);
      if (isPathInsideRoot(realCandidate, realRoot)) {
        return true;
      }
    } catch {
      if (isPathInsideRoot(realCandidate, root)) {
        return true;
      }
    }
  }
  return false;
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

function decodeHtmlEntitiesMinimal(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);?/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;|&newline;/gi, '');
}

function isDangerousUriScheme(rawValue: string): boolean {
  const decoded = decodeHtmlEntitiesMinimal(rawValue)
    .replace(/[\u0000-\u0020]+/g, '')
    .toLowerCase();
  return (
    decoded.startsWith('javascript:') ||
    decoded.startsWith('vbscript:') ||
    decoded.startsWith('data:text/html') ||
    decoded.startsWith('data:image/svg+xml')
  );
}

function rewriteIframeMatch(
  attrs: string,
  options: { isWorkspaceTrusted: boolean; trustedIframeHosts: readonly string[] }
): string {
  const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i);
  const rawSrc = srcMatch ? (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '') : '';

  if (!isTrustedIframeUrl(rawSrc, options.trustedIframeHosts, options.isWorkspaceTrusted)) {
    const reason = options.isWorkspaceTrusted
      ? 'Blocked embed from untrusted host'
      : 'Embed blocked because workspace is not trusted';
    const safeSrc = rawSrc
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    return `<div class="md-embed-blocked"><span>${reason}</span><code>${safeSrc || 'iframe'}</code></div>`;
  }

  // Preserve safe dimensions/title, enforce strict sandbox + referrerpolicy (cross-origin HTTPS allowlist)
  const widthMatch = attrs.match(/\bwidth\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i);
  const heightMatch = attrs.match(/\bheight\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i);
  const titleMatch = attrs.match(/\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);

  const safeSrc = rawSrc.replace(/"/g, '&quot;');
  const rawW = widthMatch ? (widthMatch[1] ?? widthMatch[2] ?? widthMatch[3] ?? '') : '';
  const rawH = heightMatch ? (heightMatch[1] ?? heightMatch[2] ?? heightMatch[3] ?? '') : '';
  const cleanW = rawW.replace(/[^0-9.%px]/gi, '');
  const cleanH = rawH.replace(/[^0-9.%px]/gi, '');
  const widthAttr = cleanW ? ` width="${cleanW}"` : '';
  const heightAttr = cleanH ? ` height="${cleanH}"` : '';
  const titleAttr = titleMatch
    ? ` title="${(titleMatch[1] ?? titleMatch[2]).replace(/"/g, '&quot;')}"`
    : ' title="Embedded content"';

  return `<div class="md-iframe-wrap"><iframe src="${safeSrc}"${widthAttr}${heightAttr}${titleAttr} sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" referrerpolicy="no-referrer" loading="lazy" allowfullscreen></iframe></div>`;
}

/**
 * Host-side defense-in-depth HTML sanitizer (paired with DOMPurify inside Webview,
 * and also used to sanitize HTML prior to self-contained file export).
 * Strips <script>, <style>, <object>, <embed>, <form>, <base>, <meta>, <link>,
 * inline on* handlers, srcdoc/formaction, dangerous URI schemes (including entity-obfuscated),
 * and filters both paired and self-closing/unclosed <iframe> tags against Workspace Trust + allowlist.
 */
export function sanitizeHostHtml(
  html: string,
  options: { isWorkspaceTrusted: boolean; trustedIframeHosts: readonly string[] }
): string {
  let out = html;

  // 1. Remove dangerous executable/structural blocks completely
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  out = out.replace(/<script\b[^>]*\/?>/gi, '');
  out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '');
  out = out.replace(/<(object|embed|applet|base|meta|link|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  out = out.replace(/<(object|embed|applet|base|meta|link|form)\b[^>]*\/?>/gi, '');

  // 2. Filter self-closing, paired, and unclosed <iframe> tags against Workspace Trust + allowlist.
  //    Store rewritten outputs behind unique placeholders so later passes never re-match them.
  const iframePlaceholders: string[] = [];
  const stashIframe = (attrs: string): string => {
    const token = `\u0000MDDECK_IFRAME_${iframePlaceholders.length}\u0000`;
    iframePlaceholders.push(rewriteIframeMatch(attrs, options));
    return token;
  };

  // 2a. Self-closing <iframe ... />
  out = out.replace(/<iframe\b([^>]*?)\/\s*>/gi, (_match, attrs: string) => stashIframe(attrs));
  // 2b. Paired <iframe>...</iframe> (without swallowing a nested/later <iframe opening tag)
  out = out.replace(
    /<iframe\b([^>]*)>(?:(?!<iframe\b)[\s\S])*?<\/iframe\s*>/gi,
    (_match, attrs: string) => stashIframe(attrs)
  );
  // 2c. Unclosed <iframe ...> and stray </iframe>
  out = out.replace(/<iframe\b([^>]*)>/gi, (_match, attrs: string) => stashIframe(attrs));
  out = out.replace(/<\/iframe\s*>/gi, '');

  // 3. Remove inline event handler attributes (including slash-separated like <img/onerror=...>)
  out = out.replace(/([\s/])on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1');

  // 4. Remove srcdoc and formaction attributes
  out = out.replace(/([\s/])(?:srcdoc|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1');

  // 5. Neutralize dangerous URI schemes (including entity-obfuscated and unquoted values)
  out = out.replace(
    /\b(href|src|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (fullMatch, attr: string, dbl?: string, sgl?: string, unq?: string) => {
      const val = dbl ?? sgl ?? unq ?? '';
      if (isDangerousUriScheme(val)) {
        return `${attr}="#"`;
      }
      return fullMatch;
    }
  );

  // Restore sanitized iframe blocks
  out = out.replace(/\u0000MDDECK_IFRAME_(\d+)\u0000/g, (_m, idxStr: string) => {
    const idx = Number.parseInt(idxStr, 10);
    return iframePlaceholders[idx] ?? '';
  });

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
