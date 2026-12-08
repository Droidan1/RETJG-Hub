# Backroom Inventory, pallet photos & Page reminders — build plan

2026-12-03 · Brian Howard · Line numbers are `main` at 8d58056. Approved look:
[docs/backroom-inventory-preview.html](../backroom-inventory-preview.html) (round 2, every question answered).

## Goal

Every Bargain Lane store counts the pallets in its backroom once a week, by category, with optional
photos, inside the Hub instead of a Google Sheet. Managers see their own week-by-week log. Admins,
superusers and executives see every store side by side and combined. The Hub reminds a store's managers
until the count is in and sends admins one weekly summary, on a schedule admins set in a new
**Admin › Page reminders** tool that other pages can join later.

**Done when:**

- [ ] A manager counts their store on a phone in This week, submits, and sees it in the Log; blank = 0
- [ ] The count opens 1 day before it is due (Sunday 00:00 ET for a Monday 11:59 PM deadline), is
      editable until the deadline, takes a late submission until the next count opens (marked Late),
      and a week nobody submits reads **Missed**, never 0
- [ ] Admins and superusers add and remove categories in Setup; a change applies from the next count
      that has not opened; past weeks keep the list they were counted with
- [ ] Executives see All stores and Log, and the worker refuses every write from them
- [ ] An associate with the **Backroom Inventory** page grant counts and sees the Log for their stores
- [ ] Photos: optional (Setup switch), tagged to a category or "whole backroom", served only through a
      gated action, deleted from R2 after **8 weeks** while the counts are kept for good
- [ ] Reminders reach only the **managers** of stores that have not submitted, by push, or by email when
      the person has no push device; a retried minute never sends twice
- [ ] Admins and superusers (not executives) get **one** summary a week: when the last store submits, or
      at the summary time listing who is missing; a late count after that sends nothing
- [ ] `npm test` passes; each phase below adds tests that fail without it; `scripts/browser-backroom.mjs`
      passes in both themes with contrast computed ≥ 4.5:1

## Decisions

| # | Decision | Source |
|---|---|---|
| 1 | Categories: admins and superusers add and remove; a change takes effect from the next count that has not opened | Brian; effective-date rule is mine (preview §4) |
| 2 | A blank category saves as 0; the Submit sheet says how many were blank | Brian |
| 3 | The count opens 1 day before it is due | Brian |
| 4 | Notes are optional on every category | Brian |
| 5 | Executives: All stores + Log, read-only. Associates: count, given the page grant | Brian |
| 6 | Admins get one summary only, no per-store push | Brian |
| 7 | Email anyone without push; the tool can also email everyone | Brian |
| 8 | A weekly schedule plus "skip a week" | Brian |
| 9 | Every open store, each with an on/off switch | Brian |
| A | Photos optional for now; Setup keeps a switch to require one | Brian |
| B | Photos kept 8 weeks, then deleted; counts kept for good | Brian |
| C | Reminders go to managers only, not associates | Brian |
| D | Executives do not get the summary | Brian |
| — | After the summary goes out, a late count sends no second push | mine (preview §2) |
| — | A count is identified by its **due date** (Eastern, `YYYY-MM-DD`), like the sheet's date column | mine |
| — | A schedule change (due day or time) also applies from the next count that has not opened | mine |

## Phases

Three PRs, each its own migration, worker and page change, so each ships on its own and earlier phases
never wait on later ones. Phase 1 alone replaces the sheet.

### Phase 1: count, log, all stores, setup (migration-097)

**Data.** `CREATE TABLE IF NOT EXISTS`, nothing altered:

- `backroom_categories (id INTEGER PK, name, group_name NULL, sort, added_from_due, retired_from_due NULL)`.
  A count for due date D uses `added_from_due <= D AND (retired_from_due IS NULL OR retired_from_due > D)`.
  Removing a category sets `retired_from_due`; nothing is deleted, so old weeks still show it.
  Seeded with the sheet's 27 rows, `added_from_due = '2000-01-01'`.
- `backroom_counts (store, due_date, category_id, pallets INTEGER NOT NULL CHECK (pallets >= 0), note NULL,
  PRIMARY KEY (store, due_date, category_id))`.
- `backroom_submissions (store, due_date, submitted_by, submitted_by_label, role, submitted_at, late,
  last_edited_at, PRIMARY KEY (store, due_date))`.
- `backroom_submission_log (id, store, due_date, snapshot_json, by, at)`: append-only, one row per
  submit or edit, so a re-submit that replaces a week's rows can always be undone (Destructive Ops rule 2).
