# Multies • Lead workflow review

18 December 2026 · Local changes on `agent/multies-ux-dec18`

A respondent chooses Growth, explains the goal and leaves a work email. The owner can now open the exact contact from the response, schedule a next step and choose two answers for a Doc linked to both the contact and the task. The workflow was exercised on desktop and phone layouts with two separate browser sessions.

## What changed

| Problem | New behavior | How it was checked |
| --- | --- | --- |
| A form creating a task and a lead could disappear from the contact’s form history. | Results and Contacts resolve the same workspace and submission event. The primary task stays intact. There is no search by respondent name or email to infer a link. | Verified both IDs, linked Docs, navigation back to the precise response and removal of trashed responses from history. |
| A teammate had to search for the person to schedule a follow-up. | Schedule a dated task from the response. Open the contact directly, with the next step visible. | Chose Tomorrow and verified the task on the contact. The native screen also surfaced a linked dated task from the local server. |
| Copying an entire submission into a Doc could include answers the team did not need. | Create brief starts with no answers selected. The editor creates a workspace Doc with headings and plain text. Hidden fields, signatures, uploads and payments are excluded. The action sends nothing. | Chose two answers, checked the stored text and both entity links, and opened the Doc. The email was absent. Linked Docs load on demand on web and native. |
| A form author had to find a question again to correct a branch. | Preview lists skipped, required and optional questions while answers change. Edit opens the selected question, with its text editable on phones. | Switched between two paths, edited a skipped question, reloaded and checked the saved text. The preview produced no submission. |
| With both form renderers enabled, one guest visit counted twice. The result could depress reported completion rates. | Only the active renderer reports views, starts and question reach. The chart follows question order, shows validation errors and links to the corresponding editor. | One view, one start, three reached questions counted once each, one validation error, zero completions. The skipped question shows zero. Earlier aggregates are unchanged. |

A brief is a workspace Doc. Its visibility follows workspace permissions. The test covered creating and reading it internally. No client received a link or a message. The direct contact shortcut requires a resolved active contact. An unrelated email match is insufficient.

## Competitive criteria

These are tasks chosen from published product guidance. A comparative usability study is still needed to establish product superiority.

| Benchmark | How to test head-to-head |
| --- | --- |
| [Typeform question insights](https://help.typeform.com/hc/en-us/articles/360050449632-Understand-your-question-by-question-insights) | Give an author a form with one confusing required field. Measure time until the right question is corrected, test submissions accidentally recorded and successful completion on the next attempt. |
| [Tally branching](https://tally.so/help/conditional-form-logic) and [form insights](https://tally.so/help/form-insights) | Build the same conditional form on a phone. Measure authoring errors, time to verify both paths, hidden answers retained and whether skipped questions are mistaken for abandonment. |
| [Privyr lead forms](https://help.privyr.com/knowledge-base/privyr-lead-forms/) and [quick responses](https://help.privyr.com/knowledge-base/quick-responses/) | Give a teammate an incoming lead. Measure time and taps to find the right person, schedule follow-up and prepare a useful brief with no unwanted fields. Also check actual reminder delivery on a connected device. |

For a fair comparison, use the same scripts, data, device and network, rotate product order, and track task success, median completion time and errors separately. Run without coaching. A workflow that loses an answer, opens a different person or exposes excluded information fails even if it is fast.

## Verification record

- **Browser** • 17 targeted scenarios and 11 related CRM and Forms regressions passed on the final web build. These include the new [connected journeys and analytics tests](../../e2e/editor-journeys.spec.ts). Ten regressions ran with advanced form settings enabled and the remaining one passed in a separate run with them disabled. The 11 regressions used local adaptations of the existing tests for ordinary email signup. The earlier [deep audit](forms-docs-contacts-deep-audit-2026-12-18.md) records its own coverage. These totals overlap.
- **Services** • 62 tests passed across CRM, form results, actions, graph evaluation and Forms v3.
- **Native** • 13 tests passed across the [screen suite](../../mobile/__tests__/workspace-navigation.test.tsx) and [signed-in local API test](../../mobile/__tests__/workspace-server.test.tsx). Android and iOS JavaScript bundles exported successfully. The app can open the matched contact and linked Docs. Response review and brief creation use the web editor.
- **Code** • Web production build, full TypeScript check, focused final diagnostics, lint for changed web and server files, mobile typecheck, mobile copy check and Git whitespace check passed. Mobile lint retained 42 warnings and no errors.
- **Boundaries** • The production workspace was inspected read-only during the prior audit. This pass used the actual local application with regular test accounts, demo mode disabled and delivery directed to logs. Native tests used a simulated runtime. Signed-in physical devices, live reminders, hosted CI and production rollout are outstanding.

The separate offline review `Multies-Lead-Workflow-2026-12-18.html` beside the worktree contains desktop and phone screenshots of the updated local app, including before and after counters for the same test case.
