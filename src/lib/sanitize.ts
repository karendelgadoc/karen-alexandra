/**
 * Tiny allowlist HTML sanitizer for blog/case-study body paragraphs.
 *
 * Bodies come from admins and from the fashion-news writer, which drafts from
 * pages on other sites, so treat them as untrusted: only the tags and
 * attributes below survive, any other "<" is escaped as text, and links must
 * be http(s), mailto, tel or relative.
 */

// Only these tags survive. Everything else gets HTML-encoded.
const ALLOWED_TAGS = new Set(["b", "i", "em", "strong", "u", "br", "a", "p", "span"]);
// Only these attributes survive on the tags above.
const ALLOWED_ATTRS = new Set(["href", "title", "target", "rel"]);

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(href: string): string | null {
  // Browsers ignore control characters and whitespace inside a scheme
  // ("java\tscript:"), so drop them before deciding.
  const cleaned = href.replace(/[\u0000-\u0020\u007f-\u009f]/g, "");
  if (/^(https?:|mailto:|tel:)/i.test(cleaned)) return href.trim();
  // Relative: /path, #anchor, ?query, or ./ ../ (but not protocol-relative //)
  if (/^(\/(?!\/)|#|\?|\.\.?\/)/.test(cleaned)) return href.trim();
  return null;
}

export function sanitizeHtml(input: string): string {
  // Rebuild allowlisted tags; escape every other "<" (unknown or unclosed tags,
  // comments) so the browser can never read it as markup. Text keeps its
  // entities (&amp; etc.), which are harmless.
  const TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>/g;
  let out = "";
  let last = 0;
  let m0: RegExpExecArray | null;
  while ((m0 = TAG_RE.exec(input))) {
    out += input.slice(last, m0.index).replace(/</g, "&lt;");
    out += rebuildTag(m0[0], m0[1], m0[2]);
    last = m0.index + m0[0].length;
  }
  return out + input.slice(last).replace(/</g, "&lt;");
}

function rebuildTag(match: string, tagName: string, rest: string): string {
  const tag = tagName.toLowerCase();
  if (!ALLOWED_TAGS.has(tag)) return escapeHtml(match);

  const isClosing = match.startsWith("</");
  if (isClosing) return `</${tag}>`;

  // Self-closing tags
  if (tag === "br") return "<br />";

  // Strip / rebuild attributes
  const attrs: string[] = [];
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*"([^"]*)"|([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(rest))) {
    const name = (m[1] ?? m[3] ?? "").toLowerCase();
    const value = m[2] ?? m[4] ?? "";
    if (!ALLOWED_ATTRS.has(name)) continue;
    if (name === "href") {
      const safe = safeHref(value);
      if (!safe) continue;
      attrs.push(`href="${escapeHtml(safe)}"`);
    } else if (name === "target") {
      // Force noopener/noreferrer when target=_blank
      attrs.push(`target="${escapeHtml(value)}"`);
      if (value === "_blank" && !rest.includes("rel=")) attrs.push(`rel="noopener noreferrer"`);
    } else {
      attrs.push(`${name}="${escapeHtml(value)}"`);
    }
  }
  return attrs.length ? `<${tag} ${attrs.join(" ")}>` : `<${tag}>`;
}
