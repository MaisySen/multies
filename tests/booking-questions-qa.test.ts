import { expect, test } from "vitest";
import { makeTestApp, Client } from "./helpers";
import { findMatches } from "@/server/services/suite/data-requests-r112";

test("booking questions are optional, validated against current prompts and preserved with the answer", async () => {
  const { app, deps } = await makeTestApp({ SCHEDULING_ENABLED: "true" });
  let now = Date.parse("2026-12-21T00:00:00Z");
  deps.now = () => new Date(now);
  const host = new Client(app), guest = new Client(app);
  await host.signup("booking-questions@example.test", "Host", "Booking QA");
  const orgId = (await host.get("/api/account/me")).body.organization.id as string;
  const slug = "booking-questions-qa";
  const input = { slug, timezone: "UTC", minNoticeMin: 0 };
  const question = { id: "topic-1", label: "What should we cover?" };
  expect((await host.put("/api/scheduling/page", { ...input, questions: [question, question] })).status).toBe(422);
  expect((await host.put("/api/scheduling/page", { ...input, questions: [question] })).status).toBe(200);
  const before = await guest.get(`/api/book/${slug}`);
  expect(before.body.page.questions).toEqual([question]);
  const basic = { startsAt: before.body.slots[0], name: "QA Guest", email: "guest@example.test" };
  const answer = { ...question, value: " Synthetic answer " };
  expect((await guest.post(`/api/book/${slug}`, { ...basic, answers: [{ ...answer, label: "Stale prompt" }] })).body.error.code).toBe("questions_changed");
  const made = await guest.post(`/api/book/${slug}`, { ...basic, answers: [answer] });
  expect(made.status).toBe(201);
  now += 2000;
  expect((await host.put("/api/scheduling/page", { questions: [] })).status).toBe(200);
  expect((await host.get("/api/scheduling/bookings")).body.bookings[0].answers).toEqual([{ ...question, value: "Synthetic answer" }]);
  expect((await findMatches(deps.db, orgId, basic.email)).bookings[0].answers).toEqual([{ ...question, value: "Synthetic answer" }]);
  // Availability and the token-authenticated cancellation read do not repeat answers.
  expect(JSON.stringify((await guest.get(`/api/book/${slug}`)).body)).not.toContain("Synthetic answer");
  const token = made.body.cancelToken;
  const id = made.body.booking.id;
  expect((await guest.get(`/api/book/bookings/${id}?t=${token}`)).body.booking).not.toHaveProperty("answers");
  expect((await guest.post(`/api/book/${slug}`, { ...basic, startsAt: before.body.slots[1], note: "Old guest note" })).status).toBe(201);
});
