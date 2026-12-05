import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { criticalIconFiles, publicIconFiles } from "./scripts/critical-icons";
import { boardFonts } from "./scripts/board-fonts";
import { publicSplitSets } from "./scripts/entry-chunks";

// R25: big libraries get chunks of their own, so an app release does not change their hashes (they stay
// cached) and a page downloads only the libraries it uses. Only libraries the pages already load lazily
// are named here, plus React, which every page needs.
const ICON_BASE = /[\\/]src[\\/]web[\\/]components[\\/]ui[\\/](icon\.tsx|icon-base\.tsx)$/;
const ICON_FILE = /[\\/]src[\\/]web[\\/]components[\\/]ui[\\/]icons[\\/]/;
const PUBLIC_ICONS = publicIconFiles(import.meta.dirname);
const CRITICAL_ICONS = criticalIconFiles(import.meta.dirname);
const SPLIT = publicSplitSets(import.meta.dirname);
const norm = (id: string) => path.normalize(id.split("?")[0]);
const lib = (names: string) => new RegExp(`[\\/]node_modules[\\/](${names})[\\/]`);
const VENDOR_GROUPS = [
  { name: "vendor-react", test: lib("react|react-dom|scheduler|react-router"), priority: 30 },
  // The editor and its co-editing layer share one chunk: split apart, their circular imports ran out of order.
  // R32: fast-equals (used by @tiptap/react) belongs here too; left out, it landed in an app chunk that imports
  // the editor, the two chunks imported each other, and the docs blocks crashed on load (Node undefined).
  { name: "vendor-editor", test: lib("@tiptap|prosemirror-[a-z-]+|linkifyjs|orderedmap|rope-sequence|w3c-keyname|yjs|lib0|y-protocols|y-websocket|fast-equals"), priority: 20 },
  // R89: only the d3 modules the charts use; the diagram block brings the rest, and they stay in its own chunks.
  { name: "vendor-charts", test: lib("recharts|d3-(?:array|color|ease|format|interpolate|path|scale|shape|time|time-format|timer)|victory-vendor|decimal\\.js-light|@reduxjs|react-redux|redux|immer|reselect|es-toolkit"), priority: 20 },
  { name: "vendor-calls", test: lib("livekit-client|@livekit"), priority: 20 },
  // R35: FullCalendar 7 brings its headless core and the Temporal polyfill; all three in one chunk, or their
  // imports run across chunks out of order ("is not a constructor" on load).
  { name: "vendor-calendar", test: lib("@fullcalendar|@full-ui|temporal-polyfill|temporal-spec|temporal-utils|preact"), priority: 20 },
  { name: "vendor-gantt", test: lib("@svar-ui"), priority: 20 },
  { name: "vendor-dnd", test: lib("@dnd-kit"), priority: 20 },
  { name: "vendor-sentry", test: lib("@sentry|@sentry-internal"), priority: 20 },
  // R40 (MB-203): the glyphs the build keeps (tree shaken, about 38 KB gzip) ride in ONE chunk with the icon base.
  // Split per page they came out as about 120 files of 300 bytes each, and on a slow phone network every file
  // costs a round trip: My Work alone waited on 50 of them. Pure modules, no imports back into app code.
  // R74: only the glyphs the first screens draw (entry, app frame, My Work, home page; scripts/critical-icons.ts) stay in
  // "icons"; the rest (about 180) go to "icons-more", which only the pages that use them load. Two files, not 120.
  { name: "icons-public", test: (id: string) => ICON_BASE.test(id) || (ICON_FILE.test(id) && PUBLIC_ICONS.has(norm(id))), priority: 12, minSize: 0 },
  { name: "icons", test: (id: string) => ICON_FILE.test(id) && CRITICAL_ICONS.has(norm(id)), priority: 11, minSize: 0 },
  { name: "icons-more", test: ICON_FILE, priority: 10, minSize: 0 },
  { name: "entry-shared", test: (id: string) => SPLIT.entryShared.has(norm(id)) || lib("@tanstack|clsx").test(id), priority: 9, minSize: 0 },
  { name: "marketing-layout", test: (id: string) => SPLIT.marketingLayout.has(norm(id)), priority: 8, minSize: 0 },
  { name: "marketing-shared", test: (id: string) => SPLIT.marketingShared.has(norm(id)), priority: 7, minSize: 0 },
  { name: "landing-blocks", test: /[\\/](?:shared[\\/](?:get-the-app|marketing-funnel)|web[\\/]components[\\/](?:get-the-app|area-grid))\.tsx?$/, priority: 7, minSize: 0 },
  { name: "public-facts", test: /[\\/]shared[\\/](?:residency-answer|ai-public-copy)\.ts$/, priority: 7, minSize: 0 },
  { name: "legal-shared", test: /[\\/](?:shared[\\/]residency|web[\\/]components[\\/]legal-article)\.tsx?$/, priority: 7, minSize: 0 },
  { name: "auth-shared", test: (id: string) => SPLIT.authShared.has(norm(id)), priority: 6, minSize: 0 },
];

export default defineConfig({
  plugins: [react(), tailwindcss(), boardFonts()],
  // R89: one React for the drawing library too.
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") }, dedupe: ["react", "react-dom"] },
  // R73: the build's own release, so a page file that fails to load can tell a new release (reload once) from a bad
  // connection (show Retry) by comparing with /version.json (src/web/lib/page-load.ts).
  define: { __WEB_RELEASE__: JSON.stringify(process.env.RELEASE?.trim() ?? "") },
  // Hidden source maps: uploaded to Sentry by CI, never referenced or served.
  build: {
    outDir: "dist/web",
    emptyOutDir: true,
    sourcemap: "hidden",
    // R30: read by scripts/prerender-landing.ts (route preloads for sign in), then deleted from dist.
    manifest: true,
    rolldownOptions: {
      output: { codeSplitting: { includeDependenciesRecursively: false, minSize: 20_000, groups: VENDOR_GROUPS } },
      // R35: the icon modules are pure, so the icon barrel does not pull every glyph into the first chunk; each
      // page chunk carries only the glyphs it uses (docs/design/premium-pass-2.md).
      treeshake: { moduleSideEffects: (id: string) => !/[\\/]components[\\/]ui[\\/](icons[\\/]|icon\.tsx|icon-base\.tsx)/.test(id) },
    },
  },
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://localhost:8787", changeOrigin: false } },
  },
});
