# Changelog

All notable changes to the Multies mobile app. Versions follow the store version (versionName on
Android, CFBundleShortVersionString on iOS).

## 1.13.1 (OTA, runs on Android versionCode 21 and iOS build 36), 18 Dec 2026

- Team chat @mention fix: mentioning teammates or AI agents in chat no longer crashes when an agent has no email address, and paused members stay hidden from the picker.
- Maisy workspace lookup and record picker: run model-free local lookups for tasks and workspace records, or choose specific records to compare directly inside Ask.
- Forms, Docs, Contacts and Sign-in reliability: live response limits and share controls for Forms, smoother Contacts search, Mnet device access updates, and a smoother two-step sign-in flow with passkeys.

## 1.13.0 (Store build, Android versionCode 19 and iOS build 33), 12 Dec 2026

- Flagship Liquid Glass & micro-aurora design: interactive horizontal swipe-to-switch-tabs across screens, dock thumb scrubbing with liquid spring feedback, top-lit inset cards, and animated micro-interactions throughout.
- Richer daily productivity controls: built-in 25-minute focus timer and expandable AI Daily Brief on Today, instant Inbox filter chips and Ask AI launch, Tasks live progress ribbon, Chat WhatsApp Bridge & instant filter, interactive Sign-In showcase, and asymmetric Studio Hub on More.
- Full Production parity: live WhatsApp Coexistence, Channels Inbox, and Workspace AI available directly on Production with zero feature gating.

## 1.12.0 (Store build, Android versionCode 18 and iOS build 31), 11 Dec 2026

- WhatsApp and Channels Inbox: read and reply to 1:1 WhatsApp Coexistence threads and linked-device group chats from More with live phone-echo and participant badges.
- Faster tasks, AI, and search: instant duplicate-task warnings in quick-add, immediate optimistic Workspace AI message turns, and decayed recent-search ranking.

## 1.11.0 (Store build, Android versionCode 17 and iOS build 22), 5 Dec 2026

- Direct links to your workspace: open Multies email, task, chat, doc, invite, booking, form, and signing links straight into the right screen in the app.
- Production polish and live AI controls: fixed live Workspace AI switch state in AI Control, gated admin-only settings cleanly by role, and updated diagnostics disclosures.

## 1.10.25 (OTA, runs on Android versionCode 16 and iOS builds 20 and 21), 5 Dec 2026

- Complete 108 route parity fixes: fixed domain DNS record verification views, admin console counts and SCIM errors, agent controls and inbox addresses, passkey device labels, and safe delete account reauthentication prompts.
- Reliable mobile actions and navigation: wrapped all create, update, poll, social, booking, and task actions with clear error alerts, fixed offline config recovery, routed push notifications natively, and connected docs command navigation.

## 1.10.24 (OTA, runs on Android versionCode 16 and iOS builds 20 and 21), 4 Dec 2026

- Team Spaces and Settings polish: fixed singular and plural counts across Team Spaces cards and widened Settings value labels so language names fit cleanly on smaller screens.
- Android system navigation spacing: added extra bottom safe-area scroll room on Compose and Settings above 3-button Android navigation bars.

## 1.10.23 (OTA, runs on Android versionCode 16 and iOS builds 20 and 21), 3 Dec 2026

- Meetings, calls and chat links: smoother video call and picture-in-picture controls, clearer participant status, and reliable handling when opening Multies meeting rooms and app links shared inside chat.
- Android layout and safe-area polish: kept chat composers, menus, email compose, task details, docs and meeting notes clear of the system navigation bar, widened meeting times to stop awkward wrapping, capitalized Tasks Board priorities, added checklist placeholders, and fixed More section back navigation.
- Founder feedback box: send feature wishes, bug reports, or quick ratings straight from Settings, Help and legal.

## 1.10.22 (OTA, runs on Android versionCode 16 and iOS builds 20 and 21), 2 Dec 2026

