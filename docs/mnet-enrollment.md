# Mnet enrollment: adding a device to a workspace's network

This describes the Multies side of joining a device to a workspace's Mnet network.
It builds on the device-list bridge in `docs/mnet-device-list-bridge.md` and needs
the same switch, `MNET_DEVICE_BRIDGE`. Mnet control (the Mnet server) finishes
every join. A browser never receives an enrollment credential, and a phone never
holds a Multies credential.

## Settings

- `MNET_SERVICE_SECRET` is a random secret of at least 32 characters, shared with
  Mnet control (its `MNET_MULTIES_SECRET`). Keep it a secret, never a var. Without
  it, or when it is shorter than 32 characters, every `/api/mnet/service/*` route
  answers 404, `POST /api/mnet/add-codes` answers 404 and a sign in link that asks
  to enroll is refused. The desktop device list keeps working.
- `MNET_CONTROL_URL` is Mnet control's https base URL. Multies reads device online
  state from it and sends removal notices to it. Without it new joins, add codes
  and the Devices page are refused like without the secret. Devices that joined
  earlier keep working and can still be removed, and control's own check about once
  a minute still removes devices.
- Mnet is offered to chosen workspaces only, through the workspace scoped feature
  flag `mnetEnroll` ("Mnet: add devices" in the operator console). It is off for
  every workspace unless `MNET_ENROLL` is set, and operators turn it on for one
  workspace at a time. It changes without a deploy.
- Adding devices in a workspace needs all of it: `MNET_DEVICE_BRIDGE`, the secret,
  the control URL and the flag for that workspace. Signed in pages get `mnetEnroll`
  for their current workspace (only the boolean, never the secret or the address).
  The Devices menu entry, the Devices page, its command and Add a device follow it,
  not the bridge switch alone, because production has the bridge on for the older
  desktop list.
- Both names count toward the Worker's limit of 128 text bindings.

## Database

Migration `0214_mnet_enrollment` adds the columns `capability` (default `list`) and
`device_name` to `mnet_devices` and the tables `mnet_enrollments` and
`mnet_add_codes`. Migration `0215_mnet_control_state` adds the table
`mnet_control_state`. They follow the live release's `0209` to `0213`. Both only
add tables, indexes and columns (a new column is nullable or has a default), so the
release that is running keeps working once they are applied and before the new code
is live. `tests/mnet-migration-upgrade.test.ts` upgrades a database with that
release's data in it and checks this.

Migration `0216_mnet_permissions` adds who can use a device: the tables
`mnet_grants`, `mnet_policies` and `mnet_sessions`, and six columns on
`mnet_enrollments`. It gives every active device the grant "my devices: Control",
which is what its owner could already do, and marks every existing join as
confirmed. It only adds, so the running release keeps working. A device that the
running release enrolls between the migration and the deploy has no grant; the
first `service/check` after the deploy settles it: the same grant, or, when that
device was joining again, what it shared before. A device whose owner had changed its
sharing never gets the default back this way. See "Who can use a device".

## Two ways in

**From the phone.** The app opens `/mnet/authorize` with `platform=android`,
`capability=enroll`, an optional `deviceName` and the return address
`mnet://multies/callback`. Android accepts only that exact address and only the
enroll capability. Desktop keeps its loopback rule and may also ask to enroll.
The person allows on the Multies page (the device name can be edited there).
Only workspaces with Mnet turned on are offered. With one, it is shown without a
chooser. With several, the current workspace comes first but nothing is chosen
unless this person last joined this same device to one of them (the server answers
it as `suggestedWorkspaceId`, from this person's own enrollments only); otherwise
Allow waits until the person picks one, so one quick tap never joins the wrong
company's network.
Multies returns `mnet://multies/callback?state=..&workspaceId=..&code=..`. The app
gives the code to Mnet control, which proves the device holds its key and calls
`POST /api/mnet/service/exchange` with the code, the PKCE verifier and the exact
binding. `/api/mnet/token` refuses an approval made to enroll, so such a code can
never become a device-list credential.

On Android any app may register the `mnet` scheme, so the Multies pages open Mnet
there by an `intent://multies/...#Intent;scheme=mnet;package=au.fintex.mnet;end`
link that only Mnet's own package can receive. The query (state, workspace id,
code) is carried over exactly as the server encoded it. The add pages also give
`S.browser_fallback_url` with the Google Play link, for a phone without Mnet. Other
browsers keep the plain `mnet://` link. The server's return address binding is
unchanged: the server still answers with `mnet://multies/callback`.

