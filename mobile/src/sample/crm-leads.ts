/**
 * Sample workspace handlers for CRM Leads v2, Engagement, and Analytics routes
 * so the Expo mobile app works end-to-end in web preview and offline sample mode.
 */
import { ApiError } from "@/api/errors";
import type { ContactView } from "@/lib/contacts";
import type { M1WorkState } from "./m1-work";

export interface SampleCrmLeadsState {
  onDuty: boolean;
  seq: number;
  dedupe: {
    id: string;
    incomingContact: ContactView;
    matchedContact: ContactView;
    matchReason: string;
    createdAt: string;
  }[];
  consents: Record<
    string,
    {
      id: string;
      channel: "whatsapp" | "sms" | "email" | "call" | "all";
      status: "GRANTED" | "DENIED";
      method: string;
      recordedAt: string;
    }[]
  >;
  timeline: Record<
    string,
    {
      id: string;
      kind: string;
      title: string;
      summary: string;
      occurredAt: string;
    }[]
  >;
  aiDrafts: {
    id: string;
    contactId: string;
    channel: "whatsapp" | "email" | "sms";
    subject: string;
    body: string;
    suggestedSlots: string[];
    status: "pending" | "approved" | "dismissed";
    source: "ai" | "deterministic";
    createdAt: string;
  }[];
  assets: {
    id: string;
    kind: "pdf" | "page" | "link";
    title: string;
    pageCount: number | null;
  }[];
  trackedViews: Record<
    string,
    {
      linkId: string;
      token: string;
      path: string;
      assetId: string;
      assetTitle: string;
      assetKind: "pdf" | "page" | "link";
      pageCount: number | null;
      viewCount: number;
      totalDwellMs: number;
      lastViewedAt: string | null;
      pageDwellMs: Record<string, number>;
    }[]
  >;
  dialerSessions: Record<string, { id: string; contactIds: string[]; index: number }>;
}

const iso = (t: number) => new Date(t).toISOString();

const CHANNEL_LABEL: Record<string, string> = {
  whatsapp: "WhatsApp",
  whatsapp_link: "WhatsApp",
  whatsapp_bridge: "WhatsApp",
  sms: "SMS",
  email: "Email",
  call: "Call",
  all: "all channels",
};

function labelChannel(ch: string): string {
  return CHANNEL_LABEL[ch] ?? ch.replace(/_/g, " ");
}

function mergeSampleTokens(text: string, contact?: ContactView): string {
  const fullName = contact?.name?.trim() || "there";
  const firstName = fullName.split(/\s+/)[0] || "there";
  const email = contact?.email?.trim() || "";
  const phone = contact?.phone?.trim() || "";
  return text
    .replace(/(?<![A-Za-z0-9._%+-])@clientName\b/g, fullName)
    .replace(/(?<![A-Za-z0-9._%+-])@firstName\b/g, firstName)
    .replace(/\{\{\s*clientName\s*\}\}/g, fullName)
    .replace(/\{\{\s*contact\.name\s*\}\}/g, fullName)
    .replace(/\{\{\s*contact\.email\s*\}\}/g, email)
    .replace(/\{\{\s*contact\.phone\s*\}\}/g, phone);
}

function markContactContacted(m1work: M1WorkState, contactId: string, now: number) {
  const row = m1work.contacts.find((c) => c.id === contactId) as
    | (ContactView & { firstResponseAt?: string | null; leadState?: string; leadStatus?: string })
    | undefined;
  if (!row) return;
  const ts = iso(now);
  if (!row.firstResponseAt) row.firstResponseAt = ts;
  row.lastContactAt = ts;
  row.updatedAt = ts;
  row.leadState = "CONTACTED";
  if (!row.leadStatus || row.leadStatus === "new") row.leadStatus = "contacted";
}

function normalizePhoneSimple(raw: string | null | undefined, cc = "61"): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 6) return null;
  if (trimmed.startsWith("+")) return `+${digits}`;
  if (digits.startsWith("0")) return `+${cc}${digits.slice(1)}`;
  return `+${digits}`;
}