- `page_settings (page PK, json, updated_by, updated_at)`: Phase 1 reads the due day, due time and opening
  (seeded Monday 23:59, opens 1 day before), because the window rules need them. Phase 2 adds
  `photo_required` and a `backroom-settings` POST; Phase 3 adds the reminder schedule.

**Worker.** Every action goes into `ACTION_BUSINESS` as `"bl"` (`worker.js:5785`). The business gate
refuses anything unclassified. Store scope is `canAccessStore` (`worker.js:17902`).

| Action | Who | Notes |
|---|---|---|
| `backroom-count` GET | page `view` | categories for that due date, counts, notes, submission, window state (`closed`/`open`/`late`/`missed`) |
| `backroom-submit` POST | page `edit`, **not executive** | refuses `closed`; `late` allowed only if not yet submitted, unless admin/superuser; replaces the week's rows in one `env.DB.batch` (27 rows × 5 binds is over D1's 100-bind limit, so one statement per row or `json_each`); appends to the log |
| `backroom-log` GET | page `view` | 8 or 13 weeks for one store: per-category cells, totals, submitter, late/missed |
| `backroom-all` GET | admin, superuser, executive | by category for one due date, or totals by week; **role check, not page grant**, because a manager must never see other stores |
| `backroom-categories` GET/POST | GET page `view`; POST admin/superuser | POST takes a diff `{add:[{name, group}], retire:[id]}` and stamps the next count that hasn't opened |

`canUsePage` admits every FINANCIAL role, executive included (`worker.js:18076`). So write actions need an
explicit role refusal, the way Opportunity Buys does with `obRequireEdit`. The page entries go into
`ACTION_PAGE` (`worker.js:17978`) under page id `backroom`. The view actions are `view`, and submit is `edit`.

**Page.** `nav-backroom` goes in the Inventory group after Inventory Receiver (`index.html`). Its gating
sits next to Bin Dump's (`binDumpRoles` or `pageLevel('backroom') ≥ 1`), and its entry in the nav→business
map (`index.html:40882`) is `'bl'`. The Menu page picks it up from the sidebar with no second edit.
`GRANTABLE_PAGES` (`index.html:40075`) gets `{ id:'backroom', label:'Backroom Inventory', nav:'nav-backroom' }`,
**appended last**, because `landingPageFor` picks the first granted page. `#page-backroom` has the tabs
from the preview. Its colours are page-scoped `--bk-*` variables (light literals, dark through
`rgb(var(--op-*))`, as `--dr-*` does), and it follows DESIGN.md §4.8, all eight traps. The draft is
kept in `localStorage` per store and due date until submit. Native `confirm()` is out: use `uiConfirm()`.
Bump `CACHE_NAME` in `sw.js` (v333 on main).

**Tests.** `scripts/test-backroom.mjs` drives `worker.fetch` on `node:sqlite`, never regex-extracted
functions. It covers:
- the role matrix: manager on own store ✓ / other store 403; associate with grant ✓ / without 403;
  executive reads ✓ / every write 403; admin any store ✓
- the window: closed refused; late flagged; a manager editing after the deadline is refused, an admin is not
- blank = 0
- the category effective-date rule
- that every action is in `ACTION_BUSINESS`

`scripts/test-associate.mjs` already pins `GRANTABLE_PAGES` against `ACTION_PAGE`. The new
`scripts/browser-backroom.mjs` covers both themes, computed contrast, phone width, and a second render.

### Phase 2: pallet photos (migration-098) — building 2026-12-03, branch `claude/backroom-photos`

- `backroom_photos (id TEXT PK, store, due_date, category_id NULL, r2_key, content_type, taken_by, taken_at,
  deleted_at NULL)`.
- `backroom-photo-upload` POST (page `edit`, not executive). It copies Bin Dump's upload (`worker.js:30960`):
  base64 JSON with an 8 MB cap, and the key is `backroom/{store}/{due}/{uuid}.jpg`. The client sends a
  1280px image and a 320px thumbnail, which is stored at `thumbKeyOf(key)` (`worker.js:17487`).
  The client reuses `psShrink` (`index.html:31225`) and the `syncCameraCapture` input pattern: rear camera
  on a phone, file picker on a desktop.
- `backroom-photo` GET (page `view` plus store access) streams the original or the thumbnail. It is the
  **only** way a photo is served. Never a public `/p/` link: an R2 UUID is a permanent link
  (bargainlane-website memory).
