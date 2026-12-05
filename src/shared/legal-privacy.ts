import { RESIDENCY_ANSWER, WHERE_DATA_LIVES } from "./residency";
import { aiPrivacyBlocks } from "./ai-public-copy";
import { LEGAL_ENTITY as E, LEGAL_EFFECTIVE, LEGAL_LINE_TEXT, PROVIDER_CATEGORIES, type LegalDoc } from "./legal-meta";

export const PRIVACY: LegalDoc = {
  slug: "privacy",
  title: "Privacy policy",
  summary: "What we collect, why, who we share it with, and how to see, export or delete it.",
  sections: [
    { id: "who", title: "Who we are", body: [
      `Multies is provided by ${E.name}, ABN ${E.abn}, ACN ${E.acn}, ${E.address} ("Fintex", "we", "us"). Multies is a workspace for email, tasks, chat, docs, calendar and meetings, on the web and in the Multies apps for iPhone and Android. This policy explains how we handle personal information under the Privacy Act 1988 (Cth) and the Australian Privacy Principles (APPs), and, for people in the European Economic Area or the United Kingdom, under the GDPR.`,
      `This policy takes effect on ${LEGAL_EFFECTIVE}. Questions or requests: ${E.privacyEmail}. We answer within 30 days, usually much sooner.`,
    ] },
    { id: "roles", title: "Our two roles", body: [
      "For your account details (name, email, sign in, billing) we decide how the data is used, so we are the controller.",
      "For the mail, tasks, messages, docs and files in your workspace, and the people you correspond with, your workspace decides, and we process them on your behalf as a processor. Our Data processing agreement sets out those terms.",
    ] },
    { id: "collect", title: "What we collect", body: [
      { list: [
        "Account: name, email address, sign in method, two factor settings, passkeys you add (the public key and the device name only; your face or fingerprint never leaves your device) and profile details you choose to add.",
        "Workspace: domains, mailboxes, aliases, members and roles, settings, API keys (stored hashed), webhook endpoints.",
        "Content: mail you send and receive with its attachments, folders and flags, delivery records (sender, recipient, time, result), and the tasks, comments, chat messages, docs, tables, calendar events, forms, bookings, helpdesk tickets, expenses, public sites and uploaded files you create.",
        "Team vault and people directory: encrypted credentials stored in your workspace password vault, staff profiles and leave or equipment records your workspace adds.",
        "Connected mailboxes: the address, the provider's server names, and the app password or sign in you give us, stored encrypted. We also keep a copy of the synced mail (see Connected mailboxes below).",
        "Free addresses: the name you choose on mail.multies.si, and, to stop abuse, a record of each claim with the network and a random device id from your browser.",
        "Billing: your add ons, invoices and the payments provider customer id. Card details go straight to our payments provider and never reach our servers.",
        "Security and usage: IP address, browser and device for each session, an audit log of important changes, and request logs kept for no more than 30 days.",
        "Support: what you send us when you contact us.",
      ] },
      "We do not buy personal information, and we do not collect sensitive information (as defined in the Privacy Act) on purpose. Mail you receive may contain it; we treat all content as confidential.",
    ] },
    { id: "connected", title: "Connected mailboxes", body: [
      "You can connect a mailbox you already have at another email provider or on your own mail server.",
      { list: [
        "Password: the app password (or sign in) you give us is encrypted before it is stored, is never shown again, never written to logs, and never shared. We use it only to sync that mailbox and to send mail from it when you ask us to. When you remove the connection, we delete it straight away.",
        "Synced mail: we copy that mailbox's messages (and their read, starred and folder state) into your workspace, so you can read, search and reply in Multies. That copy is stored and protected like all other mail in your workspace, and the original stays at your provider. Removing the connection deletes our copy; nothing is deleted at your provider.",
        "Sending: mail you send from a connected address goes out through that provider's own servers, so it never passes through our outbound email provider.",
        "Your provider's own privacy policy still applies to the mail it holds.",
      ] },
    ] },
    { id: "free-address", title: "Free addresses on mail.multies.si", body: [
      { list: [
        "Mail to your free address is received and stored by us in your workspace, and mail you send from it goes out through our outbound email provider (listed below).",
        "Automated checks score outbound messages for spam, and we limit how much each free address can send. No person reads your mail unless you ask us to in a support request, or the law requires it.",
        "To stop abuse we keep a record of each claim (the address, the time, the network and a random device id). Each person can claim one free address.",
        "If you delete the address or your account, its mail is deleted like any other mail, and the address is not given to anyone else.",
      ] },
    ] },
    { id: "use", title: "Why we use it", body: [
      { table: [
        ["Purpose", "GDPR lawful basis"],
        ["Run the service: store and deliver your mail and content, keep you signed in", "Performance of our contract with you"],
        ["Bill you for paid add ons and keep tax records", "Contract; legal obligation"],
        ["Product usage analytics: count which areas are opened and which key actions happen (never content), so we can improve Multies. Turn it off with Do Not Track or Global Privacy Control", "Legitimate interests"],
        ["Keep accounts and the network safe: rate limits, lockout, spam and abuse checks on outbound mail", "Legitimate interests (security); legal obligation"],
        ["Fix errors and measure reliability", "Legitimate interests"],
        ["Service emails: verification, security alerts, receipts, usage alerts", "Contract"],
      ] },
      "We do not read your mail. Automated checks scan outbound messages for spam signals and inbound messages for spam and authentication results; no person reviews content unless you ask us to in a support request, or the law requires it.",
      "We do not sell personal information, show ads, or use your content to train models.",
    ] },
    { id: "share", title: "Who we share it with", body: [
      "Only the service providers below, under terms that require them to protect it, and only for the purposes above. The public DNS resolver sees only domain names being checked. Our Data processing agreement names each provider.",
      { table: PROVIDER_CATEGORIES },
      "We may also disclose information if Australian law requires it (for example a valid warrant), and we will tell you unless the law forbids it.",
    ] },
    // R60 (trust): the same facts as /trust, from src/shared/residency.ts, so the two never disagree.
    { id: "where", title: "Where your data lives", body: [
      RESIDENCY_ANSWER,
      { table: [["Data", "Where", "Notes"], ...WHERE_DATA_LIVES.map((r) => [r.data, r.where, r.detail])] },
    ] },
    { id: "overseas", title: "Overseas disclosure (APP 8)", body: [
      "Multies does not offer Australia only storage. Our workspace and files databases are placed in our hosting provider's Oceania region, our app servers run in Sydney, and requests first reach the edge location nearest you. Our sign in provider holds accounts in Australia. Files you run through Tools are processed on our document engine in Singapore and deleted within 1 hour. When your workspace uses built in AI features or AI document helpers, query or document text may be processed on our infrastructure provider's AI service outside Australia. Outbound mail delivery, product usage analytics, error monitoring, optional video meetings, push notifications, optional connected third party apps, and our encrypted backup copies operate in the United States. Our Trust page (multies.si/trust) lists where each kind of data lives. We take reasonable steps, including contractual commitments and, for European data, Standard Contractual Clauses, so they handle it consistently with the APPs and the GDPR.",
    ] },
    { id: "cookies", title: "Cookies", body: [
      "We use only cookies that are strictly necessary: a session cookie that keeps you signed in and a short lived cookie that protects sign in. If you open a referral link from another Multies customer, a first party cookie keeps its referral code for up to 30 days so that customer can be credited when you sign up; it holds nothing else and is not shared with anyone. There are no advertising or analytics cookies. Product usage analytics sets no cookies and stores nothing on your device, and if your browser sends Do Not Track or Global Privacy Control we send nothing. If we turn on visitor analytics, it is cookieless and stores nothing on your device. Error monitoring does not set cookies. We show a short notice about this once; closing it saves a small note in your browser's local storage so it stays closed.",
    ] },
    { id: "keep", title: "How long we keep it", body: [
      { list: [
        "Account and workspace data: while your account is open.",
        "Mail and content: until you or your workspace delete it.",
        "Connected mailbox passwords: until you remove the connection, then deleted straight away. Synced copies of its mail: until you remove the connection or delete them.",
        "Free address claim records: for the life of the account, so the one address per person limit holds.",
        "Files you run through Tools: each input file is deleted right after its job, and everything is deleted within 1 hour.",
        "After you delete your account or workspace: removed from the live database straight away, and from backups within 30 days. Every backup copy is encrypted, and copies older than 30 days are deleted.",
        "Request logs: no more than 30 days. Audit logs: for the life of the workspace. Invoices: 7 years, as Australian tax law requires.",
      ] },
    ] },
    // Privacy controls for personal mailboxes: admins manage configuration without reading private mail.
    { id: "mailbox-privacy", title: "Personal and shared mailboxes", body: [
      "Workspaces can mark addresses as shared team inboxes or personal mailboxes assigned to a specific member. Only the mailbox owner and teammates they explicitly delegate access to can open or read a personal mailbox; workspace owners and admins see the address metadata for administration without reading personal mail content.",
    ] },
    // Document tools that keep data: applies whenever a workspace uses the feature.
    { id: "tools-p2", title: "Document tools that keep data", body: [
      { list: [
        "AI document helpers (ask a document, translate, invoices and receipts, expense reports, contract dates): when your workspace uses them, the document text goes to our infrastructure provider's AI service, or to your workspace's own AI provider when an admin adds a key. It is used only to produce the answer, is not used to train AI models, and is not kept after the answer. We keep a daily count of AI use per workspace (a number, no content) for 2 days.",
        "Search inside attachments and smart folders: when your workspace uses them, we extract the text of mail attachments and keep it in a separate search index, with the folder each file is sorted into. It is deleted with the message, or when an admin turns search inside attachments off. The search index is not included in backups and can be rebuilt from your mail.",
        "Share links: when your workspace uses them, the file is kept until the link expires (at most 30 days) or is turned off, then deleted. For each download we record the time, the country and the type of browser, not the full network address. A link password is stored only as a one way hash.",
        "E-sign: when your workspace uses it, the document is kept for up to 30 days while signatures are collected. The signing record keeps each signer's name and email address, what they did (sent, opened, signed or declined), the time and the country each action came from, and stays with the request until you delete it. People asked to sign need no account; their name and email are used only for the document, reminders and the finished copy.",
        "Mail merge: when your workspace uses it, the names, email addresses and fields in your list are used only to make each person's PDF and send their email. The PDFs are kept for up to 3 days so sends can be retried, then deleted. Unsubscribe requests are kept so they keep being honoured.",
      ] },
    ] },
    { id: "phone-apps", title: "The Multies phone apps", body: [
      "The Multies apps for iPhone and Android use the same account and workspace as the web, and this policy covers them. The apps have no advertising, no in app purchases, and do not track you across other apps or websites.",
      { list: [
        "On your device: the app keeps your sign in in the device's secure storage and a local copy of recent items so it opens quickly. Deleting the app removes them from the device.",
        "Notifications: only if you allow them. We keep a device push token and message ids, never the message text (see Who we share it with).",
        "Face ID, Touch ID or fingerprint unlock: only if you turn it on. The check happens on your device and we never receive any biometric data.",
        "The apps do not ask for access to your location, camera, microphone or contacts.",
        "Error reports from the app go to our error monitoring provider with account ids and technical details, no message content.",
        "Updates to the app are downloaded from our app update service, which sees the app version and the device's network address, not your content.",
      ] },
      "Delete your account from the app in Settings, then Delete my account, or on our website at multies.si/delete-account. What happens next is described in How long we keep it.",
    ] },
    { id: "ai", title: "AI in Multies", body: aiPrivacyBlocks() },
    { id: "networks", title: "Social networks and chat channels you connect", body: [
      "When your workspace connects a social account or a chat channel, Multies exchanges posts, comments and messages with that network for you: Meta for Facebook, Instagram, Messenger and WhatsApp, and LinkedIn or any other network you connect. Only the posts, comments and messages you send or receive there, and the names of the accounts involved, pass between Multies and the network.",
      "Social posting and the social inbox connect through our connected apps provider, which holds the access the network grants and carries posts, comments and messages between Multies and the network. Chat channels such as WhatsApp connect to Meta directly when available and turned on, and we store the access Meta grants encrypted. Each network's own privacy policy applies to what it holds. An admin can disconnect a network at any time in Settings, Connections.",
    ] },
    { id: "demo", title: "Demo and review accounts", body: [
      "Our live demo and the accounts we give app store reviewers use test workspaces filled with made up sample data. They never hold real customer data, and demo workspaces are cleared regularly.",
    ] },
    { id: "security", title: "Security", body: [
      "Data is encrypted in transit (TLS) and at rest. Signing keys, secrets and connected mailbox passwords are encrypted again before they are stored; sign in has lockout, passkeys and optional two factor authentication, and important changes are written to an audit log. To report a security problem, see /.well-known/security.txt or our Trust page.",
      "If a data breach is likely to cause serious harm, we will notify you and the Office of the Australian Information Commissioner (OAIC) under the Notifiable Data Breaches scheme, and, where the GDPR applies, the relevant authority within 72 hours.",
    ] },
    { id: "rights", title: "Your rights", body: [
      "You can, at any time and without charge:",
      { list: [
        "See and download your data: Settings, Account, Your data. Workspace owners can export everything, mail included, from Settings, General.",
        "Correct it: edit your profile, or ask us.",
        "Delete it: Settings, Account, Delete account, or the Delete account page on our website. A sole owner of a shared workspace transfers ownership first, so no one else loses their workspace.",
        "Object to or restrict processing, or ask for portability, by emailing us.",
      ] },
      `If you are unhappy with how we handled your information, contact ${E.privacyEmail} first. If we do not resolve it within 30 days you can complain to the OAIC (oaic.gov.au, 1300 363 992) or, in Europe, your local data protection authority.`,
    ] },
    { id: "changes", title: "Changes and contact", body: [
      "We will email account owners at least 30 days before a material change. The date at the top shows the version in force.",
      `${LEGAL_LINE_TEXT}`,
    ] },
  ],
};