export function sampleCrmLeads(now: number, m1work: M1WorkState): SampleCrmLeadsState {
  const hour = 3_600_000;
  const priya = m1work.contacts[0] as (ContactView & { lastViewedContentAt?: string | null; leadSource?: string }) | undefined;
  const tom = m1work.contacts[1];
  if (priya) {
    priya.lastViewedContentAt ??= iso(now - hour);
    priya.leadSource = "multies_form";
  }

  return {
    onDuty: true,
    seq: 1,
    dedupe:
      priya && tom
        ? [
            {
              id: "ddp_s1",
              incomingContact: {
                ...priya,
                id: "con_dup_s1",
                name: "Priya R.",
                phone: "+61 412 555 099",
              },
              matchedContact: priya,
              matchReason: "Email matched existing contact priya@harbourbuild.com.au",
              createdAt: iso(now - 2 * hour),
            },
          ]
        : [],
    consents: {
      con_s1: [
        {
          id: "cns_s1",
          channel: "whatsapp",
          status: "GRANTED",
          method: "web_form",
          recordedAt: iso(now - 24 * hour),
        },
      ],
    },
    timeline: {
      con_s1: [
        {
          id: "tev_s1",
          kind: "lead.received",
          title: "Lead received from Website Quote Form",
          summary: "Phone +61 412 555 018 matched Harbour Build.",
          occurredAt: iso(now - 5 * hour),
        },
        {
          id: "tev_s2",
          kind: "content.viewed",
          title: "Viewed 2026 Fitout Brochure",
          summary: "Spent 42s on Page 3 (Pricing) and 18s on Page 4.",
          occurredAt: iso(now - hour),
        },
      ],
    },
    aiDrafts: [
      {
        id: "aid_s1",
        contactId: "con_s1",
        channel: "whatsapp",
        subject: "",
        body: "Hi Priya, saw you checked the fitout brochure. Happy to walk through pricing options this week.",
        suggestedSlots: ["Thu 10:00 AM", "Fri 2:00 PM"],
        status: "pending",
        source: "ai",
        createdAt: iso(now - 30 * 60_000),
      },
    ],
    assets: [
      { id: "ast_s1", kind: "pdf", title: "2026 Fitout Brochure", pageCount: 4 },
      { id: "ast_s2", kind: "page", title: "Custom Proposal Page", pageCount: 1 },
    ],
    trackedViews: {
      con_s1: [
        {
          linkId: "tlk_s1",
          token: "sample_tok_1",
          path: "/t/sample_tok_1",
          assetId: "ast_s1",
          assetTitle: "2026 Fitout Brochure",
          assetKind: "pdf",
          pageCount: 4,
          viewCount: 2,
          totalDwellMs: 74_000,
          lastViewedAt: iso(now - hour),
          pageDwellMs: { "1": 8000, "2": 6000, "3": 42000, "4": 18000 },
        },
      ],
    },
    dialerSessions: {},
  };
}

