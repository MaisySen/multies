/**
 * Portable outbound calendar description sanitizer.
 * Strips dangerous tags, internal @mention attributes/classes, and obfuscated URIs
 * so workspace identities never leak across external .ics / calendar invites.
 */

const ALLOWED_TAGS = new Set(["p", "br", "a", "b", "strong", "i", "em", "u", "s", "ul", "ol", "li"]);
const DROP_WITH_CONTENT = /<(script|style|iframe|object|embed|svg|math|form|input|button|select|textarea|img|video|audio|canvas)[^>]*>[\s\S]*?<\/\1>/gi;
const DROP_SELF_CLOSING = /<(script|style|iframe|object|embed|svg|math|form|input|button|select|textarea|img|video|audio|canvas)[^>]*\/?>/gi;
const SAFE_SCHEME_RE = /^(https?:|mailto:|tel:)/i;

function sanitizeHref(raw: string): string | null {
  // Strip whitespace and ASCII control chars so "java\nscript:" never slips past.
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\x00-\x20\x7f]+/g, "").trim();
  if (!cleaned || !SAFE_SCHEME_RE.test(cleaned)) return null;
  return cleaned.replace(/"/g, "&quot;");
}

function escapePlain(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Sanitizes HTML or plain text into safe portable calendar description text or HTML. */
export function sanitizeExternalEventDescription(input: string, mode: "html" | "text" = "text"): string {
  if (!input) return "";
  const stripped = input
    .replace(DROP_WITH_CONTENT, "")
    .replace(DROP_SELF_CLOSING, "");

  if (mode === "text") {
    // Preserve readable text and href URLs while removing all tags and internal mention markup.
    return stripped
      .replace(/<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi, (_m, q1, q2, q3, label) => {
        const href = sanitizeHref(q1 ?? q2 ?? q3 ?? "");
        const txt = label.replace(/<[^>]+>/g, "").trim();
        if (!href) return txt;
        return txt && txt !== href ? `${txt} (${href})` : href;
      })
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // HTML mode: allowlist tags only, drop all attributes except safe href on <a>.
  const looksLikeHtml = /<[a-z!/][^>]*>/i.test(stripped);
  if (!looksLikeHtml) {
    return `<p>${escapePlain(stripped).replace(/\r?\n/g, "<br />")}</p>`;
  }

  return stripped.replace(/<(\/?)([a-z0-9-]+)([^>]*)>/gi, (_whole, slash: string, tagRaw: string, attrs: string) => {
    const tag = tagRaw.toLowerCase();
    if (tag === "div") return slash ? "</p>" : "<p>";
    if (!ALLOWED_TAGS.has(tag)) return "";
    if (slash) return `</${tag}>`;
    if (tag === "br") return "<br />";
    if (tag === "a") {
      const m = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const href = m ? sanitizeHref(m[1] ?? m[2] ?? m[3] ?? "") : null;
      return href ? `<a href="${href}">` : "<a>";
    }
    return `<${tag}>`;
  }).trim();
}
