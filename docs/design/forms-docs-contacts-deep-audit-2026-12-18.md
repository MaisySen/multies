# Forms, Docs and Contacts • 18 December 2026

The highest-impact defect was a public form that could show success after a quick tap without storing the answer. A regression test now reads the stored response. A second journey verifies that changing an answer removes the hidden branch and creates exactly one searchable contact.

## Coverage and boundaries

- I inspected the signed-in Multies workspace in production on desktop and in Chrome at 390 × 844 CSS pixels. The inspection was read-only. I opened a populated 12-question form, the Docs library and editor, and the contact directory, contact detail and follow-up dialog.
- I used the actual app with separate email accounts and a dedicated local database for writes, guest submissions, imports, collaboration, restoration, network failures and retries. Demo mode stayed off. Outbound delivery went to local logs. External AI, maps and web clipping used local substitutes. No live forms, contacts or documents changed.
- The local branch is `agent/multies-ux-dec18`. It includes the earlier [workspace and navigation work](ui-ux-audit-2026-12-18.md). These fixes have not been deployed.
- The offline file `Multies-Forms-Docs-Contacts-2026-12-18.html` beside the worktree has 30 captures in 10 groups from test accounts only. All images decoded successfully. The review fit at 320, 390, 768 and 1280 pixels.

## Findings and verified changes

| Priority | Finding | Change and evidence |
| --- | --- | --- |
| Critical | A fast final choice could show success with no stored answer. Late workspace settings could also clear the first typed answer. | Keep the form mounted once ready, use the latest choice, prevent double submission and read elapsed time when sending. Server spam checks are unchanged. Checked the persisted value and count after a fast tap and delayed settings. |
| High | In production the Forms Studio header needed 637 px at 390 px. Preview started at x398, Share at x446 and Publish at x494. | Reflowed the toolbar and switched the narrow layout to one panel at a time. Checked that key controls fit and accept taps at 320, 390, 640, 768, 1024 and 1280 px. Preview now explains that it submits nothing. The test observed no submission request. |
| High | Branch changes could leave stale answers. Draft saving and resume links needed clearer limits. | The guest changed from Growth to Starter. The stored response omitted the Growth-only notes. Drafts respect the save setting. Preview and protected forms exclude resume. Private links exclude inactive questions, files, signatures and payments. Clipboard refusal leaves a selectable link. |
| High | A Studio checkpoint sent the entire answer state to a legacy endpoint. The respondent page did not understand signed reminder links. | A checkpoint on an unprotected form now names the recipient of the saved progress, sends only eligible preceding answers to the v2 endpoint and waits for a pending save before final submission. A fresh browser recovered a signed link after a forced 503 and Retry. The hidden note was absent from the outgoing request. No reminder email was scheduled or sent. |
| High | Forms and Docs could lose recent edits on navigation, a failed save or typing while an earlier request was in flight. | Added pending-save navigation protection, explicit exit choices on failure and retry. Serialized Docs updates and protected local edits during reconciliation. Tested failed requests, retry, overlapping title and body edits, navigation, history comparison and restoration. |
| High | Response search and favorites missed older submissions. The results panel mislabeled an average as a median. | Applied search and filters on the server before paging in groups of 50. A 620-response test finds the oldest favorite. The panel labels average time correctly. Checked empty results, clearing filters, keyboard opening and focus containment in response details. |
| High | The live Docs directory overflowed its content area by 204 px. Nested pages were hard to reach on phones. | The responsive directory handles long titles. The phone editor loads the page tree on demand. Opened a nested page, edited it, compared versions and restored the saved version on a phone-sized viewport. |
| High | The live contact view overflowed by 116 px. New deal was off screen. Phone-only contacts lacked a clear path to action. | Reflowed the header, improved name and phone fallbacks, exposed Call for dialable numbers and removed unavailable email actions. Tested phone-only intake, contact search and follow-up. No calls or messages were sent. |
| High | Reaching older contacts and scheduling a next step took extra work. | Added paging and shortcuts for Today, Tomorrow, In 3 days and Next week, using the workspace calendar. Imported 101 contacts, reached the final one by scrolling and search, and verified a next step after reload. |
| Medium | Native Forms hid long answers and older responses. Nested Docs lacked parent navigation. | The response list now loads older pages and expands full values, including repeated labels. Docs exposes the parent and a plain-text fallback. Native editing links use the web editor. Contacts keeps previous pages visible while fetching more. |