export function crmLeadsRoute(
  state: SampleCrmLeadsState,
  m1work: M1WorkState,
  method: string,
  path: string,
  params: Record<string, string>,
  body: unknown,
  now: number,
): unknown {
  if (!path.startsWith("/crm/")) return undefined;
  const b = (body ?? {}) as Record<string, unknown>;

  // Match the real Leads endpoint: only records explicitly identified as sample leads.
  if (path === "/crm/leads/contacts" && method === "GET") {
    const q = (params.q ?? "").trim().toLowerCase();
    const matches = m1work.contacts.filter((person) => {
      const lead = person as ContactView & { leadSource?: string | null; displayName?: string | null };
      return !!lead.leadSource && (!q || [lead.name, lead.displayName, lead.email, lead.phone]
        .some((value) => value?.toLowerCase().includes(q)));
    });
    const limit = Math.max(1, Math.min(500, Number(params.limit) || 200));
    return { contacts: matches.slice(0, limit), total: matches.length };
  }

  // Duty status
  if (path === "/crm/leads/duty" && method === "GET") {
    return {
      members: [
        {
          orgId: "org_sample",
          userId: "usr_sample",
          onDuty: state.onDuty,
          subteamId: null,
          timezone: "Australia/Sydney",
        },
      ],
    };
  }
  if (path === "/crm/leads/duty" && method === "PUT") {
    state.onDuty = Boolean(b.onDuty);
    return { ok: true, onDuty: state.onDuty };
  }

  // Dedupe review
  if (path === "/crm/leads/dedupe/review" && method === "GET") {
    return { items: state.dedupe };
  }
  const dedupeMatch = /^\/crm\/leads\/dedupe\/review\/([^/]+)\/resolve$/.exec(path);
  if (dedupeMatch && method === "POST") {
    const id = decodeURIComponent(dedupeMatch[1]);
    state.dedupe = state.dedupe.filter((item) => item.id !== id);
    return { ok: true };
  }

  // Lead intake (phone-only supported)
  if (path === "/crm/leads/intake" && method === "POST") {
    const id = `con_lead_${++state.seq}`;
    const phone = typeof b.phone === "string" ? b.phone.trim() : null;
    const email = typeof b.email === "string" ? b.email.trim() : "";
    const name = typeof b.name === "string" ? b.name.trim() : "";
    const cc = typeof b.defaultCountryCode === "string" ? b.defaultCountryCode : "61";
    const phoneE164 = normalizePhoneSimple(phone, cc);
    if (!phone && !email) {
      throw new ApiError(400, "invalid_input", "Phone or email is required.");
    }
    const created: ContactView & {
      phoneE164?: string | null;
      leadState?: string;
      leadStatus?: string;
      leadSource?: string;
    } = {
      id,
      name,
      email: email || "",
      phone: phoneE164 || phone,
      phoneE164,
      title: null,
      notes: typeof b.notes === "string" ? b.notes : null,
      source: typeof b.source === "string" ? b.source : "manual",
      leadSource: typeof b.source === "string" ? b.source : "manual",
      leadState: "ASSIGNED",
      leadStatus: "new",
      company: null,
      companyId: null,
      messageCount: 0,
      firstContactAt: null,
      lastContactAt: null,
      createdAt: iso(now),
      updatedAt: iso(now),
    };
    m1work.contacts.unshift(created);
    state.timeline[id] = [
      {
        id: `tev_${++state.seq}`,
        kind: "lead.received",
        title: "Lead added",
        summary: `Captured via ${created.leadSource ?? "manual"}${phoneE164 ? ` (${phoneE164})` : ""}.`,
        occurredAt: iso(now),
      },
    ];
    return {
      duplicate: false,
      contactId: id,
      canonicalContactId: id,
      dedupeOutcome: "NEW",
    };
  }

  // Consents
  const consentMatch = /^\/crm\/leads\/contacts\/([^/]+)\/consents$/.exec(path);
  if (consentMatch) {
    const contactId = decodeURIComponent(consentMatch[1]);
    if (method === "GET") {
      return { consents: state.consents[contactId] ?? [] };
    }
    if (method === "POST") {
      const row = {
        id: `cns_${++state.seq}`,
        channel: (b.channel as "whatsapp" | "sms" | "email" | "call" | "all") ?? "whatsapp",
        status: (b.status as "GRANTED" | "DENIED") ?? "GRANTED",
        method: String(b.method ?? "in_person"),
        recordedAt: iso(now),
      };
      state.consents[contactId] = [row, ...(state.consents[contactId] ?? [])];
      state.timeline[contactId] = [
        {
          id: `tev_${++state.seq}`,
          kind: "consent.recorded",
          title: `Consent ${row.status.toLowerCase()} (${labelChannel(row.channel)})`,
          summary: `Recorded via ${row.method.replace(/_/g, " ")}.`,
          occurredAt: iso(now),
        },
        ...(state.timeline[contactId] ?? []),
      ];
      return { consent: row };
    }
  }

  // Timeline
  const timelineMatch = /^\/crm\/leads\/contacts\/([^/]+)\/timeline$/.exec(path);
  if (timelineMatch && method === "GET") {
    const contactId = decodeURIComponent(timelineMatch[1]);
    return { events: state.timeline[contactId] ?? [] };
  }

  // Actions summary
  if (path === "/crm/engage/actions" && method === "GET") {
    return {
      overdue: [],
      dueNow: [{ contactId: "con_s1", nextDueAt: iso(now) }],
      upcoming: [{ contactId: "con_s2", nextDueAt: iso(now + 3_600_000) }],
    };
  }

  // Tracked assets, links, views
  if (path === "/crm/engage/assets" && method === "GET") {
    return { assets: state.assets };
  }
  if (path === "/crm/engage/tracked-links" && method === "POST") {
    const contactId = String(b.contactId ?? "");
    const assetId = String(b.assetId ?? "");
    const asset = state.assets.find((a) => a.id === assetId) ?? state.assets[0];
    const token = `tok_${++state.seq}`;
    const entry = {
      linkId: `tlk_${state.seq}`,
      token,
      path: `/t/${token}`,
      assetId: asset?.id ?? assetId,
      assetTitle: asset?.title ?? "Tracked asset",
      assetKind: asset?.kind ?? ("pdf" as const),
      pageCount: asset?.pageCount ?? 1,
      viewCount: 0,
      totalDwellMs: 0,
      lastViewedAt: null,
      pageDwellMs: {},
    };
    state.trackedViews[contactId] = [entry, ...(state.trackedViews[contactId] ?? [])];
    return { link: entry, token, url: `https://multies.si/t/${token}` };
  }
  const viewsMatch = /^\/crm\/engage\/contacts\/([^/]+)\/tracked-views$/.exec(path);
  if (viewsMatch && method === "GET") {
    const contactId = decodeURIComponent(viewsMatch[1]);
    return { views: state.trackedViews[contactId] ?? [] };
  }

  // AI Drafts
  if (path === "/crm/engage/ai-drafts" && method === "GET") {
    const contactId = params.contactId;
    const drafts = contactId
      ? state.aiDrafts.filter((d) => d.contactId === contactId && d.status === "pending")
      : state.aiDrafts.filter((d) => d.status === "pending");
    return { drafts };
  }
  if (path === "/crm/engage/ai-drafts/generate" && method === "POST") {
    const contactId = String(b.contactId ?? "");
    const contact = m1work.contacts.find((c) => c.id === contactId);
    const draft = {
      id: `aid_${++state.seq}`,
      contactId,
      channel: (b.channel as "whatsapp" | "email" | "sms") ?? "whatsapp",
      subject: "",
      body: `Hi ${contact?.name || "there"}, following up on your request. Let me know a good time to connect.`,
      suggestedSlots: ["Tomorrow 10:00 AM", "Tomorrow 3:00 PM"],
      status: "pending" as const,
      source: "ai" as const,
      createdAt: iso(now),
    };
    state.aiDrafts.unshift(draft);
    return { draft };
  }
  const approveMatch = /^\/crm\/engage\/ai-drafts\/([^/]+)\/approve$/.exec(path);
  if (approveMatch && method === "POST") {
    const draftId = decodeURIComponent(approveMatch[1]);
    const draft = state.aiDrafts.find((d) => d.id === draftId);
    if (draft) {
      draft.status = "approved";
      state.timeline[draft.contactId] = [
        {
          id: `tev_${++state.seq}`,
          kind: "outreach.sent",
          title: `Approved AI ${draft.channel} draft sent`,
          summary: String(b.editedBody ?? draft.body),
          occurredAt: iso(now),
        },
        ...(state.timeline[draft.contactId] ?? []),
      ];
    }
    return { ok: true, outboundId: `out_${++state.seq}`, handoffUrl: null };
  }
  const dismissMatch = /^\/crm\/engage\/ai-drafts\/([^/]+)\/dismiss$/.exec(path);
  if (dismissMatch && method === "POST") {
    const draftId = decodeURIComponent(dismissMatch[1]);
    const draft = state.aiDrafts.find((d) => d.id === draftId);
    if (draft) draft.status = "dismissed";
    return { ok: true };
  }

  // Outreach send & call log
  if (path === "/crm/engage/outreach/send" && method === "POST") {
    const contactId = String(b.contactId ?? "");
    const channel = String(b.channel ?? "whatsapp_link");
    const contact = m1work.contacts.find((c) => c.id === contactId);
    const renderedBody = mergeSampleTokens(String(b.body ?? ""), contact);
    markContactContacted(m1work, contactId, now);
    state.timeline[contactId] = [
      {
        id: `tev_${++state.seq}`,
        kind: "outreach.sent",
        title: `Sent ${labelChannel(channel)} message`,
        summary: renderedBody.slice(0, 180),
        occurredAt: iso(now),
      },
      ...(state.timeline[contactId] ?? []),
    ];
    return { ok: true, outboundId: `out_${++state.seq}`, status: "sent", renderedBody, handoffUrl: null };
  }
  if (path === "/crm/engage/outreach/call-log" && method === "POST") {
    const contactId = String(b.contactId ?? "");
    const outcome = String(b.outcome ?? "connected");
    markContactContacted(m1work, contactId, now);
    state.timeline[contactId] = [
      {
        id: `tev_${++state.seq}`,
        kind: "call.logged",
        title: `Call logged: ${outcome.replace(/_/g, " ")}`,
        summary: String(b.notes ?? ""),
        occurredAt: iso(now),
      },
      ...(state.timeline[contactId] ?? []),
    ];
    return { ok: true };
  }

  // Power Dialer sessions
  if (path === "/crm/engage/dialer/sessions" && method === "POST") {
    const id = `dlr_${++state.seq}`;
    const contactIds = Array.isArray(b.contactIds) ? (b.contactIds as string[]) : [];
    state.dialerSessions[id] = { id, contactIds, index: 0 };
    return { session: { id, status: "active", currentIndex: 0 } };
  }
  const dialerAdv = /^\/crm\/engage\/dialer\/sessions\/([^/]+)\/advance$/.exec(path);
  if (dialerAdv && method === "POST") {
    const id = decodeURIComponent(dialerAdv[1]);
    const sess = state.dialerSessions[id];
    if (sess) sess.index += 1;
    const contactId = String(b.contactId ?? "");
    if (contactId) {
      markContactContacted(m1work, contactId, now);
      state.timeline[contactId] = [
        {
          id: `tev_${++state.seq}`,
          kind: "call.logged",
          title: `Power dialer: ${String(b.outcome ?? "connected").replace(/_/g, " ")}`,
          summary: String(b.notes ?? ""),
          occurredAt: iso(now),
        },
        ...(state.timeline[contactId] ?? []),
      ];
    }
    return { ok: true, currentIndex: sess?.index ?? 1 };
  }

  // Analytics overview (for Deals Speed-to-Lead KPI banner)
  if (path === "/crm/analytics/overview" && method === "GET") {
    const uncontactedCount = m1work.contacts.filter((c) => {
      const row = c as ContactView & { leadState?: string; firstResponseAt?: string | null };
      if (row.firstResponseAt || row.lastContactAt) return false;
      return !row.leadState || row.leadState === "RECEIVED" || row.leadState === "DEDUPED_NEW" || row.leadState === "ASSIGNED";
    }).length;
    return {
      assignedLeads: 18,
      contactedLeads: 16,
      uncontactedLeads: uncontactedCount,
      uncontactedCount,
      medianResponseSec: 210,
      medianSpeedToLeadSec: 210,
      avgSpeedToLeadSec: 340,
      slaMetPct: 89,
      slaCompliancePct: 89,
      slaUnder5mPct: 72,
      slaUnder15mPct: 89,
      slaUnder60mPct: 95,
    };
  }

  return undefined;
}
