import { resolveNativeIntentPath } from "@/lib/native-intent";

describe("resolveNativeIntentPath", () => {
  test("maps all app.json /app/* App Link prefixes to native routes", () => {
    const cases: [string, string][] = [
      ["https://multies.si/app/mail", "/inbox"],
      ["https://multies.si/app/tasks", "/tasks"],
      ["https://multies.si/app/chat", "/chat"],
      ["https://multies.si/app/docs", "/docs"],
      ["https://multies.si/app/calendar", "/calendar"],
      ["https://multies.si/app/crm", "/contacts"],
      ["https://multies.si/app/people", "/people"],
      ["https://multies.si/app/projects", "/portfolio"],
      ["https://multies.si/app/spaces", "/spaces"],
      ["https://multies.si/app/approvals", "/review"],
      ["https://multies.si/app/notifications", "/notifications"],
      ["/app/meetings", "/meetings"],
      ["/app/settings", "/settings"],
      ["/app/mail", "/inbox"],
      ["/app/settings/apps", "/connections"],
      ["/app/settings/domains", "/domains"],
      ["/app/domains", "/domains"],
      ["mymail:///app/mail", "/inbox"],
      ["mymail://app/mail", "/inbox"],
      ["mymail://mail", "/inbox"],
      ["multies://mail", "/inbox"],
    ];

    for (const [input, expected] of cases) {
      expect(resolveNativeIntentPath(input)).toEqual({ route: expected });
    }
  });

  test("maps public App Link prefixes with fallback screen and breaks call/web bounce loops", () => {
    expect(resolveNativeIntentPath("https://multies.si/join/room-1")).toEqual({
      route: "/meetings",
      externalUrl: "https://multies.si/join/room-1",
      externalMode: "in_app",
    });
    expect(resolveNativeIntentPath("/join")).toEqual({
      route: "/meetings",
      externalUrl: "https://multies.si/join",
      externalMode: "in_app",
    });
    expect(resolveNativeIntentPath("https://multies.si/app/meetings/m_1?join=1")).toEqual({
      route: "/meetings",
      externalUrl: "https://multies.si/web/app/meetings/m_1?join=1",
      externalMode: "system",
    });
    expect(resolveNativeIntentPath("https://multies.si/app/rooms/rm_1?web=1")).toEqual({
      route: "/meetings",
      externalUrl: "https://multies.si/web/app/rooms/rm_1?web=1",
      externalMode: "system",
    });
    expect(resolveNativeIntentPath("https://multies.si/invite/tok1?ref=email")).toEqual({
      route: "/today",
      externalUrl: "https://multies.si/invite/tok1?ref=email",
      externalMode: "in_app",
    });
    expect(resolveNativeIntentPath("/invite/tok1")).toEqual({
      route: "/today",
      externalUrl: "https://multies.si/invite/tok1",
      externalMode: "in_app",
    });
    expect(resolveNativeIntentPath("https://multies.si/b/alice")).toEqual({
      route: "/scheduling",
      externalUrl: "https://multies.si/b/alice",
      externalMode: "in_app",
    });
    expect(resolveNativeIntentPath("https://multies.si/f/intake")).toEqual({
      route: "/forms",
      externalUrl: "https://multies.si/f/intake",
      externalMode: "in_app",
    });
    expect(resolveNativeIntentPath("https://multies.si/sign/doc1")).toEqual({
      route: "/contracts",
      externalUrl: "https://multies.si/sign/doc1",
      externalMode: "in_app",
    });
  });

  test("maps parameterized detail URLs and query params", () => {
    expect(resolveNativeIntentPath("https://multies.si/app/mail?m=msg_1")).toEqual({ route: "/thread/msg_1" });
    expect(resolveNativeIntentPath("/app/mail/msg_2")).toEqual({ route: "/thread/msg_2" });
    expect(resolveNativeIntentPath("/app/tasks/t_1")).toEqual({ route: "/task/t_1" });
    expect(resolveNativeIntentPath("/app/chat/c_1")).toEqual({ route: "/chat/c_1" });
    expect(resolveNativeIntentPath("/app/docs/d_1")).toEqual({ route: "/doc/d_1" });
    expect(resolveNativeIntentPath("/app/meetings/m_1")).toEqual({ route: "/meeting-notes/m_1" });
    expect(resolveNativeIntentPath("/app/approvals/a_1")).toEqual({ route: "/approval/a_1" });
    expect(resolveNativeIntentPath("/app/crm/deals")).toEqual({ route: "/deals" });
    expect(resolveNativeIntentPath("/app/crm/deals/dl_1")).toEqual({ route: "/deal/dl_1" });
    expect(resolveNativeIntentPath("/app/crm/contacts/ct_1")).toEqual({ route: "/contact/ct_1" });
    expect(resolveNativeIntentPath("/app/projects/p_1")).toEqual({ route: "/portfolio" });
    expect(resolveNativeIntentPath("/app/spaces/sp_1")).toEqual({ route: "/space/sp_1" });
    expect(resolveNativeIntentPath("/app/contacts/invoices/inv_1")).toEqual({ route: "/invoice/inv_1" });
    expect(resolveNativeIntentPath("/app/docs/sites/site_1")).toEqual({ route: "/site-page/site_1" });
    expect(resolveNativeIntentPath("/app/tables/tbl_1")).toEqual({ route: "/table/tbl_1" });
    expect(resolveNativeIntentPath("/app/contracts/con_1")).toEqual({ route: "/contract/con_1" });
    expect(resolveNativeIntentPath("/app/files/file_1")).toEqual({ route: "/files-item/file_1" });
    expect(resolveNativeIntentPath("/app/automations/runs/run_1")).toEqual({ route: "/run/run_1" });
    expect(resolveNativeIntentPath("/app/inbox")).toEqual({ route: "/inbox?scope=shared" });
    expect(resolveNativeIntentPath("/app/inbox?conv=cv_1")).toEqual({ route: "/channel-chat/cv_1" });
    expect(resolveNativeIntentPath("/app/chat?tab=customers")).toEqual({ route: "/chat?tab=customers" });
    expect(resolveNativeIntentPath("/app/chat?tab=customers&conv=cv_2")).toEqual({ route: "/channel-chat/cv_2" });
    expect(resolveNativeIntentPath("/app/chat?tab=customers&social=soc_1")).toEqual({ route: "/social-inbox/soc_1" });
    expect(resolveNativeIntentPath("/app/social/inbox?item=soc_2")).toEqual({ route: "/social-inbox/soc_2" });
    expect(resolveNativeIntentPath("/app/inbox/helpdesk/tk_1")).toEqual({ route: "/ticket/tk_1" });
    expect(resolveNativeIntentPath("/app/settings/unknown")).toEqual({ route: "/settings" });
    expect(resolveNativeIntentPath("/app/something-new")).toEqual({ route: "/today" });
  });

  test("preserves native deep links, Auth0 callbacks, and handles unknown hosts safely", () => {
    expect(resolveNativeIntentPath("mymail://settings")).toEqual({ route: "/settings" });
    expect(resolveNativeIntentPath("mymail://(tabs)/chat")).toEqual({ route: "/(tabs)/chat" });
    expect(resolveNativeIntentPath("/free-address")).toEqual({ route: "/free-address" });
    expect(resolveNativeIntentPath("mymail://auth/callback?code=xyz")).toEqual({ route: "mymail://auth/callback?code=xyz" });
    expect(resolveNativeIntentPath("https://evil.example/app/mail")).toEqual({ route: "/today" });
  });
});
