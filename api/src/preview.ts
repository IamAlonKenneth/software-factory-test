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

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Replaces every `<img>` with an http(s) (or protocol-relative) `src` with an
 * inert placeholder block. The original URL is kept only in `data-blocked-src`
 * so an operator can diagnose the template; nothing the browser would fetch
 * survives. data: URIs are left for the sanitizer to keep.
 */
function blockRemoteImages(html: string): string {
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const match = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
    const src = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
    if (!REMOTE_SRC.test(src)) return tag;
    return (
      `<div data-blocked-src="${escapeAttribute(src)}" class="blocked-image">` +
      'Image blocked in preview</div>'
    );
  });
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
  const withPlaceholders = blockRemoteImages(preCleaned);

  const clean = sanitizeHtml(withPlaceholders, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRIBUTES,
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    transformTags: {
      '*': transformInlineStyle,
    },
  });
  return injectCsp(clean);
}
