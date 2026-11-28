import { LEGAL_ENTITY as E, LEGAL_EFFECTIVE, LEGAL_LINE_TEXT, type LegalDoc } from "./legal-meta";

export const AUP: LegalDoc = {
  slug: "acceptable-use",
  title: "Acceptable use policy",
  summary: "What you can and cannot send or share through Multies, shaped by the Spam Act 2003.",
  sections: [
    { id: "scope", title: "Scope", body: [
      `This policy is part of the Terms of service between you and ${E.name}. It applies to everyone who uses Multies, including members, guests, API keys and agents, and takes effect on ${LEGAL_EFFECTIVE}.`,
    ] },
    { id: "spam", title: "Commercial email and the Spam Act 2003", body: [
      "Every commercial electronic message sent through Multies must meet the three rules of the Spam Act 2003 (Cth):",
      { list: [
        "Consent: the recipient asked for it, or there is inferred consent from an existing business relationship and the message relates to it. Purchased, rented or scraped lists are never consent.",
        "Identify: the message clearly identifies you as the sender and how to contact you.",
        "Unsubscribe: it has a working unsubscribe that is honoured within 5 working days and costs nothing to use.",
      ] },
      "The same standards apply to recipients outside Australia, together with their local laws (for example CAN SPAM and GDPR).",
      "When your workspace uses mail merge, you must have the consent of each person on your list, and every marketing merge must keep the unsubscribe line Multies adds. Multies asks you to confirm consent before each merge, skips people who unsubscribed and limits how many people a merge can reach each day. You remain responsible for your lists and what you send.",
    ] },
    { id: "prohibited", title: "Never allowed", body: [
      { list: [
        "Phishing, impersonation, spoofing a domain you do not control, or malware.",
        "Illegal content, including child abuse material, which we report to the authorities.",
        "Harassment, threats, or doxxing.",
        "Sending to addresses you have no relationship with, or mailing lists you did not build yourself.",
        "Trying to get around rate limits, send caps or suspensions, or probing other customers' accounts.",
        "Reselling Multies as a bulk sending service without our written agreement.",
      ] },
    ] },
    { id: "objectionable", title: "Objectionable content and abusive users", body: [
      "Multies has no tolerance for objectionable content or abusive users. This covers chat, direct messages, meeting chat, comments, docs and anything else you share with other people. Never post or send:",
      { list: [
        "Harassment, bullying, threats, or content that encourages violence or self harm.",
        "Hate speech, or attacks on people for who they are.",
        "Sexual content involving anyone without their consent, or involving any minor in any way.",
        "Spam, scams or repeated unwanted messages.",
        "Illegal content of any kind.",
      ] },
      "Anyone can report a message or a person, and block someone so they no longer see that person's messages and that person can't message them. The blocked person is not told.",
      `We review every report within one business day. We can remove the content and suspend the account of anyone who breaks these rules, without notice for serious cases. To contact us about content or a person, write to ${E.abuseEmail}.`,
    ] },
    { id: "limits", title: "Sending limits", body: [
      "Each workspace has a daily sending limit shown in your dashboard. Multies is built for person to person and transactional email. Newsletters are allowed to opted in lists that meet the rules above, within your limits.",
      "Keep complaint rates below 0.1% and bounce rates below 5%. Repeated hard bounces add the address to your suppression list automatically.",
    ] },
    { id: "enforcement", title: "What we do about abuse", body: [
      "Automated checks score outbound mail for spam signals. High scoring messages are held, not sent. A new workspace with several held messages in a day is suspended pending review. We may also limit sending, suspend a workspace, or end the account for serious or repeated breaches, and we keep a record of each action.",
      "We will tell you what happened and how to fix it. If you think we got it wrong, reply to the notice.",
    ] },
    { id: "report", title: "Report abuse", body: [
      `Send the full message, with headers, to ${E.abuseEmail}. We act on reports within one business day.`,
      `${LEGAL_LINE_TEXT}`,
    ] },
  ],
};