**From Multies on a computer.** A signed in member calls
`POST /api/mnet/add-codes` with a workspace id and gets a code that works once for
five minutes, plus the page address `/mnet/add?c=<code>` for a QR code. Only the
code's hash is stored. A person may hold at most 10 unused codes at once. Mnet
control redeems the code with `POST /api/mnet/service/redeem`.

## Enrollments

An enrollment is a row in `mnet_enrollments`. It is not tied to a browser session.
It records the person, the workspace, the exact membership row it was made with,
the device key thumbprint, the device name and the platform. A person may have at
most 50 active devices in one workspace. Enrolling the same key again in the same
workspace marks the old row removed (`removed_by` is `replaced`) and adds a new
one. Control is not told about a replaced row, because it is registering that key
again in the same call. Joining again is the same device: its grants, the grants of
other devices that name it, its history, its place in the order of the person's
devices and its counters move to the new row, in the same unit as the join. So do its
own grants when it comes back after leaving by itself (below). When somebody else joins
with that key, nothing moves.

A device is allowed while its enrollment is active, the account is not banned and
has a verified email, the workspace is not a demo and not suspended, and the same
membership row still exists for a human member who is not disabled. A browser
session is not needed. The session and its sign in method are checked when the
person approves or makes an add code.

A member whose workspace role is `guest` is refused: guests cannot approve a
device to join, make add codes, finish a join or see the workspace's devices, and
a member made a guest loses their devices at control's next check. The same
statements that check eligibility check the role. The older desktop device list
keeps its rules, so a guest can still use it.

## Service routes (Mnet control only)

All use `Authorization: Bearer <MNET_SERVICE_SECRET>`, compared in constant time
on SHA-256 digests of both sides. They refuse a Cookie or Origin header, read at
most 8192 bytes (65536 for check and left, 16384 for device), refuse unknown fields and duplicate
JSON keys, and never set a cookie.

- `POST /api/mnet/service/exchange` finishes a join from an enroll approval.
- `POST /api/mnet/service/redeem` finishes a join from an add code.
- Both answer `{enrollmentId, userId, userName, workspaceId, workspaceName,
  deviceKey, deviceName, platform, role}` or 403 with a plain sentence.
- `POST /api/mnet/service/check` takes up to 200 enrollment ids and answers one
  result per distinct id. Unknown ids are not allowed. An allowed device also has
  `sharing`: what it shares, described below. Being allowed and the sharing are read
  in one statement. The largest possible answer (200 devices with 50 grants and 50
  Always allow entries each) is about 1.5 million characters. A usual device costs
  about 10 rows read.
- `POST /api/mnet/service/device` is one device acting for itself, described below.
- `POST /api/mnet/service/left` takes up to 200 ids of devices that left on the
  Mnet side, marks them removed (`removed_by` is `device`) and answers
  `{removed: n}`. It never calls control back.

A call with the right secret is not counted against the per address limit,
because control makes every call from one address. It has one of two budgets.
Joins (`exchange` and `redeem`) share 300 a minute: anyone who reaches control can
start one, even with a made-up code, so they must never use up the 600 a minute
that `check`, `left` and `state` share. Devices acting for themselves
(`service/device`) have a third budget of 300 a minute, so however much they ask, the
minute check and joins go on. One workspace's devices may use 180 of them, counted in
the isolate that answers; control itself allows a workspace 120 a minute and 45 at once. All ride existing rate limit scopes under their own keys (`app` and `api`), so production counts them in its edge rate limit
bindings. A call without the right secret is counted per address (20 a minute) in
the memory of the isolate that answers it, so it writes nothing to the database,
and is answered 401. Service calls skip the browser CSRF check (they refuse any Cookie
or Origin themselves) and do not empty the per isolate workspace caches that a
write without a session normally empties.

A refused exchange or redeem answers 403, a malformed request 400. A database
failure during either answers 503, so control says "try again". A failure before
or inside the join itself consumes nothing, so the same code still works. In the
rare case that the join was stored and only the read back or the audit row
failed, the code is used and an enrollment exists that control never registered;
joining the same device again with a fresh code replaces that row. 404 means only
that the feature is off or the secret is unset, because control reads 404 as
"Multies cannot be reached". `check` answers each distinct id once, so control
matches results by id, not by position. Enrollment ids look like `enr_` followed
by 16 lowercase letters and digits. User and workspace ids are `usr_` and `org_`
ids. All of them match `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`. Approval and add
codes are 43 characters of base64url.

## Who can use a device

Every device has its own list of who may do what, its grants. Nothing else gives
access, and being an owner or admin of the workspace is never looked at.