- Cleaner navigation and zero duplicate buttons: merged overlapping More menu links, opened single-page sections like Settings directly, registered missing signed-in screens, and removed duplicate headers and CTAs across Tasks, Chat, Helpdesk, Account, Team, and Domains.
- Working Connections and Settings flows: fixed in-app OAuth reconnect with confirmation prompts for disconnects, added mailbox sync and reconnect actions, rebuilt Settings with grouped rows, and fixed Community rules and Admin Console deep links.
- Consistent mobile UI and keyboard handling: unified Social tabs into one strip, replaced raw modal overlays with safe-area sheets, fixed double padding and dark-mode button contrast, and added keyboard avoidance across reply and composer screens.

## 1.10.21 (OTA, runs on Android versionCode 16 and iOS build 20), 2 Dec 2026

- Tasks overhaul on mobile: Space, Project and Sprint switcher, custom project statuses, inline quick-add, Filter/Group/Sort/Saved Views sheet, one-tap row quick actions, multi-select bulk actions, and pull-to-refresh on Board view.
- Full native parity screens (MPAR5): Team Spaces, Company Lobby, Dashboards, Reports and Workload, AI Agents, AI Control Center, Templates, Link Library, Social Library and Analytics tabs, native Create Short Link modal, Team and Invitations, Connections, Custom Domains, Admin Console, and Two-Step Security and Devices.
- Notifications scroll fix: fixed oversized header overlap and bottom safe-area inset scrolling on Activity and Notifications.

## 1.10.20 (OTA, runs on Android versionCode 16 and iOS build 20), 1 Dec 2026

- Ask AI agent tools, roles and tables: use Ask AI on mobile with workspace tools, confirmation cards and saved instructions, manage departments, seats and approval requests, and view table relations and rollups with full screen mobile navigation.
- Mail and meeting security fixes: improved thread parsing stability, stricter waiting room and call removal protections, and safe handling for personal mailboxes and invites.

## 1.10.19 (OTA, runs on Android versionCode 16 and iOS build 20), 29 Nov 2026

- Mail reading fix: opening email threads and screens with plural counts no longer fails on iPhone where Intl.PluralRules is unavailable in the mobile JavaScript engine, and crash reports now keep full iOS Hermes stack frames.

## 1.10.18 (OTA, runs on Android versionCode 16 and iOS build 20), 29 Nov 2026

- Mail stability: fixed crashes when opening Inbox or reading email threads on iPhone by hardening navigation headers, scroll chrome, partial/offline cache parsing, and adding automatic crash recovery.

## 1.10.17 (OTA, runs on Android versionCode 16 and iOS build 20), 29 Nov 2026

- Mail reading: invalid numeric character codes in email bodies no longer break message rendering.
- Calendar and API sync: fixed week view date anchoring and updated mobile API types to match the latest server release.

## 1.10.16 (OTA, runs on Android versionCode 16 and iOS build 20), 7 Nov 2026

- Meetings open in your phone's browser: joining a meeting opens Safari or Chrome, already signed in, so a recording saves and shares properly instead of waiting on Saving the video. Meeting notes on the web open there too.

## 1.10.15 (OTA, runs on Android versionCode 16 and iOS build 20, rollout reverted, reaches phones with 1.10.16), 6 Nov 2026

- Calendar in the app: month, week and agenda views, show or hide each calendar, add and edit events, and calendar settings.
- Meetings: read notes, minutes and transcripts right in the app.
- Writing mail: attach from Files, send later, saved replies and send securely.
- Mailbox folders and bulk select: pick many messages and move, archive or mark them at once.
- Shared inbox: assign a thread, leave team comments, and see everything in One inbox.

## 1.10.14 (OTA, runs on Android versionCode 16 and iOS build 20), 4 Nov 2026

- Multies speaks Nepali and Hindi: Today, Inbox, mail, writing mail, Chat, Tasks, More, Search and Settings follow your phone's language, or pick one in Settings, Language. Your account on the web uses the same choice.
- Appearance in Settings: match your phone, always light or always dark, and the Forest green theme from the web app.
- Account in Settings: change your name and password, and use this phone's time zone. Multies sign in accounts open their sign in settings in the app.
- Plan and usage in Settings shows your plan and what your workspace uses. The app has no purchases.
- Get started: the web's checklist is on Today and in Settings, and each step opens its screen in the app.
- Search results for deals and other pages the app has open in the app instead of the web page.

