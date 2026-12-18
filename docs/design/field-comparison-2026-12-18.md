# Multies head-to-head field test

18 December 2026 · Windows Chrome and Samsung Galaxy A12 (SM-A127F, Android 13) · local branch `agent/multies-ux-dec18`

## Signed-in comparison and final device run

This section supersedes the sign-in and cleanup items in the earlier rounds. The comparison used regular accounts, synthetic records and unshared QA links. The local Multies server ran with demo mode disabled. No customer messages were sent.

| Workflow | Direct observation |
| --- | --- |
| Create and publish | Built a new form with required name and email in each signed-in account. Published both, checked blank responses and malformed email, then sent one valid synthetic response per product. Both owner dashboards showed one completed response. |
| Typeform | Mobile preview switched to the phone view. On the published page an invalid email returned focus to that field and showed a message. The webhook needed an explicit switch to activate after saving. The delivery showed HTTP 200 and both submitted values. The responses table supported search, filters, exports and tags. At 390 pixels, the row showed email and date. Tapping the row opened both answers. Manual closure was available. The tested account required an upgrade for a scheduled close, cap and custom message. |
| Tally | Inserted both fields using slash commands. The error summary counted down from two to one and focused the invalid field. The delivery log showed HTTP 200, both values and no retries. The owner saw one completed submission and no partials. At 390 pixels the 721-pixel table put the email column beyond the initial viewport. Close date, maximum submissions and closed message controls were visible. |
| Multies | Mobile results cards showed both short fields without horizontal scrolling. A published form preserved a Sydney summer close time through reload and closed an already open respondent tab on schedule. A separate pause test retained the existing response, disabled sharing and restored the original link on resume. |
| Physical Android | On the Galaxy A12 a separately signed native Android release build used a disposable account with local email authentication over USB. Opened More, Forms and a new two-question form. A browser submission appeared in the open native list without a refresh. Pausing on the phone blocked the browser link. Resuming restored both fields and the Send button. The phone retained exactly one response. The isolated package and its USB mapping were removed. |

### Findings fixed in the final round

- A paused public link could cause a repeated fetch on every mount. One browser run logged 1,943 unsuccessful reads of the same public form endpoint in about five seconds. The outer page now owns the request. The regression requires one read, a stable message and no inputs.
- Response limits are accessible from More form actions in Studio. The closing time uses the time zone of the editing device and preserves the selected instant through daylight saving. The test verified that 17:30 on 10 January 2031 in Sydney round-trips as 06:30 UTC.
- A deadline or response cap now blocks checkout before a payment intent can be created. This was verified in service tests. No real payment was made.
- Owners and admins can pause and resume the link in Studio and the native response screen. A paused form keeps its responses and draft state. A link toggle leaves contact intake mapping alone.

### Verification and cleanup

All 24 distinct editor journeys passed across the runs. One assertion initially expected just a response ID. It now also checks the link state. Its rerun and both new journeys passed. All 99 tests across 12 server and shared suites and 42 tests across five native suites passed. The native run included HTTP requests against the regular local app and used forced Jest exit. Root and mobile TypeScript checks, focused ESLint, the web build and the Android build passed. Mobile lint reported 42 warnings and no errors.

Verified both closed competitor links in fresh browser tabs. Typeform's test endpoint is off. The temporary Tally endpoint was removed. Both closed forms and one synthetic response per form remain for review. The approved Privyr form and two synthetic clients were deleted and their absence verified. The supplied reference packages were used for navigation and feature comparisons only.

This measures specific workflows. It does not establish a product-wide ranking. No iPhone was attached. Production push, production mobile sign-in, provider reauthorization and deployment remain outside the verified results.

## Earlier follow-up field test

The second round used the regular Multies server with demo mode off, disposable accounts and synthetic records. The fixes are local. The following results update the initial findings below.

