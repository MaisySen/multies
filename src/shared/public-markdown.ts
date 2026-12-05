/**
 * Concise Markdown representations for public marketing and developer overview pages, served when an AI agent
 * or crawler sends `Accept: text/markdown` or fetches `<public-path>.md`.
 */
import { GET_THE_APP } from "./get-the-app";
import { LEGAL_ENTITY } from "./legal-entity";
import { AREAS } from "./marketing-areas";
import { STACK_MATHS_CHECKED, STACK_MATHS_ROWS } from "./marketing-funnel";
import { OFFER_COPY } from "./offers";
import { ADDON_ORDER, ADDONS, PLANS, formatPlanPrice } from "./plans";
import { CONNECTIONS, RESIDENCY_ANSWER, SAFE_TRIAL, WHERE_DATA_LIVES } from "./residency";
import { SWITCH_SOURCES } from "./switch-sources";
import { WHATS_NEW } from "./whats-new";

const SITE = "https://multies.si";

function clean(path: string): string {
  const noMd = path.endsWith(".md") && path.length > 3 ? path.slice(0, -3) : path;
  const p = noMd === "/" ? "/" : noMd.replace(/\/+$/, "");
  return p || "/";
}

export function markdownForPublicPage(rawPath: string): string | null {
  const path = clean(rawPath);

  if (path === "/") {
    return [
      "# Multies",
      "",
      "> Business email on your own domain with tasks, team chat, docs, files, meetings, booking, CRM contacts, invoices, e-signing, and AI agents with human approval.",
      "",
      `- Live web workspace and 24-hour interactive demo: ${SITE}`,
      `- iPhone app on the Apple App Store: ${GET_THE_APP.appStoreUrl ?? `${SITE}/download`}`,
      `- AI & Developer docs: ${SITE}/llms.txt | OpenAPI: ${SITE}/api/v1/openapi.json | MCP Server Card: ${SITE}/.well-known/mcp/server-card.json`,
      "",
      "## Pricing summary (AUD, per business)",
      `- ${PLANS.starter.name}: A$0 forever (${PLANS.starter.limits.domains} domain, ${PLANS.starter.limits.mailboxes} mailboxes, ${PLANS.starter.limits.seats} people, ${PLANS.starter.limits.agentInboxes} agent inboxes).`,
      ...ADDON_ORDER.map((id) => `- ${ADDONS[id].name}: ${formatPlanPrice(ADDONS[id].priceMonthly)}/mo per ${ADDONS[id].unit}`),
      `- ${PLANS.enterprise.name}: ${formatPlanPrice(PLANS.enterprise.priceMonthly)}/mo (${PLANS.enterprise.limits.domains} domains, ${PLANS.enterprise.limits.seats} seats, SSO, SCIM, compliance search, legal holds).`,
      "",
      `Provider: ${LEGAL_ENTITY.name} (${LEGAL_ENTITY.address}).`,
      "",
    ].join("\n");
  }

  if (path === "/pricing") {
    return [
      "# Multies Pricing",
      "",
      "Multies is free forever for 1 domain, 3 mailboxes, 3 people, 3 GB storage, and 3 AI agent inboxes. Add-ons are priced per business in AUD, never per person.",
      "",
      "## Add-ons",
      ...ADDON_ORDER.map((id) => `- **${ADDONS[id].name}**: ${formatPlanPrice(ADDONS[id].priceMonthly)} / month per ${ADDONS[id].unit} (${ADDONS[id].description})`),
      "",
      `## Enterprise`,
      `- **${PLANS.enterprise.name}**: ${formatPlanPrice(PLANS.enterprise.priceMonthly)} / month (${PLANS.enterprise.limits.domains} domains, ${PLANS.enterprise.limits.seats} seats, SSO, SCIM, legal holds, retention rules).`,
      "",
      `## Five-person yearly stack comparison (checked ${STACK_MATHS_CHECKED})`,
      ...STACK_MATHS_ROWS.map((r) => `- ${r.product}: ${r.perYear}${r.note ? ` (${r.note})` : ""}`),
      "",
      "## Offers",
      `- Yearly billing: ${OFFER_COPY.yearly}`,
      `- Launch code: ${OFFER_COPY.launch}`,
      `- Referrals: ${OFFER_COPY.referral}`,
      "",
    ].join("\n");
  }

  if (path === "/download" || path === "/mobile") {
    return [
      "# Get Multies Apps",
      "",
      `- **Multies for iPhone (App Store)**: ${GET_THE_APP.appStoreUrl ?? `${SITE}/download`}`,
      "- **Multies Web App**: https://multies.si/app (works on any desktop or mobile browser)",
      `- **Mousy for macOS**: ${SITE}/mousy (hands-free pointing with head-tracking headphones on macOS 15+)`,
      "- **Android and desktop**: Use the Multies Web App at https://multies.si/app.",
      "",
      "The iPhone app is free to download with no in-app purchases.",
      "",
    ].join("\n");
  }

  if (path === "/features") {
    return [
      "# Multies Features",
      "",
      ...AREAS.map((a) => `- [${a.name}](${SITE}/features/${a.slug}): ${a.line}`),
      `- [Mousy for macOS](${SITE}/mousy): Hands-free pointing for Mac using head-tracking headphones.`,
      "",
    ].join("\n");
  }

  if (path.startsWith("/features/")) {
    const slug = path.slice("/features/".length);
    const area = AREAS.find((a) => a.slug === slug);
    if (!area) return null;
    return [
      `# ${area.headline}`,
      "",
      area.intro,
      "",
      ...area.points.map((p) => `- **${p.t}**: ${p.b}`),
      "",
      `Where to find it: ${area.where}`,
      "",
    ].join("\n");
  }

  if (path === "/agents") {
    return [
      "# Email Inboxes for AI Agents",
      "",
      "Give each AI agent its own email address on your business domain via one REST API call or MCP tool call.",
      "- Mail arrives as structured JSON and can trigger signed webhooks or SSE streams.",
      "- Human approval gate (`approvalMode`), daily send caps, recipient allowlists, and audit logs apply by default.",
      `- Connect any MCP client to ${SITE}/api/v1/mcp (OAuth 2.1 PKCE or scoped API key).`,
      "",
      `More: ${SITE}/developers | ${SITE}/developers/mcp`,
      "",
    ].join("\n");
  }

  if (path === "/developers") {
    return [
      "# Multies Developers",
      "",
      `- **OpenAPI 3.1 Specification**: ${SITE}/api/v1/openapi.json`,
      `- **Interactive API Reference**: ${SITE}/api/v1/reference`,
      `- **MCP Streamable HTTP Endpoint**: ${SITE}/api/v1/mcp`,
      `- **MCP Server Card**: ${SITE}/.well-known/mcp/server-card.json`,
      `- **A2A Agent Card**: ${SITE}/.well-known/agent-card.json`,
      `- **MCP Tools Markdown**: ${SITE}/developers/mcp.md`,
      `- **Full LLM Docs**: ${SITE}/llms-full.txt`,
      "",
    ].join("\n");
  }

  if (path === "/trust" || path === "/security") {
    return [
      "# Security, Trust and Data Residency",
      "",
      RESIDENCY_ANSWER,
      "",
      "## Where data lives",
      ...WHERE_DATA_LIVES.map((r) => `- **${r.data}**: ${r.where} (${r.detail})`),
      "",
      "## Safe trial",
      ...SAFE_TRIAL.map((t) => `- **${t.title}**: ${t.body}`),
      "",
      "## Connections",
      ...CONNECTIONS.map((c) => `- **${c.name}** [${c.status}]: ${c.detail}`),
      "",
    ].join("\n");
  }

  if (path === "/startups") {
    return [
      "# Multies for Startups and Small Teams",
      "",
      "Start with 1 custom domain, 3 mailboxes, 3 seats, 3 GB storage, and 3 AI agent inboxes free forever with no credit card required.",
      "",
      `See full pricing at ${SITE}/pricing`,
      "",
    ].join("\n");
  }

  if (path === "/switch") {
    return [
      "# Move Your Work to Multies",
      "",
      "Export tasks from your current tool, upload the export, preview the mapping, and undo the import at any time.",
      "",
      ...SWITCH_SOURCES.map((s) => `- [${s.label}](${SITE}/switch/${s.slug}): export ${s.file}`),
      "",
    ].join("\n");
  }

  if (path.startsWith("/switch/")) {
    const slug = path.slice("/switch/".length);
    const src = SWITCH_SOURCES.find((s) => s.slug === slug);
    if (!src) return null;
    return [
      `# Import from ${src.label} to Multies`,
      "",
      `Upload ${src.file} to migrate your team's tasks cleanly.`,
      "",
      "## What moves",
      ...src.moves.map((m) => `- ${m}`),
      "",
      "## Steps",
      ...src.steps.map((st, idx) => `${idx + 1}. ${st}`),
      "",
    ].join("\n");
  }

  if (path === "/whats-new" || path === "/changelog") {
    return [
      "# What's New in Multies",
      "",
      ...WHATS_NEW.map((w) => `## ${w.title} (${w.date})\n${w.body}\n`),
    ].join("\n");
  }

  if (path === "/mousy") {
    return [
      "# Mousy for macOS",
      "",
      "Hands-free pointing for macOS 15 or later using head-tracking headphones (AirPods Pro, AirPods Max, AirPods 3+, Beats Fit Pro).",
      "",
      `Download ZIP: ${SITE}/downloads/Mousy.app.zip`,
      "",
    ].join("\n");
  }

  if (path === "/check") {
    return [
      "# Check Your Domain's Email Setup",
      "",
      `Use ${SITE}/check to inspect MX, SPF, DKIM, and DMARC records and get guided steps to move email to Multies without losing messages.`,
      "",
    ].join("\n");
  }

  if (path === "/support") {
    return [
      "# Multies Support",
      "",
      `Contact ${LEGAL_ENTITY.contactEmail} or submit a request at ${SITE}/contact. We aim to reply within one business day (Sydney time).`,
      "",
      `- Delete account: ${SITE}/delete-account`,
      `- System status: ${SITE}/status`,
      `- Get the iPhone app: ${GET_THE_APP.appStoreUrl ?? `${SITE}/download`}`,
      "",
    ].join("\n");
  }

  if (path === "/privacy" || path === "/terms" || path === "/dpa" || path === "/acceptable-use" || path === "/status" || path === "/contact" || path === "/delete-account") {
    const titles: Record<string, string> = {
      "/privacy": "Privacy Policy",
      "/terms": "Terms of Service",
      "/dpa": "Data Processing Agreement",
      "/acceptable-use": "Acceptable Use Policy",
      "/status": "System Status",
      "/contact": "Contact Multies",
      "/delete-account": "Delete Your Account",
    };
    return [
      `# Multies ${titles[path]}`,
      "",
      `Canonical HTML page: ${SITE}${path}`,
      `Provided by ${LEGAL_ENTITY.name} (${LEGAL_ENTITY.contactEmail}).`,
      "",
    ].join("\n");
  }

  return null;
}