## 1.10.13 (OTA, runs on Android versionCode 16 and iOS build 20), 3 Nov 2026

- A cleaner Today: the colour card now fills the width with Write, My tasks and Search side by side, and nothing overlaps.
- Today shows what matters below the counts: your newest unread mail, what is due today and what is coming up.
- Counts read properly: 15,527 instead of 15527, badges stop at 99+, and unread mail is no longer called today's.
- Clearer badges in dark mode, menu names that fit on small phones, and a short guide on the Security screen before you turn on the lock.

## 1.10.12 (OTA, runs on Android versionCode 16 and iOS build 20), 3 Nov 2026

- A new look: softer cards with depth instead of boxes, rounder corners, true black dark mode, tinted icons and a colour hero on Today with Write, My tasks and Search one tap away.
- Lock Multies: Face ID, Touch ID or your fingerprint, with a 4 or 6 digit PIN when that can't be used. Lock every time or after 1, 5 or 15 minutes, and hide your mail in the app switcher. Settings, Security.
- Invoices are in the app: what is owed and overdue, every invoice with its state, and the customer's link to share.
- Scheduling is in the app: share your booking link in one tap and see the bookings coming up, by day.
- Links are in the app: every short link with its clicks, tap to share.
- A light tap when you switch tabs.

## 1.10.11 (OTA, runs on Android versionCode 16 and iOS build 20), 2 Nov 2026

- A proper phone app: Goals, Forms with every response, Time for the week and Automations are screens in the app now, not web pages. Approvals has its own screen with a back button.
- Every screen you open has a back button and a large title, and Today when you opened it from a notification, so you never get stuck.
- Five tabs: Today, Inbox, Chat, Tasks and More. Activity is the bell on Today.
- More shows the pages the app has first. The few that still live on the web sit together under On the web, open inside the app already signed in, and Done brings you back.
- Settings is just settings now. Files, Tools, Social, Docs, Meetings, Portfolio, Contacts and Agent runs are in More.

## 1.10.10 (OTA, runs on Android versionCode 16 and iOS build 20), 2 Nov 2026

- More: every section of your workspace as a grid with counts, the same menu as the web. Tap a section to open its pages, here in the app where they exist, else the web page signed in. Hide sections you don't use and reset any time.
- Deals on the phone: your pipeline by stage with totals and forecast, search, and each deal's detail with Move to another stage.
- Expenses on the phone: your expenses and the ones waiting for your approval. Add a receipt from your files and the supplier, total and GST fill in by themselves, then submit it.
- Fix: opening the app from a notification in the background no longer counts as an early crash.

## 1.10.9 (OTA, runs on Android versionCode 16 and iOS build 20), 1 Nov 2026

- Files on the phone: Team, Mine, Shared, Starred, Recent and Trash, with folders, upload, versions, preview, move,
  star and restore. The Brand library is there too, and only admins can edit its tags.
- Search everything from one place, with chips to narrow it to mail, contacts, files, docs, tasks and more.
- Docs open in a clean reader on the phone, with comments and share links.
- Contacts on the phone: search, open a contact, tap Get directions to open your maps app, and see past Visits.
- Mail merge on the phone: see newsletters with their status and counts, lists and journeys, and pause, resume
  or send yourself a test where your role allows. Writing stays on the web.
- Mail archive in Settings: admins see the retention policy, legal holds, saved cases and can search archived
  mail read only. Members see the policy summary.
- Calendar and contacts sync in Settings: make an app password, see the server address and short steps for
  iPhone and Android, and revoke passwords you no longer use.
- When the app restarts to apply an update it no longer counts as a crash.

## 1.10.8 (OTA, runs on Android versionCode 16 and iOS build 20), 1 Nov 2026

- Social inbox on the phone: comments, messages and mentions from your pages in one list, the same as on the web.
  Filter by Open, Mine, Unassigned and Done, and pull down to check for new ones.
- Open a conversation to reply on the network, add a note for your team, use a saved reply, take it or hand it to
  someone (owners and admins), make a task from it, and mark it done with Undo.