- `backroom-photo-update` (re-tag) and `backroom-photo-delete` (page `edit`): allowed before the deadline,
  and to admin/superuser any time. Delete asks first in the UI.
- **Retention.** The nightly 03:55 UTC job deletes the R2 original and thumbnail for every photo whose due
  date is more than 8 weeks old, then sets `deleted_at`. It deletes **by the keys in those rows only**,
  never by listing the `backroom/` prefix: `MEDIA` is `bl-marketing-media`, shared with Marketing. The
  test proves a photo at 7 weeks 6 days survives and that no key outside the rows is touched.
- `photo_required` is enforced at submit, in the worker and not only the page.
- DESIGN.md gets the photo grid and lightbox as a §4.8 variant.

### Phase 3a: FW2, the location switch and the weekly summary email (decided 2026-12-03)

James (Brian's boss) sent the layout he wants: his hand-made "Weekly Backroom Inventory Summary — Wk48" email.
A preview built from the Hub's own Nov 30 counts matched it number for number for the four stores that counted.

| # | Decision | Who |
|---|---|---|
| E1 | A weekly "Weekly Backroom Inventory Summary — WkNN" email, laid out like James's, **replaces** Phase 3's admin summary | Brian |
| E2 | It goes to the people a **superuser picks** in Setup. On a cron the recipient list IS the access control: they see every location | Brian |
| E3 | It sends as soon as every location has submitted the due count; otherwise **Tuesday 8:00 AM ET**, naming who is missing. A superuser can change the time | Brian |
| E4 | A location with no count shows "no count" and is left out of every total and change (like-for-like), never 0 | Claude default |
| E5 | **FW2 is the warehouse**, a Backroom-only location: the same 27 categories, its own column in the category table, the same Monday deadline, counted by admins and superusers. Its past weeks will be backfilled from Brian's sheets | Brian |
| E6 | **South Bend is closing**: switched off in Backroom. Its past weeks stay | Brian |
| E7 | WkNN = the fiscal week (Sun–Sat) that ended the Saturday before the due Monday: Nov 30 → Wk48 (James's label), Dec 7 → Wk49 | Claude, from James's email |
| E8 | Sent once per due date. Setup has a superuser "Send now", which re-sends with "(Updated)" in the subject | Claude default |

**PR 1 — locations (no migration).** FW2 and the per-location switch, so FW2 can count and South Bend is not due
from the count due Dec 7. Contract:
- `BACKROOM_LOCATIONS = { FW2: "FW2" }` in the worker. FW2 is **not** in `ALL_STORES`, so no sales, labor, bin or
  marketing page can see it. Inside `handleBackroom` every `storeActionGuard` becomes `backroomStoreGuard(store,
  user, corsJson, opts)`: a store goes through `storeActionGuard` unchanged; FW2 may be READ by admins,
  superusers and executives who hold every open store (a scoped executive does not see it) and WRITTEN
  (submit, photo upload, re-tag, delete) by admins and superusers only (`403 ADMIN_ONLY` otherwise; anyone else
  `403 NO_STORE_ACCESS`). FW2's `from` is 2026-12-07, its first expected count: an earlier week with nothing
  entered is `"none"` (not started), never Missed, so FW2 doesn't open on an "overdue" Nov 30.
- **The switch** lives in `page_settings.backroom.json` as `stores_off: {"BL2": [{"from": "2026-12-07", "to": null}]}`:
  periods, so switching a location back on never rewrites the weeks it was off. Off means "not expected":
  - **Off** from the first count the location still owes: the late one if it hasn't done it, else the upcoming
    one, or the week after if it has already counted the upcoming one. A count that was made is never switched
    off, and the log and All stores still show any off week that has a count.
  - **On** again from the upcoming count: a week whose deadline passed while off stays off. An undo inside the
    same window (the period started at the upcoming count or later, or at this late week) removes the period.
  - Switching to the state it is already in writes nothing. A malformed stored `stores_off` is replaced.
  - `backroom-location` POST `{store, on}` (admin and superuser): `json_patch` on `$.stores_off`, one statement, so
    two admins switching different locations cannot overwrite each other. Answers the new `locations` list.
  - `backroom-categories` GET adds `locations: [{store, label, on, offFrom}]` (every open store, then FW2) for
    admins and superusers.
  - Writes to an off week answer `409 LOCATION_OFF`. `backroom-count` answers `editReason: "off"` and `off: true`.
  - `backroom-log` leaves off weeks out, as it leaves out the weeks after a store closed.
  - `backroom-all`: a location off for the due date is not listed in the due view; in the weeks view an off week
    has status `"off"`, and a location off for every week shown is left out.
- Locations, in order: open stores in `ALL_STORES` order, then FW2. The page's Store box adds FW2 for admins,
  superusers and executives.
- **FW2 backfill:** `backroomFirstDue` (where "Missed" starts) leaves Backroom-only locations out, so an FW2 row can
  never turn a store's weeks Missed. Lists still start at the stores' first week (Oct 5 in prod), so FW2 weeks
  before that would be stored but not shown: backfill FW2 from Oct 5, as the stores were.

**PR 1 shipped 2026-12-03** (#437, worker 824eec80).

**PR 2 — the email (migration-100) — API contract (fixed 2026-12-04).**
- **Settings** in `page_settings.backroom.json`: `summary_recipients` (user ids) and `summary_fallback_time`
  ("HH:MM", default "08:00", on the day after the due date, Eastern). Both are written by superusers only.
- **`backroom_summary_sends`** (migration-100) logs every send. The automatic one claims its row first: an
  `INSERT OR IGNORE` against a partial unique index on `due_date WHERE kind = 'auto'`, so only one is ever sent.
- **The minute cron** (`processBackroomSummary`, through `superviseCronJob`) looks at the count in play: the
  upcoming one once it has opened, else the one before it, until the next count opens. It sends when:
  - every expected location has submitted ("all in"), or
  - the fallback time has passed, naming who is missing.

  Expected locations are the open stores and FW2, minus any switched off for that count and FW2 before its
  `from`. It does nothing while migration-100 is missing, no recipient is saved, or nothing is expected.
- **Recipients** are resolved at send time to active users with an email. One Resend call goes to each, with
  idempotency key `backroom-summary:<due>:<send id>:<user id>`.
- **The email** (`backroomSummaryData` + `backroomSummaryHtml`, pure) has subject "Weekly Backroom Inventory
  Summary — WkNN". It has:
  - **The four-week trend:** every location expected that week or counted in it, then a total row and a
    like-for-like Δ%.
  - **The category detail** for the count: one column per location that counted, plus a total. Categories
    no location has are left out, and 0 shows as "–".
  - **Footer rows:** total, last week, change. "No count" is never 0 and never in a total.
  - **A note** naming locations that had not counted.
  - WkNN is `daily_sales.week` on the Saturday before the due date, or else "Week ending Sat, Dec 5".
    Every name is HTML-escaped (categories are admin-edited).
- **Actions** (superuser only, classified `bl`, not page actions):
  - `backroom-summary` GET: settings, candidate people (active, with an email), the count in play, its status
    (sent? who is missing? when the fallback is), and the last 5 sends.
  - `backroom-summary-settings` POST `{recipients, fallbackTime}`: every id must be an active user; one
    `json_set`.
  - `backroom-summary-preview` GET `?due=`: `{subject, html}`, and sends nothing.
  - `backroom-summary-send` POST `{due?}`: sends now to the saved list. The subject adds " (Updated)" when the
    count was already sent (E8).
- **The page:** Setup › Weekly summary email (superusers only) has the recipient checklist, the fallback time,
  a status line, Preview (a sandboxed iframe) and Send now (`uiConfirm`).
- **From the review (2026-12-04):**
  - 🛑 Staging runs the minute cron with live Resend credentials, so the automatic send is skipped when
    `API_ORIGIN` contains "staging", and a manual send there is subjected "[STAGING] …".
  - Recipients are re-checked at every send (active, with an email, and a superuser or holding a 'bl' grant), and the
    same rule fills the picker and validates a save.
  - A throw alerts the superusers at most once an hour (KV `backroom-summary:alert`).
  - A week nobody counted totals "—", never 0, and weeks before the stores' first count read "—".
  - Send now answers 409 `TOO_SOON` within a minute of the last one, and 502 `NOT_SENT` when nobody got it.
  - The claim uses `ON CONFLICT (due_date) WHERE kind = 'auto' DO NOTHING`, so any other constraint failure throws.

### Live Sales location + half pallets (2026-12-08) — branch `claude/backroom-live-sales`, no migration

Brian: "add 'Live Sales' channel with the stores and FW2 warehouse. Also add the option for half pallets, as Live
sales will dip in a pallet and only take half." Asked and answered the same day: **the Live Sales team counts it
too** (not only admins, as FW2), and **halves at every location**.

- `LIVE` ("Live Sales") is a Backroom-only location after FW2, with the same categories. First expected count
  Mon Dec 14; earlier weeks read "Not started", never Missed. It has a Setup switch, a column in the weekly email,
  and a row in All stores, like FW2.
- Who: anyone holding a Live Sales grant sees it; its managers and admins (grant role) count it; admins and
  superusers count it; executives who see FW2 see it, read-only. A Live Sales account without Bargain Lane sees
  Live Sales alone. The business gate's `ACTION_ALSO_BUSINESS` lets a Live grant reach backroom-count, -submit,
  -log and the photo actions; every other backroom action stays Bargain Lane's. 🛑 `backroomStoreGuard` requires
  Bargain Lane for every store, because canAccessStore's `users.stores` fallback would otherwise hand a Live-only
  account its legacy stores (pinned by scripts/test-backroom-live.mjs).
- The team reaches the page from a "Backroom Inventory" item in the Live Sales sidebar, which opens on Live Sales.
- Reminders: Live Sales' go to the Live Sales team's managers; FW2's picked list stays FW2's.
- Halves: a count is 0–999 in steps of ½. `backroom_counts.pallets` is INTEGER-affinity, which stores 2.5 as a
  REAL and its CHECK still holds, so no migration. The page has a ½ toggle on every row (and takes "2.5" typed);
  the page and the email print 2½, never 2.5.

### Phase 3: Page reminders + summary + email (migration-099) — reminders only; its summary is replaced by Phase 3a (E1)

**Built 2026-12-04 (branch `claude/backroom-reminders`, migration-101).** Decided with Brian that day:

| # | Decision | Who |
|---|---|---|
| R1 | Monday 10:00 AM and 6:00 PM, then 10:00 AM each day Tue–Sat while the count is missing; admins can change them. The deadline stays Monday 11:59 PM: no deadline editor, so the 🛑 re-key trap below is not opened | Brian |
| R2 | The settings live in a new **Admin › Page reminders** tool (Backroom Inventory its first page), for admins and superusers in Bargain Lane | Brian |
| R3 | FW2 has no manager: its reminder goes to admins and superusers picked in that tool | Brian |
| R4 | Per-reminder messages, a summary and a per-store chip were dropped: the summary is Phase 3a's email, the chip is Phase 3a's location switch | Claude |

**API contract (as built):**
- `page_settings.backroom.json.reminders` = `{enabled, times: [{day, time}], overdue_time, email_mode, skips, fw2_recipients}`.
  `day` is days from the due date (0 = the due day; down to −`opens_days_before`); every time must fall inside the
  open window. Absent = off, Monday 10:00 + 18:00, overdue 10:00, `nopush`.
- `processBackroomReminders` on the minute cron (its own `waitUntil`, supervised; a throw alerts at most hourly):
  the count in play and the one before it; each reminder whose time is within the last 10 minutes; each expected
  location (3a's switch and FW2's `from` respected) with no submission; a skipped week sends nothing. Claim
  `reminder_sends (page, store, due_date, kind)` with `ON CONFLICT … DO NOTHING`, then send. `kind` is `d0@10:00`
  (before the deadline) or `late1@10:00` (a day after). Staging never sends.
- Recipients, re-read every run: active managers (not associates: `pin_hash`) whose Bargain Lane grant covers the
  store; for FW2, the picked people who are still active admins/superusers in Bargain Lane with an email.
  `backroom_alerts = 0` (Settings › Notifications › Backroom count) gets nothing.
- Push to each device (a 410/404 device is deleted); email (`resendSend`, one call each, key
  `backroom-reminder:<due>:<store>:<kind>:<user>`) when no device took the push (`nopush`), always (`all`) or never (`off`).
- Actions (admins and superusers, classified `bl`, not page actions): `backroom-reminders` GET (settings, deadline,
  the next 8 due dates, who is missing now, FW2 candidates, the last 20 sends, `migrated`), `backroom-reminders-save`
  POST (validated; switching on needs migration-101: `503 NOT_MIGRATED`), `backroom-reminders-test` POST (push to
  the caller only; `409 NO_DEVICE`).
- `push-subscription-status` adds `backroomAlerts` (null before migration-101, so the page hides the switch);
  `update-notif-prefs` takes `backroom_alerts`.


- `page_settings.json` gains the schedule: `due_dow`, `due_time`, `opens_days_before`, `reminders[]
  {off, time, msg}`, `daily_repeat`, `summary {enabled, off, time}`, `email_mode` (`nopush` / `all` /
  `off`), `stores {}`, `skips []`, and `enabled`, **seeded false**. Nothing sends until an admin turns it
  on and saves.
- 🛑 **A due-day change must not re-key the past** (review finding, 2026-12-03). Today a due date is valid
  only if it falls on the CURRENT `due_dow`, and the log and the dues lists step back 7 days from the
  upcoming one. So changing Monday to Friday would turn every past Monday into a non-due date and drop it.
  The schedule editor must keep each schedule with the due date it starts from, and every rule must read
  the schedule in force for that week.
- ⚠️ migration-099 is taken (Whatnot's `account` column, 2026-12-03): Phase 3a's email is migration-100, and the
  reminders take the next free number.
- `reminder_sends (page, store NULL, due_date, kind, sent_at, push_n, email_n, UNIQUE (page, store,
  due_date, kind))`. 🛑 SQLite treats NULLs as distinct in a UNIQUE index, so a NULL `store` row never conflicts
  and `INSERT OR IGNORE` would claim twice: use `''` for "no store", never NULL. A send **claims its row first** (`INSERT OR IGNORE`) and sends only if the claim
  succeeded, so an overlapping or retried minute cannot push twice.
- `ALTER TABLE notification_preferences ADD COLUMN backroom_alerts INTEGER NOT NULL DEFAULT 1`. This is
  the same pattern as `upload_alerts`. It is not idempotent, so it runs once.
- `processPageReminders(env, now)` runs on the `* * * * *` cron (`worker.js:36017`) in its own
  `ctx.waitUntil` through `superviseCronJob` (`worker.js:11333`), so it can't take the sale scheduler
  down. It looks back 10 minutes, so a missed tick still sends, and all times are in Eastern via the
  existing ET helpers (`getETToday`, `etHourSlot`). Tests cover both clock-change weekends.
- **Recipients are the access control** (cron-bypasses-request-gates memory):
  - Reminders go to active users with `role = 'manager'`, the store in `allowedStores`, and
    `backroom_alerts` on, for enabled, unskipped stores with no submission.
  - The summary goes to active `admin` and `superuser` users who hold the Bargain Lane business and have
    `backroom_alerts` on. Executives are excluded (decision D).
  - Associates get nothing (decision C).
- **Email** goes through `resendSend(env, payload, idempotencyKey)` (`worker.js:18277`), **one call per
  recipient**, because one suppressed address fails a whole multi-recipient send (resend memory). The
  idempotency key is the claim row's key.
- **Summary**: send it once when every enabled store has submitted, or at `summary.off`/`time` listing
  the missing stores, whichever comes first. A late count after that sends nothing.
- **Admin tool**: an `ad-item data-tool="page-reminders"` in the Bargain Lane group. 🛑 `adAllowed`
  (`index.html:27141`) shows admins People only. This tool must be added for `role === 'admin'` the way
  `associates` is, and the worker's `page-settings` POST checks admin/superuser itself.
- **Settings › Notifications** gets a "Backroom count" switch bound to `backroom_alerts`.
- `page-reminders-test` POST sends a push to the caller only. Its button carries the Read-only tag.

**Tests** (`scripts/test-page-reminders.mjs`, driving `worker.fetch` and `scheduled`):
- a second run sends nothing
- only managers of unsubmitted stores get reminders
- a manager with no push gets one email; under `all`, everyone gets both; under `off`, a manager with
  no push gets nothing
- the summary fires early when all are in, fires at its time with the missing list otherwise, and a
  late count afterwards sends nothing
- a skipped week sends nothing
- executives and associates never receive anything
- a disabled schedule sends nothing

## Deploy

Each phase goes in this order, derived from backward compatibility (Destructive Ops rule 6): the
migration first (only adds tables and a column, so old code ignores them), then the worker (new
actions are inert until a page calls them, and the cron does nothing while `enabled` is false), then
the page (Pages builds `main` on merge).

Claude runs no `wrangler` and no migration. Each one is asked for under **Blocked on me** with absolute
paths, a check against `main` first, and a read-only `PRAGMA table_info` check afterwards. Each worker
deploy is confirmed by byte-comparing what's served, with 3 clean passes (rules 5 and 7). After Phase 3's
deploy, Brian turns the schedule on in the tool. That is the first moment anything can push.

## Risks and notes

- **Public repo:** commits, todo entries and test fixtures carry sample counts only, never a store's
  real figures.
- **D1:** no `IN (?,…)` over an unbounded list (100-bind limit); use `json_each`. Tests cover the
  query-plan indexes as `ticket-sizes` does.
- **Business gate:** an action missing from `ACTION_BUSINESS` is a 403 in prod that unit tests miss unless
  they assert the map. Phase 1's test does.
- **South Bend:** it closes soon. Its chip in the tool switches it off, and its past weeks stay in the log.
- **Shared folder:** this folder is on another branch with uncommitted work. The build starts in its own
  worktree from `origin/main`. This plan and the preview go there, and so does the `tasks/todo.md` entry.

## Phase 1 — API contract (fixed 2026-12-03)

Times are UTC ISO strings; due dates are `YYYY-MM-DD` in Eastern. Category ids are numbers, but JSON
object keys are their string form (`{"12": 4}`). Every action is GET or POST on `?action=…`, cookie
session as everywhere else. A missing migration answers **503 `{code:"NOT_MIGRATED"}`** on every action.

**The window** for due date D (settings: `due_dow` 1 = Monday, `due_time` "23:59", `opens_days_before` 1):
`opensAt` = midnight Eastern, `opens_days_before` days before D. `dueAt` = D at `due_time` Eastern, to the
end of that minute. `nextOpensAt` = `opensAt` + 7 days. `state` is `closed` before `opensAt`, `open`
up to `dueAt`, `late` up to `nextOpensAt`, and `locked` after that. The **upcoming** due date is the first D
whose `dueAt` has not passed. The **target** a store's This week shows is the previous due date when it is
`late` and that store has not submitted it, otherwise the upcoming one.

**Who:** `view` = `requirePage('backroom','view')` (every financial role, or an associate with the grant);
`edit` = `requirePage('backroom','edit')` and **not** an executive (403 `READ_ONLY`). Store scope is
`storeActionGuard` (a closed store reads, never writes). Managers and associates write while `open`, and
while `late` only if the store has not submitted; admins and superusers write any due date that has opened.
Nobody writes a week before the first one any store counted (409 `BEFORE_START`), and before anyone has, only the
upcoming week: "missed" is measured from that first week. Every action needs a signed-in person; the
X-Snapshot-Secret header is refused (403 `NEEDS_USER`). A first submission that loses a race answers 409 `ALREADY_SUBMITTED`.

| Action | Method | Who | Body / query → 200 |
|---|---|---|---|
| `backroom-count` | GET | view + store | `store`, optional `due` (default: the target) → `{ok, store, storeLabel, due, state, opensAt, dueAt, nextOpensAt, categories:[{id,name,group}], counts:{id:n}\|null, notes:{id:text}, submission:{by,role,at,late,editedBy,editedAt}\|null, last:{due,counts,total}\|null, canEdit, editReason:null\|"closed"\|"locked"\|"read_only"\|"submitted_late_admin_only"}`. `last` is the store's most recent submitted count before `due`. |
| `backroom-submit` | POST | edit + store | `{store, due, counts:{id:n}, notes:{id:text}}` → `{ok, total, submission}`. Every category in that due date's list is saved; a missing or blank one is 0. Integers 0–999, notes ≤ 200 chars, an id outside the list is 400. 409 `NOT_OPEN` / `LOCKED` / `SUBMITTED_LATE_ADMIN_ONLY`. |
| `backroom-log` | GET | view + store | `store`, `weeks` 8 or 13 → `{ok, store, storeLabel, upcoming, weeks:[{due, status:"ok"\|"late"\|"missed"\|"due", by, role, at, total\|null, counts:{id:n}\|null}], categories:[{id,name,group,addedFrom,retiredFrom}]}`. Newest first. It ends at the upcoming due date if that is submitted, otherwise at the previous one. `due` = not submitted and not yet locked; `missed` = locked with no submission, on or after the first due date any store submitted; `none` = a locked week before that (Backroom Inventory had not started). A category outside a week's list has no key in that week's `counts`. |
| `backroom-all` | GET | admin, superuser, executive; rows = the caller's `allowedStores` (open stores only) | `due` (default: upcoming) → `{ok, due, prevDue, state, dueAt, dues:[9 most recent due dates, newest first], categories:[…as log], stores:[{store,label,status,by,role,at,total,prevTotal,counts,prevCounts}]}`. `view=weeks&weeks=8` → `{ok, view:"weeks", dues:[…], stores:[{store,label,weeks:[{due,status,total}]}]}`. |
| `backroom-categories` | GET | view | → `{ok, effectiveFrom, effectiveOpensAt, canEdit, categories:[{id,name,group,addedFrom,retiredFrom}]}`: everything in use on or after `effectiveFrom`, including changes waiting for it. |
| `backroom-categories` | POST | admin, superuser | `{add:[{name, group\|null}], retire:[id], restore:[id]}` → same as GET. Changes stamp `effectiveFrom`, the next due date whose count has not opened. Names are 1–40 characters and unique among those in use, case-insensitively. Groups are ≤ 30 characters. Retiring one that was added for `effectiveFrom` and never used deletes it. `restore` undoes a retire still waiting for `effectiveFrom`. |

Phase 1 has no photos and no reminders. The page's Setup tab is **Categories** only; `photo_required` and its switch come in Phase 2.

## Phase 2 — API contract (fixed 2026-12-03)

migration-098 adds `backroom_photos`. A **photo** in any answer is
`{id, categoryId|null, by, role, at, url, thumbUrl}`. `url`/`thumbUrl` are query strings for the worker
(`?action=backroom-photo&id=…[&thumb=1]`); the page prefixes `WORKER_BASE` and loads them as `<img>` (the
session cookie rides along: api.* and www.* are the same site). `categoryId: null` = "Whole backroom".

**Who may change a photo** is who may change that count (the Phase 1 write rule, same codes): managers and
associates with edit while it is `open`, or `late` and not yet submitted; admins and superusers any opened
week; never an executive; never before the first counted week (`BEFORE_START`). Adding, re-tagging or
deleting a photo does not touch the submission.

| Action | Method | Who | Body / query → 200 |
|---|---|---|---|
| `backroom-count` | GET | (Phase 1) | adds `photos:[photo]` (live ones, oldest first), `photoRequired`, `photoLimit` (30), `photosReady` (false until migration-098) |
| `backroom-photo-upload` | POST | edit + store + the write rule | `{store, due, categoryId\|null, image_b64, media_type, thumb_b64}` → `{ok, photo}`. `media_type` image/jpeg, image/png or image/webp; image ≤ 8 MB of base64, thumbnail ≤ 512 KB (JPEG). 400 `BAD_PHOTO` / `UNKNOWN_CATEGORY`, 409 `TOO_MANY_PHOTOS` at 30 per count, plus the write rule's codes. |
| `backroom-photo` | GET | view + store | `id`, optional `thumb=1` → the image bytes (`Cache-Control: private`). 404 if deleted or unknown. |
| `backroom-photo-update` | POST | edit + the write rule | `{id, categoryId\|null}` → `{ok, photo}` |
| `backroom-photo-delete` | POST | edit + the write rule | `{id}` → `{ok}`. Deletes both R2 objects and marks the row deleted; there is no undo. |
| `backroom-photos` | GET | view + store | `store`, `due` → `{ok, store, due, photos:[photo], gone}`; `gone` is true when the week is past the 8-week window and its photos were (or will tonight be) deleted. |
| `backroom-log` | GET | (Phase 1) | each week adds `photos` (live count) and `photosGone`. |
| `backroom-all` | GET | (Phase 1) | due view: each store adds `photos` (live count) and `photosGone`. |
| `backroom-categories` | GET | (Phase 1) | adds `photoRequired`. |
| `backroom-settings` | POST | admin, superuser | `{photoRequired: bool}` → `{ok, photoRequired}`. Applies at once. Turning it on before migration-098 is 503 `NOT_MIGRATED` (it would refuse every submit). |
| `backroom-submit` | POST | (Phase 1) | 409 `PHOTO_REQUIRED` when the setting is on and the count has no live photo — not for a week past the 8-week window, whose photo would be deleted that night. |

Without migration-098 the photo actions answer 503 `NOT_MIGRATED` and every other answer carries
`photos: []` / `photos: 0`, so the worker can deploy first.

**Retention** (nightly, 03:55 UTC): photos whose due date is more than 56 days before today (Eastern) lose
their two R2 objects, then their row is marked `deleted_by = 'retention'`. Up to 500 a night, in ONE R2 call and
ONE update (the 03:55 run is near its subrequest cap); an R2 failure marks nothing and reports an error (job
alert), so the batch is retried the next night. A row whose key is outside `backroom/` is never deleted from R2
but is marked `retention-refused`, so it cannot block the queue. A photo 7 weeks 6 days old survives.