| Check | Observed outcome |
| --- | --- |
| Submit rules | Matched the Tally editor behavior in a published Multies form. A rule can hide Submit with a reason and a way back to the answer. Page, one-question and chat layouts recovered on correction. The server also enforces the block before storage or payment. The Tally import test used a fixture. |
| Privyr lead capture | Created an unshared form in signed-in Privyr web with only Name and Comments. Empty Name triggered validation. One successful response appeared as one client with the correct source and comment after reload. The initial dashboard read showed zero. This single observation does not measure refresh latency. |
| Multies lead capture | Added opt-in name-only intake for CRM v2 with an explicit short-text mapping. Two submissions with the same name produced two distinct contacts. No consent or automatic response was inferred. Default intake requirements remain unchanged. |
| Results | The first unfiltered response page checks the latest active response ID every 15 seconds while visible. Search, older pages and open response details stay stable. Results updated without manual refresh. At phone widths each response now fits in a card. The native response list checks for changes while visible. |
| Docs and Contacts | At 390 and 1280 CSS pixels, opened the response's contact, set its next step and opened the linked Doc containing the chosen answers. Also tested interrupted saves, version restore, navigation, duplicate review and searching beyond 100 contacts. |
| Android | A physical Galaxy A12 running Android 13 opened a published local Multies form via Android WebView 158 in an isolated test app. Starter blocked submission. Switching to Growth and submitting produced one response, one name-only contact and one timeline entry. The wrapper was removed after the test. This check is separate from the earlier native app run. |
| Webhook | Postman Echo returned HTTP 200 for a signed test ping (270 ms) and the actual device submission (260 ms). Both times cover HTTP only. HMAC verification is covered separately by tests. No customer payload was used. |
| Reminder | Saving the same next step twice produced one in-app alert. It was due at 03:02:43.014 UTC and recorded at 03:02:54.588 UTC. The destination matched the contact ID. Native routing was tested in Jest. Delivery by an OS push provider remains unverified. |

All 22 browser journeys passed across two batches, along with 85 service and engine tests in nine suites and 42 mobile tests in five suites. The mobile Jest run used forced exit. Web and mobile type checks, focused lint, whitespace checks and the web build passed. Build warnings included chunk size and source map generation. These are focused runs. The counts overlap with the earlier round and should not be added to it.

Typeform and Tally required authentication for private workspace checks. Their public flows are described below. One integration needed a reconnect in the production connection check. No iPhone was attached. Privyr's QA form and two synthetic clients were left in place pending permission for permanent deletion. No customer messages were sent.

## Initial results by workflow

| Task | Direct comparison | Multies result |
| --- | --- | --- |
| Required input and branching | On Typeform’s live support form, an empty choice was rejected. Choosing “Other help needed” changed the path from one to five questions. An empty email kept focus and showed an inline prompt. I stopped before sending a support request. | An empty selection was rejected. Choosing Growth with the keyboard revealed Growth goals. Blank and malformed work emails showed separate inline errors. Enter advanced and submitted the valid answer. |
| Build and preview | In the public Tally editor I inserted a required email with the slash menu. Empty and malformed values failed validation. The preview showed a one-question error count and accepted a valid value. A rule hid and restored Submit as the email changed. No form was published. | The updated page layout lists invalid questions, jumps to the selected field and updates the count on correction. The one-question layout preserves inline errors. Conditional answers were excluded when skipped. The tests covered showing questions and did not establish equivalent conditional Submit controls. |
| Lead follow-up | Signed-in Privyr web accepted a name-only client. I set a next-day follow-up at 11:10 AM, reloaded to verify persistence, removed it and verified removal on reload. Privyr on the Samsung did not return the web lead in search. The account match was unconfirmed. Phonebook access was not granted. | A form created a contact. A second submission with the same email entered review. Before the fix it opened a temporary record hidden from contact search. After the fix I chose Merge from the response on the phone and verified both responses linked to the same contact, with one saved reminder and two timeline entries. The web scheduler now handles short months and no longer labels a late-evening reminder as 5 pm. The native scheduler accepts a custom date and minute, with validation for past or invalid values. |
| Docs and contact handoff | No equivalent end-to-end competitor workflow was verified. | Tested via a normal account on a separate local server running the app and database, with demo mode off. |

## Integration evidence