- Facebook and Instagram messages show how long you have left to reply (they only take replies within 24 hours of
  the last message), and say what to do once the window has closed.
- Account health: accounts that need signing in again sit at the top of Social, Accounts with Reconnect, and each
  account says what it can do (LinkedIn is posting only).
- Today and Settings show how many conversations are open. New Social inbox command.

## 1.10.7 (OTA, runs on Android versionCode 16 and iOS build 20), 31 Oct 2026

- Inbox tabs: Primary, Updates and Promotions (or Important and Other), each with its unread count, the same as on the
  web. Tap a tab to switch; Inbox remembers the last one.
- Sort as you go: press and hold a mail, Move to a tab, and Multies does the same for that sender from now on. Undo
  is right there.
- Snoozed: see every snoozed mail and when it comes back, and swipe one to bring it back now.
- Labels: labels show on each mail; tap one to see all mail with it, or add and remove them from the long press menu.
- Mail rules on the phone: Settings, Mail. See every rule, turn one on or off, make a new one, check it on recent
  mail first, and see what each rule did. Rules that forward mail or send a reply are still made on the web.
- Copy, share and translate: press and hold a mail or a post to copy its text or link, share it or translate it.
  Press and hold a link to open, copy or share it. Mail and post text can be selected, and you see Copied when it worked.

Carries everything in 1.10.6.

## 1.10.6 (OTA, runs on Android versionCode 16 and iOS build 20), 31 Oct 2026

- After you post: you see how it went, network by network, with View in Posts and Write another. Posting no longer
  looks like nothing happened.
- Tidier screens: posts no longer slide under the Social title, and the Post button stays above the keyboard.
- Open a post: see where it went, with a link to each network. Posts are checked with Facebook when you open them,
  and one deleted there shows Removed on Facebook.
- Delete a post: it is also deleted from Facebook and LinkedIn, after you confirm.
- Quicker to reach: Today has a Social card, and Commands has New social post.

Carries everything in 1.10.5.

## 1.10.5 (OTA, runs on Android versionCode 16 and iOS build 20), 31 Oct 2026

- Social: post to your Facebook Pages, LinkedIn, Instagram and more from the phone. Settings, Social has
  Posts, New post and Accounts, the same as multies.si.
- Real reasons: when a network turns a post down, you see its own reason, with Try again, and a Reconnect button when
  signing in again is the fix.
- Clear choices: New post greys out accounts that can't take the post and says why, for example an image is needed or
  the sign in expired.
- Accounts: see each connection's health, plus TikTok and Threads. Connect opens the sign in in your
  browser.

Carries everything in 1.10.4.

## 1.10.4 (OTA, runs on Android versionCode 16 and iOS build 20), 31 Oct 2026

- Sample inbox: mail from the Multies team shows the multies.si address.

Carries everything in 1.10.3.

## 1.10.3 (OTA, runs on Android versionCode 16 and iOS build 20), 31 Oct 2026

- Tools on iPhone: the upload progress bar works again. It had stopped with an error while a file was
  sending, and a result used in another tool could show an error instead of its size.

Carries everything in 1.10.2.

## 1.10.2 (OTA, runs on Android versionCode 16 and iOS build 20), 31 Oct 2026

- Compress: pick Light, Balanced or Smallest. Each says what to expect, and scanned PDFs now shrink a
  lot more. If a level cannot make a file smaller, it says so and names the one to try.
- Every tool screen has the same frame as multies.si: All tools, the tool's icon, how many runs are
  left, and a clear note at the top when today's runs are used up, before you pick a file.
- Photos and scanned pages show as bigger pictures, so you can tell pages apart before you join them.

Carries everything in 1.10.1.

## 1.10.1 (OTA, runs on Android versionCode 16 and iOS build 20), 31 Oct 2026

- New Tools: the same design as multies.si. Search, your recent tools, and five sections: Edit PDF,
  Convert, Secure, Smart and Automate. New on the phone: add a password, stamp and number pages,
  anything to PDF, PDF to text or Excel, PDF tables to Excel, merge and clean up spreadsheets, scan to
  PDF, hide sensitive info, and OCR in Nepali, Hindi and more languages.
