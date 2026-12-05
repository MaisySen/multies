import { OFFER_COPY } from "./offers";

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