- A level is `none`, `see` (it is in their list), `view` (watch the screen) or
  `control` (watch, tap and type).
- A grant names `mine` (all the owner's devices), `device` (one of them), `person`
  (a member of the workspace other than the owner) or `everyone` (the workspace). A
  device has at most 50.
- A new device starts with `mine` at `control`. When the workspace's rule for new
  devices is See, it also has `everyone` at `see`.
- Mnet can't show an iPhone's screen yet, so the Devices page never shows an iPhone
  above See. The grant itself is stored as given and Mnet applies the same cap.
- A grant counts only while its target is live, and every read checks that in the
  same statement: the person is an eligible member, through a membership that is not
  newer than the grant, or the device is an active device of the same owner. So a
  person who is removed loses access even if the clean-up fails, and starts with
  nothing if they are invited again. The hooks that end access also delete such grants.
  When a device leaves, is removed or ends with its owner's membership, what was shared
  with it is deleted, and so is what it shared, except when it left by itself: then its
  own grants stay with it, counted nowhere, so that it comes back as it was. They go when
  its owner's membership ends. A stored kind or level this release does not know counts
  as no grant.
- A device that comes back with the same key after leaving by itself, through the same
  membership, gets its own grants back and no defaults. When its owner had taken them all
  away (its `sharing_rev` is above the first), it comes back with none. One nobody had
  changed comes back with the defaults it had. A device a person removed starts anew with
  the defaults.
- Two people changing the same device at once both count. Each change is one unit:
  the permission check, the new `sharing_rev` and the grant.

**Always allow** lets someone connect with nobody at the device. It is turned on at
the device, once its owner has confirmed with a fingerprint, face or PIN, and is
stored there. Multies holds a copy (`always_copy`) that is only for showing and never
lets anyone in. Multies can only stop it: `always_stop` goes up by one, the copy goes, and the device drops its
entries when it sees the higher number. A copy the device made before it saw the stop
is ignored. The copy never shows more than the grants still allow. When an admin
turns Always allow off for the workspace, that counts as a stop on every device in
it, so a device that was offline the whole time still drops its entries if it is
allowed again later.

**A new device** waits to be confirmed while `join_seen_at` is null. A QR code lets a
device join without signing in on it, so until it is confirmed it gets no history, no
notices and no keys of the other devices, it can confirm or remove nothing, and it can
raise one notice a day for its owner. It may be used as a viewer, and it can change its
own sharing.

- It stays that way whatever happens to the other devices. It is confirmed by a
  confirmed device that joined before it, or by the owner in Multies ("It was me"),
  which always works, also while Mnet is turned off for the workspace.
- It waits for nobody when its owner has no other active device in that workspace as it
  joins. This is decided: the first device of a person in a workspace is trusted at once.
  So whatever device joins first, with an add code or an approval, is the trusted one,
  and the owner's next device waits for it. An add code that leaks before the owner's
  first device joins makes the intruder that device. The owner is told, as for every new
  device, and can remove it on the Devices page.
- The same key coming back, after leaving by itself or joining again, is the same
  device: confirmed or not as it was, in its old place among the owner's devices. One
  that a person removed starts anew.
- Only a confirmed device may confirm or remove ("It wasn't me") another, and only one
  that joined after it. Anything else is done in Multies.

The owner gets a notification for each new device.

**History** is in `mnet_sessions`, reported by the device that was used, and kept 90
days, as are the notifications about it. The hourly clean-up in
`services/maintenance.ts` removes older rows 1,000 at a time until it has caught up, at
most 20,000 in one run. Only the owner of the device reads its history. The row id is
the device's enrollment id, a dot and the session id the device chose, so nobody else can
take a session id first. A session someone controlled at any time says Control. A session
the device never ended is closed as `lost` when the next one starts. When a person
deletes their account their name goes from other people's history and from the
notifications about it, which then say "Former member".

**Limits on sessions**, far above real use, so that no device can fill the database the
whole product shares: 120 an hour for one device, 500 a day for one person's devices in a
workspace, and for a workspace 5,000 a day or 25 for each of its active devices, whichever
is more (429 `mnet_capacity`). A device that waits to be confirmed has a day of its own
instead, 20 sessions, counted by its key, and uses none of its owner's or the workspace's,
so a device nobody confirmed can never silence the others. The daily counts are rows in
`api_rate_limits` and start again 24 hours after their first session. The workspace's
active devices are counted only on a day that has already passed 5,000. The device keeps a
refused report and sends it again later. When a limit refuses a session opened without
asking, the owner still gets a notice (below).

**What it costs.** `tests/mnet-permissions-cost-d1.test.ts` measures the rows D1 reads
and fails when they grow. In a workspace of 3,000 people and 2,000 devices, with 20,000
sessions on the asking device, `get` reads about 1,100 rows, any other op fewer than 200,
and the Devices page about 1,800. History and notices come newest first from an index.
The page's list takes the person's own devices, what is shared with them and, for owners
and admins, others until there are enough to show 100, instead of going through the
workspace. A `session_start` on a day past 5,000 reads about 2,200, because it counts the
workspace's active devices. The list of people reads every member, about 9,000 rows at
3,000 people, because no index keeps a workspace's members in name order; it is then kept
for a minute in that isolate, and the next lists and searches read about 6 rows. Past
10,000 people only the first page is kept, and each search reads every member again
(about 2 rows each). Only an index in name order, on a copy of each member's name kept in
`members`, would let the first page be read alone.

### What control gets

`sharing` in `service/check`, and `POST {MNET_CONTROL_URL}/api/multies/sharing` with
`{"enrollments":[{"id":"..","sharing":{..}}]}` after every change (best effort, 3
second limit, in parts of at most about 200,000 characters). Control ignores a `rev` lower
than the one it holds, and the minute check is the backstop.

```json
{"rev":3,"deviceName":"Bidur's Galaxy S23","grants":[{"kind":"mine","id":"","level":"control"}],
 "alwaysAllowed":true,"alwaysStop":0,
 "always":[{"kind":"person","id":"usr_..","level":"view","until":1797500000000}],"paused":false}
```

`rev` goes up with every change of the grants, the name or the stop. It does not go
up when only the copy of Always allow changes, when the workspace allows Always allow
again, or when a device is confirmed in Multies. Those are sent all the same, so control
must take a sharing whose `rev` equals the one it holds, and forget what it last answered
that device.

### `POST /api/mnet/service/device`

`{"enrollmentId":"..","op":".."}` and the fields of the op. It acts for that device
only, and answers the whole device view. 403 means the device is not active or not
allowed to do this; 400 a malformed op or a target that cannot have access; 409
`mnet_limit` a 51st grant; 429 `mnet_capacity` a limit on sessions (the device reports it
again later); 503 a database failure.

| op | fields |
| --- | --- |
| `get` | |
| `grant` | `kind`, `targetId`, `level` (`none` removes) |
| `rename` | `deviceName` |
| `always` | `always` (`[{kind, targetId, level, until}]`), `paused`, `stopSeen` |
| `session_start` | `sessionId`, `viewerEnrollmentId`, `level`, `unattended` |
| `session_level` | `sessionId`, `level` |
| `session_end` | `sessionId`, `endedBy` |
| `seen` | `sessions`, `joins` (all of them are marked, or none) |
| `remove` | `enrollmentId2` (a device of the same owner that joined later) |

In `always`, a person needs an `until` at most 90 days away. The end of that day is
accepted wherever the device is, so up to 91 days and 2 hours from now. Entries whose
time is over are dropped. `session_level` and `session_end` for a session the device
did not report change nothing and answer 200, so a retry is always safe. The viewer of a
`session_start` may have been removed or have left since, up to 90 days ago, so that a
visit which ended that way is not missing from the history. It must have been in the same
workspace. This is decided: a late report may name a former member, in the owner's
history and notices. Only the device that was used reports, through its own enrollment,
so only a device of the owner can name anyone in the owner's history.

The view is `{device, grants, people, devices, policy, alwaysStop, history,
notices}`. Multies knows a device's key only as `deviceKey`, the SHA-256 of it, so
`devices` carry `deviceKey` and control turns that into the key the app needs. For a
new device that is not confirmed, `history`, `notices` and every `deviceKey` are left
out. A device is not told about a session it opened itself and cannot mark it as
seen. At most 500 people are listed: in a bigger workspace some 500 of them, not the
first by name, because finding those reads every member and every op answers the view.
Control and the apps have no field for "more" yet. Every op answers the whole view,
because the app replaces its view with each answer; `people` may be up to a minute old
except after `get`. It only names people to choose from: giving access checks the person
again.

### Notifications

A new device (`security.mnet_joined`) and a session opened without asking
(`security.mnet_opened`) each make a Multies notification for the owner, except that a
device that still waits to be confirmed makes one a day. When a limit refuses a session
opened without asking, the owner still gets one notice a day for that device: "Bidur's PC
was opened without asking more often than Mnet can record today" (also
`security.mnet_opened`). They are account safety notices,
so they cannot be turned off, and they open the device on the Devices page (`/app/devices?device=<id>`). The same session reported twice makes one.

