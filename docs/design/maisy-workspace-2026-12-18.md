# Maisy in your workspace

## Four ways to ask

| Mode | What Maisy can use | Model cost | History |
| --- | --- | --- | --- |
| Workspace | Records the requester can open, enabled tools, optional memory and context from earlier turns | Uses the configured model unless a supported task question can be answered directly | Private conversation, reused for follow-ups when enabled |
| Local lookup | A task query or permission-filtered keyword search on the Multies server | No inference, embedding request or model allowance | Private conversation, excluded from later prompts |
| Selected records | The current question and excerpts from one to six records chosen by the requester. No memory, earlier turns, actions or additional searches | Search stays in Multies. Sending uses the configured model | Private conversation, excluded from later prompts |
| Text only | The current message and instructions about its limits | Uses the configured model | Private conversation, excluded from later prompts |

Local lookup works without a connected model when workspace AI is enabled. It needs a connection to Multies. The admin switch and workspace exclusions still apply. A saved doc can share content with other members. Text-only exports require confirmation.

## Try these questions

- “How many open tasks are due today?” counts all matching project tasks using the workspace time zone.
- “My overdue tasks” filters by the signed-in assignee and excludes completed tasks.
- `Is there a task titled exactly "Review brief"?` checks for a matching title, including capitalization.
- In Local lookup, enter a distinctive phrase from a document. The result is a list of matches that you can open. A short list of indexed matches cannot establish a total across the workspace.
- In Selected records, search for a project brief, then search for a task and select it too. Ask “Which due dates disagree? Cite each record.” Open the originals to check details beyond the excerpts.
- In Text only, paste two paragraphs and ask for a shorter version. Include any context needed in the same message.

The task count excludes triage. Up to eight recent matches appear with links. Queries with unrecognised constraints stay out of automatic counting. A keyword search can still find relevant records. Re-run a lookup to refresh its snapshot.

## Controls and review

- On web, in the side panel and in the native Ask screen, Selected records keeps picks across searches. On send, the server reads the selected IDs with the current permissions and AI exclusions. A missing or inaccessible record stops the whole request. A successful send clears the list. The mode stays selected until you switch it. Reopen the picker after a Local lookup or Selected records answer to choose again from the last results. Nothing starts checked on a new turn. Choosing records does not submit a question. The list of excerpts sent can include items the answer did not cite.
- In the web Memory tab, new notes start as personal, including after saving a shared note. Choose Workspace explicitly to share or suggest a note. Download my personal notes saves a JSON file containing active personal notes, their creation and update times and optional expiry. It excludes shared notes, summaries, internal IDs and source links. Treat the downloaded text as private.
- Removing a profile note invalidates its summary. Requests use the current unexpired notes. Turning off memory also stops follow-up context. The conversation remains available to its owner.
- Only inline references count as citations. When an underlying record becomes unavailable, the affected saved answer and proposed changes are hidden. Connected reads require an active workspace connection. A connection check cannot establish whether a particular external object still exists.
- Scheduled work intersects the routine's allowed tools with the skill's tools. Channel searches use records accessible to all current readers and check again before publishing. Team runs use workspace notes. Raw triggers go through review before posting to a channel.
- High-impact actions require a separate confirmation. An applied proposal links back to the audit record. A scheduled result accepts a single review decision across the queue and publish endpoints.
- The common task-total check rejects unsupported simple numeric claims. It cannot verify every statement, grouped calculation or interpretation. Check the linked records before acting.

## Verification

Use a disposable local database and a normal member account with demo mode disabled. Keep provider credentials and real customer content out of fixtures.

| Test | What it checks |
| --- | --- |
| `tests/maisy-workspace.test.ts` | Calendar boundaries, routing, prompt isolation, selected record validation and revocation, unsupported claims, memory, restricted history, concurrent review and audit receipts |
| `tests/teamai-td8.test.ts` and `tests/workspace-ai-m12.test.ts` | Shared answers, permission boundaries, explicit review and provider behavior |
| `mobile/__tests__/maisy-workspace.test.tsx` | Native Ask screen, usage, confirmation, receipts, local requests and selected record payloads |
| `e2e/maisy-workspace.spec.ts` | Sign-up, live task creation in a disposable workspace, local lookup, links, saved history, multi-search selection, personal-only download and layout at 390 and 1280 CSS pixels |

For comparative testing, use the same seeded records, permission changes and task prompts across products. Record answer correctness, unsupported claims, ability to open the cited source, time to usable answer, duplicate actions and approval failures. Repeat with a real model on each device. An HTTP test adapter and an emulated viewport cannot establish a competitive ranking.

## Design references

[OpenClaw memory](https://docs.openclaw.ai/concepts/memory), [Hermes Agent](https://github.com/NousResearch/hermes-agent) and [n8n human review](https://docs.n8n.io/advanced-ai/human-in-the-loop-tools/) informed the review of user-controlled memory and approval workflows. The implementation runs in the existing Multies services. It installs no external agent and grants no shell access.
