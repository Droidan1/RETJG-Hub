# Problem Reports — Phase 1 build plan

2026-12-07 · Brian Howard · Line numbers are `main` at b2684c6. Revised the same day after a fresh-eyes review
against the code; what changed is at the bottom.

## Why

A store manager said Sign Studio "was not letting them print". The Hub kept no record of it, so there was nothing
to look at. Today:

- The page reports nothing. Its only error catcher is the pull-to-refresh debug banner (`index.html:46020`,
  `PTR_DEBUG = false`), which showed errors on that phone's screen only.
- The worker's 78 `console.error` lines are only visible while someone watches live (`wrangler tail`):
  `wrangler.toml` has no `[observability]`, so Workers Logs keeps nothing.
- Sign Studio's print path (`ssPrint`, `index.html:38639`) stops silently in three places: the sign files did not
  load (`ssAssets = 'failed'`, a `console.warn` at 38624 nobody sees), the sign does not fit that orientation
  (button off, `return`), and `window.print()`, after which the browser owns everything.
- Sticker printing's commonest failure, "Browser Print answered but found no printer", is not an error at all:
  the five `!probe.dev` branches (30722, 30885, 30963, 31009, 31446) just show a status line.

## Goal

When someone says "X didn't work", Brian opens **Admin › Hub › Problem reports**, finds their entry, and sees what
happened: the error or failed step, the pages and server calls before it, their device, and which app version
they were running.

## Done when

- [ ] A JavaScript crash anywhere, startup included (the `sign-render` script and the main script before
      `checkAuth` runs), creates a report for a signed-in user: who (user, role, from the session), when, page,
      error, device, app version, and the steps before it