### Export and deletion

A workspace export holds the workspace's rules, and the devices, grants and history of
the person who exports. It does not hold a teammate's, because owners and admins may
not read those; a person gets their own with their own data export. That one also lists
when they opened other people's devices and how far, without saying whose or which.
Deleting a workspace or a person deletes their grants and history. Removing a device
deletes its grants; its history stays with its owner until it is 90 days old. A device
that left by itself keeps its own grants for when it comes back; they are in its owner's
export, and they go when the owner's membership ends.

## Mnet control's stored state

Mnet control's free host loses its files whenever it restarts or sleeps, so control
keeps its registry in Multies, in the table `mnet_control_state`. Each row is one
stored generation of one control deployment (its scope, a host name). The `data`
column is ciphertext: control encrypts it with a key only control holds, and
Multies never decodes, parses or logs it. The table is not tied to any user or
workspace, so workspace export, workspace deletion and the privacy flows leave it
alone.

- `GET /api/mnet/service/state?scope=S` answers the newest blob as `text/plain`
  with `X-Mnet-State-Exists`, `-Generation`, `-Epoch`, `-Write-Id` and `-Sha256`.
  With no row it answers `X-Mnet-State-Exists: false`, unless an active
  enrollment exists, which answers 409 `state_missing` (control lost a registry it
  must have had). The request header `X-Mnet-State-Init: force` turns that into
  the empty answer. Force never replaces a stored state.
