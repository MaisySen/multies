import { Hono } from "hono";
import type { AppEnv } from "../context";
import { markWorkspace } from "../auth/workspace-mark";
import {
  buildSamlSpMetadataXml,
  completeOidcCallback,
  completeSamlAcs,
  discoverSsoByEmail,
  startSsoLogin,
} from "../services/sso";
import { badRequest } from "../lib/errors";

const SSO_STATE_COOKIE = "mymail.sso_state";

function readCookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export function ssoPublicRoutes() {
  return new Hono<AppEnv>()
    .get("/discover", async (c) => {
      const email = c.req.query("email") ?? "";
      return c.json(await discoverSsoByEmail(c.var.deps, email));
    })
    .get("/metadata/:orgSlug", (c) => {
      const xml = buildSamlSpMetadataXml(c.var.deps.config.appUrl, c.req.param("orgSlug"));
      return new Response(xml, {
        headers: {
          "content-type": "application/samlmetadata+xml; charset=utf-8",
          "cache-control": "public, max-age=300",
        },
      });
    })
    .get("/start/:providerId", async (c) => {
      const { redirectUrl, stateToken } = await startSsoLogin(
        c.var.deps,
        c.req.param("providerId"),
        c.req.query("next"),
      );
      const prod = c.var.deps.config.mode === "production";
      c.header(
        "set-cookie",
        `${SSO_STATE_COOKIE}=${stateToken}; Path=/api/sso; HttpOnly; SameSite=Lax; Max-Age=600${prod ? "; Secure" : ""}`,
      );
      return c.redirect(redirectUrl, 302);
    })
    .get("/oidc/:providerId/callback", async (c) => {
      const code = c.req.query("code") ?? "";
      const state = c.req.query("state") ?? "";
      if (!code || !state) throw badRequest("Missing code or state parameter from OIDC provider.");
      const stateCookie = readCookieValue(c.req.header("cookie"), SSO_STATE_COOKIE);
      const result = await completeOidcCallback(
        c.var.deps,
        c.req.param("providerId"),
        code,
        state,
        stateCookie,
        c.var.ip,
      );
      for (const sc of result.headers.getSetCookie()) c.header("set-cookie", sc, { append: true });
      markWorkspace(c, result.orgId);
      return c.redirect(result.redirectTo, 302);
    })
    .post("/saml/:orgSlug/acs", async (c) => {
      let samlResponse: string;
      let relayState: string | undefined;
      const ct = (c.req.header("content-type") ?? "").toLowerCase();
      if (ct.includes("application/json")) {
        const json = (await c.req.json().catch(() => ({}))) as { SAMLResponse?: string; RelayState?: string };
        samlResponse = json.SAMLResponse ?? "";
        relayState = json.RelayState;
      } else {
        const text = await c.req.text();
        const params = new URLSearchParams(text);
        samlResponse = params.get("SAMLResponse") ?? "";
        relayState = params.get("RelayState") ?? undefined;
      }
      const result = await completeSamlAcs(c.var.deps, c.req.param("orgSlug"), samlResponse, relayState, c.var.ip);
      for (const sc of result.headers.getSetCookie()) c.header("set-cookie", sc, { append: true });
      markWorkspace(c, result.orgId);
      return c.redirect(result.redirectTo, 302);
    });
}
