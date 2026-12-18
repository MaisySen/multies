# Maisy in your workspace

## Three ways to ask

| Mode | What Maisy can use | Model cost | History |
| --- | --- | --- | --- |
| Workspace | Records the requester can open, enabled tools, optional memory and context from earlier turns | Uses the configured model unless a supported task question can be answered directly | Private conversation, reused for follow-ups when enabled |
| Local lookup | A task query or permission-filtered keyword search on the Multies server | No inference, embedding request or model allowance | Private conversation, excluded from later prompts |
| Text only | The current message and instructions about its limits | Uses the configured model | Private conversation, excluded from later prompts |

Local lookup works without a connected model when workspace AI is enabled. It needs a connection to Multies. The admin switch and workspace exclusions still apply. A saved doc can share content with other members. Text-only exports require confirmation.

## Try these questions

- “How many open tasks are due today?” counts all matching project tasks using the workspace time zone.
- “My overdue tasks” filters by the signed-in assignee and excludes completed tasks.
- `Is there a task titled exactly "Review brief"?` checks for a matching title, including capitalization.
- In Local lookup, enter a distinctive phrase from a document. The result is a list of matches that you can open. A short list of indexed matches cannot establish a total across the workspace.
- In Text only, paste two paragraphs and ask for a shorter version. Include any context needed in the same message.

The task count excludes triage. Up to eight recent matches appear with links. Queries with unrecognised constraints stay out of automatic counting. A keyword search can still find relevant records. Re-run a lookup to refresh its snapshot.

## Controls and review

- Removing a profile note invalidates its summary. Requests use the current unexpired notes. Turning off memory also stops follow-up context. The conversation remains available to its owner.
- Only inline references count as citations. When an underlying record becomes unavailable, the affected saved answer and proposed changes are hidden. Connected reads require an active workspace connection. A connection check cannot establish whether a particular external object still exists.
- Scheduled work intersects the routine's allowed tools with the skill's tools. Channel searches use records accessible to all current readers and check again before publishing. Team runs use workspace notes. Raw triggers go through review before posting to a channel.
- High-impact actions require a separate confirmation. An applied proposal links back to the audit record. A scheduled result accepts a single review decision across the queue and publish endpoints.
- The common task-total check rejects unsupported simple numeric claims. It cannot verify every statement, grouped calculation or interpretation. Check the linked records before acting.

## Verification

Use a disposable local database and a normal member account with demo mode disabled. Keep provider credentials and real customer content out of fixtures.

| Test | What it checks |
| --- | --- |
| `tests/maisy-workspace.test.ts` | Calendar boundaries, routing, prompt isolation, unsupported claims, memory, restricted history, concurrent review and audit receipts |
| `tests/teamai-td8.test.ts` and `tests/workspace-ai-m12.test.ts` | Shared answers, permission boundaries, explicit review and provider behavior |
| `mobile/__tests__/maisy-workspace.test.tsx` | Native Ask screen, usage, confirmation, receipts and local request payload |
| `e2e/maisy-workspace.spec.ts` | Sign-up, live task creation in a disposable workspace, local lookup, links, saved history, mode selection and layout at 390 and 1280 CSS pixels |

For comparative testing, use the same seeded records, permission changes and task prompts across products. Record answer correctness, unsupported claims, ability to open the cited source, time to usable answer, duplicate actions and approval failures. Repeat with a real model on each device. An HTTP test adapter and an emulated viewport cannot establish a competitive ranking.

## Design references

[OpenClaw memory](https://docs.openclaw.ai/concepts/memory), [Hermes Agent](https://github.com/NousResearch/hermes-agent) and [n8n human review](https://docs.n8n.io/advanced-ai/human-in-the-loop-tools/) informed the review of user-controlled memory and approval workflows. The implementation runs in the existing Multies services. It installs no external agent and grants no shell access.
