/**
 * English for mailbox privacy (the private inbox notice, Mailboxes and Connections). It ships with those screens (they import this module), not with the app's first load (perf-r40
 * holds My Work's first load under 300 KB). Add a key here first, then its Nepali and Hindi in w3/ne.ts and w3/hi.ts.
 */
import { addEnglish } from "../index";

export const enPriv1a = {
  "priv1a.notice": "Personal inboxes are now private. Ask the owner to share.",
  "priv1a.notice_ok": "Got it",
  "priv1a.section_title": "Privacy and sharing",
  "priv1a.section_desc": "Your connected inboxes are private to you. Share one with a teammate and see who opened it.",
  "priv1a.section_hint": "Workspace owners and admins manage people and settings. They can't open your connected inboxes or free addresses unless you share them.",
  "priv1a.login_team_title": "Team mailboxes at a member's sign in address",
  "priv1a.login_team_hint": "Account mail for these members, password resets included, lands in a team mailbox others can open. Have the member sign in with another address, or give the team a different address and remove this one.",
  "priv1a.login_team_item": "{address}: account mail for {member} goes here",
  "priv1a.login_team_owner_hint": "As the workspace owner you can also make one the member's personal mailbox.",
  "priv1a.login_team_make": "Make it theirs",
  "priv1a.login_team_confirm_title": "Make {address} a personal mailbox?",
  "priv1a.login_team_confirm_body": "{address} becomes {member}'s personal mailbox: only they open it. Anyone else it was given to, and any AI agent working it, lose access. This is recorded in the audit log.",
  "priv1a.login_team_done": "It is now their personal mailbox",
  "priv1a.none_own": "You have no personal mailboxes in this workspace.",
  "priv1a.share_with": "Share with",
  "priv1a.pick_person": "Pick a person",
  "priv1a.share_level_for": "Access level for {name}",
  "priv1a.share_level": "Access level",
  "priv1a.level_read": "Read",
  "priv1a.level_reply": "Read and reply",
  "priv1a.level_send_as": "Send as",
  "priv1a.share": "Share",
  "priv1a.stop": "Stop sharing",
  "priv1a.not_shared": "Not shared with anyone.",
  "priv1a.saved": "Sharing saved",
  "priv1a.who_opened": "Who opened this mailbox",
  "priv1a.log_empty": "Nobody else has opened it.",
  "priv1a.log_opened_mailbox": "{who} opened the mailbox",
  "priv1a.log_opened_thread": "{who} opened a conversation",
  "priv1a.log_share_granted": "{who} shared it",
  "priv1a.log_share_changed": "{who} changed a share",
  "priv1a.log_share_revoked": "{who} stopped a share",
  "priv1a.device_web": "on the web",
  "priv1a.device_phone": "on a phone",
  "priv1a.device_api": "through the API",
  "priv1a.shared_with_you": "Shared with you",
  "priv1a.leave": "Leave",
  "priv1a.private": "Private",
  "priv1a.marks_read": "When someone you share with opens a message, it shows as read for you too."
} as const;

addEnglish(enPriv1a);
