/** R121: mail setup paths that moved inside Settings when NAV_P2_R121 is enabled. Kept tiny so router & Worker avoid nav-menu. */
export const MAIL_SETUP: { to: string; label: string; old?: string }[] = [
  { to: "/app/settings/domains", label: "Domains", old: "/app/domains" },
  { to: "/app/settings/mailboxes", label: "Mailboxes", old: "/app/mailboxes" },
  { to: "/app/settings/deliverability", label: "Deliverability", old: "/app/deliverability" },
  { to: "/app/settings/mail", label: "Mail preferences" },
];

export const MOVED_P2: readonly (readonly [string, string])[] = MAIL_SETUP.filter((m) => m.old).map((m) => [m.old!, m.to] as const);

export function movedPath(url: string): string | null {
  const cut = url.search(/[?#]/);
  const path = cut < 0 ? url : url.slice(0, cut);
  const rest = cut < 0 ? "" : url.slice(cut);
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  for (const [from, to] of MOVED_P2) {
    if (clean === from) return `${to}${rest}`;
    if (clean.startsWith(`${from}/`)) return `${to}${clean.slice(from.length)}${rest}`;
  }
  return null;
}
