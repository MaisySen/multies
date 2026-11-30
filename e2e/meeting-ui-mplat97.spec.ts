import { test, expect, type Page } from "@playwright/test";

/**
 * MPLAT-97: Zoom/Teams meeting screen UI and 375 px phone responsive check.
 * Stubs local LiveKit token + websocket cleanly (mirrors e2e/meet-fix-pol6.spec.ts).
 */
test.use({
  permissions: ["camera", "microphone"],
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
  viewport: { width: 1440, height: 900 },
});
test.describe.configure({ mode: "serial" });

let visitor = 0;
const ip = () => `10.197.${test.info().workerIndex % 200}.${++visitor}`;

async function signIn(page: Page, name = "Mila Host") {
  const base = test.info().project.use.baseURL!;
  const headers = { origin: new URL(base).origin };
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip() });
  const tag = Math.random().toString(36).slice(2, 8);
  expect((await page.request.post("/api/auth/sign-up/email", { data: { name, email: `host-${tag}@example.com`, password: "a-strong-password" }, headers })).status()).toBe(200);
  expect((await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers })).status()).toBe(200);
  return headers;
}

async function fakeVideo(page: Page, meetingId: string) {
  await page.route(new RegExp(`/api/meetings/${meetingId}$`), async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.meeting.videoEnabled = true;
    await route.fulfill({ response: res, json: body });
  });
  await page.route(new RegExp(`/api/meetings/${meetingId}/join$`), (route) =>
    route.fulfill({ json: { url: "wss://127.0.0.1:9", token: "stub", room: "stub", meeting: { id: meetingId } } }),
  );
  await page.routeWebSocket(/127\.0\.0\.1:9/, () => { /* keep stub room socket open quietly */ });
}

async function assertNoHorizontalOverflow(page: Page, width: number) {
  const metrics = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollW).toBeLessThanOrEqual(width);
  expect(metrics.clientW).toBeLessThanOrEqual(width);
}

async function expectTapTarget(page: Page, testId: string, minPx = 43.5) {
  const box = (await page.getByTestId(testId).boundingBox())!;
  expect(box).toBeTruthy();
  expect(box.height).toBeGreaterThanOrEqual(minPx);
  expect(box.width).toBeGreaterThanOrEqual(minPx);
  return box;
}

const isRemote = !!process.env.E2E_BASE_URL && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.E2E_BASE_URL);

test("desktop 1440x900: pre-join avatar fallback, cinema call header, timer, copy link, and side panel", async ({ page }) => {
  test.skip(isRemote, "Uses local stubs for video rooms.");
  test.setTimeout(120_000);
  const headers = await signIn(page, "Mila Host");
  const m = (await (await page.request.post("/api/meetings", { data: { title: "Quarterly Sync" }, headers })).json()).meeting;
  await fakeVideo(page, m.id);

  await page.goto(`/app/meetings/${m.id}`);
  await page.getByTestId("join-meeting").click();
  await expect(page.getByTestId("prejoin")).toBeVisible();

  await page.getByTestId("prejoin-cam").click();
  await expect(page.getByTestId("prejoin-avatar-fallback")).toBeVisible();
  await expect(page.getByTestId("prejoin-avatar-fallback")).toContainText("MH");
  await page.getByTestId("prejoin-cam").click();

  await page.getByTestId("prejoin-join").click();
  await expect(page.getByTestId("meeting-room")).toBeVisible();
  await expect(page.getByTestId("call-header-bar")).toBeVisible();
  await expect(page.getByTestId("call-header-bar")).toContainText("Quarterly Sync");
  await expect(page.getByTestId("call-elapsed")).toBeVisible();
  await expect(page.getByTestId("call-copy-link")).toBeVisible();
  await expect(page.getByTestId("meeting-leave")).toBeVisible();

  await page.getByTestId("call-tab-notes").click();
  await expect(page.getByTestId("call-panel")).toBeVisible();
  await page.getByRole("button", { name: "Close panel" }).click();
  await expect(page.getByTestId("call-panel")).toHaveCount(0);
  await assertNoHorizontalOverflow(page, 1440);

  await page.getByTestId("meeting-leave").click();
  await expect(page.getByTestId("meeting-room")).toHaveCount(0);
});

