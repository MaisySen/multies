import { expect, it, vi } from "vitest";
import { Client, makeTestApp } from "./helpers";
import * as integrations from "@/server/services/integrations/service";
import type { ToolContext } from "@/server/services/ai/tools/types";
import { COMPOSIO_TOOLS, connectedRecordLink } from "@/server/services/ai/tools/composio-tools";

it("requires the same transcription provider at approval time and never submits the transcript", async () => {
  let calls = 0;
  const { app } = await makeTestApp({ ASK_R110: "on", ASK_TD1: "on" }, { fetch: async (url) => {
    if (String(url).endsWith("/audio/transcriptions")) {
      calls++;
      return Response.json({ text: "A draft, please." });
    }
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  } });
  const user = new Client(app);
  await user.signup("maisy-audio@example.com", "Taylor");
  expect((await user.get("/api/ask/voice")).status).toBe(409);
  const key = ["sk", "test", "0123456789abcdefWXYZ"].join("-");
  expect((await user.put("/api/ai/key", { provider: "openai", apiKey: key })).status).toBe(200);
  expect((await user.get("/api/ask/voice")).body).toEqual({ provider: "openai" });
  const put = (provider = "openai", mime = "audio/webm") => user.call("PUT", "/api/ask/voice?provider=" + provider,
    "synthetic audio bytes", { "content-type": mime, "x-multies-upload": "1" });
  expect((await user.call("PUT", "/api/ask/voice?provider=openai", "audio", { "content-type": "audio/webm" })).status).toBe(403);
  expect((await user.call("PUT", "/api/ask/voice?provider=openai", "audio", {
    "content-type": "audio/webm", "x-multies-upload": "1", origin: "https://other.example",
  })).status).toBe(403);
  expect((await put("groq")).status).toBe(409);
  expect((await put("openai", "text/html")).status).toBe(422);
  expect(calls).toBe(0);
  expect((await put()).body).toEqual({ text: "A draft, please." });
  expect((await user.get("/api/ask/threads")).body.threads).toEqual([]);
  expect((await user.put("/api/ai-trust", { enabled: false })).status).toBe(200);
  expect((await put()).status).toBeGreaterThanOrEqual(400);
  expect(calls).toBe(1);
});

it("does not register a failed external read as evidence or pass its provider error to the model", async () => {
  const read = COMPOSIO_TOOLS.find(t => t.name === "run_connected_app_read")!;
  const ctx = { deps: { config: { integrations: { composio: {} } } }, actor: { role: "member" }, collectedSources: [] } as unknown as ToolContext;
  const call = vi.spyOn(integrations, "executeAccountTool").mockResolvedValue({
    ok: false, data: { text: "unverified" }, error: "sensitive provider diagnostic",
  });
  try {
    const output = await read.execute(ctx, { accountId: "qa", toolSlug: "CLICKUP_GET_TASK" });
    expect(call).toHaveBeenCalledTimes(1);
    expect(output.ok).toBe(false);
    expect(JSON.stringify(output)).not.toMatch(/sensitive|unverified/);
    expect(ctx.collectedSources).toEqual([]);
  } finally { call.mockRestore(); }
});

it("only links to matching known record hosts and strips private link parameters", () => {
  const fallback = "/app/settings/apps";
  expect(connectedRecordLink("GITHUB_GET_ISSUE", { html_url: "https://github.com/org/repo/issues/7?key=private#section" }))
    .toBe("https://github.com/org/repo/issues/7");
  expect(connectedRecordLink("CLICKUP_GET_TASK", { response_data: { url: "https://app.clickup.com/t/abc" } }))
    .toBe("https://app.clickup.com/t/abc");
  expect(connectedRecordLink("NOTION_READ_PAGE", { url: "https://www.notion.so/Page-" + "a".repeat(32) }))
    .toContain("notion.so/Page-");
  for (const url of ["javascript:alert(1)", "https://app.clickup.com.attacker.test/t/abc", "https://app.clickup.com/t/abc/redirect"])
    expect(connectedRecordLink("CLICKUP_GET_TASK", { url })).toBe(fallback);
  expect(connectedRecordLink("CLICKUP_GET_TASK", { url: "https://github.com/org/repo/issues/7" })).toBe(fallback);
});
