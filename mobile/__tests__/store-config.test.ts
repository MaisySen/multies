/* Store readiness checks on the app config: versions, iPhone only, export compliance, privacy manifest. */
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const root = join(__dirname, "..");
const app = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo;
const eas = JSON.parse(readFileSync(join(root, "eas.json"), "utf8"));

function pngSize(file: string): { width: number; height: number } {
  const buf = readFileSync(file);
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function privacyFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "example" || name === "__tests__" || name === ".bin") continue;
    const p = join(dir, name);
    let s; try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) { if (p.split("node_modules").length < 5) privacyFiles(p, out); }
    else if (name === "PrivacyInfo.xcprivacy") out.push(p);
  }
  return out;
}

describe("store config", () => {
  it("is version 1.12.0, iOS build 31 and Android versionCode 18", () => {
    expect(app.version).toBe("1.12.0");
    expect(app.ios.buildNumber).toBe("31");
    expect(app.android.versionCode).toBe(18);
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version).toBe("1.12.0");
  });

  it("declares iOS associatedDomains and verified Android App Links excluding web billing paths", () => {
    expect(app.ios.associatedDomains).toEqual(
      expect.arrayContaining(["applinks:multies.si", "webcredentials:multies.si"])
    );
    const filters = app.android.intentFilters as { action: string; autoVerify?: boolean; data?: { scheme?: string; host?: string; pathPrefix?: string }[] }[];
    const linkFilter = filters.find((f) => f.action === "VIEW" && f.autoVerify === true);
    expect(linkFilter).toBeDefined();
    expect(linkFilter?.data?.some((d) => d.scheme === "https" && d.host === "multies.si")).toBe(true);
    const prefixes = (linkFilter?.data ?? []).map((d) => d.pathPrefix ?? "");
    expect(prefixes).toContain("/app/mail");
    expect(prefixes).toContain("/invite");
    expect(prefixes).not.toContain("/pricing");
    expect(prefixes).not.toContain("/checkout");
    expect(prefixes).not.toContain("/app/billing");
    expect(prefixes).not.toContain("/app/meetings");
    expect(prefixes).not.toContain("/app/settings");
    expect(prefixes).not.toContain("/join");
  });

  it("talks to multies.si in every build profile, never an old preview or workers.dev host", () => {
    expect(app.extra.apiBase).toBe("https://multies.si");
    expect(eas.build.production.env.EXPO_PUBLIC_API_BASE).toBe("https://multies.si");
    // Since 1.9.13 the preview channel is tested against staging before the same commit goes to production.
    expect(eas.build.preview.env.EXPO_PUBLIC_API_BASE).toBe("https://preview.multies.si");
    expect(eas.build.development.env.EXPO_PUBLIC_API_BASE).toBe("https://preview.multies.si");
    for (const text of [JSON.stringify(app), JSON.stringify(eas)]) {
      expect(text).not.toMatch(/tab\.bot|workers\.dev/);
    }
  });

  it("is iPhone only, declares standard encryption only and keeps release signing in prebuild", () => {
    expect(app.ios.supportsTablet).toBe(false);
    expect(app.ios.config.usesNonExemptEncryption).toBe(false);
    expect(app.plugins).toContain("./plugins/with-release-signing");
    expect(eas.build.production.android.buildType).toBe("app-bundle");
  });

  it("declares every required reason API the bundled native modules use", () => {
    const declared = new Map<string, string[]>(app.ios.privacyManifests.NSPrivacyAccessedAPITypes.map((a: { NSPrivacyAccessedAPIType: string; NSPrivacyAccessedAPITypeReasons: string[] }) => [a.NSPrivacyAccessedAPIType, a.NSPrivacyAccessedAPITypeReasons]));
    const used = new Set<string>();
    for (const f of privacyFiles(join(root, "node_modules"))) {
      for (const m of readFileSync(f, "utf8").matchAll(/<string>(NSPrivacyAccessedAPICategory\w+)<\/string>/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(0);
    for (const cat of used) expect(declared.has(cat)).toBe(true);
    expect(app.ios.privacyManifests.NSPrivacyTracking).toBe(false);
  });

  it("declares the collected data the App Privacy answers give: nothing tracks, diagnostics linked (round 16)", () => {
    const types = app.ios.privacyManifests.NSPrivacyCollectedDataTypes as { NSPrivacyCollectedDataType: string; NSPrivacyCollectedDataTypeLinked: boolean; NSPrivacyCollectedDataTypeTracking: boolean }[];
    for (const t of types) expect(t.NSPrivacyCollectedDataTypeTracking).toBe(false);
    expect(app.ios.privacyManifests.NSPrivacyTrackingDomains).toEqual([]);
    const diag = types.find((t) => t.NSPrivacyCollectedDataType === "NSPrivacyCollectedDataTypeOtherDiagnosticData");
    expect(diag?.NSPrivacyCollectedDataTypeLinked).toBe(true);
    const crash = types.find((t) => t.NSPrivacyCollectedDataType === "NSPrivacyCollectedDataTypeCrashData");
    expect(crash?.NSPrivacyCollectedDataTypeLinked).toBe(true);
    expect(crash?.NSPrivacyCollectedDataTypeTracking).toBe(false);
    const reasons = new Map(app.ios.privacyManifests.NSPrivacyAccessedAPITypes.map((a: { NSPrivacyAccessedAPIType: string; NSPrivacyAccessedAPITypeReasons: string[] }) => [a.NSPrivacyAccessedAPIType, a.NSPrivacyAccessedAPITypeReasons]));
    expect(reasons.get("NSPrivacyAccessedAPICategoryUserDefaults")).toContain("CA92.1");
    expect(reasons.get("NSPrivacyAccessedAPICategoryFileTimestamp")).toContain("C617.1");
    expect(reasons.get("NSPrivacyAccessedAPICategorySystemBootTime")).toContain("35F9.1");
    expect(reasons.get("NSPrivacyAccessedAPICategoryDiskSpace")).toContain("E174.1");
  });

  it("keeps the reference copy of the privacy manifest in step with app.json", () => {
    const ref = readFileSync(join(root, "store/ios/PrivacyInfo.xcprivacy"), "utf8");
    for (const t of app.ios.privacyManifests.NSPrivacyCollectedDataTypes) expect(ref).toContain(t.NSPrivacyCollectedDataType);
    for (const a of app.ios.privacyManifests.NSPrivacyAccessedAPITypes) for (const r of a.NSPrivacyAccessedAPITypeReasons) expect(ref).toContain(`<string>${r}</string>`);
  });
});

describe("EAS Update config", () => {
  const app = JSON.parse(readFileSync(join(__dirname, "..", "app.json"), "utf8")).expo;
  const eas = JSON.parse(readFileSync(join(__dirname, "..", "eas.json"), "utf8"));
  it("uses the fingerprint runtime version and checks on launch without blocking it", () => {
    expect(app.runtimeVersion).toEqual({ policy: "fingerprint" });
    expect(app.updates.url).toBe(`https://u.expo.dev/${app.extra.eas.projectId}`);
    expect(app.updates.checkAutomatically).toBe("ON_LOAD");
    expect(app.updates.fallbackToCacheTimeout).toBe(0);
    expect(app.updates.requestHeaders["expo-channel-name"]).toBe("production");
  });
  it("maps every build profile to its channel", () => {
    expect(eas.build.development.channel).toBe("development");
    expect(eas.build.preview.channel).toBe("preview");
    expect(eas.build.production.channel).toBe("production");
    expect(eas.build["production-local-credentials"].extends).toBe("production");
  });
});

describe("Store submission assets and compliance docs", () => {
  it("ships store icons and feature graphic at exact required pixel dimensions", () => {
    const assets: [string, number, number][] = [
      ["store/icons/app-store-icon-1024.png", 1024, 1024],
      ["store/play/play-icon-512.png", 512, 512],
      ["store/play/feature-graphic-1024x500.png", 1024, 500],
    ];
    for (const [rel, w, h] of assets) {
      const full = join(root, rel);
      expect(existsSync(full)).toBe(true);
      expect(pngSize(full)).toEqual({ width: w, height: h });
    }
  });

  it("ships 7 crisp store screenshots in each target size bucket", () => {
    const buckets: [string, number, number][] = [
      ["store/screenshots/ios-6.9", 1320, 2868],
      ["store/screenshots/ios-6.5", 1284, 2778],
      ["store/screenshots/play-phone", 1080, 1920],
    ];
    for (const [rel, w, h] of buckets) {
      const dir = join(root, rel);
      const pngs = readdirSync(dir).filter((f) => f.endsWith(".png"));
      expect(pngs).toHaveLength(7);
      for (const f of pngs) {
        expect(pngSize(join(dir, f))).toEqual({ width: w, height: h });
      }
    }
  });

  it("keeps Android permissions doc in sync with app.json and removes stale 1.8.1 or AI disclaimers", () => {
    const permsDoc = readFileSync(join(root, "store/google/permissions.md"), "utf8");
    for (const perm of app.android.permissions as string[]) {
      const shortName = perm.split(".").pop()!;
      expect(permsDoc).toContain(shortName);
    }
    const blockedStart = permsDoc.indexOf("Blocked with");
    expect(blockedStart).toBeGreaterThan(-1);
    expect(permsDoc.slice(blockedStart)).not.toContain("USE_BIOMETRIC");

    for (const rel of ["store/apple/listing.md", "store/google/listing.md", "store/google/permissions.md", "docs/STORE.md"]) {
      const body = readFileSync(join(root, rel), "utf8");
      expect(body).not.toMatch(/\b1\.8\.1\b/);
      expect(body).not.toMatch(/has no AI of its own/i);
    }
  });

  it("keeps billing screen strictly read only for Apple Guideline 3.1.1 compliance", () => {
    const billingSrc = readFileSync(join(root, "src/app/billing.tsx"), "utf8");
    expect(billingSrc).not.toMatch(/checkout|stripe|multies\.si\/pricing|billing\/portal/i);
  });
});

