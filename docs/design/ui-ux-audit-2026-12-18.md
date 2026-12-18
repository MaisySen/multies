# Multies UI and UX audit

18 December 2026 · web, responsive web and native app · local branch `agent/multies-ux-dec18` originally tested from `09524085`

## What needs attention first

On the populated task board, 91 buttons said “Set a due date” and 80 said “Assign”. Someone navigating a list of controls had no way to tell which task a button would change. Inbox had a more serious interaction problem. Pressing Enter on an action could open the highlighted item and mark it read. The first fixes protect the action the user intended and identify the record it affects.

The other recurring issue was empty results. People, companies and portals shared a search string. A search for a person could silently filter companies. Forms could describe a filtered Trash as empty. Native Docs counted ancestor folders as matches. Each area now gives users a clearer way to understand the results and recover.

## Evidence and scope

| Surface | What was checked | Limits |
| --- | --- | --- |
| Signed-in production web | Multies workspace in Chrome at `multies.si/app`. Inspected navigation, headings, labels, actions, populated lists and dialogs. Opened task filters and form settings and dismissed them. | Windows screen capture failed. Live evidence is from the browser accessibility tree and navigation. No user content is copied into this report. |
| Signed-in responsive web | At 300% zoom Chrome switched to the Home, Mail, Chat, Tasks and More bar. Confirmed the mobile shell on Inbox, Docs, Forms, Tasks and Contacts. Also checked Contacts at 400%. | Zoom tests exercise reflow. A real phone browser, soft keyboard, safe areas and touch gestures still need a device pass. Some pages were reached by URL. |
| Android app | The connected Samsung SM-A127F had Multies 1.13.0 build 21. Stopped at the sample-mode landing screen. | No findings use sample data. Leaving that mode clears saved data. Signed-in Android and iOS walkthroughs are pending. |
| Local implementation | Current web and React Native source, plus focused regression checks. Local browser tests use regular signup, a separate SQLite database, demo disabled and log-only outbound mail. | Local tests exercise changes that have not been deployed. Production version parity is unconfirmed. |

The live walkthrough also covered Overview, My Work, Mail (personal and shared), Approvals, Triage, Tools, Dashboards, Agents, Social, Deals, Invoices, and Settings including Account, Mail, Appearance, Apps, Billing, Team, Domains, Mailboxes and Deliverability. These received navigation and control checks. Billing, account changes, external messages, form publication, shared edits and destructive actions were outside the walkthrough. The priority feed at `/app/one-inbox` and email at `/app/mail` are distinct products in the navigation.

## Findings and local changes

P1 means an unintended action or a serious task barrier. P2 means recurring friction or misleading feedback. P3 means a refinement. No P0 blocker was confirmed in the observed flows.

| Priority | Area and evidence | Change in this branch | How to verify |
| --- | --- | --- | --- |
| P1 | Inbox, live and code. Six rows repeated Done, Snooze, Read and Move. The global Enter handler ignored focused controls. | Scoped names to the subject, respected normal button activation, synchronized row focus, added arrow, Home and End keys to both tab groups, stabilized the snooze picker and restored focus on Escape. | Focus Snooze with a different row highlighted. Enter opens the picker. Escape returns to the trigger. Unread count stays fixed. |
| P2 | Inbox, live. Tasks showed “You are all caught up” and suggested Noise. All still contained six items. | Explained when a filter hides items. Show all sources keeps the lane and view, then returns focus to All. Phone subjects can wrap to two lines. | Filter to a source with no matches. Clear it and confirm the original items and unread count. |
| P1 | Tasks, live and code. Seven views, many identical edit buttons and desktop-sized targets on touch screens. | Added task titles to status, priority, due date and assignee controls. Made quick edits visible and larger for coarse pointers. | Navigate controls by name. Check the identified task and that edits wrap within a narrow column. |
| P1 | Account, live. 49 device sign-out buttons had only four distinct names. Details were truncated. | Added session position and associated activity details. Show the current device first and the five most recent rows including it. An expandable list shows the total and every session. The separate sign-out-everywhere-else confirmation still counts all other devices. | Inspect two devices of the same type with a screen reader without revoking a session. |
| P2 | Contacts, live and code. The Companies field announced Search contacts. Ten tabs mixed five views with links to separate destinations. | Kept a search per view, corrected field names and shortcut targeting, separated links from tabs, added keyboard navigation and search recovery. | Search People, switch to Companies, then return. People retains the query. Clear search returns keyboard focus. |
| P2 | Forms, live and code. More opened Embed and score. Copy link lacked form identity. A filtered Trash could report that nothing had been deleted. | Named each action, improved touch controls and card wrapping, made Active and Trash keyboard navigable and distinguished zero matches from empty Trash. | Check Grid and List. Filter Trash, clear the term, and compare the two messages. |
| P2 | Docs, live and code. Tree entries lacked clear names and row actions relied on hover. Cards were tied to screen size even with the page tree open. | Named tree entries, exposed actions on touch, gave cards a minimum usable width and added search recovery. | Inspect tree names, a long word, an untitled page and an unsuccessful search. |
| P2 | Native Inbox and Tasks, source. Two action targets compete with subject text. The progress ribbon used a single line and 26-point filter chips. | Stacked Inbox actions on narrow screens or larger text settings, added a return action to empty Later and Done views, enlarged filters and allowed wrapping. | Use a narrow phone and enlarged type. Verify reading order, row height, chip wrapping and tap targets. |
| P2 | Native Docs, Forms and Contacts, source. Search included nonmatching parents, Forms lacked search and Contacts offered little recovery from combined filters. | Show only matching pages with their paths, preserve expansion on clear, search form names and descriptions, link to web Forms, and let users widen a filtered Contacts search without losing their term. | Test duplicate page titles, a search with no results and a restricted user opening Forms. |
| P2 | Native Contacts, source. A failed request could say “No duplicates waiting”. The search field did not filter the review queue. | Separated a failed request, unavailable feature and genuine empty queue. Hid the irrelevant search field during review. | Simulate a failed request, retry and return to All. |
| P3 | Overview and Settings, live and code. Four Open links led to three destinations. A fixed 260px column competed with settings controls beside the sidebar. | Added widget names to Open and used available card width to switch Settings between one and two columns. | Resize the sidebar and check that labels, controls and device details remain readable. |

