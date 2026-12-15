/**
 * Multies Forms Embed SDK served at /forms-embed.js.
 * Zero dependencies, compact (< 6 KB gzipped), backward compatible with R93 data-multies-form bubbles.
 * Supports 6 embed modes: standard, fullpage, popup, slider, popover, sidetab,
 * plus programmatic window.MultiesForms.embed / openPopup / openSlider.
 */
export const FORMS_EMBED_JS: string = `/* Multies Forms Embed SDK v2: standard, fullpage, popup, slider, popover, sidetab. */
(function () {
"use strict";
var MODES = { standard: 1, fullpage: 1, popup: 1, slider: 1, popover: 1, sidetab: 1 };
var cs = document.currentScript;
var defaultBase = "";
try { if (cs && cs.src) defaultBase = new URL(cs.src).origin; } catch (_e) {}
function cleanSlug(v) { return String(v || "").replace(/[^A-Za-z0-9_-]/g, ""); }
function cleanColor(v) { return /^#[0-9a-fA-F]{6}$/.test(String(v || "")) ? String(v) : "#1f2937"; }
function parseBool(v, fb) { return (v === true || v === "true" || v === "1" || v === "") ? true : (v === false || v === "false" || v === "0") ? false : fb; }
function attr(el, a, b) { var v = el.getAttribute(a); return v !== null ? v : (b ? el.getAttribute(b) : null); }
function readHidden(el) {
  var out = {};
  if (!el || !el.attributes) return out;
  for (var i = 0; i < el.attributes.length; i++) {
    var a = el.attributes[i];
    if (a.name.indexOf("data-hidden-") === 0) out[a.name.slice(12).replace(/-/g, "_")] = a.value.slice(0, 200);
  }
  return out;
}
function resolveBase(opts) {
  var c = opts && (opts.baseUrl || opts.origin);
  if (c) { try { var u = new URL(String(c)); if (u.protocol === "https:" || u.protocol === "http:") return u.origin; } catch (_e) {} }
  if (defaultBase) return defaultBase;
  try { return window.location.origin; } catch (_e) { return ""; }
}
function buildSrc(base, slug, opts) {
  var q = new URLSearchParams();
  try {
    if (window.location && window.location.search) {
      var n = 0;
      new URLSearchParams(window.location.search).forEach(function (val, key) {
        if (n < 50 && key && key.length <= 64) { q.set(key, String(val).slice(0, 200)); n++; }
      });
    }
  } catch (_e) {}
  if (opts.hidden && typeof opts.hidden === "object") {
    Object.keys(opts.hidden).forEach(function (k) { if (k) q.set(k.replace(/-/g, "_"), String(opts.hidden[k]).slice(0, 200)); });
  }
  if (opts.hideHeaders) q.set("hideHeaders", "1");
  if (opts.transparentBackground) q.set("transparentBackground", "1");
  if (opts.fullScreenMobile) q.set("fullScreenMobile", "1");
  if (opts.mode) q.set("embedMode", opts.mode);
  var qs = q.toString();
  return base + "/f/" + slug + "/embed" + (qs ? "?" + qs : "");
}
function emitEvent(host, opts, kind, payload) {
  var detail = Object.assign({ slug: opts.slug, mode: opts.mode, event: kind }, payload && typeof payload === "object" ? payload : {});
  var cb = kind === "load" ? opts.onLoad : kind === "page-navigation" ? opts.onPageNavigation : kind === "submission" ? opts.onSubmission : null;
  if (typeof cb === "function") { try { cb(detail); } catch (_e) {} }
  try {
    var evName = "multies:form:" + kind;
    if (host) host.dispatchEvent(new CustomEvent(evName, { detail: detail, bubbles: true, composed: true }));
    window.dispatchEvent(new CustomEvent(evName, { detail: detail }));
  } catch (_e) {}
}
function createEmbed(rawOpts) {
  var opts = Object.assign({}, rawOpts || {});
  var slug = cleanSlug(opts.slug || opts.form);
  if (!slug) return null;
  var mode = MODES[opts.mode] ? opts.mode : "popover";
  opts.slug = slug;
  opts.mode = mode;
  var base = resolveBase(opts);
  var color = cleanColor(opts.color);
  var isLeft = opts.position === "left";
  var label = String(opts.label || (mode === "popover" ? "Chat with us" : "Open form")).slice(0, 40);
  var transparentBg = !!opts.transparentBackground;
  var fullMobile = opts.fullScreenMobile !== false;
  var initHeight = Number(opts.height) > 100 ? Math.round(Number(opts.height)) : 520;
  var src = buildSrc(base, slug, { mode: mode, hidden: opts.hidden, hideHeaders: !!opts.hideHeaders, transparentBackground: transparentBg, fullScreenMobile: fullMobile });
  var host = opts.target || opts.container || document.createElement("div");
  if (typeof host === "string") host = document.querySelector(host) || document.createElement("div");
  host.setAttribute("data-multies-form", slug);
  host.setAttribute("data-multies-mode", mode);
  host.setAttribute("data-multies-mounted", "1");
  var root = host.shadowRoot || (host.attachShadow ? host.attachShadow({ mode: "open" }) : host);
  while (root.firstChild) root.removeChild(root.firstChild);
  var bg = transparentBg ? "transparent" : "#fff";
  var mobileCss = fullMobile ? "@media(max-width:640px){.p,.m,.d{inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;border-radius:0!important}}" : "";
  var style = document.createElement("style");
  style.textContent =
    ":host{all:initial;display:" + (mode === "standard" ? "block;width:100%" : "contents") + "}" +
    ".if{width:100%;height:100%;border:0;display:block;background:" + bg + "}" +
    ".std{width:100%;background:" + bg + "}" +
    ".fp{position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483000;background:" + bg + "}" +
    ".b{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 18px;border:0;border-radius:24px;background:" + color + ";color:#fff;font:600 15px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.18);cursor:pointer}" +
    ".b:focus-visible,.x:focus-visible,.st:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}" +
    ".fab{position:fixed;" + (isLeft ? "left:20px" : "right:20px") + ";bottom:20px;z-index:2147483000}" +
    ".st{position:fixed;" + (isLeft ? "left:0;border-radius:0 12px 12px 0" : "right:0;border-radius:12px 0 0 12px") + ";top:50%;transform:translateY(-50%)" + (isLeft ? "" : " rotate(180deg)") + ";z-index:2147483000;padding:16px 12px;border:0;background:" + color + ";color:#fff;font:600 14px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;writing-mode:vertical-rl;box-shadow:0 6px 24px rgba(0,0,0,.2);cursor:pointer}" +
    ".bd{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.55);display:none;opacity:0;transition:opacity .18s ease}" +
    ".bd.o{display:flex;align-items:center;justify-content:center}.bd.v{opacity:1}" +
    ".p{position:fixed;" + (isLeft ? "left:20px" : "right:20px") + ";bottom:80px;z-index:2147483000;width:380px;height:560px;max-height:calc(100vh - 100px);border-radius:16px;overflow:hidden;background:" + bg + ";box-shadow:0 12px 48px rgba(0,0,0,.25);display:none;opacity:0;transform:translateY(8px);transition:opacity .18s ease,transform .18s ease}" +
    ".p.o{display:block}.p.v{opacity:1;transform:none}" +
    ".m{position:relative;width:min(680px,calc(100vw - 32px));height:min(82vh,680px);border-radius:16px;overflow:hidden;background:" + bg + ";box-shadow:0 20px 60px rgba(0,0,0,.3);transform:scale(.97);transition:transform .18s ease}.bd.v .m{transform:none}" +
    ".d{position:fixed;top:0;bottom:0;" + (isLeft ? "left:0;transform:translateX(-100%)" : "right:0;transform:translateX(100%)") + ";width:min(460px,100vw);height:100vh;background:" + bg + ";box-shadow:0 12px 48px rgba(0,0,0,.3);overflow:hidden;transition:transform .22s ease}.bd.v .d{transform:translateX(0)}" +
    ".x{position:absolute;top:8px;right:8px;z-index:2;width:40px;height:40px;border:0;border-radius:20px;background:rgba(0,0,0,.08);color:#111;font:500 22px/1 system-ui,sans-serif;cursor:pointer}" +
    mobileCss + "@media(prefers-reduced-motion:reduce){.p,.bd,.m,.d{transition:none}}";
  root.appendChild(style);
  var frame = null, isOpen = false, btn = null, overlay = null, panel = null;
  function makeFrame() {
    if (frame) return frame;
    frame = document.createElement("iframe");
    frame.className = "if";
    frame.src = src;
    frame.title = label;
    if (mode === "standard" || (!opts.open && mode !== "fullpage")) frame.loading = "lazy";
    frame.setAttribute("allow", "clipboard-write");
    if (transparentBg) frame.setAttribute("allowtransparency", "true");
    if (mode === "standard") frame.style.height = initHeight + "px";
    frame.addEventListener("load", function () { emitEvent(host, opts, "load", { source: "iframe" }); });
    return frame;
  }
  function onMessage(e) {
    if (base && e.origin !== base) return;
    if (frame && e.source && e.source !== frame.contentWindow) return;
    var d = e.data;
    if (d === "multies-form-close" || (d && d.type === "multies:form:close")) { shut(); return; }
    if (!d || typeof d !== "object") return;
    if (d.type === "multies:form:height" && mode === "standard" && frame && typeof d.height === "number" && isFinite(d.height)) {
      frame.style.height = Math.max(120, Math.min(20000, Math.round(d.height))) + "px";
    } else if (d.type === "multies:form:load") emitEvent(host, opts, "load", d);
    else if (d.type === "multies:form:page-navigation") emitEvent(host, opts, "page-navigation", d);
    else if (d.type === "multies:form:submission") emitEvent(host, opts, "submission", d);
  }
  function onKey(e) { if (e.key === "Escape" && isOpen) shut(); }
  function open() {
    if (mode === "standard" || mode === "fullpage") return;
    var f = makeFrame();
    if (panel && !f.parentNode) panel.insertBefore(f, panel.firstChild);
    var t = overlay || panel;
    if (t) { t.classList.add("o"); requestAnimationFrame(function () { t.classList.add("v"); }); }
    isOpen = true;
    if (btn) btn.setAttribute("aria-expanded", "true");
    setTimeout(function () { try { f.focus(); } catch (_e) {} }, 50);
  }
  function shut() {
    if (!isOpen) return;
    var t = overlay || panel;
    if (t) { t.classList.remove("v"); t.classList.remove("o"); }
    isOpen = false;
    if (btn) { btn.setAttribute("aria-expanded", "false"); try { btn.focus(); } catch (_e) {} }
    if (typeof opts.onClose === "function") { try { opts.onClose({ slug: slug, mode: mode }); } catch (_e) {} }
  }
  function destroy() {
    window.removeEventListener("message", onMessage);
    document.removeEventListener("keydown", onKey);
    if (host.parentNode && !opts.target && !opts.container) host.parentNode.removeChild(host);
  }
  if (mode === "standard" || mode === "fullpage") {
    var box = document.createElement("div");
    box.className = mode === "standard" ? "std" : "fp";
    box.appendChild(makeFrame());
    root.appendChild(box);
  } else {
    var closeBtn = document.createElement("button");
    closeBtn.className = "x";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.textContent = "\\u00d7";
    closeBtn.addEventListener("click", shut);
    panel = document.createElement("div");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", label);
    panel.appendChild(closeBtn);
    if (mode === "popover") {
      panel.className = "p";
      root.appendChild(panel);
    } else {
      panel.setAttribute("aria-modal", "true");
      panel.className = mode === "popup" ? "m" : "d";
      overlay = document.createElement("div");
      overlay.className = "bd";
      overlay.appendChild(panel);
      overlay.addEventListener("click", function (e) { if (e.target === overlay) shut(); });
      root.appendChild(overlay);
    }
    if (opts.trigger !== false) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      btn.className = mode === "popover" ? "b fab" : mode === "sidetab" ? "st" : "b";
      btn.setAttribute("aria-expanded", "false");
      btn.setAttribute("aria-haspopup", "dialog");
      btn.addEventListener("click", function () { if (isOpen) shut(); else open(); });
      root.appendChild(btn);
    }
  }
  window.addEventListener("message", onMessage);
  document.addEventListener("keydown", onKey);
  if (!host.parentNode) {
    if (opts.insertBefore && opts.insertBefore.parentNode) opts.insertBefore.parentNode.insertBefore(host, opts.insertBefore);
    else (document.body || document.documentElement).appendChild(host);
  }
  if (opts.open) open();
  return { open: open, close: shut, destroy: destroy, element: host, mode: mode, slug: slug };
}
function optsFromEl(el, defMode) {
  return {
    slug: attr(el, "data-multies-form", "data-form"),
    mode: attr(el, "data-multies-mode", "data-mode") || defMode,
    label: attr(el, "data-label", "data-multies-label") || undefined,
    color: attr(el, "data-color", "data-multies-color") || undefined,
    position: attr(el, "data-position", "data-multies-position") || undefined,
    height: attr(el, "data-height", "data-multies-height") || undefined,
    hideHeaders: parseBool(attr(el, "data-hide-headers", "data-multies-hide-headers"), false),
    transparentBackground: parseBool(attr(el, "data-transparent-background", "data-multies-transparent-background"), false),
    fullScreenMobile: parseBool(attr(el, "data-full-screen-mobile", "data-multies-full-screen-mobile"), true),
    hidden: readHidden(el),
  };
}
function scan(root) {
  var nodes = (root || document).querySelectorAll("[data-multies-form]:not([data-multies-mounted='1'])");
  var list = [];
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i];
    if (el.tagName === "SCRIPT") continue;
    var o = optsFromEl(el, "standard");
    o.target = el;
    var inst = createEmbed(o);
    if (inst) list.push(inst);
  }
  return list;
}
window.MultiesForms = {
  version: 2,
  embed: createEmbed,
  openPopup: function (slug, opts) { return createEmbed(Object.assign({}, opts || {}, { slug: slug, mode: "popup", open: true, trigger: false })); },
  closePopup: function () {
    var nodes = document.querySelectorAll(".mf-overlay");
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.parentNode) n.parentNode.removeChild(n);
    }
  },
  openSlider: function (slug, opts) { return createEmbed(Object.assign({}, opts || {}, { slug: slug, mode: "slider", open: true, trigger: false })); },
  scan: scan,
};
if (cs) {
  var sSlug = cleanSlug(attr(cs, "data-form", "data-multies-form"));
  if (sSlug) {
    var sMode = attr(cs, "data-multies-mode", "data-mode") || "popover";
    if (sMode !== "popover" || !document.querySelector("[data-multies-form='" + sSlug + "'][data-multies-mounted='1']")) {
      var so = optsFromEl(cs, "popover");
      so.slug = sSlug;
      so.mode = sMode;
      if (sMode === "standard") so.insertBefore = cs;
      createEmbed(so);
    }
  }
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { scan(); });
else scan();
})();
`;

export const FORMS_EMBED_HEADERS: Record<string, string> = {
  "content-type": "application/javascript; charset=utf-8",
  "cache-control": "public, max-age=3600",
  "cross-origin-resource-policy": "cross-origin",
  "x-content-type-options": "nosniff",
};
