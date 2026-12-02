import sanitizeHtml from 'sanitize-html';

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
  img: ['src', 'alt', 'width', 'height', 'border'],
  // Emitted by sanitizePreviewHtml() when a remote image is replaced.
  div: ['data-blocked-src'],
};

// Remote images are never loaded in the preview (ADR 0003 D2); only data: URIs
// can render without a network request from the viewer's browser.
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; " +
  "base-uri 'none'; form-action 'none'";

const REMOTE_SRC = /^(?:https?:)?\/\//i;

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
 * Replaces every `<img>` whose `src` is http(s) or protocol-relative with an
 * inert placeholder block. Running inside `transformTags` means the value has
 * already been entity-decoded by the parser, so `&#104;ttp://…` and
 * `http&#58;//…` are recognised too (SEC-20). The original URL is kept only in
 * `data-blocked-src` for diagnostics; nothing the browser would fetch
 * survives. data: URIs are left for the sanitizer to keep.
 */
function blockRemoteImageTag(
  tagName: string,
  attribs: Record<string, string>,
): { tagName: string; attribs: Record<string, string>; text?: string } {
  const src = typeof attribs.src === 'string' ? attribs.src.trim() : '';
  if (!isRemoteSrc(src)) return { tagName, attribs };
  return {
    tagName: 'div',
    attribs: { 'data-blocked-src': src, class: 'blocked-image' },
    text: 'Image blocked in preview',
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
    // Defence in depth (SEC-20): the CSP only permits data: images, so the
    // sanitizer now enforces the same rule. Anything that somehow escapes the
    // placeholder rewrite above loses its src instead of keeping a fetchable
    // remote URL. Entity-encoded schemes are decoded before this check.
    allowedSchemesByTag: { img: ['data'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    transformTags: {
      '*': transformInlineStyle,
      // Sees the entity-decoded src, unlike a pre-pass over the raw string.
      img: blockRemoteImageTag,
    },
  });
  return injectCsp(clean);
}
