import { describe, it, expect, beforeEach } from "vitest";
import { makeTestApp, Client } from "./helpers";
import { matchesExclusions, parseSearchOperators } from "@/shared/search-operators";

describe("Wave 1B: Unified search operators & D1-cost bounded search", () => {
  it("parses cross-entity operators, quotes, OR connectors, and -exclusions cleanly", () => {
    const p = parseSearchOperators('type:task OR type:doc from:me in:#ops "q4 invoice" -draft after:2026-10-01 before:2026-10-31');
    expect(p.types).toEqual(["tasks", "docs"]);
    expect(p.from).toEqual(["me"]);
    expect(p.inTarget).toEqual(["ops"]);
    expect(p.text).toBe("q4 invoice");
    expect(p.excludeTerms).toEqual(["draft"]);
    expect(p.after).toBe("2026-10-01");
    expect(p.before).toBe("2026-10-31");
    expect(p.cost).toBeLessThanOrEqual(80);
    expect(p.problems).toEqual([]);
  });

  it("matchesExclusions filters out excluded terms case-insensitively", () => {
    expect(matchesExclusions("Invoice Q4", "Send to client", ["draft"])).toBe(true);
    expect(matchesExclusions("Invoice Q4 Draft", "Send to client", ["draft"])).toBe(false);
  });

  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let c: Client;

  beforeEach(async () => {
    ctx = await makeTestApp({ SEARCH_R98: "on" });
    c = new Client(ctx.app);
    await c.signup("ops@acme.io", "Ops Owner", "Acme");
  });

  it("server /api/search respects type: and -exclusion inline operators within permission checks", async () => {
    const projs = (await c.get("/api/projects")).body.projects as { id: string }[];
    const projectId = projs[0].id;
    await c.post("/api/tasks", { projectId, title: "Renewal invoice final" });
    await c.post("/api/tasks", { projectId, title: "Renewal invoice draft" });
    await c.post("/api/docs", { title: "Renewal invoice guide", content: { type: "doc", content: [] } });

    const r1 = await c.get(`/api/search?q=${encodeURIComponent("type:task renewal -draft")}`);
    expect(r1.status).toBe(200);
    const taskGroup = (r1.body.groups as { type: string; items: { title: string }[] }[]).find((g) => g.type === "tasks");
    expect(taskGroup?.items.map((i) => i.title)).toEqual(["Renewal invoice final"]);
    expect((r1.body.groups as { type: string }[]).some((g) => g.type === "docs")).toBe(false);
  });
});

