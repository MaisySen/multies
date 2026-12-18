/**
 * Login fix part 1: the two-step wall, end to end on the local identity provider server (e2e/support/idp-server.ts).
 * People there sign in through the provider only, as in production, and Multies passkeys are on (PASSKEY_DES1).
 * Chrome's virtual authenticator stands in for Face ID, a fingerprint or the device PIN.
 *
 * A blocked owner is made honestly: the owner turns on their own workspace's two-step rule (owners and admins, no grace
 * days) through the real PUT /api/org/policies. That rule is an Enterprise feature, so the workspace's plan is raised
 * in the local test database first, standing in for billing. Nothing is switched on for the whole server, so the other
 * identity provider specs are not blocked. Where a test needs an answer the local provider can't give (its management
 * API, a refusal), that one response is mocked and the test says so.
 *
 * The account=kept test runs on the main E2E server (password sign up, MOBILE_WEB_LINK on) and needs PASSKEY_DES1=on.
 * Screenshots are written only when TWO_STEP_SHOTS_DIR names a folder.
 */
import { test, expect, type Browser, type BrowserContext, type CDPSession, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { confirmEmail } from "./support/confirm-email";

const BASE = `http://localhost:${process.env.E2E_IDP_PORT ?? "8790"}`;
const MAIN = `http://localhost:${process.env.E2E_PORT ?? "8788"}`;
const DB_FILE = path.resolve(".data/e2e-idp.db");
const SHOTS = process.env.TWO_STEP_SHOTS_DIR;
const DEEP_LINK = "/app/contacts";
const WALL = "mfa-required-screen";
const PASSKEY_BUTTON = "Use Face ID, fingerprint or device PIN";
const uniq = () => Math.random().toString(36).slice(2, 8);
/** Reads the shell keeps away while blocked: each would only answer 403 mfa_required. */
const SHELL_READS = /\/api\/(counts|approvals|one-inbox|tours\/me|projects|sites\/in-use|admin\/reports)/;

test.skip(!!process.env.E2E_BASE_URL, "needs the local identity provider server");
// Each test signs a new owner up through the provider and walks the wall, so it gets more than the default 30 s.
test.describe.configure({ timeout: 90_000 });

interface Owner { ctx: BrowserContext; page: Page; cdp: CDPSession; authenticatorId: string; email: string; seen: string[]; refused: string[]; loads: string[]; provider: string[];
  /** Who the fake provider signs in next (another person choosing their own account at the provider). */
  signInAs: { email: string } }
type Rule = "admins" | "passkey-only" | "none";

/** Turns on the owner's own workspace rule through the real route (after the billing stand in raises the plan). */
async function setRule(page: Page, orgId: string, rule: Exclude<Rule, "none">) {
  const db = new Database(DB_FILE, { fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    expect(db.prepare("update organizations set plan = 'enterprise' where id = ?").run(orgId).changes).toBe(1);
  } finally { db.close(); }
  const put = await page.request.put("/api/org/policies", { data: { mfaScope: "admins", mfaGraceDays: 0, requirePasskey: rule === "passkey-only" }, headers: { origin: BASE } });
  expect(put.status(), await put.text()).toBe(200);
}

/** A new owner signed in through the provider, with a virtual authenticator, and (by default) their workspace's two-step rule on. */
async function blockedOwner(browser: Browser, opts: { viewport?: { width: number; height: number }; colorScheme?: "light" | "dark"; noPasskeys?: boolean; rule?: Rule; clockAheadMinutes?: number; name?: string } = {}): Promise<Owner & { orgId: string }> {
  const ctx = await browser.newContext({ baseURL: BASE, viewport: opts.viewport ?? { width: 1280, height: 860 }, colorScheme: opts.colorScheme ?? "light" });
  // A device whose clock runs fast: every Date in the page reads that many minutes ahead (performance.now is untouched).
  if (opts.clockAheadMinutes) {
    await ctx.addInitScript((ms: number) => {
      const Real = Date;
      class Ahead extends Real {
        constructor(...a: unknown[]) { if (a.length === 0) super(Real.now() + ms); else super(...(a as [number])); }
        static now() { return Real.now() + ms; }
      }
      (window as unknown as { Date: DateConstructor }).Date = Ahead as unknown as DateConstructor;
    }, opts.clockAheadMinutes * 60_000);
  }
  // A browser that can't make passkeys at all (no WebAuthn).
  if (opts.noPasskeys) await ctx.addInitScript(() => { delete (window as { PublicKeyCredential?: unknown }).PublicKeyCredential; });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const email = `wall-${uniq()}@example.com`;
  const signInAs = { email };
  const provider: string[] = []; // every visit to the provider's pages (the whole address)
  await page.route("https://idp.multies.test/**", async (route) => {
    const url = new URL(route.request().url());
    provider.push(url.toString());
    const code = Buffer.from(JSON.stringify({ nonce: url.searchParams.get("nonce"), email: signInAs.email, name: opts.name ?? "Olive Owner" })).toString("base64url");
    await route.fulfill({ status: 302, headers: { location: `${url.searchParams.get("redirect_uri")}?code=${code}&state=${encodeURIComponent(url.searchParams.get("state") ?? "")}` } });
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Multies" }).click();
  await page.waitForURL(/\/app/, { timeout: 20_000 });

  expect((await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers: { origin: BASE } })).status()).toBe(200);
  const before = await (await page.request.get("/api/account/me")).json();
  expect(before.organization.role).toBe("owner");
  expect(before.mfa).toMatchObject({ blocked: false, auth0Managed: true, localPasswordEnabled: false });
  const rule = opts.rule ?? "admins";
  if (rule !== "none") {
    await setRule(page, before.organization.id, rule);
    const after = await (await page.request.get("/api/account/me")).json();
    expect(after.mfa).toMatchObject({ blocked: true, auth0Managed: true, localPasswordEnabled: false });
    if (rule === "passkey-only") expect(after.mfa.passkeyOnly).toBe(true);
    expect((await page.request.get("/api/tasks")).status()).toBe(403);
  }

  const seen: string[] = [];
  const refused: string[] = [];
  const loads: string[] = [];
  page.on("request", (r) => { if (r.url().startsWith(`${BASE}/api/`)) seen.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  page.on("response", (r) => { if (r.url().startsWith(`${BASE}/api/`) && r.status() === 403) refused.push(new URL(r.url()).pathname); });
  page.on("domcontentloaded", () => loads.push(page.url())); // every full page load (a reload or a redirect)
  return { ctx, page, cdp, authenticatorId, email, seen, refused, loads, provider, signInAs, orgId: before.organization.id };
}

/** Makes this person's sessions `minutes` old in a local test database, as if they signed in that long ago. */
function ageSessions(dbFile: string, email: string, minutes: number) {
  const db = new Database(dbFile, { fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    const n = db.prepare("update sessions set created_at = ? where user_id = (select id from users where email = ?)").run(Date.now() - minutes * 60_000, email).changes;
    expect(n).toBeGreaterThan(0);
  } finally { db.close(); }
}

/** This browser's current session (GET /api/account/sessions). */
async function currentSession(page: Page) {
  const res = await page.request.get("/api/account/sessions");
  expect(res.status(), await res.text()).toBe(200);
  const rows = (await res.json()).sessions as { id: string; createdAt: string; current: boolean }[];
  const row = rows.find((r) => r.current);
  expect(row).toBeTruthy();
  return { id: row!.id, createdAt: new Date(row!.createdAt).getTime() };
}

/** The page as the person sees it (the app scrolls inside its own frame, so this is the viewport). */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300); // let the card's entrance and any toast settle
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** The real /me, with mfa.blocked reported as false while `pretend()` says so (the wall's own re-reads are what's tested). */
async function pretendUnblocked(page: Page, pretend: () => boolean) {
  await page.route("**/api/account/me", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    if (pretend() && body?.mfa) body.mfa.blocked = false;
    await route.fulfill({ response: res, json: body });
  });
  // While pretending to be unblocked, the real server still answers 403 mfa_required to /api/contacts, which would
  // race an inline LoadError (role="alert") onto the Contacts page after the wall clears.
  await page.route(/\/api\/contacts(?:\?.*)?$/, async (route) => {
    if (pretend() && route.request().method() === "GET") return route.fulfill({ status: 200, json: { contacts: [], total: 0 } });
    return route.continue();
  });
}

test("a blocked owner adds a passkey on the wall and lands on the page they opened", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  // The first load after the rule changed paints from the account copy saved before it (not blocked yet), so the
  // shell's reads can start once before /me answers. Every load after that starts from a copy that says blocked:
  // from here on nothing in the shell reads an area that would only answer 403.
  o.seen.length = 0;
  o.refused.length = 0;
  await page.reload();
  await expect(wall).toBeVisible({ timeout: 20_000 });
  const heading = wall.getByRole("heading", { name: "One more step to continue" });
  await expect(heading).toBeVisible();
  // Screen readers land on the wall's heading, and the tab says what this page is.
  await expect(heading).toBeFocused();
  await expect(page).toHaveTitle(/^One more step to continue/);
  const add = wall.getByRole("button", { name: PASSKEY_BUTTON });
  await expect(add).toBeVisible();
  // Passkeys are the main way; the provider's authenticator app stays as another way, then Account and security and Sign out.
  await expect(wall.getByRole("button", { name: "Use an authenticator app instead" })).toBeVisible();
  await expect(wall.getByRole("link", { name: "Account and security" })).toBeVisible();
  await expect(wall.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(wall.getByText(/auth0/i)).toHaveCount(0);

  // Closing the browser's prompt (here: the check of the person fails) stays quiet and stays on the wall, with focus
  // back on the button.
  await o.cdp.send("WebAuthn.setUserVerified", { authenticatorId: o.authenticatorId, isUserVerified: false });
  const options = page.waitForResponse((r) => r.url().endsWith("/api/passkeys/register/options"));
  await add.click();
  expect((await options).status()).toBe(200);
  await expect(add).toBeEnabled();
  await expect(add).toBeFocused();
  await expect(wall).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(o.seen.filter((s) => s === "POST /api/passkeys/register")).toEqual([]);
  await expect(page).toHaveURL(`${BASE}${DEEP_LINK}`);

  // Nothing in the shell reads areas that would only answer 403 while the wall is up.
  await page.waitForLoadState("networkidle");
  expect(o.seen.filter((s) => SHELL_READS.test(s))).toEqual([]);
  expect(o.refused).toEqual([]);
  await shot(page, "wall-desktop");

  // Now the prompt is answered: the passkey is added, /me is read again and the page opens by itself, same address,
  // with no reload and no redirect, and focus moves to the page.
  o.loads.length = 0;
  await o.cdp.send("WebAuthn.setUserVerified", { authenticatorId: o.authenticatorId, isUserVerified: true });
  const registered = page.waitForResponse((r) => r.url().endsWith("/api/passkeys/register") && r.request().method() === "POST");
  const counts = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/counts", { timeout: 20_000 });
  await add.click();
  expect((await registered).status()).toBe(201);
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId(WALL)).toHaveCount(0);
  await expect(page).toHaveURL(`${BASE}${DEEP_LINK}`);
  await expect(page.locator("#main")).toBeFocused();
  await expect(page).not.toHaveTitle(/One more step/);
  // The shell's own reads start by themselves once unblocked.
  expect((await counts).status()).toBe(200);
  expect((await (await page.request.get("/api/account/me")).json()).mfa.blocked).toBe(false);
  expect(o.loads).toEqual([]);

  // No second wall: not after a reload, and not on another page.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible({ timeout: 20_000 });
  await page.goto("/app/tasks");
  await expect(page.getByTestId(WALL)).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(o.refused).toEqual([]);

  // Account and security: the passkey is in the same list as everywhere else, with Rename and Remove. A passkey the
  // provider holds is listed once, under it, with its own Remove; the two-step section keeps only the other methods.
  // The local provider has no management API, so its answer (and its first refusal) is mocked here.
  const removed: string[] = [];
  let refuseOnce = true;
  await page.route("**/api/account/auth0-mfa**", async (route) => {
    const req = route.request();
    if (req.method() === "DELETE") {
      if (refuseOnce) { refuseOnce = false; return route.fulfill({ status: 403, json: { error: { code: "step_up_required", message: "Confirm two-step first." } } }); }
      removed.push(new URL(req.url()).pathname);
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { managed: true, linked: true, managementConfigured: true, enrolled: true, passkeyEnrolled: true, sessionMfaVerified: false, stepUpFresh: false,
      methods: [{ id: "pk-provider-1", type: "passkey", name: "iPhone passkey", confirmed: true, createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString() }, { id: "otp-1", type: "totp", confirmed: true }] } });
  });
  // The phone opens this address: the page scrolls to Passkeys once it has loaded.
  await page.goto("/app/settings/account#passkeys");
  const section = page.getByTestId("passkeys-des1");
  await expect(section.getByTestId("passkey-row")).toHaveCount(1, { timeout: 20_000 });
  await expect(page.locator("#passkeys")).toBeInViewport();
  await expect(section.getByTestId("passkey-add")).toBeVisible();
  await expect(section.getByRole("button", { name: /^Rename / })).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage passkeys in sign-in security" })).toHaveCount(0);
  const held = page.getByTestId("provider-passkeys");
  await expect(held.getByTestId("provider-passkey-row")).toHaveCount(1); // the authenticator app is not a passkey
  await expect(page.getByText("iPhone passkey")).toHaveCount(1); // listed once, under Passkeys
  const twoStep = page.getByTestId("auth0-two-step-status");
  await expect(twoStep.getByText("Authenticator app")).toBeVisible();
  await expect(twoStep.getByText(/passkey with your sign-in provider/i)).toHaveCount(0);
  expect((await held.boundingBox())!.y).toBeGreaterThan((await section.boundingBox())!.y);
  await shot(page, "passkeys-settings-desktop");

  // The last Multies passkey: the confirm says what removing it means, in words true for any workspace.
  await section.getByRole("button", { name: /^Remove / }).click();
  await expect(page.getByRole("dialog")).toContainText("This is your last passkey.");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

  // The provider wants its own two-step first: offered as a button, never a redirect by itself.
  const providerVisits = o.provider.length;
  await held.getByRole("button", { name: "Remove iPhone passkey from your sign-in provider" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  const stepUp = page.getByTestId("provider-step-up");
  await expect(stepUp).toBeVisible();
  await expect(stepUp.getByRole("button", { name: "Confirm two-step with your sign-in provider" })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(o.provider.length).toBe(providerVisits);
  await expect(page).toHaveURL(`${BASE}/app/settings/account#passkeys`);
  await held.getByRole("button", { name: "Remove iPhone passkey from your sign-in provider" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect.poll(() => removed).toEqual(["/api/account/auth0-mfa/pk-provider-1"]);
  await o.ctx.close();
});

test("an old session: the wall asks to sign in again first, the new session comes back to the page, and a passkey lets them in", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  ageSessions(DB_FILE, o.email, 20); // signed in 20 minutes ago: too long to add a way in
  const old = await currentSession(page);
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  // Known before any press: no Face ID first just to be told to sign in again.
  const again = wall.getByRole("button", { name: "Sign in again" });
  await expect(again).toBeVisible();
  await expect(wall).toContainText("To add this safely, sign in again first. This signs this browser out, then brings you straight back here.");
  await expect(wall.getByRole("button", { name: PASSKEY_BUTTON })).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(o.provider.length).toBe(1); // nothing went to the provider by itself
  await shot(page, "wall-sign-in-again-desktop");

  // One press: this session ends, the provider signs them in again (prompt=login), and they come straight back.
  o.loads.length = 0;
  await again.click();
  await expect.poll(() => o.provider.length, { timeout: 20_000 }).toBe(2);
  await expect.poll(() => o.loads.length, { timeout: 20_000 }).toBeGreaterThan(0);
  await page.waitForURL(`${BASE}${DEEP_LINK}`, { timeout: 20_000 });
  expect(new URL(o.provider[1]).searchParams.get("prompt")).toBe("login");
  await expect(wall).toBeVisible({ timeout: 20_000 });
  const fresh = await currentSession(page);
  expect(fresh.id).not.toBe(old.id); // a NEW session, not the old one again
  expect(Date.now() - fresh.createdAt).toBeLessThan(5 * 60_000);
  // The wall is ready to use: the passkey goes on and the page they wanted opens.
  await wall.getByRole("button", { name: PASSKEY_BUTTON }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(`${BASE}${DEEP_LINK}`);
  await o.ctx.close();
});

test("Account and security: adding a way in from an old session asks to sign in again and comes back to #passkeys", async ({ browser }) => {
  const o = await blockedOwner(browser, { rule: "none" });
  const { page } = o;
  // The authenticator setup button: the same calm step when the server asks for a recent sign in (mocked here).
  await page.route("**/api/account/auth0-mfa/enroll", (r) => r.fulfill({ status: 403, json: { error: { code: "reauth_required", message: "Sign in again." } } }));
  await page.goto("/app/settings/account");
  await page.getByRole("button", { name: "Set up two-step" }).click();
  await expect(page.getByTestId("two-step-fresh-sign-in")).toContainText("To add this safely, sign in again first.");
  expect(o.provider.length).toBe(1);
  await page.unroute("**/api/account/auth0-mfa/enroll");
  // Its Sign in again comes back to that section, not to Passkeys.
  await page.getByTestId("two-step-fresh-sign-in").getByRole("button", { name: "Sign in again" }).click();
  await expect.poll(() => o.provider.length, { timeout: 20_000 }).toBe(2);
  await page.waitForURL(`${BASE}/app/settings/account#two-step`, { timeout: 20_000 });
  await expect(page.locator("#two-step")).toBeInViewport({ timeout: 20_000 });

  // Passkeys, from a session that is now 20 minutes old. This tab has just signed in again, so the page doesn't
  // guess from the session's age: Add a passkey shows, and the server's refusal is what brings the step.
  ageSessions(DB_FILE, o.email, 20);
  const old = await currentSession(page);
  await page.goto("about:blank"); // a fresh page load (the same address with only #passkeys added would not reload)
  await page.goto("/app/settings/account#passkeys");
  const section = page.getByTestId("passkeys-des1");
  const step = section.getByTestId("fresh-sign-in");
  await section.getByTestId("passkey-add").click({ timeout: 20_000 });
  await expect(step).toBeVisible({ timeout: 20_000 });
  await expect(section.getByTestId("passkey-add")).toHaveCount(0);
  o.loads.length = 0;
  await step.getByRole("button", { name: "Sign in again" }).click();
  // Through the provider (prompt=login) and straight back to #passkeys, on a new session. The page is already at that
  // address before the press, so wait for the page load that comes back from the provider, not just the address.
  await expect.poll(() => o.provider.length, { timeout: 20_000 }).toBe(3);
  expect(new URL(o.provider[2]).searchParams.get("prompt")).toBe("login");
  await expect.poll(() => o.loads.filter((u) => u === `${BASE}/app/settings/account#passkeys`).length, { timeout: 20_000 }).toBeGreaterThan(0);
  const fresh = await currentSession(page);
  expect(fresh.id).not.toBe(old.id);
  await expect(page.locator("#passkeys")).toBeInViewport();
  await section.getByTestId("passkey-add").click();
  await expect(section.getByTestId("passkey-row")).toHaveCount(1);
  await o.ctx.close();
});

test("a device clock that runs fast never makes the wall ask to sign in again", async ({ browser }) => {
  const o = await blockedOwner(browser, { clockAheadMinutes: 20 });
  const { page } = o;
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState("networkidle");
  await expect(wall.getByRole("button", { name: PASSKEY_BUTTON })).toBeVisible();
  await expect(wall.getByRole("button", { name: "Sign in again" })).toHaveCount(0);
  await wall.getByRole("button", { name: PASSKEY_BUTTON }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible({ timeout: 20_000 });
  await o.ctx.close();
});

test("sign in again: an unreachable provider leaves the person signed in, with an error; the full sign out is said on screen and clears this person's copies", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  ageSessions(DB_FILE, o.email, 20);
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  const again = wall.getByRole("button", { name: "Sign in again" });
  await expect(again).toBeVisible({ timeout: 20_000 });
  await expect(wall).toContainText("This signs this browser out");
  // The provider's address can't be had: nothing is ended, and the wall says so.
  await page.route("**/api/auth/sign-in/social", (r) => r.abort("connectionrefused"));
  await again.click();
  await expect(wall.getByRole("alert")).toContainText("Couldn't start signing in. You're still signed in.");
  expect((await page.request.get("/api/account/me")).status()).toBe(200);
  await page.unroute("**/api/auth/sign-in/social");
  // A held send copy (a draft) of this person is cleared with the sign out, as on any sign out.
  await page.evaluate(() => localStorage.setItem("multies-held-sends", JSON.stringify([{ userId: "x", orgId: "y" }])));
  await again.click();
  await expect.poll(() => o.provider.length, { timeout: 20_000 }).toBe(2);
  await page.waitForURL(`${BASE}${DEEP_LINK}`, { timeout: 20_000 });
  await expect(wall.getByRole("button", { name: PASSKEY_BUTTON })).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => localStorage.getItem("multies-held-sends"))).toBeNull();
  await o.ctx.close();
});

test("a passkey session on a provider site signs in again on the sign in page, not through the provider", async ({ browser }) => {
  const o = await blockedOwner(browser, { rule: "none" });
  const { page } = o;
  await page.goto("/app/settings/account#passkeys");
  await page.getByTestId("passkey-add").click();
  await expect(page.getByTestId("passkey-row")).toHaveCount(1, { timeout: 20_000 });
  // Sign in with that passkey, so this session's method is "passkey".
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await page.waitForURL(/\/app/, { timeout: 20_000 });
  expect((await (await page.request.get("/api/account/me")).json()).session.loginMethod).toBe("passkey");
  ageSessions(DB_FILE, o.email, 20);
  await page.goto("about:blank");
  await page.goto("/app/settings/account#passkeys");
  const step = page.getByTestId("passkeys-des1").getByTestId("fresh-sign-in");
  await expect(step).toBeVisible({ timeout: 20_000 });
  const visits = o.provider.length;
  await step.getByRole("button", { name: "Sign in again" }).click();
  await page.waitForURL(/\/login\?next=/, { timeout: 20_000 });
  expect(decodeURIComponent(new URL(page.url()).searchParams.get("next") ?? "")).toBe("/app/settings/account#passkeys");
  expect(o.provider.length).toBe(visits);
  await o.ctx.close();
});

test("back from the provider as a different person: no claim that two-step is set up, and no link to the first person's page", async ({ browser }) => {
  const other = await blockedOwner(browser, { rule: "none" }); // someone else with their own account
  await other.ctx.close();
  const o = await blockedOwner(browser);
  const { page } = o;
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  o.signInAs.email = other.email; // at the provider, the other person signs in
  await wall.getByRole("button", { name: "Use an authenticator app instead" }).click();
  await page.waitForURL(/\/app\/settings\/account\?stepup=mfa/, { timeout: 20_000 });
  expect((await (await page.request.get("/api/account/me")).json()).user.email).toBe(other.email);
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Two-step is set up.")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Continue where you were" })).toHaveCount(0);
  await o.ctx.close();
});

test("on a provider site, 'use another account' goes through the provider's own sign in, and the page still names the account after", async ({ browser }) => {
  const phone = await blockedOwner(browser, { rule: "none" }); // the account signed in on the phone
  const link = await phone.page.request.post("/api/auth/mobile/web-link", { data: { next: "/app/settings/account#passkeys" }, headers: { origin: BASE } });
  expect(link.status(), await link.text()).toBe(200);
  const { url } = (await link.json()) as { url: string };
  const o = await blockedOwner(browser, { rule: "none" }); // this browser: someone else
  await o.page.goto(url);
  await o.page.waitForURL(/\/app\/settings\/account\?account=kept#passkeys/, { timeout: 20_000 });
  const notice = o.page.getByTestId("passkeys-account-kept");
  await expect(notice).toContainText(o.email, { timeout: 20_000 });
  // At the provider's own sign in (prompt=login, so its remembered session can't quietly bring the same account
  // back), they choose the phone's account.
  o.signInAs.email = phone.email;
  const visits = o.provider.length;
  await notice.getByRole("button", { name: "Sign out and use another account" }).click();
  await expect.poll(() => o.provider.length, { timeout: 20_000 }).toBe(visits + 1);
  expect(new URL(o.provider[visits]).searchParams.get("prompt")).toBe("login");
  await o.page.waitForURL(/\/app\/settings\/account\?account=kept#passkeys/, { timeout: 20_000 });
  // Back on the page it still says which account this is, and Add waits until they confirm it.
  await expect(notice).toContainText(phone.email, { timeout: 20_000 });
  await expect(o.page.getByTestId("passkey-add")).toHaveCount(0);
  await notice.getByRole("button", { name: `Continue as ${phone.email}` }).click();
  await expect(o.page.getByTestId("passkey-add")).toBeVisible();
  await phone.ctx.close();
  await o.ctx.close();
});

test("meetings on a provider site: 'Sign out here' goes through the provider's own sign in and lands back on the meeting", async ({ browser }) => {
  const headers = { origin: BASE };
  const phone = await blockedOwner(browser, { rule: "none", name: "Phoebe Phone" }); // the account signed in on the phone
  const created = await phone.page.request.post("/api/meetings", { data: { title: "Phone standup" }, headers });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const meeting = (await created.json()).meeting as { id: string };
  const link = await phone.page.request.post("/api/auth/mobile/web-link", { data: { next: `/app/meetings/${meeting.id}` }, headers });
  expect(link.status(), await link.text()).toBe(200);
  const { url } = (await link.json()) as { url: string };
  // This browser is someone else's: it keeps its own account and the meeting page says so.
  const o = await blockedOwner(browser, { rule: "none", name: "Brenda Browser" });
  await o.page.goto(url);
  await o.page.waitForURL(new RegExp(`/app/meetings/${meeting.id}\\?account=kept`), { timeout: 20_000 });
  const notice = o.page.getByTestId("meeting-account-kept");
  await expect(notice).toBeVisible({ timeout: 20_000 });
  await expect(notice).toContainText("Brenda Browser");
  await shot(o.page, "meeting-account-kept-desktop");
  // At the provider's own sign in (prompt=login) they choose the phone's account, and land on the meeting.
  o.signInAs.email = phone.email;
  const visits = o.provider.length;
  await notice.getByTestId("meeting-account-sign-out").click();
  await expect.poll(() => o.provider.length, { timeout: 20_000 }).toBe(visits + 1);
  expect(new URL(o.provider[visits]).searchParams.get("prompt")).toBe("login");
  await o.page.waitForURL(new RegExp(`/app/meetings/${meeting.id}$`), { timeout: 20_000 });
  await expect(o.page.getByTestId("meeting-page")).toBeVisible({ timeout: 20_000 });
  await expect(o.page.getByRole("heading", { name: "Phone standup" })).toBeVisible();
  expect((await (await o.page.request.get("/api/account/me")).json()).user.email).toBe(phone.email);
  await expect(o.page.getByTestId("meeting-account-kept")).toHaveCount(0);
  await phone.ctx.close();
  await o.ctx.close();
});

test("the wall reads /me again before any error, and when the tab comes back", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  let pretend = false;
  await pretendUnblocked(page, () => pretend);
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  // The wall itself, not its loading state: it is the wall that listens for the tab coming back.
  await expect(wall.getByRole("heading", { name: "One more step to continue" })).toBeVisible({ timeout: 20_000 });

  // The person finished two-step in another tab: coming back to this one lets them through.
  pretend = true;
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible({ timeout: 20_000 });

  // A refusal that arrives after the wall has already gone for them is not shown: they simply continue.
  pretend = false;
  await page.reload();
  await expect(wall).toBeVisible({ timeout: 20_000 });
  await page.route("**/api/passkeys/register/options", (r) => { pretend = true; return r.fulfill({ status: 403, json: { error: { code: "reauth_required", message: "Sign in again." } } }); });
  await wall.getByRole("button", { name: PASSKEY_BUTTON }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" }); // a /me read still in flight must not outlive this test
  await o.ctx.close();
});

test("the wall explains a refusal in plain words, with a way forward", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  const add = wall.getByRole("button", { name: PASSKEY_BUTTON });

  // An operator account that hasn't proved two-step (mocked): the server's words, and no Try again that can only fail.
  const operatorWords = "Operator accounts need two-step sign in before they can add a passkey. Turn it on in Account and security, then try again.";
  await page.route("**/api/passkeys/register/options", (r) => r.fulfill({ status: 403, json: { error: { code: "two_factor_required", message: operatorWords } } }));
  await add.click();
  await expect(wall.getByRole("alert")).toHaveText(operatorWords);
  await expect(wall.getByRole("alert").getByRole("button")).toHaveCount(0);
  await expect(add).toBeFocused();

  await shot(page, "wall-error-desktop");

  // The server says this session is too old to add a way in (mocked here; the old session test runs it for real):
  // a calm step, not an error, and nothing happens until the press.
  await page.unroute("**/api/passkeys/register/options");
  await page.route("**/api/passkeys/register/options", (r) => r.fulfill({ status: 403, json: { error: { code: "reauth_required", message: "Sign in again." } } }));
  await add.click();
  await expect(wall).toContainText("To add this safely, sign in again first. This signs this browser out, then brings you straight back here.");
  await expect(wall.getByRole("alert")).toHaveCount(0);
  const again = wall.getByRole("button", { name: "Sign in again" });
  await expect(again).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(o.provider.length).toBe(1); // only the first sign in: nothing went to the provider by itself
  await page.unroute("**/api/passkeys/register/options");
  await again.click();
  await expect.poll(() => o.provider.length, { timeout: 20_000 }).toBe(2);
  await expect(wall.getByRole("button", { name: PASSKEY_BUTTON })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(`${BASE}${DEEP_LINK}`);
  await o.ctx.close();
});

test("without passkeys in the browser, the authenticator app is the main way, and an unfinished return says so", async ({ browser }) => {
  const o = await blockedOwner(browser, { noPasskeys: true });
  const { page } = o;
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  const setUp = wall.getByRole("button", { name: "Set up an authenticator app" });
  await expect(setUp).toBeVisible({ timeout: 20_000 });
  await expect(wall.getByRole("button", { name: /Face ID/ })).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(o.provider.length).toBe(1); // the first sign in only: the wall never redirects by itself
  await shot(page, "wall-no-passkeys-desktop");
  // The provider's setup opens in this tab (the local provider has no enrolment ticket, so its sign in with two-step
  // is asked) and comes back to Account and security without two-step, as a real unfinished setup would.
  await setUp.click();
  await page.waitForURL(/\/app\/settings\/account\?stepup=mfa/, { timeout: 20_000 });
  expect(o.provider.length).toBe(2);
  const back = page.getByTestId("two-step-return");
  await expect(back).toContainText("Two-step with your sign-in provider didn't finish.");
  await expect(back.getByRole("button", { name: "Try the authenticator app again" })).toBeVisible();
  await page.waitForTimeout(1_500);
  expect(o.provider.length).toBe(2); // and nothing sends them anywhere by itself
  await expect(page).toHaveURL(/\/app\/settings\/account\?stepup=mfa/);
  await shot(page, "stepup-return-no-passkeys-desktop");
  await o.ctx.close();
});

test("back from an unfinished authenticator setup, a passkey finishes it and leads back to the page they wanted", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  await wall.getByRole("button", { name: "Use an authenticator app instead" }).click();
  await page.waitForURL(/\/app\/settings\/account\?stepup=mfa/, { timeout: 20_000 });
  const back = page.getByTestId("two-step-return");
  await expect(back).toContainText("Two-step with your sign-in provider didn't finish.");
  await shot(page, "stepup-return-desktop");
  await back.getByRole("button", { name: PASSKEY_BUTTON }).click();
  await expect(back).toContainText("Two-step is set up.", { timeout: 20_000 });
  await back.getByRole("link", { name: "Continue where you were" }).click();
  await expect(page).toHaveURL(`${BASE}${DEEP_LINK}`);
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible({ timeout: 20_000 });
  await o.ctx.close();
});

test("a workspace that accepts only a passkey offers no authenticator, and says what to do without passkeys", async ({ browser }) => {
  const o = await blockedOwner(browser, { rule: "passkey-only" });
  await o.page.goto(DEEP_LINK);
  const wall = o.page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  await expect(wall.getByRole("button", { name: PASSKEY_BUTTON })).toBeVisible();
  await expect(wall.getByRole("button", { name: /authenticator/i })).toHaveCount(0);
  await o.ctx.close();

  const n = await blockedOwner(browser, { rule: "passkey-only", noPasskeys: true });
  await n.page.goto(DEEP_LINK);
  const wall2 = n.page.getByTestId(WALL);
  await expect(wall2).toBeVisible({ timeout: 20_000 });
  await expect(wall2).toContainText("Open Multies in a browser or on a device that supports passkeys", { timeout: 20_000 });
  await expect(wall2.getByRole("button", { name: /authenticator/i })).toHaveCount(0);
  await expect(wall2.getByRole("button", { name: "Sign out" })).toBeVisible();
  await shot(n.page, "wall-passkey-only-unsupported-desktop");
  await n.ctx.close();
});

test("a person who becomes blocked mid session sees the wall on their next request, without a reload", async ({ browser }) => {
  const o = await blockedOwner(browser, { rule: "none" });
  const { page } = o;
  await page.goto(DEEP_LINK);
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible({ timeout: 20_000 });
  await setRule(page, o.orgId, "admins");
  o.loads.length = 0;
  await page.evaluate(() => { window.history.pushState({}, "", "/app/tasks"); window.dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.getByTestId(WALL)).toBeVisible({ timeout: 20_000 });
  expect(o.loads).toEqual([]);
  await o.ctx.close();
});

test("when /me can't be reached, the wall stays up instead of flickering with a loading screen", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  await page.goto(DEEP_LINK);
  await expect(page.getByTestId(WALL)).toBeVisible({ timeout: 20_000 });
  await page.route("**/api/account/me", (r) => r.abort("connectionrefused"));
  await page.reload();
  await expect(page.getByTestId(WALL)).toBeVisible({ timeout: 10_000 });
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(500);
    await expect(page.getByTestId(WALL)).toHaveCount(1);
  }
  await o.ctx.close();
});

test("the wall's screen loads on demand: a plain loading state first, and a failed load offers Retry and Sign out", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  // The wall's code isn't part of the first load. While it arrives (held back here), a plain loading state, never the
  // page it covers.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route("**/assets/two-step-gate-*.js", async (r) => { await held; await r.continue(); });
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall.getByRole("status", { name: "Loading" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toHaveCount(0);
  release();
  await expect(wall.getByRole("button", { name: PASSKEY_BUTTON })).toBeVisible({ timeout: 20_000 });
  await page.unroute("**/assets/two-step-gate-*.js");

  // It can't load (offline, say): the note says so, with Retry and Sign out; Retry brings the wall once it can.
  await page.route("**/assets/two-step-gate-*.js", (r) => r.abort("internetdisconnected"));
  await page.reload();
  await expect(wall.getByTestId("page-load-failed")).toBeVisible({ timeout: 30_000 });
  await expect(wall.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toHaveCount(0);
  await shot(page, "wall-load-failed-desktop");

  // Retry taps that don't help: after two, the next tap reloads the page (a browser that keeps a failed file in memory
  // can't load it again in place). Only on a tap: the reloaded page that fails again waits, it never reloads itself.
  const retry = wall.getByTestId("page-load-retry");
  o.loads.length = 0;
  await retry.click();
  await expect(retry).toBeVisible({ timeout: 20_000 });
  await retry.click();
  await expect(retry).toBeVisible({ timeout: 20_000 });
  expect(o.loads).toEqual([]);
  await retry.click();
  await expect.poll(() => o.loads.length, { timeout: 20_000 }).toBe(1);
  await expect(wall.getByTestId("page-load-failed")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2_000);
  expect(o.loads.length).toBe(1);

  // Offline, then back online: it loads again by itself, without a tap.
  await o.ctx.setOffline(true);
  await page.unroute("**/assets/two-step-gate-*.js");
  await o.ctx.setOffline(false);
  await expect(wall.getByRole("button", { name: PASSKEY_BUTTON })).toBeVisible({ timeout: 20_000 });
  await o.ctx.close();
});

test("back from 'Verify two-step now' with nothing remembered: plain done or unfinished words, and no Continue link", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  await page.goto("/app/settings/account");
  // Started here, not from the wall: the provider's check comes back to Account and security, still without two-step.
  await page.getByRole("button", { name: "Verify two-step now" }).click({ timeout: 20_000 });
  await page.waitForURL(/\/app\/settings\/account\?stepup=mfa/, { timeout: 20_000 });
  const back = page.getByTestId("two-step-return");
  await expect(back).toContainText("Two-step with your sign-in provider didn't finish.", { timeout: 20_000 });
  await expect(back.getByRole("link", { name: "Continue where you were" })).toHaveCount(0);
  // A passkey finishes it: the done words, still with nowhere to "continue" to.
  await back.getByRole("button", { name: PASSKEY_BUTTON }).click();
  await expect(back).toContainText("Two-step is set up.", { timeout: 20_000 });
  await expect(back.getByRole("link", { name: "Continue where you were" })).toHaveCount(0);
  await expect(back).not.toContainText("You're signed in as");
  await o.ctx.close();
});

test("a blocked owner can sign out from the wall", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  await wall.getByRole("button", { name: "Sign out" }).click();
  // Signed out on this device and on the sign in page here: not sent on to the provider, and not signed back in.
  await page.waitForURL(`${BASE}/login`, { timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Continue with Multies" })).toBeVisible();
  expect((await page.request.get("/api/account/me")).status()).toBe(401);
  await o.ctx.close();
});

test("a blocked owner sees the settings page without any 403s and can add a passkey there", async ({ browser }) => {
  const o = await blockedOwner(browser);
  const { page } = o;
  await page.goto(DEEP_LINK);
  const wall = page.getByTestId(WALL);
  await expect(wall).toBeVisible({ timeout: 20_000 });
  o.seen.length = 0;
  o.refused.length = 0;
  // Account and security stays open while blocked: the shell around it reads nothing that would answer 403.
  await wall.getByRole("link", { name: "Account and security" }).click();
  await expect(page).toHaveURL(`${BASE}/app/settings/account`);
  const section = page.getByTestId("passkeys-des1");
  await expect(section.getByTestId("passkeys-empty")).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1_500);
  expect(o.seen.filter((s) => SHELL_READS.test(s))).toEqual([]);
  expect(o.refused).toEqual([]);
  await section.getByTestId("passkey-add").click();
  await expect(section.getByTestId("passkey-row")).toHaveCount(1);
  // /me is read again with the list, so leaving settings opens the app instead of the wall.
  await expect.poll(async () => (await (await page.request.get("/api/account/me")).json()).mfa.blocked).toBe(false);
  await page.goto(DEEP_LINK);
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId(WALL)).toHaveCount(0);
  await o.ctx.close();
});

test.describe("opened from the phone in a browser signed in as someone else", () => {
  test.skip(process.env.PASSKEY_DES1 !== "on", "needs PASSKEY_DES1=on on the main E2E server");
  test("Account and security names the account, and a passkey waits until the person chooses it", async ({ browser, playwright }) => {
    const headers = { origin: MAIN };
    // The phone's account: signed in through the API, it asks for a one time link to Account and security, Passkeys.
    const phone = await playwright.request.newContext({ baseURL: MAIN });
    expect((await phone.post("/api/auth/sign-up/email", { data: { name: "Phone Person", email: `phone-${uniq()}@acme.io`, password: "a-strong-password" }, headers })).status()).toBe(200);
    const link = await phone.post("/api/auth/mobile/web-link", { data: { next: "/app/settings/account#passkeys" }, headers });
    expect(link.status(), await link.text()).toBe(200);
    const { url } = (await link.json()) as { url: string };
    await phone.dispose();

    // This browser is already someone else's: the server keeps that session and marks the page ?account=kept.
    const ctx = await browser.newContext({ baseURL: MAIN, viewport: { width: 1280, height: 860 } });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    const browserEmail = `browser-${uniq()}@acme.io`;
    expect((await page.request.post("/api/auth/sign-up/email", { data: { name: "Browser Person", email: browserEmail, password: "a-strong-password" }, headers })).status()).toBe(200);
    expect((await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers })).status()).toBe(200);
    await page.goto(url);
    await page.waitForURL(/\/app\/settings\/account\?account=kept#passkeys/, { timeout: 20_000 });

    const notice = page.getByTestId("passkeys-account-kept");
    await expect(notice).toBeVisible({ timeout: 20_000 });
    await expect(notice).toContainText(browserEmail);
    await expect(notice).toContainText("goes to that account");
    await expect(page.getByTestId("passkey-add")).toHaveCount(0);
    await expect(notice.getByRole("button", { name: "Sign out and use another account" })).toBeVisible();
    await expect(page.locator("#passkeys")).toBeInViewport();
    await shot(page, "account-kept-desktop");
    await page.setViewportSize({ width: 375, height: 812 });
    await page.locator("#passkeys").scrollIntoViewIfNeeded();
    await shot(page, "account-kept-375");
    await page.setViewportSize({ width: 1280, height: 860 });

    // Choosing to continue as this account offers Add a passkey, and the passkey goes to this account.
    await notice.getByRole("button", { name: `Continue as ${browserEmail}` }).click();
    await expect(notice).toHaveCount(0);
    await page.getByTestId("passkey-add").click();
    await expect(page.getByTestId("passkey-row")).toHaveCount(1);
    const mine = await (await page.request.get("/api/passkeys")).json();
    expect(mine.passkeys).toHaveLength(1);

    // Signing out instead goes to sign in, coming back to the same page.
    await page.goto("/app/settings/account?account=kept#passkeys");
    await page.getByTestId("passkeys-account-kept").getByRole("button", { name: "Sign out and use another account" }).click();
    await page.waitForURL(/\/login\?next=/, { timeout: 20_000 });
    // It comes back still marked, so the page names whichever account signs in, until the person confirms it.
    expect(decodeURIComponent(new URL(page.url()).searchParams.get("next") ?? "")).toBe("/app/settings/account?account=kept#passkeys");
    await ctx.close();
  });
});

