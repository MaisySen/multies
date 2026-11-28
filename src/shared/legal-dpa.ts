import { LEGAL_ENTITY as E, LEGAL_EFFECTIVE, LEGAL_LINE_TEXT, SUBPROCESSORS, type LegalDoc } from "./legal-meta";

export const DPA: LegalDoc = {
  slug: "dpa",
  title: "Data processing agreement",
  summary: "The terms that apply when Multies processes personal information on your behalf (GDPR Article 28 and APP 8).",
  sections: [
    { id: "parties", title: "Parties and scope", body: [
      `This agreement is between the customer named on the Multies account ("Customer", controller) and ${E.name}, ABN ${E.abn} ("Fintex", processor). It forms part of the Terms of service, takes effect on ${LEGAL_EFFECTIVE} and applies whenever Fintex processes personal data on the Customer's behalf through Multies: mail content, tasks, messages, docs and files, mailbox and alias addresses, and the people the Customer corresponds with. It applies automatically when the Customer accepts the Terms; no signature is needed. A countersigned copy is available on request from ${E.privacyEmail}.`,
    ] },
    { id: "details", title: "Details of processing", body: [
      { table: [
        ["Item", "Description"],
        ["Subject matter", "Providing Multies: email hosting, sending and receiving, and the workspace tools around it"],
        ["Duration", "The term of the Terms of service, plus up to 30 days for deletion from backups"],
        ["Nature and purpose", "Storage, transmission, spam and authentication filtering, delivery logging, search, backups"],
        ["Personal data", "Names, email addresses, message headers and content, attachments, workspace content, IP addresses in delivery records"],
        ["Data subjects", "The Customer's users and the people they correspond with"],
        ["Special categories", "Not intended; may appear in content, which is treated as confidential"],
      ] },
    ] },
    { id: "obligations", title: "Fintex's obligations", body: [
      { list: [
        "Process personal data only on the Customer's documented instructions, which are the Terms, this agreement and the Customer's use of the product settings.",
        "Ensure staff with access are bound by confidentiality.",
        "Apply the security measures in section 6.",
        "Use sub processors only as set out in section 5.",
        "Help the Customer answer data subject requests, mainly through the self serve export and deletion tools.",
        "Help the Customer with security, breach notification and impact assessments, taking into account the information available to Fintex.",
        "Notify the Customer without undue delay, and within 48 hours, after becoming aware of a personal data breach affecting the Customer's data.",
        "At the end of the service, delete the Customer's data (live data immediately, backups within 30 days) unless the law requires retention. Export is available before deletion.",
        "Make available the information needed to show compliance, and allow audits by the Customer or its auditor once a year with 30 days notice, at the Customer's cost, or by sharing an independent report where one exists.",
      ] },
    ] },
    { id: "customer", title: "Customer's obligations", body: [
      "The Customer is responsible for having a lawful basis for the mail it sends and the content it stores, for the Spam Act 2003 and similar laws, and for the instructions it gives.",
    ] },
    { id: "subprocessors", title: "Sub processors", body: [
      "The Customer gives general authorisation for the sub processors below. Fintex will give at least 30 days notice of a new sub processor by email; the Customer may object on reasonable data protection grounds and, if no solution is found, end the affected service and receive a pro rata refund. Fintex stays responsible for its sub processors.",
      { table: SUBPROCESSORS },
    ] },
    { id: "security", title: "Security measures", body: [
      { list: [
        "Encryption in transit (TLS 1.2 or later) and at rest; secrets, signing keys and connected mailbox passwords encrypted again under a key held outside the database.",
        "Sign in through a dedicated identity provider with lockout, passkeys, optional two factor authentication and single sign on enforcement per workspace.",
        "Least privilege access for staff, with every administrative action written to an audit log.",
        "Strict security headers and content security policy, rate limits, and input validation on every endpoint.",
        "Point in time database recovery and encrypted exports before schema changes, with a tested restore runbook.",
        "Monitoring, error tracking and an incident response runbook.",
      ] },
    ] },
    { id: "transfers", title: "International transfers", body: [
      "Customer data is stored with the sub processors listed, with the primary database placed in our hosting provider's Oceania region. Where personal data from the EEA, UK or Switzerland is transferred to a country without an adequacy decision, the Standard Contractual Clauses (module 2 or 3 as applicable) are incorporated by reference. For Australian personal information, Fintex takes reasonable steps under APP 8 so overseas recipients comply with the APPs.",
    ] },
    { id: "general", title: "General", body: [
      "If this agreement conflicts with the Terms on data protection, this agreement wins. Liability is as set out in the Terms. This agreement is governed by the laws of New South Wales, Australia, except where the Standard Contractual Clauses require otherwise.",
      `${LEGAL_LINE_TEXT}`,
    ] },
  ],
};