- `PUT /api/mnet/service/state?scope=S` stores a new generation. It reads the raw
  body (at most 900,000 bytes, 413 above), checks its form and its SHA-256 header,
  then applies the contract's rules: a retry of the stored write answers 200
  again; a lower epoch answers 409 `state_superseded`; a different base or epoch
  answers 412 `state_conflict`; otherwise it stores base plus one. The store is a
  single `INSERT .. SELECT .. WHERE` that checks the head again, so of two
  concurrent writes on one base exactly one is stored. At most four scopes may
  hold state (409 `state_scope_limit`).
- After each stored write Multies keeps the newest 5 generations and the newest
  generation of each of the last 7 UTC days, and deletes the rest. An accepted
  write therefore writes about 4 rows (one insert and one pruned row, each for
  the table and its primary key index). The newest row is never deleted.

**Restoring a kept generation.** Stop control first. Copy the kept row to a new
row with the same scope, generation one above the current newest, epoch one
above the current newest epoch, a fresh 22 character `write_id`, and the same
`writer`, `sha256`, `size` and `data`. Control seals the generation into each blob
and refuses a blob whose sealed generation differs from the generation Multies
reports, so start control once with `MNET_STATE_ACCEPT_GENERATION` set to the kept
row's original generation (the one sealed inside the copied blob). Remove that
setting again once control is ready. Never delete the newest row of a scope, and
never edit `data`.

## Waking control

There is no scheduled keep-alive anywhere. When someone opens the Allow page with
`capability=enroll`, or makes an add code, Multies sends `GET {MNET_CONTROL_URL}/healthz`
without the secret, after the response where the runtime allows it, with a 5
second limit, not following redirects, at most once a minute per isolate. Its
result is ignored and its failure changes no answer.

## Workspaces with Mnet turned on

The server checks the flag, not only the pages. For a workspace that is off, the
Allow page offers no such workspace (a person with none sees "This account isn't in a
workspace that can use Mnet."), and preparing or allowing an enroll approval, making
an add code, `service/exchange`, `service/redeem` and the Devices list all answer
403 with the error code `mnet_workspace_off` and the sentence "Mnet is not turned on
for this workspace." The flag is read from the operator overrides (each isolate
keeps them for 60 seconds). If they cannot be read, joining answers 503 with the
error code `mnet_unavailable` and nothing is decided on an old value. Control shows
the sentence for the first and says "try again" for the second.

Devices that already joined never depend on the flag: `service/check`, `left`, the
stored state and removing a device do not read it. Turning a workspace off stops
new joins and hides the Devices page; devices that joined keep working until they
are removed, so a flag problem can never remove everyone's devices.

To end every device of a workspace deliberately, remove them while the flag is still
on (Devices, then Remove on each device, as an owner or admin), or run this against
the database. Control drops them at its next check, within about a minute:

```bash
npx wrangler d1 execute mymail-au --remote --command "UPDATE mnet_enrollments SET status = 'removed', removed_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000, removed_by = 'operator' WHERE workspace_id = '<workspace id>' AND status = 'active'"
```