The main web changes live in `src/web/pages/app/` and its `work/` directory. Native screens live in `mobile/src/app/`. The existing color tokens, view choices, permissions and API contracts are preserved. Docs remains a native reader and Forms editing uses the authenticated web experience.

### Visual review of the local build

- At 1280 pixels the Docs tree and creation controls left roughly 90 pixels for the description. Wrapping the actions below the heading brought it down to two lines. The test checks that the description retains at least 270 pixels at the four tested sizes.
- At 320 pixels the first task status was reduced to “T…”. The wider phone column, smaller gap and wrapping label preserve “To do”. The search suggestions now fit inside the viewport. The shared class helper now keeps the neutral border on three sides of a column when the top edge indicates a limit.
- At 390 pixels the Forms search, view and layout controls used three rows. The two control groups and New form now share the second row. Contacts uses a two-column action grid, with a separate search field below the navigation.
- The offline gallery contains four navigation captures, 24 directory and board captures and 12 additional Inbox captures. Select a screen and a width or theme pair. Open an image for a closer look. The test account's two-step verification reminder is part of the normal signup experience.

## Navigation fixes

- On desktop Home the live workspace repeated Company lobby twice and linked to Spaces three times. The expanded Spaces group now owns both destinations. Folding it keeps each page available once in Home. The sidebar also groups projects by space in one pass and skips the spaces request when collapsed.
- Phone and tablet navigation now offers Inbox and Forms directly above the section directory when the menu allows them. Returning from a section restores keyboard focus to its tile. The native More screen uses available routes for Inbox, Docs, Forms and Contacts and leaves hidden sections out of its shortcuts.
- Contacts now names the selected tab in the desktop sidebar, breadcrumb and browser title. Follow-Ups, Sales Content and Revenue KPI use the same names as their sidebar links.
- Inbox keyboard movement reveals the destination row. Hovering no longer calls scrollIntoView on partially visible rows.

## Performance measurements

The baseline and revised builds used the same regular account on an isolated local server. Data came through the normal application APIs. The form creation rate limit stopped the setup at 43 forms. Chromium ran at 1280 × 844 and 390 × 844 CSS pixels with reduced motion enabled. Counts below are actual mounted controls or entries after settling. They measure rendering work, not transfer size or elapsed time.

| Area | Data available | Desktop before → after | Phone width before → after |
| --- | ---: | ---: | ---: |
| Tasks, board cards | 96 in four columns | 96 → 27 | 96 → 24 |
| Contacts, people | 100 | 100 → 24 | 100 → 24 |
| Docs, directory cards | 60 | 60 → 24 | 60 → 24 |
| Forms, directory cards | 43 | 43 → 24 | 43 → 24 |
| Docs, search requests for “Operations” | 10 characters | 10 → 1 | 10 → 1 |
| Contacts, search requests for “Operations” | 10 characters | 10 → 1 | 10 → 1 |