- One screen per tool: add files from Files, Photos (Android) or straight from an email, see only the
  options that matter, then follow Upload, Work and Done, with Cancel at any time.
- Results: see how much smaller a file got, then open it, save or share it, attach it to a new email,
  or use it in another tool.
- Runs left: Tools shows how many runs you have left today or this month and when more arrive.
- Nothing lost: a run keeps going when you leave the app, comes back when you open it again, and tries
  again by itself when your connection drops.
- Page editor, forms, compare, share links, workflows and document templates open the web page.

Carries everything in 1.9.12.

## 1.10.0 (store build: Android versionCode 16, iOS build 20), first build with native batch 1

- iPhone symbols: tabs, buttons and rows draw the phone's own SF Symbols, with the filled symbol on
  the selected tab.
- Softer bars: the tab bar and the compact title bar use the iPhone's blurred material.
- App lock with Face ID: turn it on in Settings, Security. Multies then asks for Face ID, Touch ID or
  your fingerprint when you open it and each time you come back to it. It is off until you turn it
  on.
- App icon shortcuts: press and hold the Multies icon for New task, Compose, Search and Inbox.
- After you complete a few tasks, Multies asks once whether you would like to rate it.
- The app icon badge shows what is unread, on more Android launchers too.
- Smoother gestures underneath swipes and sheets.
## 1.9.13 (OTA, runs on Android versionCode 15 and iOS build 17), 30 Oct 2026

- New Tools: the same design as multies.si. Search, your recent tools, and five sections: Edit PDF,
  Convert, Secure, Smart and Automate. New on the phone: add a password, stamp and number pages,
  anything to PDF, PDF to text or Excel, PDF tables to Excel, merge and clean up spreadsheets, scan to
  PDF, hide sensitive info, and OCR in Nepali, Hindi and more languages.
- One screen per tool: add files from Files, Photos (Android) or straight from an email, see only the
  options that matter, then follow Upload, Work and Done, with Cancel at any time.
- Results: see how much smaller a file got, then open it, save or share it, attach it to a new email,
  or use it in another tool.
- Runs left: Tools shows how many runs you have left today or this month and when more arrive.
- Nothing lost: a run keeps going when you leave the app, comes back when you open it again, and tries
  again by itself when your connection drops.
- Page editor, forms, compare, share links, workflows and document templates open the web page.

Carries everything in 1.9.12.

## 1.9.12 (OTA, runs on Android versionCode 15 and iOS build 17), 30 Oct 2026

- Tools on the phone: Settings, Tools (or Tools in the command sheet) has the same 13 document tools as
  multies.si: merge, split, rotate, compress, convert Word, Excel and PowerPoint to PDF, PDF to images,
  images to PDF, PDF to Word, redact, remove metadata, watermark, remove a password and make a scan
  searchable. Choose files from your phone, set the options, run it, then open, share or save the result.
- Tools on attachments: in an email, tap a PDF or Office attachment to run a tool on it straight away.
- Tools follow your workspace: when an admin turns Tools off, the phone says so, and your plan's limits
  show before you run anything.

Carries everything in 1.9.11.

## 1.9.11 (OTA, runs on Android versionCode 15 and iOS build 17), 30 Oct 2026

- Tappable links: web and email addresses in mail are blue and underlined, and a tap opens them in
  your browser or mail app. This also covers quoted text, task comments and drafts waiting for your
  approval.
- Long links: a very long web address shows as the site and its last parts, for example
  github.com/…/actions/runs/40926009018, and wraps between parts instead of in the middle of a word.
  A tap still opens the full address.
- Version: Settings, About shows the version of the app you are running.

Carries everything in 1.9.10 and 1.9.9.

## 1.9.10 (OTA, runs on Android versionCode 15 and iOS build 17), 29 Oct 2026

Carries everything in 1.9.9, plus:

- Links in mail are tappable: web addresses and email addresses in a message open with one tap, and
  the angle brackets around them are gone.
- Mail that only has a designed (HTML) version, like newsletters and receipts, now shows its text and
  links instead of "This message has no plain text version".

## 1.9.9 (OTA, runs on Android versionCode 15 and iOS build 17), not published yet: ships after 1.9.8 reaches all phones

