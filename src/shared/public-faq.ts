import { aiCostAnswer } from "./ai-public-copy";
import { OFFER_COPY } from "./offers";
import { RESIDENCY_ANSWER } from "./residency-answer";

export interface PublicFaqItem {
  q: string;
  a: string;
}

export const LANDING_FAQ: readonly PublicFaqItem[] = [
  {
    q: "Will my email break if I switch, or need a domain transfer?",
    a: "No. Keep your domain where it is registered. Supported registrars connect via Domain Connect, or we read existing records, show what to add (including merged SPF), and check each one live. Move one person first if you prefer.",
  },
  {
    q: "Is it really free?",
    a: `Yes. One domain, three mailboxes, 3 GB, three agent inboxes, every feature, no card. Add-ons are A$1 to A$3 a month for the whole business. Pay yearly for two months free, or use the code LAUNCH30 for 30 percent off your first 3 months of monthly billing. ${OFFER_COPY.launchEligibility}`,
  },
  { q: "Do you reward referrals?", a: OFFER_COPY.referral },
  {
    q: "What does AI cost, and are tasks or invoices extra?",
    a: "Tasks, chat, docs, booking, invoices, signing, and social come with every workspace, Free included. Built in AI includes a free daily allowance that pauses when reached and never bills you, or bring your own key and MCP clients free.",
  },
  {
    q: "Can an agent send email without me?",
    a: "Only if you allow it. New agents require human approval per message, plus daily caps and allowed recipients.",
  },
  {
    q: "Where is my email stored, and what if I try it first or leave?",
    a: "Workspace data lives in our Oceania region with app servers in Sydney, and supporting services listed on our Trust page. Try the 24-hour live demo or a free test address first, or export everything and cancel in one click.",
  },
];

export const PRICING_FAQ: readonly PublicFaqItem[] = [
  {
    q: "Is Free really free forever?",
    a: "Yes. One domain, three mailboxes for three people, 3 GB, mail apps and three agent inboxes, with no card and no trial clock. The limits are in our terms, and if they ever change, existing free workspaces keep what they have.",
  },
  {
    q: "What do tasks, boards, docs and contacts cost?",
    a: "Nothing. They come with every workspace, Free included: projects, tasks, custom fields, the portfolio, docs with live co-editing, contacts, deals, time tracking, forms, reports and video meetings for everyone on your team, with no per person price. Automations run up to 1,000 times a month on Free.",
  },
  {
    q: "Do guests cost anything?",
    a: "No. Guests are free on every plan, Free included, and they never count as people on your plan. Invite a client to one project by email: they see its tasks, comments and docs, and can comment and upload files. Nothing else in your workspace.",
  },
  {
    q: "Why per business and not per person?",
    a: "Most small teams share mailboxes, and adding a person shouldn't cost another A$10 a month. Add-ons raise limits for the whole workspace.",
  },
  { q: "What does AI cost?", a: aiCostAnswer() },
  {
    q: "Why do small totals bill yearly?",
    a: "A card payment in Australia costs about 1.7 percent plus 30 cents, so a A$1 monthly charge would lose a third to fees. When your add-ons come to less than A$5 a month we charge once a year, at ten times the monthly price. At A$5 or more you choose monthly or yearly.",
  },
  { q: "Is paying yearly cheaper?", a: OFFER_COPY.yearly },
  { q: "Is there a launch offer?", a: `${OFFER_COPY.launch} ${OFFER_COPY.launchEligibility}` },
  { q: "Can I earn credit by referring a business?", a: OFFER_COPY.referral },
  {
    q: "What are agent inboxes?",
    a: "Email addresses for AI agents. Create one with a single API call or from an MCP client, read threads as JSON, get new mail by webhook or a live stream, and send with caps and an optional human approval step. Every action is in the audit log.",
  },
  { q: "Where is my email stored?", a: `${RESIDENCY_ANSWER} The full list, store by store, is on our Trust page.` },
  {
    q: "Can I try Multies without connecting a client mailbox?",
    a: "Yes. Open the live demo, a sample workspace with made up mail that needs no sign up and is deleted after 24 hours. Or sign up free and take a test address like yourname@mail.multies.si to send and receive real mail. Connect a client mailbox only when you are ready; removing it deletes our copy.",
  },
  {
    q: "Will this mean more admin?",
    a: "It should mean less. Keep your current address by connecting the mailbox over IMAP, import contacts from any address book as a vCard or CSV file, and run mail, tasks, chat and meetings under one sign in. Multies does not replace accounting or industry specific software; it connects to them through webhooks and the API.",
  },
  {
    q: "Does it connect to my CRM or other tools?",
    a: "Any CRM or platform that can send or receive webhooks, or has an API, can pass leads to and from Multies today. There is no ready made connector for specific industry platforms. WhatsApp enquiries in the shared inbox are planned and not available yet.",
  },
  {
    q: "I'm on an older paid plan. What changes?",
    a: "Nothing unless you want it to. Your plan, limits and price stay as they are, and you can add add-ons to the same subscription, or move to Free and keep only the add-ons you use.",
  },
];
