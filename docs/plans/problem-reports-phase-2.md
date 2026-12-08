# Problem Reports — Phase 2 build plan

2026-12-08 · Brian Howard · Line numbers are `main` at 7db11e5. Phase 1 (live 2026-12-08, #452) is
[problem-reports.md](problem-reports.md); this builds on it and changes none of its rules unless it says so. Revised
the same day after a fresh-eyes review against the code; what changed is at the bottom.

## Why

Phase 1 records what failed, but three gaps remain:

- **The steps leave out the person's own actions.** They show pages and server calls, so a report says "Sign Studio,
  then print portrait" but not which buttons were tapped on the way there.
- **Nobody signed out is heard from.** The worker refuses a report without a session (401 at the auth gate, before
  routing), so the sign-in screen, where "the login email never came" happens, reports nothing.
- **Brian has to go and look.** Nothing tells him a new kind of problem has appeared.

## Goal

1. Every report's steps include the taps that led to it, recorded so they can't carry data.
2. The sign-in screens (email, passkey, associate PIN) report their crashes and failed calls, and anyone stuck there
   can send "Trouble signing in?".
3. The superusers (today, Brian) get a push when a kind of problem appears that hasn't been seen in 30 days, and when
   a signed-in person sends Report a problem. The push opens Admin › Hub › Problem reports.

## Done when

**Taps**
- [ ] A real tap on a control adds `tap <label>`, where the label is a **name from the code**, never text from the
      screen. Examples: `tap data-print=portrait`, `tap psPrint()`, `tap #nav-report-problem`, `tap button in
      #prb-pane`. A select change adds `chose #<id>`, never the option. A checkbox adds `tap #<id> on/off`
- [ ] A tap on a clickable row (`tr[data-id]`, `[role=row]`, an `[onclick]` container) adds `tap row in #<section>`.
      A tap on blank space, a text field or a label adds nothing, and a programmatic `.click()` (not `isTrusted`)
      adds nothing
- [ ] Sentinels appear in no report:
      - a person's name in a button's text and in its `aria-label`
      - a name in a clickable row
      - a price on a button
      - typed text
      - a select's value
- [ ] Reports keep the last 80 steps, not 50, in the page and the worker

**Signed out**
- [ ] On the sign-in screens, a crash or failed call is stored as a **signed-out** report, with no person
- [ ] "Trouble signing in?" sends a note, signed out, with the steps
- [ ] Only the Hub's own pages can send a signed-out report: it needs `Content-Type: application/json` (so another
      site's page needs a preflight, which CORS refuses) and an `Origin` on the worker's allowlist
- [ ] Limits:
      - 5 a minute per address, from Cloudflare's rate-limit binding; an IPv6 address counts by its /64
      - 150 automatic and 50 "Trouble signing in?" reports a day in all, each enforced by a single conditional insert
      - 24 KB a body
      - kinds `error`, `server` and `user` only
- [ ] The Admin list leaves signed-out reports out unless the person filter picks **Signed out**, and says how many
      it left out, so junk can't push real reports past the list's 500
- [ ] Signed-out reports are labelled **Signed out**, not "Deleted user"

**Push**
- [ ] A signed-in report of a kind not seen in the last 30 days sends one push; the same kind again does not
- [ ] Two reports of the same new kind sent at the same moment push once
- [ ] A kind is the kind + message + **the function the error happened in**, without the line number. So two different
      null-reference crashes in different functions are two kinds, and a release that moves line numbers creates none
- [ ] `X → no response` and `X → timed out` are recorded but never push (store Wi-Fi drops would flood it)
- [ ] Report a problem from someone signed in pushes, with its own tag, so one doesn't replace the last on the phone
- [ ] At most 6 pushes an hour, all kinds together, enforced by a single conditional update. Beyond that a report is
      marked **not pushed** in the list
- [ ] Signed-out reports never push and never count toward the 6
- [ ] A push that reaches no device (no push keys, no subscription) is marked **not sent**, not "pushed"
- [ ] Staging never pushes (`PROBLEM_PUSH` is off there)
- [ ] The push opens Admin › Hub › Problem reports, with the app open or closed. Anyone but the superuser who opens
      `#problem-reports` gets what Admin already gives them (an admin lands on Users)
- [ ] Kinds not seen for 30 days are forgotten by the daily purge, so one that returns pushes again
- [ ] On the first report after the deploy, every kind already in `problem_reports` is recorded as seen, without a
      push, so the release doesn't push old problems as new

## What it still can't see

- Anything after `window.print()`, and a problem nobody triggers or reports (as in Phase 1)
- Scroll and "stuck screen" hints: kept for a later phase

## Design

### 1. Taps in the steps (page only)

One `click` listener (capture phase) and one `change` listener in hubLog, the first script on the page:

- **Ignored:**
  - an event that isn't `isTrusted`
  - a click on a `<label>`: the click it forwards to the control is the one recorded
  - a click on blank space, a text field, a `select`, or anything inside the Report a problem dialog
- **A control** is the closest `button`, `a[href]`, `[role=button|tab|menuitem]`, `.nav-item`, `.menu-row`,
  `.ad-item`, `summary`, or `input[type=checkbox|radio]`.
- **A row** is the closest `tr[data-id]`, `[role=row]` or `[onclick]` container, when no control is closer. It records
  `tap row in #<nearest ancestor id>`, never its text.
- **The label comes only from names in the code,** never from what's on screen. A review found person names rendered
  as button text (`index.html:28802`, Backroom reminder chips) and data built into `aria-label`s (`36616`, `36487`,
  `22896`). In order:
  1. One of `data-act/-action/-tool/-page/-step/-tab/-print/-pdf/-range/-v/-go` whose value is a slug
     (`/^[a-z][a-z0-9-]{0,30}$/`: lower case, no spaces): `name=value`
  2. The element's `id`, if it is a slug
  3. The function its `onclick` attribute calls, an identifier only: `psPrint()`
  4. Otherwise `button in #<nearest ancestor id>`

  A slug can't hold a name (no capitals, no spaces), an amount or an email.
- **No typed-value scan for taps:** labels never come from text, so the Phase 1 `maskTyped` page search isn't needed.
- A repeated tap collapses (`tap #ss-next ×4`), as repeated server calls already do.
- **Steps kept rises from 50 to 80.** That's `MAX_STEPS` at `index.html:44` and `.slice(-50)` at `worker.js:11100`.
  80 steps of at most 120 characters is about 12 KB in JSON with `→`/`×`, inside the 32 KB signed-in limit and the new
  24 KB signed-out one.

### 2. Signed-out reports (worker, page)

**Worker:**
- A `POST ?action=problem-report` with no valid session goes to `handleProblemReportSignedOut`, **above the auth gate**
  like `associate-login` (`worker.js:23636`). It looks the session up first, so an expired cookie counts as signed
  out. With a valid session it falls through to Phase 1's path, unchanged. The `X-Snapshot-Secret` door is refused
  (it isn't a person).
- Checks, in order:
  1. `Origin` is in `ALLOWED_ORIGINS` (`worker.js:5680`) and `Content-Type` is `application/json`. Otherwise 403.
     The signed-in path keeps parsing any body, since only the Hub's own cookie reaches it.
  2. The `PROBLEM_SIGNED_OUT_LIMIT` rate-limit binding, keyed by `CF-Connecting-IP` (an IPv6 address by its first four
     groups): 5 a minute, per Cloudflare location, approximate by design. A missing binding (tests, local) skips this
     check; the daily caps still hold. A missing header keys as `unknown`.
  3. Kind `error`, `server` or `user`, and the body at most 24 KB.
  4. One conditional insert: `INSERT … SELECT … WHERE (SELECT COUNT(*) … signed-out, same bucket, last 24 h) < cap`,
     with cap 150 for automatic reports and 50 for `user` notes. A real "Trouble signing in?" note can't be crowded
     out by junk, and two at once can't both slip past the cap. 0 rows inserted → 429.
- Stored with `user_id = 'signed-out'` and `role = NULL`, under Phase 1's field limits. `user_id` is `NOT NULL`, so a
  fixed value avoids rebuilding the table; real ids look like `usr_…`.
- **The address never goes in D1,** only a keyed hash of it for its UTC day (added 2026-12-08, migration-105).
  Cloudflare's own Workers Logs (on since Phase 1) keep request metadata for 7 days, as for every request.
- **`wrangler.toml`:**
  - `[[ratelimits]]` for prod and `[[env.staging.ratelimits]]` for staging (bindings aren't inherited), each with its
    own `namespace_id`. 🛑 Before choosing the ids, check no other Worker on the account (the bargainlane site) uses
    them: a shared id shares counters.
  - `PROBLEM_PUSH = "on"` in prod `[vars]` only.

**Page:**
- `showLoginPage` (`index.html:41519`) and `showAssociateLogin` (`45152`) call `hubLog.page('sign-in')`.
- "Trouble signing in?" sits under the sign-in buttons and opens the note dialog. Its text: "Say what happened. Add
  your name or email if you'd like an answer." It sends a `user` report signed out.
- Its result messages are its own: "Sent", "Waiting for a connection", "Too many reports right now, try again later".
  It doesn't use Report a problem's "Sign out and back in" or "last hour".
- **The link's colour must reach 4.5:1** on the sign-in background in both themes. Its neighbours' `text-accent-green`
  (`#22c55e`) is about 2.3:1 on white, so it can't be copied.

**Admin list (worker + page):**
- `problem-reports` leaves out `user_id = 'signed-out'` unless `user=signed-out` is asked for, and returns
  `signedOutHidden` (the count it left out). The page names those rows **Signed out**: the `LEFT JOIN` finds no
  user, so today they would show as "Deleted user".

### 3. A push for a new kind (worker, migration, page)

**Migration-104** (next free number at build time; additive, no foreign keys, `IF NOT EXISTS`):
- `problem_kinds`: `fingerprint` (primary key), `kind`, `sample`, `first_seen`, `last_seen`, `seen`.
- `ALTER TABLE problem_reports ADD COLUMN push TEXT`: `pushed`, `not pushed` (over the hourly 6), `not sent`
  (reached no device), or null (not a push candidate).

**The function name:** hubLog adds the top stack frame's function to an error's message: `… @ index.html:123 in
ssPrint`. It takes the identifier from `at name (` (Chrome) or `name@` (Safari, Firefox), an identifier only, else
nothing.

**The fingerprint:** `kind` + the message with `:<line>` removed and whitespace collapsed. Phase 1 messages are
already scrubbed (digits are `#`), and a server call is its label + status + code.

**After a signed-in report is stored** (`handleProblemReport`, `worker.js:11071`, now also given `ctx`):
1. **Seed once.** If `problem_kinds` is empty, fill it from every existing `problem_reports` row (fingerprints in
   JS, `INSERT OR IGNORE`, no pushes).
2. **Upsert the kind:** `INSERT … ON CONFLICT(fingerprint) DO UPDATE SET last_seen = …, seen = seen + 1 RETURNING
   seen`. D1 runs writes one at a time, so of two reports of the same new kind, only one sees `seen = 1`.
   `INSERT … ON CONFLICT … RETURNING` is already used in prod (`worker.js:12133`, `12298`).
3. **Is it a candidate?** A new kind that isn't `no response`/`timed out`, or any `user` report.
4. **Take a budget slot** with one conditional update: `UPDATE problem_reports SET push = 'pushed' WHERE id = ? AND
   (SELECT COUNT(*) FROM problem_reports WHERE push = 'pushed' AND at > <1 h ago>) < 6`. 0 rows changed → set
   `push = 'not pushed'`.
5. **Push,** in `ctx.waitUntil`, through `pushSuperusers` (`worker.js:8881`, already used by the sale-scheduler
   alert), only when `PROBLEM_PUSH = "on"`.
   - It returns `{ sent: 0 }` without push keys or subscriptions; then set `push = 'not sent'`.
   - Payload: title "New problem in the Hub" or "Problem reported". Body: kind label, page, role, scrubbed message,
     up to 160 characters. `tag`: `problem-kind-<hash>` for a kind, `problem-user-<id>` for a note (the service worker
     shows one notification per tag, `sw.js:114`). `url: '/#problem-reports'`.
6. **Never fails the report.** Steps 1–5 are wrapped, and a failure logs and moves on: the report is already stored.
   This also covers a worker deployed before migration-104.

**The purge** (the 30 10 cron) also deletes `problem_kinds` whose `last_seen` is over 30 days old.

**Deep link:**
- `navigateToPage` maps `problem-reports` to Admin with the Problems tool (beside `users`, `index.html:15066`).
- The wrapper at `28416` runs `adEnter()` and the superuser's loaders only for `admin-settings` or `users`; it gains
  `problem-reports`.
- A tap with the app open arrives as `sw-navigate`, with it closed as the window's `#hash`. Both go through
  `handleDeepLink` → `navigateToPage`, after `loadAll`.
- Anyone else lands where Admin already sends them: `adShow` falls back to Users, and managers can't open
  `admin-settings`.

**Admin list:** shows the `push` state as a tag (**not pushed**, **not sent**) in both themes.

## Privacy rules (additions to Phase 1's)

- **A tap step is** `tap ` + a slug, an id, a function name, or `row in #<id>` / `button in #<id>`. Never text from
  the screen, never an `aria-label` or `title`, never a select's value.
- **A function name** in an error message is an identifier from the code.
- **A signed-out report holds** no person and, about the sender's address, only a keyed hash for its UTC day (cleared
  after 2–3 days). Its note is the sender's own words.
- **A push holds** only the kind's label, the page, the role and the scrubbed message. It goes through the browser's
  push service, which encrypts it.

## Tests (each must fail before the change)

**`scripts/test-problem-reports.mjs`**, driving `worker.fetch` / `worker.scheduled`, with the push service stubbed so
pushes are counted, never sent:

- **Signed out:**
  - stored as `signed-out` with no role
  - an expired session counts as signed out; a valid one takes Phase 1's path
  - the snapshot secret, a `print` kind, a body over 24 KB, a foreign `Origin` and `text/plain` are refused
  - the stub rate limiter is called with the address as the key (an IPv6 one by its /64), and saying no gives 429
  - the 151st automatic report and the 51st note in 24 h give 429; a note still goes in when automatic reports are
    full
- **The list:**
  - signed-out rows are left out by default and counted in `signedOutHidden`
  - `user=signed-out` returns them
  - each report carries `push`
- **Push:**
  - a new kind pushes once; the same kind again doesn't
  - two of a new kind sent together push once
  - a different line number is the same kind, a different function is a new one
  - `no response` / `timed out` never push
  - every note pushes with its own tag
  - the payload's `url` is `/#problem-reports`
  - the 7th push in an hour is `not pushed`
  - no push keys gives `not sent`
  - signed-out reports never push or count
  - `PROBLEM_PUSH` off sends nothing
  - the first report after deploy seeds existing kinds without pushing
  - a missing `problem_kinds` table still stores the report
  - the purge forgets a kind idle 31 days and keeps one seen 29 days ago
- **Steps:** 80 kept, not 50
- **Config:**
  - `wrangler.toml` has a rate-limit binding for prod and staging with different `namespace_id`s
  - `PROBLEM_PUSH = "on"` in prod only
  - `HUB_VERSION` equals `CACHE_NAME`

**`scripts/browser-problem-reports.mjs`:**
- **Taps:**
  - real Sign Studio taps give `tap data-print=portrait`
  - an `onclick` button gives `tap psPrint()`
  - a checkbox gives `tap #<id> on/off`
  - a select gives `chose #<id>`
  - a clickable row gives `tap row in #<id>`
  - a repeated tap gives `×N`
  - a `.click()` from code, a tap on blank space and a click on a label add nothing
  - the page keeps 80 steps
- **Sentinels:** a name in a button's text, a name in an `aria-label`, a name in a row, a price on a button, typed
  text and an option value appear in no report
- **Errors:** an error's message names its function, `in <name>`
- **Signed out:**
  - `page sign-in`
  - a crash there and a failed `auth-login` are sent
  - "Trouble signing in?" sends the note and shows its own result messages
  - the link is at least 4.5:1 in both themes
- **Deep link:** `#problem-reports` opens the Problems tool for the superuser from a cold start and from
  `sw-navigate`, and an admin lands on Users
- **The list:** **Signed out** rows, the hidden count, and the **not pushed** / **not sent** tags in both themes
- **Existing browser checks still pass:**
  - `mobile-menu`, `admin-page`
  - `sign-studio` (same failures as `main`)
  - the checks that touch the sign-in screen: `browser-associate-reveal`, `browser-approval-pin`,
    `browser-edit-grants-bl`, `browser-inventory-receiver`, `browser-invite-multi-business`
- `npm test` all green
- `CACHE_NAME` and `HUB_VERSION` bumped together; the shell-cache fixture updated

## Deploy order

Nothing old breaks at any step:

1. **`migration-104.sql`** on staging, then prod (Brian runs it; rule 7 confirmation). It's additive.
2. **Worker,** with the rate-limit bindings and `PROBLEM_PUSH` (Brian runs `wrangler deploy`). Verify as in Phase 1:
   byte-identical, 100%, 3 clean passes.
   🔑 **This step is live before the merge.** The live page already sends reports from signed-out screens, so
   signed-out reports (from expired sessions, old browsers, bots) start being stored here. Pushes for new kinds start
   here too: the seed on the first report keeps the existing kinds quiet.
3. **Merge** → Pages ships the page: taps, function names, the sign-in link, the list changes.

## Decisions assumed (say if any is wrong)

1. **Tap labels are names from the code,** not the words on the button. Less readable (`tap psPrint()`, not
   `tap Print`), but they can't carry a person's name.
2. **Signed-out reports** are accepted without a name, limited as above, and **never push**: anyone on the
   internet can try to send one.
3. **A push** for each new kind (except `no response`/`timed out`), and for every Report a problem from someone
   signed in. At most 6 an hour, to the superusers (today, Brian).
4. **"New"** means not seen in the last 30 days.
5. **Steps kept** rises from 50 to 80.

## Later (not in Phase 2)

- Mute a kind from the Admin list
- Scroll / "stuck screen" hints
- A daily summary push for signed-out reports, if they turn out to matter

## Built (2026-12-08), and what changed from the plan

Built on branch `claude/problem-reports-phase-2`. A second fresh-eyes review, of the code this time, found five
problems; all are fixed, each with a check that fails without it.

**Changes made while building:**
- **Tap labels:** a data value may also be a number of one or two digits (Sign Studio's steps 1–3), never long enough
  for a figure.
- **Select changes** are recorded even when code fires them: `chose #id` carries no data either way.
- **The app's own OK/Cancel dialog** names its buttons (`data-act=ok/cancel/choice`), so a tap there reads as one. Taps
  inside the Report a problem dialog are recorded under those names, not ignored as planned. They're harmless.
- **The function name comes from the top stack frame only.** Chrome's stack starts with the raw message, which the
  review showed could be read as a name. An anonymous top frame gives no name.
- **A crash first stored without `in <function>`** (Phase 1's format, from before the Phase 2 page) isn't a new
  kind when it comes back with one. Otherwise the merge would have pushed old crashes.
- **A note's push says who and where, never the note**: it can land on a lock screen.
- **A checkbox inside a `<label>`** is recorded: only a click on the label's own text is skipped.
- **Signed out:**
  - a body's Content-Length is checked before the body is read
  - refusals are 403 `BAD_ORIGIN` / `NEED_JSON`
- **The seed:**
  - it runs as one batch
  - reports from the last minute are left out of it, so one sent alongside can still be new
- **Signing out sends what's waiting first,** so it isn't filed as signed out.
- **The Origin rule** lives in `corsOriginAllowed`, shared by `resolveCors` and the signed-out door.
- **Ids:** the rate-limit `namespace_id`s are 4301 (prod) and 4302 (staging). No Worker on the account had a rate
  limiter.

**Resolved 2026-12-08 (branch `claude/problem-reports-addr-cap`, Brian's call): a per-address daily cap, by a keyed
hash.** Each address gets 10 notes and 30 automatic reports in any 24 hours, with IPv6 counted by /48. The worker
counts them by `addr_hash` = HMAC-SHA-256 with the `PROBLEM_ADDR_KEY` secret over the UTC date and the address
(migration-105), checking today's hash and yesterday's. The address itself is never stored, a hash can't be linked to
one two days on, hashes are cleared after 2–3 days, and the list never returns them. It was open because: one address can use up a day's signed-out cap. At 5 a minute it fills the 50 notes in about 10 minutes,
after which "Trouble signing in?" refuses everyone until the next day. The Origin check stops other sites' pages, not
a script. A per-address daily cap would need something stored about addresses (a keyed hash), which this plan
promised not to keep, so that's Brian's decision.

## What the review changed

A fresh-eyes review against the code (same day) found these in the first draft:

- **Tap labels from visible text, `aria-label` or `title` would have recorded person names.** Backroom chips render
  names as button text, and several `aria-label`s are built from data. Labels are now code names only.
- **`#problem-reports` would have landed on Admin without opening the tool,** because the `navigateToPage` wrapper
  only enters Admin for `admin-settings`/`users`.
- **Without the function name, every null-reference crash was one kind,** since Phase 1 masks the quoted property
  name.
- **The deploy section said nothing changes until the merge.** The worker deploy goes live first. Ship day would also
  have pushed every old kind, and every flaky-Wi-Fi `no response`.
- **Signed-out abuse:**
  - any site could have made visitors' browsers post `text/plain` reports
  - one address could fill the daily cap in 40 minutes and crowd out real notes
  - junk could push real reports past the list's 500
- **Budget and races:**
  - the push budget would have counted signed-out reports
  - "always pushes" contradicted the cap
  - one tag per kind meant a note replaced the last one on the phone
  - count-then-act could overshoot; it's now single conditional statements
  - no push keys would have counted as pushed
  - staging would have pushed too
- **Taps:** blank-space and programmatic clicks would have been steps, and a checkbox tapped through its label would
  have been recorded twice.
- **Wrong claims:**
  - the `LEFT JOIN` makes signed-out rows read "Deleted user", not the other way round
  - 80 steps is about 12 KB, not under 10
  - the result messages and link colour needed changes
- **Missing:** the cache bump, and a report surviving a failed kinds upsert.
