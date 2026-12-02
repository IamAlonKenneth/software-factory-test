import sanitizeHtml from 'sanitize-html';

// §8.1 sanitization policy. Deliberately default-deny: only the listed tags and
// attributes survive. Email HTML is table + inline-style heavy, so those are kept.
const ALLOWED_TAGS = [
  'html',
  'head',
  'body',
  'title',
  'style',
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
};

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:; " +
  "font-src https:; base-uri 'none'; form-action 'none'";

/**
 * Neutralizes CSS exfiltration vectors while keeping layout declarations.
 * `url(...)` references and `@import` are removed because the image proxy (§8.3)
 * is not implemented locally; this is recorded as a deviation in the report.
 */
export function cleanCss(css: string): string {
  return css
    .replace(/@import\s+[^;]+;?/gi, '')
    .replace(/expression\s*\(/gi, 'none(')
    .replace(/url\(\s*(['"]?)(?:javascript|vbscript|data)\s*:[^)]*\)/gi, 'none')
    .replace(/url\([^)]*\)/gi, 'none');
}

function transformStyleTag(
  tagName: string,
  attribs: Record<string, string>,
): { tagName: string; attribs: Record<string, string> } {
  if (typeof attribs.style === 'string') {
    attribs.style = cleanCss(attribs.style);
  }
  return { tagName, attribs };
}

function injectCsp(html: string): string {
  if (/content-security-policy/i.test(html)) return html;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (head) => `${head}${meta}`);
  }
  return `${meta}${html}`;
}

export function sanitizePreviewHtml(dirty: string): string {
  // Pre-pass: <style> contents and <noscript> blocks are handled before the
  // allowlist walk, because sanitize-html treats both as special text containers.
  const preCleaned = dirty
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(
      /(<style[^>]*>)([\s\S]*?)(<\/style>)/gi,
      (_whole, open: string, css: string, close: string) => `${open}${cleanCss(css)}${close}`,
    );

  const clean = sanitizeHtml(preCleaned, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRIBUTES,
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['http', 'https'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    allowVulnerableTags: true, // <style> is kept deliberately; cleanCss() hardens it
    transformTags: {
      '*': transformStyleTag,
    },
  });
  return injectCsp(clean);
}
