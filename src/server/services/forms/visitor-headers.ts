import type { VisitorHeadersInput } from "./analytics";

/** Both public submission routes use the same request metadata. Never infer location from language or answers. */
export function visitorHeaders(request: Request): VisitorHeadersInput {
  const cf = (request as Request & { cf?: { country?: unknown } }).cf;
  return {
    userAgent: request.headers.get("user-agent"),
    acceptLanguage: request.headers.get("accept-language"),
    referer: request.headers.get("referer"),
    country: typeof cf?.country === "string" ? cf.country : request.headers.get("cf-ipcountry"),
  };
}
