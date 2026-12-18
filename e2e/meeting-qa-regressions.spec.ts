import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const remote = !!process.env.E2E_BASE_URL && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.E2E_BASE_URL);
test.skip(remote, "Uses local test accounts, local storage, and a fake media socket.");

async function setup(page: Page) {
  const suffix = 100 + ["normal pointer", "Live toggles", "duplicate room", "audio and video", "Meetings lists", "the Chat call"].findIndex((s) => test.info().title.startsWith(s));
  const headers = { origin: new URL(test.info().project.use.baseURL!).origin, "x-forwarded-for": `10.221.0.${suffix}` };
  const tag = randomUUID();
  expect((await page.request.post("/api/auth/sign-up/email", {
    data: { name: "QA Host", email: `meeting-qa-${tag}@example.com`, password: "qa-not-a-real-password" }, headers,
  })).ok()).toBeTruthy();
  expect((await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers })).ok()).toBeTruthy();
  const r = await page.request.post("/api/meetings", { data: { title: "Meeting pointer QA" }, headers });
  expect(r.ok()).toBeTruthy();
  const { meeting } = await r.json();
  return { meeting: meeting as { id: string }, headers };
}

async function stubVideo(page: Page, id: string) {
  await page.route(new RegExp(`/api/meetings/${id}$`), async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    body.meeting.videoEnabled = true;
    await route.fulfill({ response: res, json: body });
  });
  await page.route(new RegExp(`/api/meetings/${id}/join$`), (route) =>
    route.fulfill({ json: { url: "wss://127.0.0.1:9", token: "stub", room: "stub", meeting: { id } } }),
  );
  await page.routeWebSocket(/127\.0\.0\.1:9/, () => { /* stay open without any external media service */ });
}

