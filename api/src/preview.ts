import sanitizeHtml from 'sanitize-html';
import { PROXY_PATH } from './proxy.js';

// §8.1 sanitization policy. Deliberately default-deny: only the listed tags and
// attributes survive. Email HTML is table + inline-style heavy, so those are kept.
//
// `<style>` is intentionally NOT in this list (SECURITY H3 / ADR 0003 D2): a CSS
// parser is the only sound way to make stylesheets safe, and a regex is not one.
// The element is discarded with its contents; inline `style=` attributes remain
// supported and are cleaned by cleanCss().
const ALLOWED_TAGS = [
  'html',
  'head',
  'body',
  'title',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'div',
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'span',
  'a',
  'img',
  'ul',
  'ol',
  'li',
  'hr',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'small',
  'blockquote',
  'center',
];

const ALLOWED_ATTRIBUTES: sanitizeHtml.IOptions['allowedAttributes'] = {
  '*': [
    'style',
    'class',
    'align',
    'valign',
    'width',
    'height',
    'bgcolor',
    'border',
    'cellpadding',
    'cellspacing',
    'role',
    'dir',
    'lang',
    'colspan',
    'rowspan',
    'id',
    'title',
  ],
  a: ['href', 'name', 'target', 'rel'],
  img: ['src', 'alt', 'width', 'height', 'border', 'referrerpolicy', 'loading'],
  // Emitted by sanitizePreviewHtml() when an image cannot be proxied.
  div: ['data-blocked-src'],
};

// §8.3 (ADR 0004 D1): remote images are rewritten to our own proxy endpoint, so
// the iframe only ever loads from our origin plus data: URIs. `https:` is
// deliberately absent — nothing in the preview may fetch a third-party host.
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; " +
  "base-uri 'none'; form-action 'none'";

const REMOTE_SRC = /^(?:https?:)?\/\//i;
const ABSOLUTE_HTTP_SRC = /^https?:\/\//i;

/**
 * Browsers drop tabs, newlines and other C0 controls when parsing a URL and
 * treat `\` as `/` for http(s), so `ht\ntp:` and `http:\\host` still fetch.
 * Normalize those away before deciding whether a src is remote (SEC-20).
 */
function normalizedSrc(src: string): string {
  return src.replace(/[\u0000-\u0020]/g, '').replace(/\\/g, '/');
}

function isRemoteSrc(src: string): boolean {
  return REMOTE_SRC.test(normalizedSrc(src));
}

/**
 * Neutralizes CSS exfiltration vectors in an inline `style=` attribute while
 * keeping layout declarations. `@import` matches with or without whitespace
 * (`@import"…"` is the bypass SECURITY H3 reported). `url(...)` is removed
 * because the image proxy (§8.3) is not implemented locally.
 */
export function cleanCss(css: string): string {
  return css
    .replace(/@import[^;]*(?:;|$)/gi, '')
    .replace(/expression\s*\(/gi, 'none(')
    .replace(/url\(\s*(['"]?)(?:javascript|vbscript|data)\s*:[^)]*\)/gi, 'none')
    .replace(/url\([^)]*\)/gi, 'none');
}

/**
 * Rewrites every `<img>` whose `src` is http(s) to the §8.3 proxy endpoint, so
 * the browser only ever talks to our origin. Running inside `transformTags`
 * means the value has already been entity-decoded by the parser, so
 * `&#104;ttp://…` and `http&#58;//…` are recognised too (SEC-20).
 *
 * A src that is remote but has no scheme (protocol-relative `//host/x`) cannot
 * be handed to the proxy as-is, so it keeps the inert placeholder with
 * `data-blocked-src`. data: URIs are left untouched and same-origin relative
 * URLs pass through.
 */
function proxyRemoteImageTag(
  tagName: string,
  attribs: Record<string, string>,
): { tagName: string; attribs: Record<string, string>; text?: string } {
  const src = typeof attribs.src === 'string' ? attribs.src.trim() : '';
  if (!isRemoteSrc(src)) return { tagName, attribs };

  const normalized = normalizedSrc(src);
  if (!ABSOLUTE_HTTP_SRC.test(normalized)) {
    return {
      tagName: 'div',
      attribs: { 'data-blocked-src': src, class: 'blocked-image' },
      text: 'Image blocked in preview',
    };
  }

  return {
    tagName,
    attribs: {
      ...attribs,
      src: `${PROXY_PATH}?u=${encodeURIComponent(normalized)}`,
      // The iframe must not leak the original host through the Referer header.
      referrerpolicy: 'no-referrer',
      loading: 'lazy',
    },
  };
}

function transformInlineStyle(
  tagName: string,
  attribs: Record<string, string>,
): { tagName: string; attribs: Record<string, string> } {
  if (typeof attribs.style === 'string') {
    attribs.style = cleanCss(attribs.style);
  }
  return { tagName, attribs };
}

const CSP_META =
  /<meta\b[^>]*\bhttp-equiv\s*=\s*(?:"content-security-policy"|'content-security-policy'|content-security-policy)[^>]*>/gi;

/**
 * Always emits exactly one CSP <meta> inside <head> (SECURITY H1). Template
 * content must never be able to influence whether the policy is applied, so the
 * only thing input can do is have an existing CSP meta replaced.
 */
function injectCsp(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
  const withoutExisting = html.replace(CSP_META, '');
  if (/<head[^>]*>/i.test(withoutExisting)) {
    return withoutExisting.replace(/<head[^>]*>/i, (head) => `${head}${meta}`);
  }
  if (/<html[^>]*>/i.test(withoutExisting)) {
    return withoutExisting.replace(/<html[^>]*>/i, (htmlTag) => `${htmlTag}<head>${meta}</head>`);
  }
  return `<head>${meta}</head>${withoutExisting}`;
}

export function sanitizePreviewHtml(dirty: string): string {
  // <noscript> content is a known sanitizer breakout vector and is dropped whole.
  // <style> is not in the allowlist, so sanitize-html discards the element and its
  // text contents along with every other disallowed tag.
  const preCleaned = dirty.replace(/<noscript[\s\S]*?<\/noscript>/gi, '');

  const clean = sanitizeHtml(preCleaned, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRIBUTES,
    allowedSchemes: ['http', 'https', 'mailto'],
    // Defence in depth (SEC-20): only data: and same-origin proxy paths may be
    // an image source, so the CSP and the sanitizer agree. Anything that escapes
    // the rewrite above loses its src instead of keeping a fetchable remote URL.
    // Entity-encoded schemes are decoded before this check.
    allowedSchemesByTag: { img: ['data'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    transformTags: {
      '*': transformInlineStyle,
      // Sees the entity-decoded src, unlike a pre-pass over the raw string.
      img: proxyRemoteImageTag,
    },
  });
  return injectCsp(clean);
}
