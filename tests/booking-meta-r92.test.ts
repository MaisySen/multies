import { describe, expect, it } from "vitest";
import { bookingNoscript } from "../src/shared/booking-html";
import { metaFor, NOT_FOUND_META } from "../src/web/components/seo-meta";

describe("R92 public booking page meta", () => {
  it("names booking, poll, event and ticket pages instead of not found", () => {
    for (const path of ["/book/acme", "/book/poll/abc123", "/book/event/launch-night", "/book/ticket/t1?c=XYZ".split("?")[0]]) {
      const m = metaFor(path);
      expect(m.title).toBe("Booking | Multies");
      expect(m.title).not.toBe(NOT_FOUND_META.title);
      expect(m.noindex).toBe(true);
    }
  });
  it("gives script-disabled visitors route-specific help without exposing any booking details", () => {
    for (const [path, title] of [["/book/test-calendar", "Book a time"], ["/book/poll/CapabilityToken1", "Time poll"], ["/book/event/secret-party", "Event RSVP"]]) {
      expect(bookingNoscript(path)).toContain(`<noscript><main><h1>${title}</h1>`);
      expect(bookingNoscript(path)).not.toContain(path.split("/").at(-1));
      expect(metaFor(path).noindex).toBe(true);
    }
    expect(bookingNoscript("/book/ticket/ticketCode")).toBeNull();
    expect(bookingNoscript("/book/cal/cancel/book-id")).toBeNull();
    expect(bookingNoscript("/app/scheduling")).toBeNull();
  });
  it("still answers not found for unknown paths", () => {
    expect(metaFor("/nope-r92")).toEqual(NOT_FOUND_META);
    expect(metaFor("/book")).toEqual(NOT_FOUND_META);
  });
});
