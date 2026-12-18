export { LEGAL_ENTITY, LEGAL_LINE, LEGAL_LINE_TEXT } from "./legal-entity";

export const LEGAL_EFFECTIVE = "30 October 2026";
export const LEGAL_UPDATED = "4 December 2026";

export type Block = string | { list: string[] } | { table: string[][] };
export interface LegalSection { id: string; title: string; body: Block[] }
/**
 * dated: a document with dates of its own (the Mnet privacy policy). The Multies documents leave it out and share
 * LEGAL_EFFECTIVE and LEGAL_UPDATED, with the governing law line.
 */
export interface LegalDoc { slug: string; title: string; summary: string; sections: LegalSection[]; dated?: { effective: string; updated: string } }
export type LegalSlug = "privacy" | "terms" | "acceptable-use" | "dpa";
/** The Mnet privacy policy (src/shared/legal-mnet-privacy.ts) is its own document, outside LEGAL_DOCS: it names its providers. */
export const MNET_PRIVACY_SLUG = "mnet-privacy";

/**
 * The Privacy policy names providers by what they do (owner rule, 30 October 2026); the Data processing
 * agreement names each sub processor, because a business customer is entitled to know who they are.
 * Keep both tables, and SUBPROCESSORS in src/shared/trust.ts, saying the same thing.
 */
export const PROVIDER_CATEGORIES: string[][] = [
  ["Provider", "What they do for us", "Data", "Where"],
  ["Our hosting and database provider", "Hosting, workspace database, uploaded files database, live doc rooms, inbound mail routing, edge network and DDoS protection; when your workspace uses the AI document helpers, also the AI service that reads document text", "All service data", "Workspace database and files database in our hosting provider's Oceania region; edge network worldwide; AI service on its network, may be outside Australia"],
  ["Our sign in provider", "Sign in and sign up", "Name, email address, sign in method, second factor enrolment", "Australia; accounts made before 25 October 2026 in the United States until moved"],
  ["Our outbound email provider", "Delivery of mail you send to addresses outside Multies", "Outbound messages and their recipients", "United States"],
  ["Our payments provider", "Payments and invoices for paid add ons", "Billing contact; card details are held by our payments provider, never by us", "Australia and United States"],
  ["Our product analytics provider", "Product usage analytics for our own team: which parts of Multies are opened and which key actions happen, so we know what to improve", "Pseudonymous ids made with a keyed hash, workspace plan, area and action names; never your content, name or email address", "United States"],
  ["Our error monitoring provider", "Error and performance monitoring", "Error reports with account ids; no message content", "United States"],
  ["Our video meetings provider", "Video meetings, only while a meeting is running", "Meeting audio and video, display names", "United States"],
  ["Our push notification provider", "Notifications to the Multies phone apps, only when push notifications are turned on", "Device push token and message ids; no message text", "United States"],
  ["Our document engine host", "Runs our document engine for Tools, only when you use a tool", "Files you run through Tools and their results, deleted within 1 hour", "Singapore"],
  ["Our connected apps provider", "Connects optional third party social accounts and external apps when an admin turns them on", "Access tokens granted by the connected network and posts, comments or messages you send or receive through it", "United States"],
  ["Social and messaging networks you connect", "Direct integrations such as WhatsApp Business messaging and connected social channels when an admin turns them on", "Messages, posts, comments and account identifiers exchanged with the connected network", "United States and worldwide"],
  ["A public DNS resolver", "Second resolver for domain checks when the first does not answer", "Domain names being checked; no personal information", "Worldwide"],
  ["Your chosen AI provider", "Only if your workspace adds its own API key: the assistant sends the thread you ask about, and the AI document helpers send the document text, to that provider, on your account with them", "The email thread or document text you ask about", "Set by the provider you choose"],
];

/** The named sub processor list in the Data processing agreement (DPA items 83 and 84). */
export const SUBPROCESSORS: string[][] = [
  ["Sub processor", "What they do for us", "Data", "Where"],
  ["Cloudflare", "Hosting, workspace database, uploaded files database, live doc rooms, inbound mail routing, edge network and DDoS protection; when the workspace uses the AI document helpers, also the AI service that reads document text", "All service data", "Workspace database and files database in Cloudflare's Oceania region; edge network worldwide; AI service on Cloudflare's network, may be outside Australia"],
  ["Auth0 (Okta)", "Sign in and sign up", "Name, email address, sign in method, second factor enrolment", "Australia; accounts made before 25 October 2026 in the United States until moved"],
  ["Resend", "Delivery of mail you send to addresses outside Multies", "Outbound messages and their recipients", "United States"],
  ["Stripe", "Payments and invoices for paid add ons", "Billing contact; card details are held by Stripe, never by us", "Australia and United States"],
  ["PostHog", "Product usage analytics for our own team: which parts of Multies are opened and which key actions happen, so we know what to improve", "Pseudonymous ids made with a keyed hash, workspace plan, area and action names; never your content, name or email address", "United States"],
  ["Sentry", "Error and performance monitoring", "Error reports with account ids; no message content", "United States"],
  ["LiveKit", "Video meetings, only while a meeting is running", "Meeting audio and video, display names", "United States"],
  ["Expo", "Push notifications to the Multies phone apps, only when push notifications are turned on", "Device push token and message ids; no message text", "United States"],
  ["Render", "Runs our document engine for Tools, only when you use a tool", "Files you run through Tools and their results, deleted within 1 hour", "Singapore"],
  ["Composio", "Connects optional third party social accounts and external apps when an admin turns them on", "Access tokens granted by the connected network and posts, comments or messages you send or receive through it", "United States"],
  ["Meta Platforms and connected social networks", "Direct integrations such as WhatsApp Business messaging and connected social channels when an admin turns them on", "Messages, posts, comments and account identifiers exchanged with the connected network", "United States and worldwide"],
  ["Google Public DNS", "Second resolver for domain checks when the first does not answer", "Domain names being checked; no personal information", "Worldwide"],
  ["Your chosen AI provider", "Only if your workspace adds its own API key: the assistant sends the thread you ask about, and the AI document helpers send the document text, to that provider, on your account with them", "The email thread or document text you ask about", "Set by the provider you choose"],
];
