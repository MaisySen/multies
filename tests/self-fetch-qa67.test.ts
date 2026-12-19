import { describe, expect, it } from "vitest";
import { hostOf, isSelfPageRequest, selfAwareFetch } from "@/server/lib/self-fetch";
import { fetchPublicPage } from "@/server/services/docs-plus/url-guard";

/** QA #67: Link library "Save a page" on Multies' own pages answered 522 (a Worker can't fetch its own Custom Domain). */
describe("QA #67 own-host page reads are served in process", () => {
  const net: string[] = [];
  const served: Request[] = [];
  const base = (async (input: RequestInfo | URL) => { net.push(new Request(input).url); return new Response("net", { status: 522 }); }) as typeof fetch;
  const dispatch = async (req: Request) => { served.push(req); return new Response("<html><head><title>Multies</title></head><body>hi</body></html>", { headers: { "content-type": "text/html" } }); };
  const f = selfAwareFetch(base, { selfHost: "multies.si", dispatch });

  it("only public page GETs on the app's own host qualify", () => {
    expect(isSelfPageRequest(new Request("https://multies.si/features"), "multies.si")).toBe(true);
    expect(isSelfPageRequest(new Request("https://MULTIES.si/"), "multies.si")).toBe(true);
    expect(isSelfPageRequest(new Request("https://multies.si/api/org"), "multies.si")).toBe(false);
    expect(isSelfPageRequest(new Request("https://multies.si/API/v1/openapi.json"), "multies.si")).toBe(false);
    expect(isSelfPageRequest(new Request("https://multies.si/features", { method: "POST", body: "x" }), "multies.si")).toBe(false);
    expect(isSelfPageRequest(new Request("https://preview.multies.si/"), "multies.si")).toBe(false);
    expect(isSelfPageRequest(new Request("https://example.com/"), "multies.si")).toBe(false);
    expect(isSelfPageRequest(new Request("https://multies.si/"), null)).toBe(false);
  });

  it("dispatches own pages without cookies or auth and leaves everything else on the network", async () => {
    net.length = 0; served.length = 0;
    const own = await f("https://multies.si/pricing", { headers: { cookie: "sid=secret", authorization: "Bearer x", accept: "text/html", "user-agent": "Clipper" } });
    expect(own.status).toBe(200);
    expect(served).toHaveLength(1);
    expect(served[0].headers.get("cookie")).toBeNull();
    expect(served[0].headers.get("authorization")).toBeNull();
    expect(served[0].headers.get("accept")).toBe("text/html");
    expect(served[0].method).toBe("GET");
    await f("https://multies.si/api/org", { headers: { cookie: "sid=secret" } });
    await f("https://example.com/");
    expect(net).toEqual(["https://multies.si/api/org", "https://example.com/"]);
    expect(served).toHaveLength(1);
  });

  it("lets the clipper read a Multies page instead of reporting 522", async () => {
    net.length = 0; served.length = 0;
    // DNS over HTTPS still goes to the network and must answer with a public address.
    const dohBase = (async (input: RequestInfo | URL) => {
      const url = new Request(input).url;
      net.push(url);
      if (url.startsWith("https://cloudflare-dns.com/")) return Response.json({ Answer: url.includes("type=A&") || url.endsWith("type=A") ? [{ type: 1, data: "104.21.1.1" }] : [] });
      return new Response("unreachable", { status: 522 });
    }) as typeof fetch;
    const page = await fetchPublicPage({ fetch: selfAwareFetch(dohBase, { selfHost: "multies.si", dispatch }) }, "https://multies.si/features");
    expect(page.status).toBe(200);
    expect(page.body).toContain("<title>Multies</title>");
    expect(net.every((u) => u.startsWith("https://cloudflare-dns.com/"))).toBe(true);
    expect(served).toHaveLength(1);
  });

  it("reads the host from APP_URL", () => {
    expect(hostOf("https://multies.si")).toBe("multies.si");
    expect(hostOf("https://preview.multies.si/")).toBe("preview.multies.si");
    expect(hostOf(undefined)).toBeNull();
    expect(hostOf("not a url")).toBeNull();
  });
});