- Six provider checks reported an active connection or available actions. One connection reported expired sign-in. No external messages or posts were sent. These were connection checks. They do not verify delivery to each provider.
- The Multies connector also returned a live inbox inventory. No mailbox contents were needed.
- The local candidate sent only synthetic fields to the public Postman Echo HTTPS endpoint. A signed test ping returned HTTP 200 in 274 ms. The first actual submission remained queued until maintenance and then returned HTTP 200 in 509 ms of HTTP time. The original Node maintenance interval was ten minutes.
- After the fix, the next browser submission reached the endpoint on the first attempt in 263 ms of HTTP time. The browser showed completion after 1,452 ms and polling observed delivery 1,465 ms after clicking Submit. The response included the expected submission marker and synthetic email and omitted the skipped question. These are individual observations while building the app locally. They are unsuitable for ranking latency across products.
- The candidate dispatches the new durable job through the existing lease. The regression test confirms that it leaves older jobs untouched and a maintenance pass does not redeliver the completed job. A separate automated test checks the HMAC. The public echo endpoint does not verify signatures.
- A raw submission without browser verification was rejected with HTTP 422. The successful repeat went through the browser form.

## What the device showed

- I installed a debug-signed release build alongside the original Multies installation. The isolated build used a different package, a dedicated URL scheme, and an Android build configuration for localhost over USB. Its sign-in button used the app's email-session method for a disposable local account. It did not exercise Auth0, production login, Google, passkeys or a signed store distribution. The original app data stayed intact.
- Both web responses appeared in the native Forms list. The matching-email response opened a review with both synthetic names and addresses. The existing follow-up was absent from normal search before the merge. After mobile review and merge both responses returned the same contact ID, the contact timeline returned two form entries and the reminder read 19 December at 11:10 AM Sydney time. Phone actions were replaced by Email on the email-only contact.
- The native Docs reader opened the workshop notes and persisted team comments. I reproduced the comment composer disappearing under the on-screen keyboard. The revised build kept the input and Send button visible and posted a second local test comment while the keyboard was open.
- Native editing opens the browser. Android classified launches from both the custom tab and the system browser as cross-site. The server continues to reject and consume these sign-in codes. It now remembers the intended editor for normal browser authentication only when the destination matches the one requested by the original app. I signed in to the disposable account, landed on Workshop notes and verified that the server persisted the edited text.
- The production workspace was used for connection checks. All submission, comment, duplicate review and reminder changes in Multies ran against real application services in an isolated regular local workspace. I used no demo workspace. No changes were deployed.

## Verification on the revised builds

- After the first normal browser sign-in, the same user and workspace opened the requested editor on the next attempt. The form and doc links do not use a cross-site code to create a browser session. I edited Workshop notes, verified its server text, and confirmed the native reader showed the update on return without a manual reload.
- In mobile Forms Studio I selected Growth in Preview. Before the fix the keyboard covered the next prompt. On the updated build the question appeared before the keyboard opened. Tapping to type kept the prompt and answer above the keyboard. The keyboard Go action advanced to the next step. The published form still had exactly two responses.
- Eighteen distinct Playwright journeys passed across the runs, including the new duplicate review and touch keyboard checks. Eleven initial setups returned 429 due to the per-minute signup limit. All eleven passed when scheduled in smaller batches. The HTTPS submission to Postman Echo was a separate successful check.
- Seventy-one distinct service and date tests passed across six suites. The final handoff change passed all 46 tests in its two targeted suites. Sixty-four native tests passed across three suites. Jest used forced exit for the grouped run after the earlier individual suite held open an asynchronous handle.
- Vite and the isolated Android build both succeeded. The device release build used a QA signing key. The local report contains screenshots of synthetic data only. The account banner applies to the local test owner.
- Both the root and mobile TypeScript checks passed. Git whitespace checks passed.

## Remaining comparisons at the end of the initial round

- Typeform's private builder, publish flow, results and provider connections require sign-in. The public contact form was not submitted. Tally's private responses and publishing also require a signed-in test workspace.
- Privyr did not offer a recoverable removal option. I left the synthetic name-only client without a reminder pending approval to delete it permanently. No customer contacts were edited.
- No iPhone was attached. No production notifications or outbound customer messages were tested. One integration needs an authorized reconnect. Native Android browser sign-in can still be required.
- The results support the specific fixes above. They do not establish product-wide superiority or a comparable completion-rate or performance benchmark.
