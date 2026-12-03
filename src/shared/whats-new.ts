/**
 * R53 (MB-133): the "What's new" list, newest first. One place feeds the public /changelog page and the
 * account menu's unread dot. Plain user words: no dashes, no other product names, nothing a person cannot notice.
 * Add a new entry at the top with a new id; the dot shows for everyone whose browser has not opened the newest id.
 * R55: the list keeps the changes people can see and use, at most 14; work behind the scenes stays in CHANGELOG.md.
 */
export interface WhatsNewEntry {
  /** Stable and unique: the date plus a short slug. Never reuse or edit an id once shipped. */
  id: string;
  /** ISO date, YYYY-MM-DD. */
  date: string;
  title: string;
  /** One to three short sentences. */
  body: string;
}

export const WHATS_NEW: readonly WhatsNewEntry[] = [
  {
    id: "2026-12-03-domain-connect-calls-ai-feedback",
    date: "2026-12-03",
    title: "Guided domain setup, Doc AI, and reliable calls",
    body: "Connect supported domains in a few clicks with Domain Connect and export Apple Mail, Outlook, and Thunderbird autoconfig profiles. Use inline AI writing tools inside docs, stay in calls via floating picture-in-picture controls, and send feedback directly from the web sidebar.",
  },
  {
    id: "2026-12-02-mobile-overhaul-and-parity",
    date: "2026-12-02",
    title: "Mobile tasks overhaul and 14 new native screens",
    body: "The mobile app now has a faster Tasks screen with Space and Sprint switching, inline quick add, visible row actions and bulk updates, plus a steadier Notifications inbox. Team Spaces, Company Lobby, Dashboards, Reports, AI Control, Admin Console, Connections and Account Security now open natively in the app.",
  },
  {
    id: "2026-12-02-web-ai-video-and-security",
    date: "2026-12-02",
    title: "Unified Ask AI, floating calls and stronger sign in",
    body: "Open Ask AI from the top bar, message assistants directly in Chat and pop video calls into a floating window while you work. Board scrolling is smoother in Tasks, every workspace area is easier to find in navigation and Settings, and two step sign in and passkeys stay synced with your account.",
  },
  {
    id: "2026-12-01-workspace-agent",
    date: "2026-12-01",
    title: "Smarter Ask AI with tool actions and memory",
    body: "Ask AI now uses your connected AI key first, checks live tasks, docs, mail and deals with real permissions, and proposes changes on confirmation cards you approve first. Shared workspace memory, saved instructions and scheduled runs work together in one assistant.",
  },
  {
    id: "2026-12-01-workspaces-roles-and-billing",
    date: "2026-12-01",
    title: "Departments, seven roles and workspace billing",
    body: "Set up company departments, an org chart and workspace guests alongside seven permission roles with custom access rules. Manage seat plans, billing and usage limits straight from Settings.",
  },
  {
    id: "2026-12-01-databases-and-knowledge",
    date: "2026-12-01",
    title: "Rollups, relations, wikis and sprint views",
    body: "Tables now support relations between tables, rollups, formulas, buttons and saved calendar, timeline or board views. Turn folders into verified wikis with owners and review dates, and run sprints, backlogs and dependencies with live progress.",
  },
  {
    id: "2026-12-01-mail-privacy-and-enterprise",
    date: "2026-12-01",
    title: "Stronger privacy, enterprise controls and SSO",
    body: "Personal mailboxes, private channels and verification links stay separated from workspace keys and AI summaries, while waiting rooms and call permissions lock down meetings. Enterprise workspaces add single sign on, audit exports, legal holds and email rules.",
  },
  {
    id: "2026-11-04-languages-wave-2",
    date: "2026-11-04",
    title: "Nepali and Hindi in Docs, Chat, Meetings and more",
    body: "Docs, Chat, Calendar settings, Compose, Contacts and deals, Meetings and calls, Drive and Files, the social composer, Home widgets and Get started now follow your language. Names and words people typed stay as they wrote them.",
  },
  {
    id: "2026-11-03-languages-polish",
    date: "2026-11-03",
    title: "More of Multies in Nepali and Hindi",
    body: "Mail folders and tabs, task views, filters and due dates, the calendar and notifications now follow your language. The cookie notice speaks your language and never covers the language switch, and Read aloud says plainly when a device has no voice.",
  },
  {
    id: "2026-11-03-nepali-hindi",
    date: "2026-11-03",
    title: "Multies in Nepali and Hindi",
    body: "Pick English, नेपाली or हिन्दी in Settings, Appearance and the app changes straight away, with dates and numbers written the way your language writes them. Sign in pages follow your browser's language, and workspace admins can suggest a better wording.",
  },
  {
    id: "2026-11-03-phone-parity",
    date: "2026-11-03",
    title: "Everything on your phone, and the iPhone beta",
    body: "Every action from a computer is now in reach on a phone: row actions show without hovering, docs keep less used actions under More, and the task list can be sorted. Saved call videos show their length, and anyone can join the iPhone beta from the home page.",
  },
  {
    id: "2026-11-03-translate-read-aloud",
    date: "2026-11-03",
    title: "Translate and read aloud",
    body: "Translate a mail, a doc or a chat message into English, Nepali, Hindi and nine more languages, then switch back to the original with one tap. Read aloud uses your device's own voices, with pause, stop and speed.",
  },
  {
    id: "2026-11-03-polish-phone-themes",
    date: "2026-11-03",
    title: "Easier to tap, clearer in every theme",
    body: "Buttons, tabs and filters are easier to tap on phones, colours follow your theme in light, dark and Forest, and big numbers read with commas, like 1,500 due today. Rows you add to a table take your typing straight away.",
  },
  {
    id: "2026-11-03-video-recording-plus",
    date: "2026-11-03",
    title: "Pause, speaker view and safer call videos",
    body: "Pause and resume a call video while everyone sees it is paused, and switch between speaker and gallery view as you record. The chat and transcript save next to the video, and if the tab crashes, Recover last recording brings it back from this device.",
  },
];

/** The newest entry's id, or null when the list is empty. */
export const latestWhatsNewId = (entries: readonly WhatsNewEntry[] = WHATS_NEW): string | null => entries[0]?.id ?? null;

/** True when there is an entry newer than the one this browser last opened (or it never opened any). */
export function hasUnreadWhatsNew(lastSeenId: string | null | undefined, entries: readonly WhatsNewEntry[] = WHATS_NEW): boolean {
  const latest = latestWhatsNewId(entries);
  return latest !== null && latest !== lastSeenId;
}

/** "28 Oct 2026" from an ISO date, read as a calendar day (no time zone shift). */
export function formatWhatsNewDate(date: string, locale?: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
