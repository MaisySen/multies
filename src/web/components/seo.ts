let appTitle: ((path: string) => string) | null = null;
export function registerAppTitleResolver(fn: (path: string) => string) { appTitle = fn; }

function tag(selector: string, create: () => HTMLElement): HTMLElement {
  return document.head.querySelector<HTMLElement>(selector) ?? document.head.appendChild(create());
}
function meta(attr: "name" | "property", key: string, content: string) {
  tag(`meta[${attr}="${key}"]`, () => { const m = document.createElement("meta"); m.setAttribute(attr, key); return m; }).setAttribute("content", content);
}

let initialDone = false;
let applySeq = 0;

/** Sets the title, description, canonical, robots and social tags for a path. */
export function applyMeta(path: string) {
  const seq = ++applySeq;
  if (path === "/app" || path.startsWith("/app/")) {
    initialDone = true;
    document.title = appTitle ? appTitle(path) : "Multies";
    meta("name", "robots", "noindex");
    return;
  }
  const firstLoad = !initialDone;
  initialDone = true;
  if (firstLoad) {
    const canon = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute("href");
    const norm = path === "/" ? "" : path.replace(/\/+$/, "");
    try {
      if (!!document.head.querySelector('meta[name="description"]') && !!canon && new URL(canon, location.href).pathname.replace(/\/+$/, "") === norm) return;
    } catch { /* ignore invalid canonical URL */ }
  }
  void import("./seo-meta").then(({ canonicalUrl, metaFor, OG_IMAGE, SITE_URL }) => {
    if (seq !== applySeq) return;
    const m = metaFor(path);
    const url = SITE_URL + (path === "/" ? "/" : path.replace(/\/+$/, ""));
    document.title = m.title;
    meta("name", "description", m.description);
    meta("name", "robots", m.noindex ? "noindex" : "index, follow");
    meta("property", "og:title", m.title);
    meta("property", "og:description", m.description);
    meta("property", "og:url", url);
    meta("property", "og:image", m.image ?? OG_IMAGE);
    meta("name", "twitter:image", m.image ?? OG_IMAGE);
    meta("name", "twitter:title", m.title);
    meta("name", "twitter:description", m.description);
    (tag('link[rel="canonical"]', () => { const l = document.createElement("link"); l.rel = "canonical"; return l; }) as HTMLLinkElement).href = canonicalUrl(path);
  }).catch(() => undefined);
}
