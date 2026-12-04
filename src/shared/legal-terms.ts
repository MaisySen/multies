import { LEGAL_ENTITY as E, LEGAL_EFFECTIVE, LEGAL_LINE_TEXT, type LegalDoc } from "./legal-meta";

export const TERMS: LegalDoc = {
  slug: "terms",
  title: "Terms of service",
  summary: "The agreement between you and Fintex Australia when you use Multies.",
  sections: [
    { id: "agreement", title: "The agreement", body: [
      `These terms are an agreement between ${E.name}, ABN ${E.abn}, ${E.address} ("Fintex", "we", "us") and the person or business that creates or uses a Multies account ("you"). They take effect on ${LEGAL_EFFECTIVE}.`,
      "By creating an account or using Multies you agree to these terms, to the Acceptable use policy, and, where we process personal information for you, to the Data processing agreement. Our Privacy policy explains how we handle personal information. If you accept for a business, you confirm you are authorised to bind it.",
      "You must be at least 16 years old to use Multies.",
    ] },
    { id: "service", title: "The service", body: [
      "Multies is a workspace for email, tasks, chat, docs, calendar and meetings, with an API, webhooks and an MCP server, on the web and in the Multies apps for iPhone and Android. It gives you email in three ways: connect a mailbox you already have at another provider, take a free personal address on mail.multies.si, or host mailboxes and aliases on a domain you own.",
      "When you connect a mailbox from another provider, you confirm you are allowed to use it, and that provider's own terms still apply to it. Multies reads and sends that mailbox's mail over IMAP and SMTP with the app password or sign in you give us. We store it encrypted, use it only to sync and send that mailbox's mail, and delete it when you remove the connection. The original mail stays at your provider; the copy we sync into your workspace is deleted when you remove the connection. Our Privacy policy explains how we handle both.",
      "When you add your own domain, you must own or control it and keep its DNS records in place.",
      "Public sites, portals, booking pages and forms published from your workspace may be served from a dedicated user content origin such as sites.multies.si, separate from the signed in app. You are responsible for all content you publish and collect there.",
      "Shared password vault items, expense records, bookings and helpdesk tickets belong to your workspace; protect workspace access credentials and review permissions before inviting guests or delegating personal mailboxes.",
      "Tools (compress, merge, convert and the other document tools) are provided as is: check each result before you rely on it or send it. Redact blacks out the whole line that contains a match and turns those pages into images, so their text can no longer be selected or searched. Making scans searchable reads English text; when your workspace uses more scan languages, those can take a few minutes and make more mistakes. Find sensitive info and smart folders work from patterns in the text and can miss items or get them wrong, so review them before you rely on them.",
      "When your workspace uses the AI document helpers, answers, translations and extracted details can be wrong. Check them against the document before you rely on them, especially amounts, dates and legal terms.",
      "When your workspace uses e-sign, Multies records who signed, when and from which country, and adds that record to the signed copy. We do not promise that an electronic signature is legally valid or will be accepted for every document or in every place. Electronic signatures suit most everyday business documents. Some documents, such as wills, powers of attorney and documents that must be witnessed, need a different way of signing. You are responsible for having the right to ask someone to sign.",
      "When your workspace uses mail merge, the Acceptable use policy applies to every merge: you need each person's consent, and marketing merges carry an unsubscribe line.",
      "When your workspace uses share links, anyone with the link (and its password, if set) can download the file until it expires, reaches its download limit or is turned off.",
      "We work to keep Multies available and show its current status on our status page. We do not promise a level of availability.",
      "We improve Multies all the time. We may add, change or remove features; if we remove a feature you pay for, we will tell you first and refund the unused part of what you paid for it.",
    ] },
    { id: "accounts", title: "Accounts", body: [
      "Give us accurate details and keep your sign in safe. Tell us straight away if you think someone else has access. You are responsible for what happens in your workspace, including actions by members, guests and API keys or agents you add.",
    ] },
    { id: "plans", title: "Free plan, add ons and billing", body: [
      "The Free plan costs nothing and has no time limit. You can buy small paid add ons, such as extra domains, storage, mailboxes and sending capacity, at the prices shown on our pricing page.",
      "Prices are in Australian dollars. Fintex is not registered for GST, so GST is not added at checkout and Multies invoices from Fintex do not include GST. Add ons are billed in advance through our payments provider, monthly or yearly, and renew automatically until you cancel online in Settings, Billing. A yearly subscription costs ten times the monthly price. When your add ons total under A$5 a month they are billed yearly only.",
      "Promotion codes shown on our pricing page, such as a launch code, apply only as described there, including any published expiry date and eligibility rules, cannot be exchanged for cash and can be withdrawn for new subscriptions at any time. Referral credits are given as described on our pricing page: both workspaces receive a credit on their account with our payments provider once the referred workspace's first payment has not been refunded or disputed for 14 days. Credits apply to future invoices, have no cash value and are not given for a workspace you or your business control. We may cancel a credit obtained in breach of these terms.",
      "Adding an add on takes effect straight away and is charged pro rata for the rest of the billing period. Removing one or cancelling takes effect at the end of the paid period, and you keep it until then.",
      "If a payment fails we retry it and email you. Your workspace keeps working during a grace period of 7 days. After that, sending is paused until payment is made; receiving and access to existing mail continue for a further 30 days before we may close the workspace, with notice.",
      "We will give you at least 30 days notice by email before a price increase for an add on you already have. You can remove it before the new price applies.",
    ] },
    { id: "refunds", title: "Refunds and your consumer rights", body: [
      "You can remove an add on or cancel at any time. Except as set out in these terms or required by law, payments already made are not refunded for part of a billing period.",
      "Our services come with guarantees that cannot be excluded under the Australian Consumer Law. Nothing in these terms excludes, restricts or changes those rights. Where our services fail to meet a consumer guarantee, you are entitled to a remedy, which may include a refund.",
      `To ask for a refund, write to ${E.supportEmail} with your workspace name and the invoice.`,
    ] },
    { id: "your-data", title: "Your data", body: [
      "Your mail and content belong to you. You give us permission to store, process and transmit it only to provide and secure the service. You can export it at any time from Settings while your account is open, including after you cancel paid add ons. Deleting your account removes your data straight away, so export what you need first.",
      "You are responsible for having the right to the content you put into Multies and for the instructions you give, including to agents and automations you set up.",
    ] },
    { id: "ours", title: "Our property", body: [
      "Multies, its software, design and brand belong to Fintex. We give you a personal, non transferable right to use Multies under these terms while your account is open. Do not copy, resell, reverse engineer or interfere with the service except as the law allows.",
      "If you send us feedback or ideas, we may use them without owing you anything.",
    ] },
    { id: "acceptable-use", title: "Acceptable use", body: [
      "You must follow the Acceptable use policy, which is part of these terms. It covers spam (including the Spam Act 2003), illegal content and abuse of the network. We may suspend sending, or a workspace, to stop serious harm, and will tell you why.",
      "There is no tolerance for objectionable content or abusive users in chat, direct messages, meetings or anything else people share in Multies. Anyone can report a message or a person and block them. We review every report within one business day and can remove content and suspend accounts. The Acceptable use policy, section \"Objectionable content and abusive users\", sets out the rules.",
    ] },
    { id: "third-party", title: "Other services", body: [
      "Multies can work with services run by others: mailboxes you connect, sign in providers, our payments provider, and any AI provider or app you link to your workspace. Their own terms apply to your use of them, and we are not responsible for services we do not run.",
    ] },
    { id: "liability", title: "Liability", body: [
      "To the extent the law allows, Multies is provided as is, our total liability for any claim connected with these terms or the service is limited to the fees you paid us in the 12 months before the claim (or A$100 if that is more), and we are not liable for indirect or consequential loss, or loss of profit, revenue or data.",
      "Where the Australian Consumer Law applies, our liability for failing to meet a guarantee for services not of a kind ordinarily acquired for personal, domestic or household use is limited, at our choice, to supplying the services again or paying the cost of having them supplied again.",
      "Neither of us is liable for a delay or failure caused by events outside reasonable control, such as a failure of the internet or of a provider we rely on.",
    ] },
    { id: "indemnity", title: "Your responsibility for claims", body: [
      "You will cover our reasonable losses and costs from a claim by someone else arising from mail you send or content you store in breach of these terms or the law, except to the extent we caused it.",
    ] },
    { id: "ending", title: "Ending the agreement", body: [
      "You can cancel at any time in Settings, Billing, or delete your workspace or account. We can end the agreement with 30 days notice, or immediately for a serious breach such as sending spam or illegal content.",
      "When the agreement ends, your right to use Multies stops. We delete your data as set out in the Privacy policy, so export what you need before you delete your account. Sections that by their nature should survive, such as liability, survive.",
    ] },
    { id: "changes", title: "Changes, law and contact", body: [
      "We may update these terms. We will give at least 30 days notice by email of changes that reduce your rights; if you do not agree, you can cancel before they apply. The date at the top shows the version in force.",
      "These terms are governed by the laws of New South Wales, Australia, and you and we submit to the non exclusive jurisdiction of the courts of New South Wales and the courts that hear appeals from them.",
      "If any part of these terms cannot be enforced, the rest still applies. These terms, with the policies they name, are the whole agreement between us about Multies.",
      `${LEGAL_LINE_TEXT}`,
    ] },
  ],
};
