import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { meetings } from "@/server/db/schema";
import { classifyMultiesLink, isSafeHttpUrl, parseLinks, rewriteTaskRefsOutsideUrls } from "@/shared/linkify";
import { clearCallCache, type CallParticipant } from "@/server/services/suite/calls";
import { webPushPayload, webPushUrl } from "@/server/services/suite/web-push-r32";
import { metaFor } from "@/web/components/seo-meta";

describe("shared linkify parser and Multies classifier", () => {
  it("parses https, http, www, markdown links, query params, fragments, and balanced parens while stripping trailing punctuation", () => {
    const text = "Check https://example.com/a?x=1&y=2#top, (see www.multies.si/docs), and https://en.wikipedia.org/wiki/React_(software)! Also [the guide](https://docs.example.org/start).";
    const segs = parseLinks(text, "https://app.multies.si");
    const links = segs.filter((s) => s.kind === "link");
    expect(links.map((l) => l.href)).toEqual([
      "https://example.com/a?x=1&y=2#top",
      "https://www.multies.si/docs",
      "https://en.wikipedia.org/wiki/React_(software)",
      "https://docs.example.org/start",
    ]);
    expect(links[3].label).toBe("the guide");
    expect(segs[segs.length - 1]).toEqual({ kind: "text", text: "." });
  });

  it("rejects dangerous URI schemes cleanly", () => {
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("data:text/html,<script>")).toBe(false);
    expect(isSafeHttpUrl("vbscript:msgbox")).toBe(false);
    expect(isSafeHttpUrl("https://ok.example/path")).toBe(true);
    expect(isSafeHttpUrl("http://localhost:8787/test")).toBe(true);
    const segs = parseLinks("Try javascript:alert(1) or data:text/html,hi");
    expect(segs.every((s) => s.kind === "text")).toBe(true);
  });

  it("classifies Multies meeting and fixed room links only for matching origin or relative paths", () => {
    expect(classifyMultiesLink("https://app.multies.si/app/meetings/mtg_123", "https://app.multies.si")).toMatchObject({ kind: "meeting", id: "mtg_123", path: "/app/meetings/mtg_123" });
    expect(classifyMultiesLink("https://evil.example/app/meetings/mtg_123", "https://app.multies.si")).toBeNull();
    expect(classifyMultiesLink("/m/tok-abc_1", "https://app.multies.si")).toMatchObject({ kind: "guest-meeting", token: "tok-abc_1" });
    expect(classifyMultiesLink("https://app.multies.si/app/rooms/mtr_9", "https://app.multies.si")).toMatchObject({ kind: "room", id: "mtr_9" });
    expect(classifyMultiesLink("https://app.multies.si/r/acme/daily-standup", "https://app.multies.si")).toMatchObject({ kind: "public-room", orgSlug: "acme", slug: "daily-standup" });
  });

  it("rewrites task keys only outside URLs and preserves UTF-8 / ISO-8601 standards", () => {
    const out = rewriteTaskRefsOutsideUrls("Review OPS-12 and https://linear.app/team/ENG-42 plus UTF-8 and ISO-8601 formats (FIN-99).");
    expect(out).toBe("Review <#task:OPS-12> and https://linear.app/team/ENG-42 plus UTF-8 and ISO-8601 formats (<#task:FIN-99>).");
  });
});

describe("chat call live dedupe, web push call routing, and seo meta for /r/", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let c: Client;
  let clock = 0;
  const rooms = new Map<string, CallParticipant[]>();

  beforeEach(async () => {
    ctx = await makeTestApp({ LIVEKIT_URL: "wss://example.livekit.cloud", LIVEKIT_API_KEY: "APIkey123", LIVEKIT_API_SECRET: "s".repeat(40) });
    clock = new Date("2026-12-01T00:00:00.000Z").getTime();
    ctx.deps.now = () => new Date((clock += 1000));
    rooms.clear();
    clearCallCache();
    ctx.deps.callRooms = { list: async (room) => rooms.get(room) ?? [] };
    c = new Client(ctx.app);
    await c.signup("owner@acme.io", "Olive Owner");
  });

  it("joins an existing live call in the channel even past the 60s dedupe window", async () => {
    const general = ((await c.get("/api/chat/channels")).body.channels as { id: string; name: string }[]).find((x) => x.name === "general")!;
    const first = await c.post(`/api/chat/channels/${general.id}/call`, {});
    expect(first.status).toBe(201);
    const mtg = await ctx.db.select({ room: meetings.room }).from(meetings).where(eq(meetings.id, first.body.meeting.id)).get();
    rooms.set(mtg!.room, [{ identity: "member-u1", name: "Olive Owner", joinedAt: clock }]);
    clock += 120_000;
    const second = await c.post(`/api/chat/channels/${general.id}/call`, {});
    expect(second.status).toBe(200);
    expect(second.body.joined).toBe(true);
    expect(second.body.meeting.id).toBe(first.body.meeting.id);
  });

  it("routes call.started web push to chat and previews /r/ fixed rooms cleanly", () => {
    expect(webPushUrl({ type: "call.started", id: "msg_1" })).toBe("/app/chat");
    expect(webPushPayload({ type: "call.started", id: "msg_1" }).title).toBe("Incoming call");
    const roomMeta = metaFor("/r/acme/standup");
    expect(roomMeta.title).toContain("Meeting room");
    expect(roomMeta.noindex).toBe(true);
  });
});