test.describe("opened by the phone app's in app browser with an old sign in", () => {
  test.skip(process.env.PASSKEY_DES1 !== "on", "needs PASSKEY_DES1=on on the main E2E server");
  test("Passkeys asks to sign in again first and comes back to #passkeys, where a passkey can then be added", async ({ browser, playwright }) => {
    const headers = { origin: MAIN };
    const email = `inapp-${uniq()}@acme.io`;
    const password = "a-strong-password";
    const phone = await playwright.request.newContext({ baseURL: MAIN });
    expect((await phone.post("/api/auth/sign-up/email", { data: { name: "Phone Person", email, password }, headers })).status()).toBe(200);
    expect((await phone.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers })).status()).toBe(200);
    await confirmEmail(phone, email);
    // The phone signed in 30 minutes ago; the web session its one time link opens carries that sign in time.
    ageSessions(path.resolve(".data/e2e.db"), email, 30);
    const link = await phone.post("/api/auth/mobile/web-link", { data: { next: "/app/settings/account#passkeys" }, headers });
    expect(link.status(), await link.text()).toBe(200);
    const { url } = (await link.json()) as { url: string };
    await phone.dispose();

    const ctx = await browser.newContext({ baseURL: MAIN, viewport: { width: 375, height: 812 } });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await page.goto(url);
    await page.waitForURL(/\/app\/settings\/account#passkeys/, { timeout: 20_000 });
    const old = await currentSession(page);
    const section = page.getByTestId("passkeys-des1");
    const step = section.getByTestId("fresh-sign-in");
    await expect(step).toBeVisible({ timeout: 20_000 });
    await expect(step).toContainText("To add this safely, sign in again first.");
    await expect(section.getByTestId("passkey-add")).toHaveCount(0);
    await expect(page.locator("#passkeys")).toBeInViewport();
    await shot(page, "passkeys-sign-in-again-375");

    await step.getByRole("button", { name: "Sign in again" }).click();
    await page.waitForURL(/\/login\?next=/, { timeout: 20_000 });
    await page.getByLabel("Email").fill(email);
    await page.locator("#login-password").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(/\/app\/settings\/account#passkeys$/, { timeout: 20_000 });
    const fresh = await currentSession(page);
    expect(fresh.id).not.toBe(old.id);
    await section.getByTestId("passkey-add").click();
    await expect(section.getByTestId("passkey-row")).toHaveCount(1);
    await ctx.close();
  });
});