Only operators change the flag, in the operator console (Operations admin or Owner
for one workspace, Owner for everyone). A workspace's own owner or admin cannot.
The database route above writes no audit row and sends control no notice; control
drops the devices at its next check.

## Devices page API (browser session)

Calls that carry a Multies session are limited per person, so many people behind one
office address can each join: 20 a minute for the Allow page steps, approved devices
and add codes, and 300 a minute for the Devices page. Calls without a session stay
limited per address.

- `GET /api/mnet/workspace-devices?workspaceId=..` lists devices: `{devices: [{id,
  deviceName, platform, userId, userName, mine, online, lastSeen, shared, access |
  sharing, unconfirmedSince}], canRemoveAll, truncated}`. At most 100 are listed, own
  ones first. `lastSeen` is an ISO time or null. Online state comes from control's
  `GET /api/multies/presence`, asked with a 2.5 second limit.
  - A person's own devices have `sharing` (`{rev, grants, always, paused}`, with
    names), and `unconfirmedSince` when the device is new and not confirmed.
  - Someone else's device has `access`, what it lets the caller do, and is listed when
    that is at least `see`. A person does not need a device of their own for this.
  - Owners and admins also get the rest with `shared` false, `access` `none` and no
    online state: the name, the owner and the kind, to remove them.
  - If control answers well, a device it does not hold that joined more than five
    minutes ago has left. Multies marks it removed and leaves it out. A newer
    device stays and shows as offline.
  - If control cannot be reached, is slow, or answers anything but a well formed
    200, every device is listed with `online` null and nothing is removed.
- `DELETE /api/mnet/enrollments/:id` removes a device. Anyone may remove their
  own, even after leaving the workspace. A current owner or admin of that same
  workspace may remove anyone's. Control is told at once.

A device's own routes. Only its owner; an owner or admin of the workspace gets the same
403 as anyone else.

- `PUT /api/mnet/enrollments/:id/grants` `{kind, targetId, level}` answers the new
  `sharing`. `targetId` is empty for `mine` and `everyone`.
- `PATCH /api/mnet/enrollments/:id` `{deviceName}`.
- `POST /api/mnet/enrollments/:id/stop-always` stops Always allow on the whole device.
- `POST /api/mnet/enrollments/:id/confirm` is "It was me" for a new device.
- `GET /api/mnet/enrollments/:id/sessions` is its history, the newest 100.

The workspace's:

- `GET /api/mnet/people?workspaceId=..&q=..` is the members who can be given access,
  never the caller: `{people: [{id, name}], more}`, the first 500 by name, with `more`
  true when there are others. `q` (optional, once, at most 100 characters) finds people
  whose name holds it, as written: `%` and `_` are not wildcards. The Devices page searches
  with it only when told there are more.
- `GET` and `PUT /api/mnet/policy?workspaceId=..` `{alwaysAllowed, fresh}`. Members
  read, owners and admins write.

These need Mnet turned on for the workspace, except taking a grant away, stopping
Always allow and confirming a device, which always work.

## When access ends

Multies marks the person's active enrollments removed, writes one audit row per
workspace, and tells control `POST /api/multies/revoked` when:

- someone is removed from a workspace, leaves it, or is offboarded,
- SCIM deactivates or deletes a member,
- an operator or the automatic spam rule suspends a workspace,
- an operator bans someone, through the console, the admin ban endpoint or a
  content report,
- a workspace is deleted, or a person deletes their account.

These hooks never throw, so they cannot fail the action they follow. The notice
has a 3 second limit and failures are only logged. On Workers the device removal
route sends it after the response; the other hooks wait for it. Anything these
hooks miss, such as a change made directly in the database, is caught by
control's check about once a minute, which uses the same live rules.

## Audit

`mnet.enrollment_created`, `mnet.enrollment_removed`, `mnet.enrollment_left`,
`mnet.enrollments_ended`, `mnet.add_code_created`, `mnet.grant_changed`,
`mnet.device_renamed`, `mnet.always_stopped`, `mnet.device_confirmed` and
`mnet.policy_changed`. They carry ids, the platform and how the device joined, never a
person's or a device's name. Owners and admins can read the audit log and may not learn
whom a teammate shares with, so `mnet.grant_changed` carries only the device's
enrollment id and whether it was done in Multies or at the device: not who the access
is for, nor the kind or level. They never carry codes, verifiers, secrets or return
addresses.

## Calls to control

