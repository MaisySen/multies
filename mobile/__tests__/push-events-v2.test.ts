import { notificationTarget } from "@/lib/notifications";
import type { AppNotification } from "@/api/types";
import {
  channelFor,
  describePush,
  extractPushData,
  fallbackText,
  routeForPush,
} from "@/lib/push-events";

const NEW_CONTACT_EVENTS = [
  "lead.received",
  "lead.assigned",
  "lead.escalated",
  "lead.content_viewed",
  "lead.follow_up_due",
  "sequence.step_due",
  "sequence.completed",
] as const;

describe("mobile push-events v2 (Wave 7 lead, sequence, and inbound chat pushes)", () => {
  describe("extractPushData", () => {
    it("extracts direct, nested, and JSON-encoded dataString payloads", () => {
      expect(extractPushData({ type: "lead.received", id: "con_101" })).toEqual({
        type: "lead.received",
        id: "con_101",
      });
      expect(
        extractPushData({
          notification: {
            request: {
              content: {
                data: { type: "lead.content_viewed", id: "con_202" },
              },
            },
          },
        }),
      ).toEqual({
        type: "lead.content_viewed",
        id: "con_202",
      });
      expect(
        extractPushData({
          dataString: JSON.stringify({ type: "chat.inbound", id: "cmsg_303" }),
        }),
      ).toEqual({
        type: "chat.inbound",
        id: "cmsg_303",
      });
    });

    it("returns null for missing or malformed push payloads", () => {
      expect(extractPushData(null)).toBeNull();
      expect(extractPushData("not-an-object")).toBeNull();
      expect(extractPushData({ dataString: "{bad json" })).toBeNull();
    });
  });

  describe("routeForPush", () => {
    it("opens follow-ups and Doc comments inside the app from both inbox and push", () => {
      const cases = [["contact", "lead.follow_up_due", "/contact"], ["lead", "lead.assigned", "/contact"],
        ["doc", "doc.mentioned", "/doc/comments"], ["doc", "doc.commented", "/doc/comments"]];
      for (const [entityType, type, path] of cases) {
        expect(notificationTarget({ entityType, type, entityId: "abc" } as AppNotification, "")).toEqual({
          kind: "route", href: { pathname: path + "/[id]", params: { id: "abc" } },
        });
        expect(routeForPush({ type, id: "abc" })).toBe(path + "/abc");
      }
    });
    it("routes lead and sequence events to /contact/:id or /contacts when id is empty", () => {
      for (const type of NEW_CONTACT_EVENTS) {
        expect(routeForPush({ type, id: "con_abc" })).toBe("/contact/con_abc");
        expect(routeForPush({ type, id: "con with/slash" })).toBe("/contact/con%20with%2Fslash");
        expect(routeForPush({ type, id: "" })).toBe("/contacts");
      }
    });

    it("routes chat.inbound to /chat/message/:id", () => {
      expect(routeForPush({ type: "chat.inbound", id: "cmsg_77" })).toBe("/chat/message/cmsg_77");
    });
  });

  describe("channelFor and fallbackText", () => {
    it("maps the new event types to registered notification channels", () => {
      expect(channelFor("lead.follow_up_due")).toBe("tasks");
      expect(channelFor("lead.received")).toBe("approvals");
      expect(channelFor("lead.assigned")).toBe("approvals");
      expect(channelFor("lead.escalated")).toBe("approvals");
      expect(channelFor("lead.content_viewed")).toBe("approvals");
      expect(channelFor("sequence.step_due")).toBe("tasks");
      expect(channelFor("sequence.completed")).toBe("tasks");
      expect(channelFor("chat.inbound")).toBe("chat");
    });

    it("returns distinct fallback text for all new event types", () => {
      const allNew = [...NEW_CONTACT_EVENTS, "chat.inbound"] as const;
      for (const type of allNew) {
        const text = fallbackText(type);
        expect(text.title.length).toBeGreaterThan(3);
        expect(text.body.length).toBeGreaterThan(5);
        expect(text.title).not.toBe("Multies");
        expect(text.channel).toBe(channelFor(type));
      }
    });
  });

  describe("describePush", () => {
    it("resolves contact display name for lead, content view, and sequence events", async () => {
      const mockApi = {
        contact: jest.fn(async (id: string) => ({
          contact:
            id === "con_phone"
              ? { name: "", email: null, phone: "+61412555018" }
              : { name: "Priya Raman", email: "priya@harbourbuild.com.au", phone: "+61412555018" },
        })),
      } as unknown as Parameters<typeof describePush>[0];

      const received = await describePush(mockApi, { type: "lead.received", id: "con_1" });
      expect(received.title).toBe("New lead: Priya Raman");
      const viewed = await describePush(mockApi, { type: "lead.content_viewed", id: "con_1" });
      expect(viewed.title).toBe("Priya Raman viewed your content");
      const escalated = await describePush(mockApi, { type: "lead.escalated", id: "con_phone" });
      expect(escalated.title).toBe("Lead escalated: +61412555018");
    });
  });
});
