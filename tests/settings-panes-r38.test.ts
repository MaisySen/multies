import { describe, expect, it } from "vitest";
import { matchPanes, paneFor, SETTINGS_GROUPS } from "@/web/pages/app/settings";

/** R38: the grouped settings rail and phone hub (premium pass 3). */
describe("settings panes", () => {
  it("lists every settings route once, in five groups", () => {
    const all = SETTINGS_GROUPS.flatMap((g) => g.items.map((i) => i.to));
    expect(SETTINGS_GROUPS.map((g) => g.label)).toEqual(["Workspace", "You", "Mail", "Build", "Admin"]); // P1 layout: Admin (Activity, Operator) joins the one sidebar
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(25); // Mnet for Multies: Devices (shown while MNET_DEVICE_BRIDGE is on); Wave L added Admin console, Delegations and eDiscovery, SSO and SCIM; TD8 Team AI; R130 Tours; R112 Data requests; R111 Archive and retention; C1 added Chat channels; R77 Branding and Appearance; R80C Connections; R82F Connected accounts became a Connections tab
  });
  it("names the pane you are on, General for the hub and its phone alias", () => {
    expect(paneFor("/app/settings").label).toBe("General");
    expect(paneFor("/app/settings/general").label).toBe("General");
    expect(paneFor("/app/settings/team").label).toBe("Team");
    expect(paneFor("/app/settings/sign-up-emails/").label).toBe("Sign-up emails");
  });
  it("finds panes by name and by what is inside them", () => {
    expect(matchPanes("").length).toBe(25); // TD8: Team AI + Wave L admin panes; Mnet for Multies: Devices
    expect(matchPanes("logo").map((p) => p.label)).toContain("Branding"); // R77
    expect(matchPanes("dark").map((p) => p.label)).toContain("Appearance");
    expect(matchPanes("passkey").map((p) => p.label)).toEqual(["Account and security"]);
    expect(matchPanes("api keys").map((p) => p.label)).toContain("Developers");
    expect(matchPanes("INVITE").map((p) => p.label)).toEqual(["Team"]);
    expect(matchPanes("sso").map((p) => p.to)).toContain("/app/settings/sso");
    expect(matchPanes("delegations").map((p) => p.to)).toContain("/app/settings/delegations");
    expect(matchPanes("clickup").map((p) => p.to)).toContain("/app/settings/import");
    expect(matchPanes("notion").map((p) => p.to)).toContain("/app/settings/import");
    expect(matchPanes("zzzz")).toEqual([]);
  });
});
