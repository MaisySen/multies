import { TOOL_FEATURES } from "@/shared/tool-features";
import { describe, it, expect } from "vitest";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { makeTestApp, Client } from "./helpers";
import { loadConfig } from "@/server/config";
import { flagOn } from "@/web/lib/commands/registry";
import { navCommands } from "@/web/lib/commands/modules/nav";
import { PALETTE_PAGES } from "@/web/lib/palette-registry";
import { SETTINGS_GROUPS, panesFor } from "@/web/pages/app/settings";

/** R59: chat channels (C1) sit behind CHAT_CHANNELS, off unless set. Off: nothing of the feature answers or shows. */
const CHAT_TOOLS = ["add_chat_note", "get_chat_conversation", "list_chat_conversations", "list_chat_templates", "reply_chat", "send_chat_template", "update_chat_conversation"];
const NOT_FOUND = { error: { code: "not_found", message: "No such endpoint." } };

async function setup(env: Record<string, string>) {
  const ctx = await makeTestApp(env);
  const owner = new Client(ctx.app);
  await owner.signup("owner@acme.io", "Olive Owner");
  return { ctx, owner };
}

async function mcpTools(ctx: Awaited<ReturnType<typeof makeTestApp>>, owner: Client) {
  const key = (await owner.post("/api/developer/keys", { name: "Agent", scope: "full" })).body.secret as string;
  const fetchViaApp = ((url: string | URL, init?: RequestInit) => ctx.app.request(new URL(url).pathname, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), host: "localhost" } })) as typeof fetch;
  const client = new McpClient({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/api/v1/mcp"), { requestInit: { headers: { authorization: `Bearer ${key}` } }, fetch: fetchViaApp }));
  return (await client.listTools()).tools.map((t) => t.name);
}

describe("CHAT_CHANNELS switch", () => {
  it("is off unless set, on only for on, 1 or true", () => {
    const base = { APP_SECRET: "t".repeat(40) };
    expect(loadConfig(base).channels.enabled).toBe(false);
    expect(loadConfig({ ...base, CHAT_CHANNELS: "off" }).channels.enabled).toBe(false);
    expect(loadConfig({ ...base, CHANNELS_MOCK: "on" }).channels.enabled).toBe(false);
    for (const v of ["on", "1", "true"]) expect(loadConfig({ ...base, CHAT_CHANNELS: v }).channels.enabled).toBe(true);
  });

  it("off: channel routes and the Meta webhook answer the plain 404 and store nothing", async () => {
    const { ctx, owner } = await setup({ CHANNELS_MOCK: "on" });
    for (const path of ["/api/channels/status", "/api/channels/conversations", "/api/channels/nope"]) {
      const r = await owner.get(path);
      expect(r.status, path).toBe(404);
      expect(r.body).toEqual(NOT_FOUND);
    }
    expect((await owner.put("/api/channels/settings", { enabled: true })).status).toBe(404);
    expect((await owner.post("/api/channels/connect-mock", { name: "x" })).status).toBe(404);
    // Signed out too: the gate answers before auth, so the routes look like they do not exist.
    expect((await ctx.app.request("/api/channels/status")).status).toBe(404);
    const verify = await ctx.app.request("/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=x&hub.challenge=123");
    expect(verify.status).toBe(404);
    expect(await verify.json()).toEqual(NOT_FOUND);
    const post = await ctx.app.request("/api/webhooks/meta", { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=00" }, body: JSON.stringify({ object: "whatsapp_business_account", entry: [] }) });
    expect(post.status).toBe(404);
    expect((await ctx.app.request("/api/config")).status).toBe(200);
    expect((await (await ctx.app.request("/api/config")).json()).chatChannels).toBeUndefined();
    expect((await owner.get("/api/config")).body.chatChannels).toBe(false);
  });

  it("off: no MCP chat tools are listed", async () => {
    const { ctx, owner } = await setup({});
    const tools = await mcpTools(ctx, owner);
    expect(tools.filter((t) => CHAT_TOOLS.includes(t))).toEqual([]);
    expect(tools).toContain("list_channels"); // team chat stays
    const catalog = (await (await ctx.app.request("/api/mcp-tools")).json()).tools.map((t: { name: string }) => t.name);
    expect(catalog.filter((t: string) => CHAT_TOOLS.includes(t))).toEqual([]);
    expect(await (await ctx.app.request("/developers/mcp.md")).text()).not.toContain("list_chat_conversations");
  });

  it("on: the routes answer, the tools are listed and /api/config says so", async () => {
    const { ctx, owner } = await setup({ CHAT_CHANNELS: "on", CHANNELS_MOCK: "on" });
    expect((await owner.get("/api/channels/status")).status).toBe(200);
    expect((await ctx.app.request("/api/channels/status")).status).toBe(401);
    expect((await (await ctx.app.request("/api/config")).json()).chatChannels).toBeUndefined();
    expect((await owner.get("/api/config")).body.chatChannels).toBe(true);
    const tools = await mcpTools(ctx, owner);
    expect(CHAT_TOOLS.filter((t) => !tools.includes(t))).toEqual([]);
    const catalog = (await (await ctx.app.request("/api/mcp-tools")).json()).tools.map((t: { name: string }) => t.name);
    expect(CHAT_TOOLS.filter((t) => !catalog.includes(t))).toEqual([]);
  });
});

describe("CHAT_CHANNELS in the web app", () => {
  it("hides the Settings pane and the command menu entry while off", () => {
    const panes = SETTINGS_GROUPS.flatMap((g) => g.items);
    const channels = panes.find((p) => p.to === "/app/settings/channels")!;
    expect(channels).toBeTruthy();
    expect(panes.filter(panesFor({ chatChannels: false }))).not.toContain(channels);
    expect(panes.filter(panesFor(undefined))).not.toContain(channels);
    expect(panes.filter(panesFor({ chatChannels: true }))).toContain(channels);
    expect(panes.filter(panesFor({})).length).toBe(panes.length - 10); // Wave L admin/sso/delegations require admin role; TD8: Team AI; R111: Archive and retention; R112: Data requests; R130: Tours; 63f1a2bf: mailApps; Mnet: Devices
    expect(panes.filter(panesFor({}, "admin")).length).toBe(panes.length - 7);
    expect(panes.filter(panesFor({ toursR130: true }, "admin")).map((p) => p.to)).toContain("/app/settings/tours");
    expect(panes.filter(panesFor({ toursR130: true }, "member")).map((p) => p.to)).not.toContain("/app/settings/tours");
    expect(panes.filter(panesFor({ reporting: true, toursR130: true })).map((p) => p.to)).toContain("/app/settings/data-requests");
    expect(panes.filter(panesFor({ reporting: true })).map((p) => p.to)).toContain("/app/settings/data-requests");
    expect(panes.filter(panesFor({ mailArchive: true })).map((p) => p.to)).toContain("/app/settings/mail-archive");

    expect(PALETTE_PAGES.find((p) => p.id === "p-chat-channels")?.flag).toBe("chatChannels");
    const cmd = navCommands.find((c) => c.to === "/app/settings/channels")!;
    expect(flagOn(cmd, { chatChannels: false })).toBe(false);
    expect(flagOn(cmd, undefined)).toBe(false);
    expect(flagOn(cmd, { chatChannels: true })).toBe(true);
    // Every other page stays in the menu whatever the switch says (Tools has its own switch, Tools P1).
    // Tools P2 entries also need their own feature on (toolFeatures), so they are left out here.
    // R110: Ask rides its own switch (askR110), checked below.
    const base = navCommands.filter((c) => !c.toolFeature && c.flag !== "askR110" && c.flag !== "vaultR128" && c.flag !== "peopleR126" && c.flag !== "inboxTd6" && c.flag !== "teamaiTd8" && c.flag !== "crmTd10" && c.flag !== "socialP2" && c.flag !== "socialP2b" && c.flag !== "mailApps" && c.flag !== "mailArchive" && c.flag !== "mnetEnroll");
    const mailAppsCmd = navCommands.find((c) => c.to === "/app/settings/mail-apps")!;
    expect(flagOn(mailAppsCmd, {})).toBe(false);
    expect(flagOn(mailAppsCmd, { mailApps: true })).toBe(true);
    const mailArchiveCmd = navCommands.find((c) => c.to === "/app/settings/mail-archive")!;
    expect(flagOn(mailArchiveCmd, {})).toBe(false);
    expect(flagOn(mailArchiveCmd, { mailArchive: true })).toBe(true);
    // Mnet for Multies: Devices rides mnetEnroll (the bridge plus the service secret and control address), not the bridge alone.
    const devices = navCommands.find((c) => c.to === "/app/devices")!;
    expect(flagOn(devices, {})).toBe(false);
    expect(flagOn(devices, { mnetDeviceBridge: true } as Parameters<typeof flagOn>[1])).toBe(false);
    expect(flagOn(devices, { mnetEnroll: true })).toBe(true);
    const oneInbox = navCommands.filter((c) => c.flag === "inboxTd6"); // TD6
    expect(oneInbox.map((c) => c.to)).toEqual(["/app/one-inbox"]);
    expect(oneInbox.every((c) => !flagOn(c, {}) && flagOn(c, { inboxTd6: true }))).toBe(true);
    // TD8: Team AI rides TEAMAI_TD8.
    const teamAi = navCommands.find((c) => c.to === "/app/settings/team-ai")!;
    expect(flagOn(teamAi, {})).toBe(false);
    expect(flagOn(teamAi, { teamaiTd8: true })).toBe(true);
    // TD10: Analyses rides CRM_TD10.
    const analyses = navCommands.find((c) => c.to === "/app/analyses")!;
    expect(flagOn(analyses, {})).toBe(false);
    expect(flagOn(analyses, { crmTd10: true })).toBe(true);
    // R126: Staff, Org chart, Who is away, Assets, labels and Onboarding ride PEOPLE_R126.
    const people = navCommands.filter((c) => c.flag === "peopleR126");
    expect(people.map((c) => c.to)).toEqual(["/app/contacts/staff", "/app/contacts/staff?view=org", "/app/contacts/staff?view=away", "/app/contacts/staff?view=assets", "/app/contacts/assets/labels", "/app/settings/team/onboarding"]);
    expect(people.every((c) => !flagOn(c, {}) && flagOn(c, { peopleR126: true }))).toBe(true);
    // R128: the vault rides its own switch too.
    const vault = navCommands.find((c) => c.to === "/app/tools/vault")!;
    expect(flagOn(vault, {})).toBe(false);
    expect(flagOn(vault, { vaultR128: true })).toBe(true);
    const ask = navCommands.find((c) => c.to === "/app/ai")!;
    expect(flagOn(ask, {})).toBe(false);
    expect(flagOn(ask, { askR110: true })).toBe(true);
    // R117/R118: Social library rides socialP2; Social inbox and analytics ride socialP2 and socialP2b !== false.
    const socialLib = navCommands.find((c) => c.to === "/app/social/library")!;
    const socialInbox = navCommands.find((c) => c.to === "/app/social/inbox")!;
    const socialAnalytics = navCommands.find((c) => c.to === "/app/social/analytics")!;
    expect(flagOn(socialLib, {})).toBe(false);
    expect(flagOn(socialLib, { socialP2: true })).toBe(true);
    expect(flagOn(socialInbox, {})).toBe(false);
    expect(flagOn(socialInbox, { socialP2: true, socialP2b: false })).toBe(false);
    expect(flagOn(socialInbox, { socialP2: true })).toBe(true);
    expect(flagOn(socialAnalytics, { socialP2: true, socialP2b: false })).toBe(false);
    expect(flagOn(socialAnalytics, { socialP2: true, socialP2b: true })).toBe(true);
    expect(base.filter((c) => !flagOn(c, {})).map((c) => c.to)).toEqual(["/app/docs/help-center", "/app/docs/sites", "/app/docs/sites?tab=blog", "/app/docs/learning", "/app/docs/links", "/app/docs/links?save=page", "/app/tools", "/app/tools/convert", "/app/files?view=team", "/app/files?view=brand", "/app/files?view=trash", "/app/files?view=docs", "/app/files?view=docs&rules=1", "/app/leads", "/app/leads/sequences", "/app/leads/team", "/app/contacts/content", "/app/contacts?tab=visits", "/app/contacts/invoices", "/app/contacts/invoices?tab=expenses", "/app/contacts/invoices?tab=time", "/app/contacts/invoices?tab=quotes", "/app/contacts/invoices?new=invoice", "/app/contacts/invoices?new=quote", "/app/forms?tab=reports", "/app/settings/tours", "/app/settings/data-requests", "/app/settings/channels"]); // R101: Files plus entries ride FILES_PLUS_R101 // R115: Plan visits rides MAPS_R115 // R103: Link library rides DOCS_PLUS_R103 // R122: Help center rides HELP_CENTER // R78: Convert hub rides the Tools switch
    expect(base.filter((c) => !flagOn(c, { tools: true })).map((c) => c.to)).toEqual(["/app/docs/help-center", "/app/docs/sites", "/app/docs/sites?tab=blog", "/app/docs/learning", "/app/docs/links", "/app/docs/links?save=page", "/app/files?view=team", "/app/files?view=brand", "/app/files?view=trash", "/app/files?view=docs", "/app/files?view=docs&rules=1", "/app/leads", "/app/leads/sequences", "/app/leads/team", "/app/contacts/content", "/app/contacts?tab=visits", "/app/contacts/invoices", "/app/contacts/invoices?tab=expenses", "/app/contacts/invoices?tab=time", "/app/contacts/invoices?tab=quotes", "/app/contacts/invoices?new=invoice", "/app/contacts/invoices?new=quote", "/app/forms?tab=reports", "/app/settings/tours", "/app/settings/data-requests", "/app/settings/channels"]);
    expect(base.filter((c) => !flagOn(c, { tools: true, helpCenter: true, sites: true, docsPlus: true, maps: true, filesPlus: true, crmLeadsV2: true, invoices: true, expenses: true, billTd4: true, docInbox: true, coursesR129: true, blog: true, reporting: true, toursR130: true })).map((c) => c.to)).toEqual(["/app/settings/channels"]);
    expect(navCommands.filter((c) => !flagOn(c, { mnetEnroll: true, mailApps: true, mailArchive: true, tools: true, helpCenter: true, sites: true, docsPlus: true, maps: true, filesPlus: true, crmLeadsV2: true, invoices: true, expenses: true, billTd4: true, docInbox: true, coursesR129: true, blog: true, reporting: true, toursR130: true, askR110: true, teamaiTd8: true, vaultR128: true, peopleR126: true, inboxTd6: true, crmTd10: true, socialP2: true, socialP2b: true, toolFeatures: [...TOOL_FEATURES] })).map((c) => c.to)).toEqual(["/app/settings/channels"]);
  });
});