test.describe("screenshots", () => {
  test.skip(!SHOTS, "TWO_STEP_SHOTS_DIR is not set");
  for (const v of [
    { name: "375", viewport: { width: 375, height: 812 }, colorScheme: "light" as const },
    { name: "dark", viewport: { width: 1280, height: 860 }, colorScheme: "dark" as const },
    { name: "375-dark", viewport: { width: 375, height: 812 }, colorScheme: "dark" as const },
  ]) {
    test(`wall and passkey settings, ${v.name}`, async ({ browser }) => {
      const o = await blockedOwner(browser, { viewport: v.viewport, colorScheme: v.colorScheme });
      const { page } = o;
      await page.goto(DEEP_LINK);
      const wall = page.getByTestId(WALL);
      await expect(wall.getByRole("heading", { name: "One more step to continue" })).toBeVisible({ timeout: 20_000 });
      await shot(page, `wall-${v.name}`);
      await wall.getByRole("button", { name: PASSKEY_BUTTON }).click();
      await expect(page.getByTestId(WALL)).toHaveCount(0, { timeout: 20_000 });
      await page.goto("/app/settings/account#passkeys");
      const section = page.getByTestId("passkeys-des1");
      await expect(section.getByTestId("passkey-row")).toHaveCount(1, { timeout: 20_000 });
      await page.locator("#passkeys").scrollIntoViewIfNeeded();
      await shot(page, `passkeys-settings-${v.name}`);
      await o.ctx.close();
    });
  }
});
