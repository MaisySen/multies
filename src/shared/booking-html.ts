/**
 * Public booking URLs are share links, including opaque poll tokens. Give readers without scripts
 * a useful explanation without fetching or exposing names, poll answers, slots, or RSVP data.
 */
export function bookingNoscript(path: string): string | null {
  const match = /^\/book\/(?:(poll|event)\/)?[A-Za-z0-9_-]+\/?$/.exec(path);
  if (!match) return null;
  const [title, action] = match[1] === "poll" ? ["Time poll", "view the proposed times and answer the poll"]
    : match[1] === "event" ? ["Event RSVP", "view the event details and RSVP"]
      : ["Book a time", "see available times and make a booking"];
  return `<noscript><main><h1>${title}</h1><p>Enable JavaScript in your browser to ${action}.</p><p>If you can’t, contact the person who sent you this link.</p></main></noscript>`;
}