**Privacy detail.** When the owner enables manual resume, a copied link contains answer data in its URL fragment. A checkpoint reminder link uses a signed token to fetch saved progress. Keep both private. Anyone with a valid link can read the corresponding answers. An explicit checkpoint can save progress with the form owner before final submission. Offline submission queuing is a separate setting.

## Test record

| Check | Outcome |
| --- | --- |
| Browser | **59 passed** in Chromium. The runs covered 46 broader workflows and 13 targeted journeys. After the checkpoint fix I reran the broader v2 Studio test and all 13 targeted journeys. The latter include [editor journeys](../../e2e/editor-journeys.spec.ts) and [workspace usability](../../e2e/workspace-usability.spec.ts). |
| Service tests | **393 passed** across 36 suites. A setup timeout affected four long-address tests. All four passed on the separate rerun. A further 31-test rerun of overlapping suites passed and is excluded from the total. |
| Native | **13 passed**. [12 navigation and screen tests](../../mobile/__tests__/workspace-navigation.test.tsx) and [one signed-in HTTP test](../../mobile/__tests__/workspace-server.test.tsx). The latter used the app transport with actual local authentication and loaded all three directories and their detail screens. Jest supplied the native runtime, routing, session context and phonebook boundary. |
| Build | Web build, web and mobile typechecks, focused web lint, mobile copy check and Git whitespace check passed. Mobile lint reported 0 errors and 42 warnings. Android and iOS production JavaScript bundles exported successfully. |

Other passing scenarios covered these areas.

- **Forms** included chat, page and single-question layouts, uploads and rejection states, signatures, password access, submission caps, embed options, conditional questions, publishing, partial completion, review boards, keyboard use and recovery after offline or failed requests.
- **Docs** included slash commands, links and backlinks, comments and guest review, collaborative and solo editing, append, nesting, reordering, templates, whiteboard collaboration and export, diagrams, mind maps and presentations.
- **Contacts** included CSV preview and duplicate handling, notes, call logging, undo, companies, deals, leads, tracked content, analysis permissions and client portal isolation. Selected states had automated accessibility checks and light, dark and Forest theme coverage.

The 46 broader workflows ran from local copies of 16 existing specifications adapted for ordinary signup and test-owned data. The local configuration bypassed the default demo server. To repeat the targeted suites, use a separately started localhost instance with `DEMO_MODE=false`, an isolated database, local verification outbox and log-only mail. Enable Forms v2, TD2 and TD7, Docs Plus, CRM Leads v2, Timeline and TD10. Point Playwright's `use.baseURL` directly at it and set `MULTIES_NATIVE_TEST_ORIGIN` to the same localhost origin for the optional native test. The test servers were stopped and the local database, verification emails and server logs were removed.

## Competitive baseline and remaining checks

These comparisons use published product guidance. No comparative user study was run.

- [Typeform mobile creation](https://help.typeform.com/hc/en-us/articles/360057243192-Create-forms-on-mobile) and [branching](https://help.typeform.com/hc/en-us/articles/360029116392-What-is-branching-logic) informed the phone publishing and conditional-answer checks. Next, time the same intake build, preview and publish task with first-time users.
- [Tally conditional logic](https://tally.so/help/conditional-form-logic), [saving progress](https://tally.so/help/faq) and [duplicate prevention](https://tally.so/help/prevent-duplicate-submissions) informed the response tests. A single rapid submission creating one record does not establish cross-device duplicate prevention. Compare completion, recovery and duplicate rates after connection loss.
- [Privyr follow-ups](https://help.privyr.com/knowledge-base/follow-ups/) informed the lead-to-next-step check. Measure elapsed time and taps from incoming lead to dated follow-up and verify actual reminder delivery.

Before release, run signed-in physical Android and iPhone checks for safe areas, keyboards, screen readers, browser handoff, device contacts and notification delivery. The available Android installation was in sample mode and was left untouched. Check live connector authorization, hosted CI and a post-deploy smoke test. Measure large-workspace latency on a low-memory phone. Browser emulation, API-backed native screen tests and bundle exports leave these questions open.