Keeps Switch workspace, which reached phones with 1.9.8 on 27 Oct 2026 (see docs/OTA.md).

- Report and block: press and hold a chat message to report it or block the person. Pick a reason,
  add a note if you like, and our team reviews reports within 24 hours. In a direct message, the
  menu at the top blocks, unblocks or reports the other person.
- Blocked people: you don't see their messages anywhere in chat and they can't message you. They
  aren't told. See and unblock them in Settings, Privacy and safety.
- Chat that reads like a messenger: messages from the same person a few minutes apart sit together
  under one name, and a line marks each day.
- Smoother motion: rows ease in and out, sheets and swipes share one spring, and all of it follows
  Reduce Motion.
- Native style icons: one icon set per platform, the iOS style set on iPhone and web and Material
  Symbols Rounded on Android. The selected tab shows the filled icon.
- Today: a new home tab with unread mail, tasks due today or overdue, the next meeting, mentions and
  approvals waiting. Approvals now open from Today.
- Large titles fold into a compact bar as you scroll Mail, Tasks and Approvals. The tab bar is
  translucent with a fine edge.
- Settings rows have coloured icon tiles. Empty lists show a small drawing.
- Badges come from one server count, refreshed when you open the app, when a notification arrives
  and every minute while the app is open.
- Quick add: type "Call Ana tomorrow 3pm @ana #ops !high" and the date, person, project and
  priority are set, with chips that show what was understood.
- Mail threads: earlier messages fold to one line each, quoted text hides behind Show quoted
  text, and a bar at the bottom has Reply, Reply all, Forward and Mark unread. Messages written by
  an agent always stay open.
- Task details: status as a switch along the top, priority, due date and assignee as rows with
  coloured icons that open a picker, notes and subtasks in grouped cards. Ticking a subtask gives a
  small pop and a tap you can feel. Comments read like a conversation.
- Meetings are grouped by day with a Today marker, each with a colour bar, the time on the left and
  quick Join and Copy guest link buttons.
- Search: a bigger search field, your recent searches, and results grouped into tasks and mail.
- Sign in has a cleaner layout with the Terms and Acceptable use policy links right above the
  buttons. Two step sign in matches it.
- Notification settings, Blocked people and People use grouped lists like the phone's own
  Settings.

## 1.9.8 (OTA, runs on Android versionCode 15 and iOS build 17), 26 October 2026

- Switch workspace: if you belong to more than one workspace, Settings, Workspace lists them all and
  a tap opens another one on this phone. Your other devices stay where they are.
- Stay signed in: when the connection drops or the server is slow, you stay signed in. The app
  only signs you out when your session has really ended, and it renews the session quietly first.
- Swipes you choose: short and long swipes on mail and tasks, left and right, set in Settings,
  Swipe actions. A long swipe past two thirds of the row does the second action. Task rows swipe too.
- Haptics: a light tick when a swipe crosses its point, a tap when an action lands, and a buzz on
  errors. Turn them off in Settings; they follow Reduce Motion.
- Works offline: edits you make offline wait on the phone and sync in order when you reconnect.
  A pill shows how many changes are waiting.
- Faster feel: new tasks show at once while they save, and loading screens match the rows they replace.
- Undo for completing, deleting and moving tasks.
- Badges: the Tasks tab shows work due today, and the app icon shows your unread count.
- Shipped over the air (no store build): Settings reads Multies 1.9.8 (OTA).

What to test: turn on airplane mode, complete two tasks, then turn it off and watch the pill clear.
In Settings, Swipe actions, set a long left swipe on mail to Delete and try it. Complete a task and tap Undo.

## 1.9.7 (OTA, runs on Android versionCode 15 and iOS build 17), 26 October 2026

- Activity: a new tab for mentions, assignments, review requests and the rest, with Inbox, Later
  and Done. Swipe right when you've dealt with one, swipe left to snooze it until later today,
  tomorrow or next week, and tap to open it. The tab shows how many are unread.
- Quick actions: hold a task to change its status, assignee, priority, label or due date. Hold an
  email to reply, archive, snooze, star, mark it read or unread, or move it to trash.