test("normal pointer clicks edit and save a meeting", async ({ page }) => {
  const { meeting } = await setup(page);
  await page.goto(`/app/meetings/${meeting.id}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit meeting" });
  await expect(editor).toBeVisible();
  await editor.getByLabel("Title", { exact: true }).fill("Meeting edit saved");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Meeting edit saved", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Meeting edit saved", exact: true })).toBeVisible();
});

test("Live toggles and Leave works with real pointer clicks at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 667 });
  const { meeting } = await setup(page);
  await stubVideo(page, meeting.id);
  await page.goto(`/app/meetings/${meeting.id}`);
  await page.getByTestId("join-meeting").click();
  await page.getByTestId("prejoin-join").click();
  await expect(page.getByTestId("record-start")).toBeVisible();
  const live = page.getByTestId("call-tab-live");
  await live.click();
  await expect(live).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Live polls and questions", { exact: true })).toBeVisible();
  await live.click();
  await expect(live).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("meeting-live")).toHaveCount(0);
  await page.getByTestId("meeting-leave").click();
  await expect(page.getByTestId("meeting-page")).toBeVisible();
});

test("duplicate room titles do not require a custom slug", async ({ page }) => {
  await setup(page);
  await page.goto("/app/meetings");
  const title = "Room without custom slug";
  await expect(page.getByTestId("fixed-rooms-section")).toBeVisible();
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "New fixed room" }).click();
    const dialog = page.getByRole("dialog", { name: "New fixed meeting room" });
    await dialog.getByLabel("Title", { exact: true }).fill(title);
    await expect(dialog.getByLabel("Custom slug (optional)", { exact: true })).toHaveValue("");
    await dialog.getByRole("button", { name: "Create room", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(title, { exact: true })).toHaveCount(i + 1);
  }
});

test("audio and video transcript setup open the same AI section", async ({ page }) => {
  const { meeting } = await setup(page);
  await stubVideo(page, meeting.id);
  await page.route(/\/api\/config$/, async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    await route.fulfill({ response, json: { ...config, videoRecVid1: true } });
  });
  await page.route(new RegExp(`/api/meetings/${meeting.id}/recordings/video$`), (route) =>
    route.fulfill({ json: { ok: true, meeting: { title: "Meeting pointer QA" } } }),
  );
  await page.goto(`/app/meetings/${meeting.id}`);
  const audioLink = page.getByTestId("record-setup-link");
  await expect(audioLink).toHaveAttribute("href", "/app/settings#ai");
  await page.getByTestId("join-meeting").click();
  await page.getByTestId("prejoin-join").click();
  await page.getByTestId("record-start").click();
  const videoLink = page.getByTestId("video-rec-transcript-settings");
  await expect(videoLink).toHaveAttribute("href", "/app/settings#ai");
  await videoLink.click();
  await expect(page).toHaveURL(/\/app\/settings#ai$/);
  await expect(page.locator("#ai")).toBeVisible();
});

test("Meetings lists the elapsed minute of an ended Chat call", async ({ page }) => {
  const { headers } = await setup(page);
  const { channels } = await (await page.request.get("/api/chat/channels")).json() as { channels: { id: string; name: string }[] };
  const channel = channels.find((c) => c.name === "general")!;
  const call = await page.request.post(`/api/chat/channels/${channel.id}/call`, { data: {}, headers });
  expect(call.ok()).toBeTruthy();
  const { meeting } = await call.json() as { meeting: { id: string; title: string } };
  // Move the start back in the isolated test workspace instead of making the suite wait a minute.
  expect((await page.request.patch(`/api/meetings/${meeting.id}`, {
    data: { startsAt: new Date(Date.now() - 60_000).toISOString() }, headers,
  })).ok()).toBeTruthy();
  const left = await page.request.post(`/api/chat/calls/${meeting.id}/left`, { data: {}, headers });
  expect((await left.json()).state).toBe("ended");
  await page.goto("/app/meetings");
  const row = page.getByTestId("meeting-row").filter({ hasText: meeting.title });
  await expect(row.getByText(/· 1 min(?: \d+ s)?$/)).toBeVisible();
  await expect(row).not.toContainText("60 min");
  await row.click();
  await expect(page.getByTestId("meeting-page").getByText(/· 1 min\b/)).toBeVisible();
});

test("the Chat call dock shows connection failure and retry without bogus media state", async ({ page }) => {
  await setup(page);
  const { channels } = await (await page.request.get("/api/chat/channels")).json() as { channels: { id: string; name: string }[] };
  const channel = channels.find((c) => c.name === "general")!;
  await page.route(/\/api\/config$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), meetings: true } });
  });
  let leftCalls = 0;
  await page.route(/\/api\/chat\/calls\/[^/]+\/left$/, async (route) => { leftCalls++; await route.continue(); });
  await page.route(`**/api/chat/channels/${channel.id}/call`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    const out = await response.json();
    await route.fulfill({ response, json: { ...out, meeting: { ...out.meeting, videoEnabled: true } } });
  });
  await page.route(/\/api\/meetings\/[^/]+\/join$/, (route) =>
    route.fulfill({ json: { url: "wss://127.0.0.1:9443", token: "stub", room: "stub" } }),
  );
  await page.routeWebSocket(/127\.0\.0\.1:9443/, () => { /* hold the media handshake open until it times out */ });
  await page.goto(`/app/chat/${channel.id}`);
  await page.getByTestId("chat-call").click();
  await page.getByTestId("prejoin-join").click();
  await expect(page.getByTestId("call-dock").getByRole("status").filter({ hasText: "Connecting" }).first()).toBeAttached();
  await expect(page.getByTestId("call-dock-count")).toHaveCount(0);
  await expect(page.getByTestId("call-dock-mic")).toHaveCount(0);
  await expect(page.getByTestId("call-dock-retry")).toBeVisible({ timeout: 18_000 });
  await page.getByTestId("call-dock-retry").click();
  await expect(page.getByTestId("call-dock").getByTestId("prejoin-join")).toBeVisible();
  expect(leftCalls).toBe(0);
  await expect(page).toHaveURL(new RegExp(`/app/chat/${channel.id}$`));
  await page.getByTestId("call-dock-leave").click();
  await expect(page.getByTestId("call-dock")).toHaveCount(0);
});