test("phone 375x667: meetings list, detail, pre-join, cinema call, and guest lobby fit with >= 44px tap targets", async ({ browser }) => {
  test.skip(isRemote, "Uses local stubs for video rooms.");
  test.setTimeout(120_000);

  const hostCtx = await browser.newContext({
    permissions: ["camera", "microphone"],
    viewport: { width: 375, height: 667 },
    baseURL: test.info().project.use.baseURL,
    hasTouch: true,
    isMobile: true,
  });
  const hostPage = await hostCtx.newPage();
  const headers = await signIn(hostPage, "Mila Host");
  const m = (await (await hostPage.request.post("/api/meetings", { data: { title: "Mobile Standup" }, headers })).json()).meeting;
  const token = (m.guestUrl as string).split("/m/")[1];
  await fakeVideo(hostPage, m.id);

  await hostPage.goto("/app/meetings");
  await expect(hostPage.getByTestId("meeting-row")).toBeVisible();
  await assertNoHorizontalOverflow(hostPage, 375);
  await expectTapTarget(hostPage, "meeting-schedule");
  await expectTapTarget(hostPage, "meeting-start-now");

  await hostPage.goto(`/app/meetings/${m.id}`);
  await expect(hostPage.getByTestId("join-meeting")).toBeVisible();
  await assertNoHorizontalOverflow(hostPage, 375);
  await expectTapTarget(hostPage, "join-meeting");

  await hostPage.getByTestId("join-meeting").click();
  await expect(hostPage.getByTestId("prejoin")).toBeVisible();
  await assertNoHorizontalOverflow(hostPage, 375);
  await expectTapTarget(hostPage, "prejoin-mic");
  await expectTapTarget(hostPage, "prejoin-cam");
  await expectTapTarget(hostPage, "prejoin-join");

  // Guest opens public link at 375px and asks to join.
  const guestCtx = await browser.newContext({
    permissions: ["camera", "microphone"],
    viewport: { width: 375, height: 667 },
    baseURL: test.info().project.use.baseURL,
    extraHTTPHeaders: { "x-forwarded-for": ip() },
    hasTouch: true,
    isMobile: true,
  });
  const guestPage = await guestCtx.newPage();
  await guestPage.route(new RegExp(`/api/public/meetings/${token}$`), async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.meeting.videoEnabled = true;
    await route.fulfill({ response: res, json: body });
  });
  await guestPage.goto(`/m/${token}`);
  await expect(guestPage.getByTestId("prejoin")).toBeVisible();
  await assertNoHorizontalOverflow(guestPage, 375);
  await guestPage.getByTestId("prejoin-name").fill("Guest Phone");
  await expectTapTarget(guestPage, "prejoin-join");
  await guestPage.getByTestId("prejoin-join").click();
  await expect(guestPage.getByTestId("lobby-state")).toHaveAttribute("data-state", "pending", { timeout: 15_000 });
  await assertNoHorizontalOverflow(guestPage, 375);
  await expectTapTarget(guestPage, "lobby-leave");

  // Host enters call at 375px and checks call bar + lobby controls fit cleanly.
  await hostPage.getByTestId("prejoin-join").click();
  await expect(hostPage.getByTestId("call-screen")).toBeVisible();
  await expect(hostPage.getByTestId("call-header-bar")).toBeVisible();
  await expect(hostPage.getByTestId("call-elapsed")).toBeVisible();
  await assertNoHorizontalOverflow(hostPage, 375);
  await expectTapTarget(hostPage, "call-copy-link");
  await expectTapTarget(hostPage, "call-tab-notes");
  await expectTapTarget(hostPage, "meeting-leave");

  const lobby = hostPage.getByTestId("lobby-requests");
  await expect(lobby).toBeVisible({ timeout: 20_000 });
  const lobbyBox = (await lobby.boundingBox())!;
  expect(lobbyBox.x).toBeGreaterThanOrEqual(0);
  expect(lobbyBox.x + lobbyBox.width).toBeLessThanOrEqual(375);
  await expectTapTarget(hostPage, "lobby-admit");
  await expectTapTarget(hostPage, "lobby-deny");

  await hostPage.getByTestId("meeting-leave").click();
  await guestCtx.close();
  await hostCtx.close();
});