- The board now starts windowing at 24 cards per column. Previously a column needed 150 cards. Card counts and drag targets use the complete data. A 1 ms reduced-motion transition on the spacers could change scroll height after a jump. The final check reached card 32 of 32 with zero pixels left below the viewport on both widths and returned to the first card. The test checks that height settles.
- Directories add batches of 24 on approach to the end, with a keyboard-operable Show more control. Filtering and pinning apply to the full returned set. The hidden Docs tree no longer mounts on phones. Docs and Contacts debounce requests for 200 ms and clear immediately. Results for a previous search stay hidden while the term changes.
- The phone-width Docs page went from 1,417 to 197 elements under the main content area. Board elements went from 3,601 to 1,084. Local navigation times varied between runs and did not consistently improve. No production latency or device frame-rate claim follows from these counts.
- Native task navigation resets stale project and sprint state. Bulk changes can only target checked tasks still in the results. The Contacts Power Dialer now stays within the active filter. Selection mode requires explicit choices and excludes contacts without callable numbers. Dedupe Review omits the dialer. All retains its preference for uncontacted leads. No calls were placed.
- Native Inbox, Forms, Contacts and task columns now use FlatList. The board and grouped task list share one pass through the tasks. Exact status IDs take precedence. When two custom columns share a category, a record with a missing or stale ID appears only once. Native Docs search avoids copying an unused ancestor array on every recursive call.

## Remaining release checks

1. **Before release, verify the live mobile paths.** Use a signed-in Android device and iPhone. Open all five areas from navigation, repeat at larger text sizes with TalkBack or VoiceOver and verify that the keyboard and bottom bar leave the current action visible. Test the authenticated Forms handoff with administrator and member permissions. Record device, app build, result and a redacted screenshot for each failure.
2. **Before release, verify the deployed candidate.** Repeat the keyboard and no-match scenarios above on the populated workspace without modifying records. Compare light and dark themes. Check mobile browser portrait, landscape, browser Back, reload and focus after closing overlays. Use owned QA records for edit, send, publish, offline retry and undo.
3. **Measure on hardware.** Compare a populated board, Forms, Docs, Contacts and Inbox on a lower-memory phone before and after installing the candidate. Check jump scroll, drag, selection, focus, the last item, reopening a detail view and returning to the list. Measure frame time, memory and loading time. Repeat with motion on and off.

## Verification record

Production was inspected without sending messages, submitting forms, changing records or revoking sessions. No deployment is part of this change.

| Check | Result and coverage |
| --- | --- |
| Web build and code | Production web build passed. Full web typecheck passed during the work. Additional TypeScript diagnostics and lint checked the edited files after further changes. |
| Web tests | 57 tests passed across `cn-merge`, `scroll-row-f13b`, `tab-keys-r115`, `inbox-td6`, `nav-p2-r121` and `windowed-jump-r45`. |
| Browser | All seven scenarios passed. `e2e/one-inbox-td6.spec.ts` covers keyboard activation, focus recovery, undo, source filtering, offline and error handling, and light, dark and Forest Inbox views. `e2e/workspace-usability.spec.ts` covers 320, 390, 768 and 1280 CSS pixels, including both Forms layouts, phone and tablet menu links, keyboard return focus and sidebar deduplication. A separate scenario in that suite checks dense lists, the last row and grouped requests at 390 and 1280 pixels. No serious or critical axe findings appeared in the scanned states. All 28 page-width combinations passed the horizontal overflow check. |
| Device list | A separate six-session local account at 390 pixels showed the current device first, expanded from five rows to six and returned to five, with distinct sign-out names. No sessions were revoked. |
| Offline evidence | `Multies-UX-review-2026-12-18.html` is beside the worktree. Verified all 40 embedded images, nine views, the comparison controls and the enlarged image dialog. |
| Native | Typecheck passed. Lint reported zero errors and 42 warnings across the mobile codebase. All eight tests in `mobile/__tests__/workspace-navigation.test.tsx` passed with isolated component inputs. They cover duplicate review failure, Docs matching and expansion, Forms search and handoff, return from an empty Inbox view, native shortcuts, task grouping, scoped task selection and dialer candidates. Android and iOS production JavaScript bundles were exported locally. These are bundle checks only. |
| Open checks | Screen readers, physical mobile browsers, signed-in native screens, low-memory performance, full regression suites and hosted CI remain unverified. Automated accessibility scans cover rendered states only. |

For a repeat run, point a local Playwright configuration at a separately started localhost server with `DEMO_MODE=false`, a dedicated database, log-only mail and a local confirmation outbox. Use the repository's feature flags for Inbox, Forms v2, Tasks, Docs and CRM. Set the config's `use.baseURL` directly so the local email confirmation helper runs. The standard Playwright server configuration enables the demo, so it was bypassed for this verification. The local test server was stopped and its temporary database, login state and email outbox were removed.