- Swipe on mail: swipe right to archive and left to snooze. Undo is there for a few seconds.
- Commands: the new command button in Mail, Tasks and Activity (or a long press on any tab) opens
  one list of places and actions. Type to find one.
- Agent runs: a running run now has a Cancel run button, with a check first.
- Shipped over the air (no store build): Settings reads Multies 1.9.7 (OTA).

What to test: hold an email and try Snooze, Tomorrow. Swipe another email right, then tap Undo.
Open Activity, swipe a notification right, then check it under Done. Hold a task and set its
priority to Urgent. Long press the Tasks tab and type "meet".

## 1.9.6 (OTA, runs on Android versionCode 15 and iOS build 17), 26 October 2026

- What's new: after an update this sheet shows once, with what changed in the version you just
  got. It reads from this changelog.
- Updates in the background: Multies now also looks for an update when you come back to it, not
  only when it starts, at most every 30 minutes. An update still installs on the next start, so
  nothing reloads while you work. An important fix can install at once, with a short notice first.
- Check for updates: Settings, About shows the version, the update and channel it runs, and a
  Check for updates button with a Restart to update button once one is ready.
- Keeping up to date: if a store build ever becomes too old to work with Multies, the app says so
  and opens the App Store or Google Play for you.
- Shipped over the air (no store build): Settings reads Multies 1.9.6 (OTA).

What to test: open Settings and tap Check for updates; it should say Multies is up to date. Leave
the app for a minute, come back, and check nothing reloads. After the next update, the What's new
sheet appears once on the first start and not again.

## 1.9.5 (OTA, runs on Android versionCode 15 and iOS build 17), 26 October 2026

- Agent runs: Settings, Agent runs lists what AI agent members have run, newest first, with a
  status chip (queued, running, succeeded, failed, cancelled), the agent, the task, when it
  started and how long it took. Filter by status and pull to refresh. Tap a run for each step in
  order and the result. A task's own runs show on the task screen. Read only.
- Checklists: hold the grip on the right of an item and drag it into place. The new order shows
  at once and goes back with a short message if it can't be saved. VoiceOver and TalkBack users
  get Move up and Move down actions on each item.
- Shipped over the air (no store build): Settings reads Multies 1.9.5 (OTA).

What to test: open Settings, Agent runs, try the Failed filter and open a run. Then open a task
with a checklist, hold an item's grip, drag it down two rows and let go; reopen the task to check
the order stuck.

## 1.9.3 (Android versionCode 15, iOS build 17), 26 October 2026

- Over the air updates: the app now checks for an update each time it starts and uses it from the
  next start, so most fixes reach phones without a store build (EAS Update, channel production;
  see docs/OTA.md). Settings shows when an update is running. Nothing else changed from build 16.

What to test: open Settings and check the version line at the bottom reads Multies 1.9.3 (17) on
iPhone or 1.9.3 (15) on Android. After an update is announced, close the app fully, open it twice,
and check the line shows the new version with (OTA).

## 1.9.3 (Android versionCode 14, iOS build 16), 26 October 2026

- Checklists inside a task: the task shows "3 of 5 done" with a progress bar. Tap an item to tick
  it, add items at the bottom, and long press an item (or tap its dots) to rename, move or delete
  it. Changes show at once and come back if they can't be saved. Task rows show checklist progress.
- A search box at the top of Tasks takes the same searches as the web app, for example
  assignee:me due:<7d label:bug status:doing, with tappable starters. If a search can't be read,
  the box says which part to fix. The phone remembers your last search.

What to test: open a task with a checklist, tick an item and check the count on the Tasks list.
Then search label:bug, tap Mine, and try a typo like foo:bar to see the message.

## 1.9.2 (Android versionCode 13, iOS build 15), 25 October 2026

- A push saying someone mentioned you on an email thread now opens that mail thread (the server
  sends the newest message in the thread). If the push has no message, it opens Notifications.

What to test: ask a teammate to mention you in the team notes of a shared inbox thread, then tap
the push. The thread should open on its newest message.

## 1.9.1 (Android versionCode 12, iOS build 14), 25 October 2026

