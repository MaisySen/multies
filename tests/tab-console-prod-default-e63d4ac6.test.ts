import { describe, expect, it } from "vitest";
import { loadConfig } from "@/server/config";
const base={ NODE_ENV: "test", APP_MODE: "production", APP_SECRET: "synthetic-local-fixture-".repeat(3), AUTH0_DOMAIN: "idp.example.invalid", AUTH0_CLIENT_ID: "synthetic-client-for-console", AUTH0_CLIENT_SECRET: "synthetic-local-test-secret-only" };
const get=(APP_URL:string, OPERATOR_SSO_METHODS?:string)=>loadConfig({...base,APP_URL,OPERATOR_SSO_METHODS});
describe("Console-only native default on the exact approved production URL",()=>{
 it("opts the exact host into the Auth0 native Console proof when no setting exists",()=>{
  const actual=get("https://multies.si"); const explicit=get("https://multies.si","auth0");
  expect(actual).toEqual(explicit); expect(actual.operator.ssoMethods).toEqual(["auth0"]); expect(actual.operator.requireTwoFactor).toBe(true);
  expect(actual.auth.auth0?.domain).toContain("idp.example.invalid");
 });
 it("leaves private staging, ordinary local and similar origins unchanged",()=>{
  for(const s of ["https://console-staging.example.invalid","https://www.multies.si","http://localhost:5173","https://multies.si.example.invalid"])expect(get(s).operator.ssoMethods).toEqual([]);
 });
 it("does not override intentional config or alter regular auth settings",()=>{
  const given=get("https://multies.si","");const injected=get("https://multies.si");
  expect(given.operator.ssoMethods).toEqual([]); expect(injected.auth).toEqual(given.auth); expect(injected.operator.requireTwoFactor).toEqual(given.operator.requireTwoFactor);
 });
});
