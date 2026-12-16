/**
 * Tests for Wave 7B: Date-Pinned Public REST API v1 (Forms v2 + CRM v2)
 * and the 28-tool Forms + CRM v2 MCP Super-Surface.
 */
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker-provider.js";
import { Client, makeTestApp } from "./helpers";
import type { AppEnv, AuthContext, Deps } from "@/server/context";
import { contacts, formSubmissions, forms } from "@/server/db/schema";
import { HttpError } from "@/server/lib/errors";
import { nullLogger } from "@/server/lib/logger";
import {
  FORMS_CRM_V2_MCP_TOOL_NAMES,
  registerFormsCrmV2McpTools,
  signConfirmToken,
} from "@/server/routes/mcp-crm";
import {
  paginate,
  SUPPORTED_API_VERSION,
  v1FormsCrmRoutes,
} from "@/server/routes/v1-forms-crm";
import { createSequence } from "@/server/services/crm/sequences";
import { ingestLead } from "@/server/services/crm/intake";
import { publishFormV2, saveFormDraftV2 } from "@/server/services/forms/versions";
import { updateFormWebhookConfig } from "@/server/services/forms/webhooks";
import type { SuiteActor } from "@/server/services/suite/common";
import { createForm } from "@/server/services/suite/forms";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";

interface ScopeTestConfig {
  auth: AuthContext & { scope?: string };
  apiKeyScopes?: string[] | string;
}

function buildV1Harness(deps: Deps, getAuth: () => ScopeTestConfig) {
  const router = new Hono<AppEnv>();
  router.use("*", async (c, next) => {
    const cfg = getAuth();
    c.set("deps", deps);
    c.set("ip", "127.0.0.1");
    c.set("requestId", "req_v1_forms_crm_test");
    c.set("log", deps.log ?? nullLogger);
    c.set("auth", cfg.auth);
    if (cfg.apiKeyScopes !== undefined) {
      (c.set as (k: string, v: unknown) => void)("apiKeyScopes", cfg.apiKeyScopes);
    }
    await next();
  });
  router.route("/api/v1", v1FormsCrmRoutes());
  router.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(
        { error: { code: err.code, message: err.message, details: err.details } },
        err.status,
      );
    }
    return c.json({ error: { code: "internal", message: err.message } }, 500);
  });
  return router;
}

function makeSampleDefinition(title = "Customer Intake"): FormDefinitionV2 {
  return {
    schemaVersion: 2,
    title,
    description: "Initial intake description",
    blocks: [
      {
        id: "b_name",
        type: "text",
        label: "Full Name",
        placeholder: "Ada Lovelace",
        required: true,
      },
      {
        id: "b_email",
        type: "email",
        label: "Work Email",
        required: true,
      },
      {
        id: "b_notes",
        type: "textarea",
        label: "Project Notes",
        required: false,
      },
    ],
    logic: [],
    outcomes: [],
    variables: {},
    theme: { ...DEFAULT_THEME_V2 },
    settings: { ...DEFAULT_SETTINGS_V2 },
    actions: [],
  };
}

async function setupWorkspace() {
  const ctx = await makeTestApp({ APP_URL: "http://localhost" });
  const c1 = new Client(ctx.app);
  await c1.signup("owner@acme.io", "Ada Owner", "Acme Corp");
  const me1 = (await c1.get("/api/account/me")).body;

  const c2 = new Client(ctx.app);
  await c2.signup("other@beta.io", "Ben Other", "Beta Inc");
  const me2 = (await c2.get("/api/account/me")).body;

  const actor: SuiteActor = {
    orgId: me1.organization.id,
    userId: me1.user.id,
    email: me1.user.email,
    name: me1.user.name,
    role: "owner",
  };
  const auth: AuthContext = {
    userId: me1.user.id,
    email: me1.user.email,
    name: me1.user.name,
    orgId: me1.organization.id,
    role: "owner",
    sessionId: "sess_test_1",
  };
  const otherOrgId: string = me2.organization.id;

  return { ctx, actor, auth, otherOrgId };
}

async function callMcpJson(
  client: McpClient,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as Array<{ type: string; text?: string }>;
  const text = content[0]?.text ?? "";
  if (res.isError) {
    return { isError: true as const, text, data: null };
  }
  return { isError: false as const, text, data: JSON.parse(text) as Record<string, unknown> };
}