Every call to control has a time limit, does not follow redirects (so the secret
never goes to another address), reads at most 1 MB and parses the answer strictly.
No detail from control reaches a person.

## Tests

`tests/mnet-migration-upgrade.test.ts` covers the upgrade from the live release.
`tests/mnet-permissions-suite.ts` holds who can use a device: every journey and every
refusal. It runs twice, on better-sqlite3 (`mnet-permissions.test.ts`) and on
Cloudflare's own D1 engine (`mnet-permissions-d1.test.ts`), because a write that only
one of them accepts broke joining in production once.
`tests/mnet-permissions-scale-d1.test.ts` upgrades existing rows on D1 and sends the
largest possible check. `tests/mnet-permissions-cost-d1.test.ts` measures rows read.
`tests/mnet-permissions-wrangler.test.ts` applies 0216 through wrangler on a local
database, and runs the repair steps written below from every point it could stop at. `tests/mnet-permissions-data.test.ts` covers export, deletion,
the prune, the rate limits, a workspace that is turned off and a failing database.
`tests/mnet-workspace-flag.test.ts` covers Mnet for chosen workspaces: off by default, on for
one workspace only (also as the web app merges the flags), turned off again with joined
devices kept, an unreadable flag, that only operators can change it, the suggested
workspace on the Allow page, and the statement above that ends a workspace's devices
(it runs the exact text from this page).
`tests/mnet-state.test.ts` covers the stored state (claims, retries, superseded
and conflicting writes, 20 concurrent writes with one winner, `state_missing`,
the scope limit, the size limit, checksums, pruning, rows written per write) and
the wake call. `tests/mnet-enrollment.test.ts` covers the Android return address, enroll
approvals, exchange and replay, wrong bindings, `/token` refusing an enroll
approval, the service secret, Cookie and Origin refusal, the service budget,
redeem with reuse and expiry, check after each kind of lost access, 200 ids in one
check, devices that left, the Devices page permissions, an unreachable control,
replacement of the same key and the revocation hooks. `tests/mnet-hardening.test.ts` covers the two service budgets, 503 on a database
failure in a join, and that a call without the secret writes nothing.
`tests/mnet-app-links.test.ts` covers the Android intent links in Chrome, Samsung
Internet and other Android browsers, the plain links elsewhere, and the encoding of
state, workspace id and code. `tests/mnet-access.test.ts`
covers the `mnetEnroll` signal, guests, the per person limit on the Allow page,
and the hooks for the admin ban, the content report ban, the automatic
suspension, workspace deletion and account deletion. `tests/mnet-device-bridge.test.ts`
still covers the desktop list flow unchanged.

## Release

Mnet is released on top of the branch production runs. Use the hand deploy in
`docs/runbooks/deploy.md`, staging first, then production. The order matters:
migrations first, then the two settings, then the code. Each step leaves the site
working on its own.

1. Build the exact commit from a clean checkout:

   ```bash
   git worktree add /tmp/mm-deploy <commit>
   cd /tmp/mm-deploy && npm ci
   export RELEASE=$(git rev-parse --short=12 HEAD)
   RELEASE=$RELEASE npm run build:web
   RELEASE=$RELEASE npm run build:worker
   ```

2. Apply the migrations. They only add, so the running code is not affected:

   ```bash
   npx wrangler d1 migrations list mymail-staging --remote --env staging   # shows 0216 as pending (and 0214, 0215 on a database without Mnet)
   npx wrangler d1 migrations apply mymail-staging --remote --env staging
   ```

3. Set the two settings as secrets (wrangler asks for each value; nothing goes into
   the shell history). The running code ignores them. Use the same random secret
   (at least 32 characters) as control's `MNET_MULTIES_SECRET`:

   ```bash
   npx wrangler secret put MNET_SERVICE_SECRET --env staging
   npx wrangler secret put MNET_CONTROL_URL --env staging
   ```

4. Deploy the code and smoke test it:

   ```bash
   npx wrangler deploy --env staging --var RELEASE:$RELEASE
   scripts/smoke.sh https://mymail-staging.mymail-app.workers.dev "$RELEASE"
   ```

5. Production, the same steps against the production database and worker:

   ```bash
   npx wrangler d1 migrations apply mymail-au --remote
   npx wrangler secret put MNET_SERVICE_SECRET --env=""
   npx wrangler secret put MNET_CONTROL_URL --env=""
   npx wrangler deploy --env="" --var RELEASE:$RELEASE
   scripts/smoke.sh https://mymail.mymail-app.workers.dev "$RELEASE"
   ```