- Sign in now opens the Multies sign in page at multies.au.auth0.com (the Multies tenant in
  Australia) instead of the old development host. Same account: people sign in with the same email
  (password accounts set a new password with Forgot password, or use a one time code); the server
  links the sign in to the existing Multies account by verified email. Older builds keep working.
- Compose asks gently before sending mail with no subject: "Add a subject? Mail without one is more
  likely to go to spam." with Add subject (puts the cursor in Subject) and Send anyway. It never
  blocks the send.

## 1.9.0 (Android versionCode 11, iOS build 13), 25 October 2026

- Email addresses from inside the app (Settings, Email addresses). Three ways, the same as the web:
  connect an existing mailbox (Gmail, Google Workspace, Outlook.com, Microsoft 365, Yahoo, iCloud,
  Zoho, Fastmail, GMX or any IMAP and SMTP server: pick the provider or let the address pick it,
  paste an app password, Test and save; the server signs in before saving and answers in plain words
  which step failed), take a free name@mail.multies.si address (prefilled suggestion, the server's
  own words for a taken or kept name and its limits), or add your own domain on the web. Connected
  accounts show status and last sync with Sync now, Reconnect (new password only) and Remove (deletes
  the stored password). Calls /api/connections and /api/free-address with the app's own session; no
  server change. Compose with no address now offers "Add an email address" instead of "Add one on
  the web first".
- The app talks to https://multies.si (was the workers.dev host); development builds use
  https://preview.multies.si. Every link the app opens is on multies.si.
- The iOS privacy manifest is checked in the prebuild output (ios/Multies/PrivacyInfo.xcprivacy).
- Store answers in the repo match what was entered on 25 Oct 2026: Play data safety now lists Files and docs (chat attachments) and Diagnostics; App Store Diagnostics is Linked to the user, and the privacy manifest (app.json and store/ios/PrivacyInfo.xcprivacy) says so too. Play's content rating came out IARC 12+, and its delete data URL is the privacy policy for now.
- Undo send: Send closes Compose and holds the message for 5, 10, 20 or 30 seconds (default 10).
  A bar above the tabs counts down with Undo and Send now; Undo reopens Compose exactly as it was
  (recipients, subject, body, the reply it belongs to). A failed send reopens it too. VoiceOver and
  TalkBack hear the hold once. The choice is in Settings, This phone, and is saved on the phone. No
  server change; the same timing core as the web app (docs/undo-send.md).

## 1.8.1 (Android versionCode 10, iOS build 10), 24 October 2026

- App id is now au.fintex.multies for the iOS bundle id and the Android package (was au.mymail.app,
  never uploaded to either store). Rebuilt and re-signed with the same Fintex upload key; the version
  stays 1.8.1 (10). The sign in callback is unchanged (mymail://auth/callback), so Auth0 needs no change.
- Store publishing prep for Fintex Australia Pty Ltd, following the Fintex publishing playbook.
- Android: target SDK 36, compile SDK 37 (needed by the AndroidX libraries in Expo SDK 58).
- Android: new upload key for Fintex (Play App Signing). The round 9 key was never uploaded and is retired.
- Android: blocked permissions the app does not use (biometric and fingerprint, launcher badge
  permissions, the install referrer service, location, camera, storage, audio, overlay,
  foreground service). Final list in store/google/permissions.md.
- iOS: `ITSAppUsesNonExemptEncryption` false in Info.plist as well as `ios.config`.
- Privacy, terms, support and account deletion pages written as Fintex and published.
- The app's Privacy and Terms links open the Fintex pages.
- store/ folder split into apple/ and google/ answers; new docs: RELEASES, STORE, SECURITY,
  RUNBOOK, TEST_PLAN; TestFlight workflow in ci/github/.

## 1.8.0 (versionCode 9, build 9)

- People screen (Settings, People): people and their roles, AI agents with a badge, title and bio.

## 1.7.0 (versionCode 8, build 8)

- Sign in and sign up on the Multies sign in page in the system browser (PKCE), session traded at
  /api/auth/mobile/exchange. The app talks to https://multies.si by default.

## 1.6.0 (versionCode 7, build 7)

- Renamed to Multies; release docs name Multies.