- [ ] A server call that fails creates a report naming the call and the outcome: `no response` (network error;
      also what a worker crash looks like, since Cloudflare's error page carries no CORS headers), 5xx, or 403
      with its `code` (e.g. `NEED_PAGE_EDIT`). A 401, any other 4xx, and a cancelled call (`AbortError`) are
      steps only
- [ ] Sign Studio: sign files failing to load and a PDF failing (`ssPdf`, 38687) each create a report; a blocked
      orientation and each Print tap are steps
- [ ] Sticker printing: Browser Print unreachable, refusing a label, or finding no printer (the five
      `!probe.dev` branches) each create a report
- [ ] **Report a problem** on the phone Menu and the desktop account area: a note box ("What were you trying to
      do?"), Send, "Sent — thanks". Works for associates. Sends the note with the steps and device
- [ ] Nothing typed into a field, no server error text, and no address beyond a fixed label is ever stored
      (rules under Privacy). Proven by browser checks that plant a sentinel in a field, in a server error
      reply, and in a Sign Studio sign, and find it in no report
- [ ] Offline: reports wait and are sent once when the connection returns
- [ ] A crash loop cannot flood: identical reports collapse into one with a count, at most 10 automatic reports
      per hour per open app, at most 30 reports per user per hour on the server
- [ ] Reporting failing never affects the page: errors swallowed, the report call never reports itself
- [ ] Reports older than 30 days are deleted daily (prod and staging)
- [ ] Only a signed-in superuser can read reports; every field is escaped when shown
- [ ] Workers Logs on for the worker (prod + staging), if Brian agrees (decision 5)

## What it still can't see

- Anything after `window.print()`: whether the print dialog opened, the printer picked, or paper coming out
- A problem nobody triggers and nobody reports. Scrolling breaking throws no error, so the user has to tap
  Report a problem. That button is the main fix for those cases
- Problems for someone who is signed out (Phase 2)

## Privacy rules

Every report is built from these, and nothing else:

- **Errors:** the error's name plus its message scrubbed: digits, `$` amounts and email addresses masked, cut to
  200 characters. Never a rejection's `reason` object, never a stack's variable values (file and line only).
  Error text can carry user data: 42 places do `throw new Error(data.error)` (e.g. `index.html:14093`) and
  worker errors can repeat input; `index.html:27462` puts an uploaded CSV's headers into one.
- **Server calls:** a fixed label (the `action` value, or a name from a fixed list for the few calls with no
  `action`, like `history_d1` at 11180; anything else is `other`), the HTTP status, and the reply's `code` only
  if it is one of the worker's fixed codes. Never the address's other values, never the reply's `error` text.
- **Print steps:** orientation, template, and which fields are filled, never their contents (`describe()` at
  10455 holds typed names and prices).
- **The user's note** is stored as typed: they wrote it to send it.

## Design

### Storage: D1, `migration-103.sql` (next free number at build time)

`CREATE TABLE IF NOT EXISTS problem_reports` (as migrations 100–102 do): `id`, `at` (UTC ISO, set by the
server), `kind` (`error` | `server` | `print` | `user`), `user_id`, `role` (both from the session, never the
body), `page`, `message` (≤ 200), `note` (≤ 1,000, user reports only), `app_version`, `device` (JSON), `steps`
(JSON, ≤ 50), `count`. Indexes on `at` and `(user_id, at)`. **No foreign key to `users`** (the D1
table-rebuild cascade lesson): the list uses a `LEFT JOIN`, so a deleted user's reports still show.

Why D1 and not Analytics Engine (which the website's Directions taps use): reports are read one at a time with
their full step list, filtered by person, and deleted after 30 days. That is rows, not counters.

### Worker

- `POST ?action=problem-report`: any signed-in user, associates included (they have ordinary sessions;
  `getAuthUser` marks them `is_associate`). **Refused when there is no `currentUser`**, including the
  `X-Snapshot-Secret` path, which skips sign-in and both gates. Checks `kind`, trims every field, refuses a
  body over 32 KB, caps 30 per user per hour (429, stores nothing). In `NON_FINANCIAL_ACTIONS` (associates are
  not financial users) and `BUSINESS_AGNOSTIC_ACTIONS`.
- `GET ?action=problem-reports&range=24h|7d|30d[&kind][&user]`: signed-in superuser only (`SUPERUSER_ONLY`, like
  `sellercloud-probe`; the snapshot secret is refused here too). In `BUSINESS_AGNOSTIC_ACTIONS`.
- Both routed as `url.searchParams.get("action") === "…"`, the form `scripts/test-business-gate.mjs` finds.
- Daily purge on the `30 10 * * *` cron, which prod **and staging** both run (staging has no `55 3`):
  `DELETE FROM problem_reports WHERE at < now − 30 days`.
- `wrangler.toml`: `[observability] enabled = true` for prod and staging, if Brian agrees (decision 5). Check
  Cloudflare's included Workers Logs volume against this worker's request count first (the minute cron alone is
  ~43k runs a month). Do not lower `head_sampling_rate`: it drops errors along with everything else.

### Page

- **`hubLog`** lives in **its own `<script>` placed before `sign-render` (`index.html:9607`)**, so it is running
  before any other code and catches crashes in both later scripts. It reads nothing from the main script
  (`currentUser` does not exist until 40873, and `checkAuth` runs at 40875).
  - It sends without knowing who is signed in: the worker's session check is the gate, and a 401 just drops the
    report. Sign-out reloads the page (44604), so one person's steps never reach the next person's reports.
  - The last 50 steps: page opened (it watches navigation, not `navigateToPage` itself), server calls
    (`site-analytics → 200, 340 ms`), print steps, errors. A repeated step collapses (`… ×12`), so the 60-second
    poller (14566) cannot fill the list.
  - `window` `error` and `unhandledrejection` listeners.
  - One `fetch` wrapper, acting only on `WORKER_BASE` calls. The Zebra `127.0.0.1:9100` calls are reported at
    their own failure branches instead.
  - Sending: reports are batched and sent when the page is hidden (`visibilitychange`), within 60 s otherwise,
    and at once for Report a problem. Sent with the unwrapped `fetch`, `keepalive`, failures swallowed. Held
    while offline (`navigator.onLine`), sent once on `online`.
- **Device:** browser and OS (user agent, trimmed), screen and window size, installed app or browser tab,
  online or offline, theme.
- **App version:** a build constant in `index.html` (`HUB_VERSION`), kept equal to `sw.js`'s `CACHE_NAME` by a
  test. Not `caches.keys()`: the service worker refreshes `index.html` into the same cache without renaming it,
  and during an update two caches exist. The Admin list flags reports from an older version.
- **Report a problem:** the phone Menu's account list (`index.html:46600`, beside Sign out) and the desktop
  account area (find its spot at build time). Uses `uiPrompt` (10947) or its pattern, never native `prompt()`.
- **Admin › Hub › Problem reports** (superuser; the page already hides the Hub group from everyone else, at
  28036, and the worker enforces it): a DESIGN.md §4.8 table with When (Eastern), Who, Page, Kind, Message, App
  version, Device. Filters: 24 h / 7 d / 30 d, kind, person. Tap a row to see the steps, device and note.
  **Every field through `escapeHtml`.** Both themes; contrast computed against the real background; §4.8's six
  traps checked.
- Bump `CACHE_NAME` in `sw.js` (and `HUB_VERSION` with it).

## Tests (each must fail before the change)

- `scripts/test-problem-reports.mjs`, driving the real `worker.fetch` with the shared harness:
  - a manager's and an associate's report are stored, with `user_id`, `role` and `at` from the session and
    clock even when the body claims others
  - signed out → 401; the `X-Snapshot-Secret` header alone → refused, nothing stored
  - bad `kind`, oversize body → refused, nothing stored; fields trimmed to their limits
  - the 31st report in an hour → 429, nothing stored
  - list: superuser sees rows (including a deleted user's); admin, manager, associate and snapshot secret →
    refused; range, kind and user filters
  - the `30 10` cron with a pinned clock deletes the 31-day-old report and keeps the 29-day-old one
  - both actions are in the business-gate and financial-gate lists (asserted by name here, not only by
    `test-business-gate.mjs`'s pattern scan)
- A config test: `wrangler.toml` has `[observability] enabled = true` for prod and staging, and `HUB_VERSION`
  equals `CACHE_NAME`
- `scripts/browser-problem-reports.mjs` (Playwright, stubbed worker):
  - a thrown error → one report with name, scrubbed message, page, device, app version and the page opened
    before it; a crash inside the `sign-render` script before sign-in → reported
  - the same error twice → one report, count 2; 12 different errors → 10 reports in that hour
  - a 500 → report; a 403 → report with its code; an aborted call, a 401 and a 404 → steps only; the stubbed
    worker dropping the connection → `no response` report
  - offline: a report waits, then is sent once on `online`
  - sentinels: typed into a field, returned in a server error's `error` text, typed into a Sign Studio sign;
    none appears in any report body. No stored server call carries a `?`, `=` or `&`
  - Sign Studio: font files 404 → a `print` report; a PDF failure → a report; a blocked orientation and a Print
    tap → steps
  - Stickers (stubbed `127.0.0.1:9100`): unreachable, refused, and no printer → one report each
  - Report a problem from the phone Menu and from desktop sends the note (manager and associate)
  - the report endpoint failing → the page keeps working and sends nothing more
  - the Admin list escapes a `<img onerror>` note; light and dark, contrast ≥ 4.5:1 computed
- `npm test` all green

## Deploy order

Nothing old breaks at any step, so this order is safe:

1. `migration-103.sql` on staging, then prod (Brian runs it; Destructive Operations rule 7 confirmation)
2. Worker, with `[observability]` if decision 5 is yes (Brian runs `wrangler deploy`; verify byte-identical,
   3 clean passes). The new actions do nothing until a page calls them
3. Merge the PR → Pages ships the page

## Decisions assumed (say if any is wrong)

1. Reports name the person (associates included). It is an internal tool, and "who" is the first question
2. Kept 30 days
3. Only the superuser can read them in Phase 1
4. A 403 counts as a problem (it is the "it won't let me" case); a 401 is just an expired session
5. **Workers Logs needs a yes of its own.** It stores the worker's existing log lines in Cloudflare, and some
   carry email addresses and sales totals (e.g. `worker.js:8557`, `5597`). That is Brian's own Cloudflare
   account, but it is more than the privacy rules above allow for reports

## Phase 2 (not in this build)

- Each button tap in the steps, by its label (needs a check that labels never carry typed or financial values)
- Reports from signed-out people (the sign-in screen), rate-limited by address
- A push to Brian when a new kind of error appears
- Hints for a stuck screen: e.g. "tried to scroll 5 times, page didn't move"

## Built (2026-12-07), and what changed from the plan

Built on branch `claude/problem-reports`. Brian said yes to all five decisions, Workers Logs included. Differences
from the design above, each made for a reason found while building:

- **hubLog is the first script in `<head>`,** not just before `sign-render`: the theme script at the end of
  `<head>` runs before `sign-render` too.
- **403s:** reported when the call followed a tap within 3 s, **or was a write** (POST etc.). A GET refused in the
  background is a step: the page asks what a person may see. A second review found the tap rule alone missed a
  refusal at the end of a slow chain.
- **Timeouts** are reported as `X → timed out`. Bin Dump's and Inventory Receiver's read timeouts now abort with a
  `TimeoutError` reason (both track timeout vs cancel in `read.why`, never by the error's name).
- **A call interrupted by the app going to the background** (an iPhone suspends it) is a step, not a report.
- **Where:** an error names `index.html:<line>` even though the installed app's address ends in `/`. A rejection
  takes it from its stack (only Firefox sets `fileName`).
- **Report a problem with no connection** waits in memory and sends when the connection is back, while the Hub stays
  open. Not in localStorage, so one person's note can't go out under the next person's sign-in on a shared phone.
- **Masking also covers** typed values remembered as they were typed (Sign Studio's step-by-step form removes fields)
  and error text nested inside small replies (`results[].error`).
- **The worker drops a step time that couldn't be real**, which one crafted report could otherwise use to break the
  Admin list.
- **Report a problem is hidden in Admin mode**: Admin is where reports are read, and its own list needs the height.
- **The pane's ids and classes are `prb-…`**: `pr-status` and the `pr…` functions were already taken.
- **"Out of date"** compares with the newest version the list knows of, not only the viewer's own app.

## What the review changed

A fresh-eyes review against the code (same day) found these in the first draft:

- `hubLog` waited for sign-in inside the main script, so a startup crash would never have been reported
- Report fields were not escaped on the Admin page, and `user_id` / `role` could have come from the body
- A worker crash would have been read as "no connection", cancelled calls as failures, and offline reports lost
- The "never record typed text" rule missed error messages, server error text and Sign Studio's sign description
- The service-worker cache name is not the page's version
- Calls with no `action` would have stored their whole address
- "Per page load" caps do not work for an installed app left open for days
- "No printer found" and PDF failures were missed
- The purge rode a cron staging does not run
- `CREATE TABLE IF NOT EXISTS`, no foreign key to `users`, and Workers Logs as its own decision