6. Turn Mnet on for the first workspace, in the operator console at
   `https://multies.si/console`, signed in with two-step sign in as an Operations
   admin or Owner (the console's operator roles):
   1. Workspaces, find the workspace (for example Fintex) and open it.
   2. Open the Flags tab and choose Show: All flags.
   3. In the row "Mnet: add devices", choose Turn on.
   4. In "Turn on Mnet: add devices for this workspace?", write a reason and choose
      Save for this workspace.

   The isolate that saved it uses it at once and every other one within 60 seconds.
   People in that workspace see Devices once their page reloads its account details
   (on reload, or within 5 minutes). Repeat for each further workspace.

**Check that it worked.**

- `npx wrangler d1 migrations list mymail-au --remote` shows nothing left to apply.
- `curl -s https://multies.si/version.json` shows `"release"` equal to `$RELEASE`.
- `curl -s -o /dev/null -w "%{http_code}\n" -X POST https://multies.si/api/mnet/service/check -H "content-type: application/json" -d '{"enrollmentIds":[]}'`
  answers 401. A 404 means the secret is not set or is shorter than 32 characters.
- Signed in to the chosen workspace, `/api/account/me` answers `"flags": { "mnetEnroll": true }`
  and Devices shows in the menu. In any other workspace it does not.
- Control's `GET /api/multies/config` answers `"enabled": true`, and adding a device
  from the Devices page works on a phone.

**Permissions (0216).** Multies goes first: apply `0216`, then deploy the code. Today's
control ignores the fields it does not know, so nothing changes for devices until the
new control runs. Once it does, do not roll Multies back below this release: control
would keep the grants it holds and learn no changes. Control can be rolled back by
itself.

**If 0216 stops halfway.** Wrangler applies a migration file as one unit, so a failed
one leaves nothing behind (`tests/mnet-permissions-wrangler.test.ts` checks this on a
local database) and it can be applied again once the cause is gone. If
`npx wrangler d1 migrations list` still shows it as pending but some of its tables or
columns exist, put the database back first. Do this only while the old code is live:
it deletes everything 0216 made. Nothing from before 0216 is touched, and the running
release does not use any of it.

1. See which of the six new columns exist:

   ```bash
   npx wrangler d1 execute mymail-au --remote --command "SELECT name FROM pragma_table_info('mnet_enrollments')"
   ```

2. Run these one at a time with `npx wrangler d1 execute mymail-au --remote --command "..."`.
   Leave out the `DROP COLUMN` lines for columns step 1 did not show.

   ```sql
   DROP TABLE IF EXISTS mnet_sessions;
   DROP TABLE IF EXISTS mnet_policies;
   DROP TABLE IF EXISTS mnet_grants;
   DROP INDEX IF EXISTS mnet_enrollment_key_idx;
   DROP INDEX IF EXISTS mnet_enrollment_mine_idx;
   ALTER TABLE mnet_enrollments DROP COLUMN sharing_rev;
   ALTER TABLE mnet_enrollments DROP COLUMN always_stop;
   ALTER TABLE mnet_enrollments DROP COLUMN always_copy;
   ALTER TABLE mnet_enrollments DROP COLUMN always_paused;
   ALTER TABLE mnet_enrollments DROP COLUMN join_seen_at;
   ALTER TABLE mnet_enrollments DROP COLUMN joined_at;
   DELETE FROM d1_migrations WHERE name = '0216_mnet_permissions.sql';
   ```

3. Apply the migration again and check that `migrations list` shows nothing left.

**Switch Mnet off for one workspace.** In the same Flags tab row, choose Turn off (or
Use the default, which is off) and save with a reason. New joins stop and the Devices
page goes; its devices keep working until removed (see above to end them).

**Switch it off for every workspace at once.** On the console's Feature flags page,
open "Mnet: add devices", tick Lock so workspaces cannot differ, and choose Turn off
for everyone (owner role). Devices that joined keep working.

**Switch Mnet enrollment off entirely, without a rollback.** Delete the settings:

```bash
npx wrangler secret delete MNET_SERVICE_SECRET --env=""
npx wrangler secret delete MNET_CONTROL_URL --env=""
```

The service routes then answer 404, `mnetEnroll` disappears, Devices and Add a
device are hidden, and no new device can join. Control reads 404 as "Multies cannot
be reached" and pauses Multies-enrolled devices after 15 minutes. The desktop device
list keeps working. The new tables stay; they are harmless. Turning the whole bridge
off as well means removing `MNET_DEVICE_BRIDGE` from `FEATURES` in `wrangler.toml`
and deploying.
