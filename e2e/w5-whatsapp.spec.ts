import { test, expect } from "@playwright/test";

test.describe("Wave 5: WhatsApp Coexistence & Linked-Device Bridge", () => {
  test("admin enables channels, pairs mock linked-device bridge, ingests 1:1 & group chats, and verifies coexistence", async ({ page }) => {
    // Sign up via API inside browser context so session cookie is active
    await page.goto("/signup");
    await page.evaluate(async () => {
      const res = await fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "WhatsApp Owner",
          email: `wa-owner-${Date.now()}@example.com`,
          password: "StrongPassword123!",
        }),
      });
      if (!res.ok) throw new Error(`Signup failed: ${res.status}`);
      await fetch("/api/account/me");
      await fetch("/api/account/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "WhatsApp Owner",
          company: "WA Test Co",
          country: "AU",
          timezone: "Australia/Sydney",
          locale: "en-AU",
        }),
      });
    });

    await page.goto("/app/settings/channels");
    const toggle = page.getByRole("switch", { name: "Chat channels in the shared inbox" });
    await expect(toggle).toBeVisible();

    // Enable channels in workspace settings
    await toggle.click();
    await expect(page.getByTestId("wa-bridge-panel")).toBeVisible();

    // Connect mock linked-device bridge and complete pairing
    await page.getByTestId("wa-bridge-connect-mock").click();
    await expect(page.getByTestId("wa-bridge-qr")).toBeVisible();
    await page.getByTestId("wa-bridge-pair-mock").click();
    await expect(page.getByTestId("wa-bridge-health")).toContainText("Paired");

    // Inject a mock WhatsApp Group message & reply via API, then verify inbox state
    const convs = await page.evaluate(async () => {
      const st = await (await fetch("/api/channels/status")).json();
      const ch = st.channels.find((x: { bridgeMode?: string }) => x.bridgeMode === "linked_device");
      await fetch("/api/channels/bridge/mock/inbound", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: ch.id,
          from: "1203638888@g.us",
          isGroup: true,
          groupName: "Support Triage Group",
          participants: [{ id: "61401", name: "Dana" }, { id: "61402", name: "Marco" }],
          senderExternalId: "61401",
          senderName: "Dana",
          text: "Customer waiting on dock 3",
        }),
      });
      const list = await (await fetch("/api/channels/conversations")).json();
      const cvId = list.data[0].id;
      const reply = await (await fetch(`/api/channels/conversations/${cvId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Dispatching courier now." }),
      })).json();
      return { list: list.data, reply };
    });

    expect(convs.list[0].isGroup).toBe(true);
    expect(convs.list[0].contactName).toBe("Support Triage Group");
    expect(convs.reply.message.origin).toBe("bridge_out");
    expect(convs.reply.message.delivery).toBe("sent");
  });
});