describe("v1FormsCrmRoutes: Date-Pinned Public REST API v1", () => {
  it("echoes X-Multies-Version header, defaults to SUPPORTED_API_VERSION, and returns 400 on malformed versions", async () => {
    const { ctx, auth } = await setupWorkspace();
    const router = buildV1Harness(ctx.deps, () => ({ auth }));

    const defaultRes = await router.request("/api/v1/v2/forms");
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.headers.get("x-multies-version")).toBe(SUPPORTED_API_VERSION);

    const pinnedRes = await router.request("/api/v1/v2/forms", {
      headers: { "X-Multies-Version": "2026-11-01" },
    });
    expect(pinnedRes.status).toBe(200);
    expect(pinnedRes.headers.get("x-multies-version")).toBe("2026-11-01");

    const badFormatRes = await router.request("/api/v1/v2/forms", {
      headers: { "X-Multies-Version": "v2-latest" },
    });
    expect(badFormatRes.status).toBe(400);
    expect(badFormatRes.headers.get("x-multies-version")).toBe(SUPPORTED_API_VERSION);
    const badFormatBody = (await badFormatRes.json()) as { error: { code: string } };
    expect(badFormatBody.error.code).toBe("invalid_api_version");

    const badCalendarRes = await router.request("/api/v1/v2/forms", {
      headers: { "X-Multies-Version": "2026-02-30" },
    });
    expect(badCalendarRes.status).toBe(400);
  });

  it("returns uniform { items, page, limit, total, hasMore } pagination on forms, responses, and leads", async () => {
    expect(paginate([1, 2, 3, 4, 5], 1, 2)).toEqual({
      items: [1, 2],
      page: 1,
      limit: 2,
      total: 5,
      hasMore: true,
    });
    expect(paginate([1, 2, 3, 4, 5], 3, 2)).toEqual({
      items: [5],
      page: 3,
      limit: 2,
      total: 5,
      hasMore: false,
    });

    const { ctx, actor, auth, otherOrgId } = await setupWorkspace();
    const router = buildV1Harness(ctx.deps, () => ({ auth }));

    // Seed 3 forms and 3 responses on the first form.
    const f1 = await createForm(ctx.deps, actor, { name: "Form One", target: "task" });
    await createForm(ctx.deps, actor, { name: "Form Two", target: "task" });
    await createForm(ctx.deps, actor, { name: "Form Three", target: "task" });

    const now = ctx.deps.now();
    for (let i = 1; i <= 3; i++) {
      await ctx.deps.db.insert(formSubmissions).values({
        id: `sub_pg_${i}`,
        orgId: actor.orgId,
        formId: f1.id,
        data: JSON.stringify({ name: `Person ${i}` }),
        createdAt: new Date(now.getTime() + i * 1000),
      });
    }

    // Seed 3 leads in org 1 and 1 lead in org 2.
    await ingestLead(ctx.deps, actor.orgId, {
      source: "web",
      externalEventId: "evt_1",
      name: "Lead One",
      phone: "+14155550101",
    });
    await ingestLead(ctx.deps, actor.orgId, {
      source: "web",
      externalEventId: "evt_2",
      name: "Lead Two",
      phone: "+14155550102",
    });
    await ingestLead(ctx.deps, actor.orgId, {
      source: "web",
      externalEventId: "evt_3",
      name: "Lead Three",
      phone: "+14155550103",
    });
    const otherLead = await ingestLead(ctx.deps, otherOrgId, {
      source: "web",
      externalEventId: "evt_other",
      name: "Secret Beta Lead",
      phone: "+14155550199",
    });

    const formsPage1 = await router.request("/api/v1/v2/forms?page=1&limit=2");
    expect(formsPage1.status).toBe(200);
    const formsBody = (await formsPage1.json()) as {
      items: unknown[];
      page: number;
      limit: number;
      total: number;
      hasMore: boolean;
    };
    expect(formsBody.page).toBe(1);
    expect(formsBody.limit).toBe(2);
    expect(formsBody.total).toBe(3);
    expect(formsBody.items).toHaveLength(2);
    expect(formsBody.hasMore).toBe(true);

    const respPage2 = await router.request(`/api/v1/v2/forms/${f1.id}/responses?page=2&limit=2`);
    expect(respPage2.status).toBe(200);
    const respBody = (await respPage2.json()) as {
      items: unknown[];
      page: number;
      limit: number;
      total: number;
      hasMore: boolean;
    };
    expect(respBody.page).toBe(2);
    expect(respBody.limit).toBe(2);
    expect(respBody.total).toBe(3);
    expect(respBody.items).toHaveLength(1);
    expect(respBody.hasMore).toBe(false);

    const leadsPage1 = await router.request("/api/v1/v2/leads?page=1&limit=2");
    expect(leadsPage1.status).toBe(200);
    const leadsBody = (await leadsPage1.json()) as {
      items: Array<{ id: string }>;
      page: number;
      limit: number;
      total: number;
      hasMore: boolean;
    };
    expect(leadsBody.total).toBe(3);
    expect(leadsBody.items).toHaveLength(2);
    expect(leadsBody.hasMore).toBe(true);

    // 404 anti-enumeration on wrong org.
    const wrongOrgQuery = await router.request(`/api/v1/v2/leads?orgId=${otherOrgId}`);
    expect(wrongOrgQuery.status).toBe(404);
    const wrongOrgLead = await router.request(`/api/v1/v2/leads/${otherLead.contactId}`);
    expect(wrongOrgLead.status).toBe(404);
  });

  it("merges blocks non-destructively on PATCH /v2/forms/:id/blocks and returns 409 on stale expectedDraftVersion", async () => {
    const { ctx, actor, auth } = await setupWorkspace();
    const router = buildV1Harness(ctx.deps, () => ({ auth }));

    const created = await createForm(ctx.deps, actor, { name: "Intake", target: "task" });
    const initial = await saveFormDraftV2(ctx.deps, actor, created.id, makeSampleDefinition());
    await publishFormV2(ctx.deps, actor, created.id);

    // Patch ONLY b_name.label and append b_phone; omit b_email, b_notes, and b_name.placeholder/required.
    const patchRes = await router.request(`/api/v1/v2/forms/${created.id}/blocks`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedDraftVersion: initial.draftVersion,
        blocks: [
          { id: "b_name", label: "Your Legal Name" },
          { id: "b_phone", type: "phone", label: "Mobile Phone", required: false },
        ],
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      draftVersion: number;
      publishedVersion: number;
      blocks: Array<{ id: string; type: string; label: string; placeholder?: string; required?: boolean }>;
    };
    expect(patched.draftVersion).toBe(initial.draftVersion + 1);
    expect(patched.publishedVersion).toBe(initial.draftVersion);
    expect(patched.blocks.map((b) => b.id)).toEqual(["b_name", "b_email", "b_notes", "b_phone"]);
    const nameBlock = patched.blocks.find((b) => b.id === "b_name")!;
    expect(nameBlock.label).toBe("Your Legal Name");
    expect(nameBlock.placeholder).toBe("Ada Lovelace");
    expect(nameBlock.required).toBe(true);

    // Stale expectedDraftVersion must return 409 conflict.
    const staleRes = await router.request(`/api/v1/v2/forms/${created.id}/blocks`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedDraftVersion: initial.draftVersion,
        blocks: [{ id: "b_name", label: "Stale Overwrite" }],
      }),
    });
    expect(staleRes.status).toBe(409);
    const staleBody = (await staleRes.json()) as { error: { code: string } };
    expect(staleBody.error.code).toBe("conflict");
  });

  it("enforces scoped API key guards (read-only & explicit scope arrays return 403 insufficient_scope)", async () => {
    const { ctx, actor, auth } = await setupWorkspace();
    const form = await createForm(ctx.deps, actor, { name: "Scoped Form", target: "task" });
    const draft = await saveFormDraftV2(ctx.deps, actor, form.id, makeSampleDefinition());
    const seq = await createSequence(ctx.deps, {
      orgId: actor.orgId,
      createdBy: actor.userId,
      name: "Follow-up",
      steps: [{ id: "s1", kind: "task", delayMs: 0, title: "Call lead" }],
    });

    let currentConfig: ScopeTestConfig = {
      auth: { ...auth, scope: "read" },
    };
    const router = buildV1Harness(ctx.deps, () => currentConfig);

    // Read-only key can read forms, leads, sequences.
    expect((await router.request("/api/v1/v2/forms")).status).toBe(200);
    expect((await router.request("/api/v1/v2/leads")).status).toBe(200);
    expect((await router.request("/api/v1/v2/sequences")).status).toBe(200);

    // Read-only key is refused with 403 insufficient_scope on all write endpoints.
    const writeFormRes = await router.request(`/api/v1/v2/forms/${form.id}/blocks`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedDraftVersion: draft.draftVersion,
        blocks: [{ id: "b_name", label: "Blocked" }],
      }),
    });
    expect(writeFormRes.status).toBe(403);
    expect(((await writeFormRes.json()) as { error: { code: string } }).error.code).toBe(
      "insufficient_scope",
    );

    const intakeRes = await router.request("/api/v1/v2/leads/intake", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: "api", externalEventId: "ro_1", phone: "+14155550111" }),
    });
    expect(intakeRes.status).toBe(403);

    const pauseRes = await router.request(`/api/v1/v2/sequences/${seq.id}/pause`, {
      method: "POST",
    });
    expect(pauseRes.status).toBe(403);

    // Explicit scope array ["forms:read"] allows forms read, blocks leads read and forms write.
    currentConfig = {
      auth: { ...auth },
      apiKeyScopes: ["forms:read"],
    };
    expect((await router.request("/api/v1/v2/forms")).status).toBe(200);
    const wrongAreaRes = await router.request("/api/v1/v2/leads");
    expect(wrongAreaRes.status).toBe(403);
    expect(((await wrongAreaRes.json()) as { error: { code: string } }).error.code).toBe(
      "insufficient_scope",
    );
    const publishRes = await router.request(`/api/v1/v2/forms/${form.id}/publish`, {
      method: "POST",
    });
    expect(publishRes.status).toBe(403);
  });

  it("refuses PUT, PATCH, and DELETE on consent records with 405 Method Not Allowed", async () => {
    const { ctx, actor, auth } = await setupWorkspace();
    const router = buildV1Harness(ctx.deps, () => ({ auth }));

    const lead = await ingestLead(ctx.deps, actor.orgId, {
      source: "web",
      externalEventId: "cns_lead_1",
      name: "Consent Contact",
      phone: "+14155550155",
    });

    const createRes = await router.request(
      `/api/v1/v2/leads/contacts/${lead.contactId}/consents`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channel: "whatsapp",
          status: "GRANTED",
          method: "web_form",
          sourceRef: "signup",
        }),
      },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { consent: { id: string } };
    const consentId = created.consent.id;

    const putRes = await router.request(`/api/v1/v2/leads/consents/${consentId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "DENIED" }),
    });
    expect(putRes.status).toBe(405);

    const patchRes = await router.request(`/api/v1/v2/leads/consents/${consentId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "DENIED" }),
    });
    expect(patchRes.status).toBe(405);

    const delRes = await router.request(`/api/v1/v2/leads/consents/${consentId}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(405);
  });
});

describe("registerFormsCrmV2McpTools: 28-tool MCP Super-Surface", () => {
  async function connectMcp(deps: Deps, actor: SuiteActor) {
    const server = new McpServer(
      { name: "multies-test", version: "1.0.0" },
      { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
    );
    registerFormsCrmV2McpTools(server, deps, actor);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new McpClient({ name: "vitest-mcp-client", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return { server, client };
  }

  it("registers >= 25 tools matching FORMS_CRM_V2_MCP_TOOL_NAMES", async () => {
    const { ctx, actor } = await setupWorkspace();
    const { client } = await connectMcp(ctx.deps, actor);

    const listed = (await client.listTools()).tools.map((t) => t.name);
    expect(listed.length).toBeGreaterThanOrEqual(25);
    expect(listed.length).toBe(FORMS_CRM_V2_MCP_TOOL_NAMES.length);
    for (const toolName of FORMS_CRM_V2_MCP_TOOL_NAMES) {
      expect(listed).toContain(toolName);
    }
  });

  it("enforces Tally publish asymmetry: forms_v2_update_blocks saves draft only, while forms_v2_update_settings applies live immediately", async () => {
    const { ctx, actor } = await setupWorkspace();
    const { client } = await connectMcp(ctx.deps, actor);

    const form = await createForm(ctx.deps, actor, { name: "Asymmetry Form", target: "task" });
    const saved = await saveFormDraftV2(ctx.deps, actor, form.id, makeSampleDefinition());
    const pub = await publishFormV2(ctx.deps, actor, form.id);
    expect(pub.publishedVersion).toBe(saved.draftVersion);

    // 1. Update blocks via MCP -> draftVersion increments, publishedVersion stays unchanged.
    const updateBlocks = await callMcpJson(client, "forms_v2_update_blocks", {
      formId: form.id,
      expectedDraftVersion: saved.draftVersion,
      blocks: [{ id: "b_name", label: "Draft Only Label" }],
    });
    expect(updateBlocks.isError).toBe(false);
    expect(updateBlocks.data?.draftVersion).toBe(saved.draftVersion + 1);
    expect(updateBlocks.data?.publishedVersion).toBe(pub.publishedVersion);

    // Confirm published definition still has original label while draft has new label.
    const publishedDef = await callMcpJson(client, "forms_v2_get_definition", {
      formId: form.id,
      which: "published",
    });
    const draftDef = await callMcpJson(client, "forms_v2_get_definition", {
      formId: form.id,
      which: "draft",
    });
    const pubBlocks = (publishedDef.data?.definition as FormDefinitionV2).blocks;
    const draftBlocks = (draftDef.data?.definition as FormDefinitionV2).blocks;
    expect(pubBlocks.find((b) => b.id === "b_name")?.label).toBe("Full Name");
    expect(draftBlocks.find((b) => b.id === "b_name")?.label).toBe("Draft Only Label");

    // 2. Update settings via MCP -> applies live immediately without bumping draft/published version.
    const settingsRes = await callMcpJson(client, "forms_v2_update_settings", {
      formId: form.id,
      locale: "fr",
      retentionDays: 30,
      webmcpEnabled: true,
    });
    expect(settingsRes.isError).toBe(false);
    expect(settingsRes.data?.appliedLive).toBe(true);
    expect(settingsRes.data?.locale).toBe("fr");
    expect(settingsRes.data?.retentionDays).toBe(30);
    expect(settingsRes.data?.publishedVersion).toBe(pub.publishedVersion);

    const liveRow = await ctx.deps.db
      .select()
      .from(forms)
      .where(eq(forms.id, form.id))
      .get();
    expect(liveRow?.locale).toBe("fr");
    expect(liveRow?.retentionDays).toBe(30);
    expect(liveRow?.webmcpEnabled).toBe(true);
    expect(liveRow?.publishedVersion).toBe(pub.publishedVersion);

    // 3. Explicit forms_v2_publish pushes the new draft version live.
    const publishRes = await callMcpJson(client, "forms_v2_publish", { formId: form.id });
    expect(publishRes.isError).toBe(false);
    expect(publishRes.data?.publishedVersion).toBe(saved.draftVersion + 1);

    const afterPublishDef = await callMcpJson(client, "forms_v2_get_definition", {
      formId: form.id,
      which: "published",
    });
    const afterBlocks = (afterPublishDef.data?.definition as FormDefinitionV2).blocks;
    expect(afterBlocks.find((b) => b.id === "b_name")?.label).toBe("Draft Only Label");
  });

  it("enforces mandatory 2-step HMAC confirmation on ALL 4 destructive tools", async () => {
    const { ctx, actor } = await setupWorkspace();
    const { client } = await connectMcp(ctx.deps, actor);

    const form = await createForm(ctx.deps, actor, { name: "Delete Target Form", target: "task" });
    await saveFormDraftV2(ctx.deps, actor, form.id, makeSampleDefinition());
    await updateFormWebhookConfig(ctx.deps, actor, form.id, {
      url: "https://hooks.example.com/forms",
    });

    const subId = "sub_del_target_1";
    await ctx.deps.db.insert(formSubmissions).values({
      id: subId,
      orgId: actor.orgId,
      formId: form.id,
      data: JSON.stringify({ name: "Respondent" }),
      createdAt: ctx.deps.now(),
    });

    const lead = await ingestLead(ctx.deps, actor.orgId, {
      source: "web",
      externalEventId: "del_lead_evt_1",
      name: "Removable Lead",
      phone: "+14155550177",
    });

    // --- 1. forms_v2_delete_webhook ---
    const whStep1 = await callMcpJson(client, "forms_v2_delete_webhook", { formId: form.id });
    expect(whStep1.isError).toBe(false);
    expect(whStep1.data?.requiresConfirmation).toBe(true);
    const whToken = String(whStep1.data?.confirmToken ?? "");
    expect(whToken).toBe(
      await signConfirmToken(ctx.deps, actor.orgId, "forms_v2_delete_webhook", form.id),
    );
    // Still present after step 1.
    expect(
      (await ctx.deps.db.select().from(forms).where(eq(forms.id, form.id)).get())?.webhookUrl,
    ).toBe("https://hooks.example.com/forms");

    // Tampered token rejected, webhook still intact.
    const whTampered = await callMcpJson(client, "forms_v2_delete_webhook", {
      formId: form.id,
      confirmToken: `${whToken}_tampered`,
    });
    expect(whTampered.isError).toBe(true);
    expect(whTampered.text).toContain("invalid_confirm_token");
    expect(
      (await ctx.deps.db.select().from(forms).where(eq(forms.id, form.id)).get())?.webhookUrl,
    ).toBe("https://hooks.example.com/forms");

    // Exact token succeeds and clears webhook.
    const whStep2 = await callMcpJson(client, "forms_v2_delete_webhook", {
      formId: form.id,
      confirmToken: whToken,
    });
    expect(whStep2.isError).toBe(false);
    expect(whStep2.data?.deleted).toBe(true);
    expect(
      (await ctx.deps.db.select().from(forms).where(eq(forms.id, form.id)).get())?.webhookUrl,
    ).toBeNull();

    // --- 2. forms_v2_delete_submission ---
    const subStep1 = await callMcpJson(client, "forms_v2_delete_submission", {
      formId: form.id,
      submissionId: subId,
    });
    expect(subStep1.isError).toBe(false);
    expect(subStep1.data?.requiresConfirmation).toBe(true);
    const subToken = String(subStep1.data?.confirmToken ?? "");
    expect(
      (
        await ctx.deps.db
          .select()
          .from(formSubmissions)
          .where(eq(formSubmissions.id, subId))
          .get()
      )?.deletedAt,
    ).toBeNull();

    const subTampered = await callMcpJson(client, "forms_v2_delete_submission", {
      formId: form.id,
      submissionId: subId,
      confirmToken: "cfm_00000000000000000000000000000000",
    });
    expect(subTampered.isError).toBe(true);
    expect(subTampered.text).toContain("invalid_confirm_token");
    expect(
      (
        await ctx.deps.db
          .select()
          .from(formSubmissions)
          .where(eq(formSubmissions.id, subId))
          .get()
      )?.deletedAt,
    ).toBeNull();

    const subStep2 = await callMcpJson(client, "forms_v2_delete_submission", {
      formId: form.id,
      submissionId: subId,
      confirmToken: subToken,
    });
    expect(subStep2.isError).toBe(false);
    expect(subStep2.data?.deleted).toBe(true);
    expect(
      (
        await ctx.deps.db
          .select()
          .from(formSubmissions)
          .where(eq(formSubmissions.id, subId))
          .get()
      )?.deletedAt,
    ).not.toBeNull();

    // --- 3. forms_v2_delete_form ---
    const formStep1 = await callMcpJson(client, "forms_v2_delete_form", { formId: form.id });
    expect(formStep1.isError).toBe(false);
    expect(formStep1.data?.requiresConfirmation).toBe(true);
    const formToken = String(formStep1.data?.confirmToken ?? "");
    expect(
      (await ctx.deps.db.select().from(forms).where(eq(forms.id, form.id)).get())?.deletedAt,
    ).toBeNull();

    const formTampered = await callMcpJson(client, "forms_v2_delete_form", {
      formId: form.id,
      confirmToken: whToken, // Valid token for another tool must be rejected!
    });
    expect(formTampered.isError).toBe(true);
    expect(formTampered.text).toContain("invalid_confirm_token");
    expect(
      (await ctx.deps.db.select().from(forms).where(eq(forms.id, form.id)).get())?.deletedAt,
    ).toBeNull();

    const formStep2 = await callMcpJson(client, "forms_v2_delete_form", {
      formId: form.id,
      confirmToken: formToken,
    });
    expect(formStep2.isError).toBe(false);
    expect(formStep2.data?.deleted).toBe(true);
    expect(
      (await ctx.deps.db.select().from(forms).where(eq(forms.id, form.id)).get())?.deletedAt,
    ).not.toBeNull();

    // --- 4. crm_remove_lead ---
    const leadStep1 = await callMcpJson(client, "crm_remove_lead", {
      contactId: lead.contactId,
    });
    expect(leadStep1.isError).toBe(false);
    expect(leadStep1.data?.requiresConfirmation).toBe(true);
    const leadToken = String(leadStep1.data?.confirmToken ?? "");
    expect(
      (
        await ctx.deps.db
          .select()
          .from(contacts)
          .where(and(eq(contacts.id, lead.contactId), eq(contacts.orgId, actor.orgId)))
          .get()
      )?.deletedAt,
    ).toBeNull();

    const leadTampered = await callMcpJson(client, "crm_remove_lead", {
      contactId: lead.contactId,
      confirmToken: "cfm_badtoken",
    });
    expect(leadTampered.isError).toBe(true);
    expect(leadTampered.text).toContain("invalid_confirm_token");
    expect(
      (
        await ctx.deps.db
          .select()
          .from(contacts)
          .where(and(eq(contacts.id, lead.contactId), eq(contacts.orgId, actor.orgId)))
          .get()
      )?.deletedAt,
    ).toBeNull();

    const leadStep2 = await callMcpJson(client, "crm_remove_lead", {
      contactId: lead.contactId,
      confirmToken: leadToken,
    });
    expect(leadStep2.isError).toBe(false);
    expect(leadStep2.data?.deleted).toBe(true);
    expect(
      (
        await ctx.deps.db
          .select()
          .from(contacts)
          .where(and(eq(contacts.id, lead.contactId), eq(contacts.orgId, actor.orgId)))
          .get()
      )?.deletedAt,
    ).not.toBeNull();
  });

  it("executes end-to-end CRM MCP tools (intake, consent, timeline, sequence, AI draft)", async () => {
    const { ctx, actor } = await setupWorkspace();
    const { client } = await connectMcp(ctx.deps, actor);

    const ingested = await callMcpJson(client, "crm_ingest_lead", {
      source: "mcp_test",
      externalEventId: "mcp_evt_1",
      name: "Grace Hopper",
      email: "grace@navy.mil",
      phone: "+14155550188",
    });
    expect(ingested.isError).toBe(false);
    const contactId = String(ingested.data?.contactId ?? "");
    expect(contactId).toBeTruthy();

    const consent = await callMcpJson(client, "crm_record_consent", {
      contactId,
      channel: "email",
      status: "GRANTED",
      method: "web_form",
    });
    expect(consent.isError).toBe(false);

    const consents = await callMcpJson(client, "crm_list_consents", { contactId });
    expect(consents.isError).toBe(false);
    expect((consents.data?.consents as unknown[]).length).toBeGreaterThanOrEqual(1);

    const seq = await callMcpJson(client, "crm_create_sequence", {
      name: "MCP Intro",
      steps: [{ id: "step1", kind: "email", delayMs: 0, title: "Welcome" }],
    });
    expect(seq.isError).toBe(false);
    const sequenceId = String(seq.data?.id ?? "");

    const enroll = await callMcpJson(client, "crm_enroll_sequence", {
      sequenceId,
      contactId,
    });
    expect(enroll.isError).toBe(false);

    const paused = await callMcpJson(client, "crm_pause_sequence", { sequenceId });
    expect(paused.isError).toBe(false);
    const resumed = await callMcpJson(client, "crm_resume_sequence", { sequenceId });
    expect(resumed.isError).toBe(false);

    const draft = await callMcpJson(client, "crm_generate_ai_draft", {
      contactId,
      channel: "email",
      context: "Follow up on demo request",
    });
    expect(draft.isError).toBe(false);
    expect(draft.data?.body).toBeTruthy();

    const timeline = await callMcpJson(client, "crm_list_timeline", { contactId });
    expect(timeline.isError).toBe(false);
    expect((timeline.data?.events as unknown[]).length).toBeGreaterThanOrEqual(2);
  });
});
