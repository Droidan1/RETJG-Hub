# Bargain Lane website + Hub publishing: reviewed plan (2026-11-23)

Status (2026-11-25): **Phase 1a live in production** (#418: migration-093 + worker). **Phase 1b part 1 live** (#419: the Hub's
Marketing › Bin Preview page, admins and superusers only). **Part 2 built:** the Dupont page, in the private repo
`Droidan1/bargainlane-site`, not deployed. **Part 3:** the click-through demo below.
Nothing was changed in staging, production, Buffer or DNS.

---

## 1. Phase 0: what the Hub already has

| Need | In the Hub today? | Use it / gap |
|---|---|---|
| Staff sign-in, roles, store scoping | Yes. Session cookie on `retjghub.com`. `allowedStores()` / `canAccessStore()`. Fail-closed business gate: every new `?action=` must be declared in `ACTION_BUSINESS`, or it gets a 403. | Reuse as is. |
| A reviewer / approver role | **No.** Content Studio drafts, scheduling and publishing are admin/superuser only (`requireInventoryAccess`). Managers can upload but can't see drafts. | New rule (see §4.3). |
| Audit of who approved or pulled | **No.** `marketing_publish_log` has no actor column. `marketing_drafts` records only `created_by`. | New table. |
| Phone photo upload | Yes. `photo-upload`: phone downscale to 2048 px, R2 `marketing/{store}/{type}/…`, 15 MB cap. | Reuse. |
| Bin preview drafts | Partly. Every `bins` upload auto-creates one Facebook draft per store per *upload week* (`ensureAutoDraftForPhotos`). There is no sale date, no submit/approve/pull, and no website window. | Reuse the burst-safe pattern, not the table (see §4.2). |
| Public images | Yes. `/p/<id>-<uuid>.<ext>` was built for Buffer. 🛑 **A bins photo is public from the moment it is uploaded, not when it is approved**, and the link never expires. | Website must use an approval-checked image route. |
| Public JSON for a website | **None.** The only key-gated reads use `MORNING_BRIEFING_KEY`, which covers every store and includes financials. Never give that key to a site. | New public route. |
| CORS for another domain | No. `ALLOWED_ORIGINS` is the three `retjghub.com` hosts, with credentials. It is also the passkey origin list, so **don't add bargainlane.com there.** | Public route sends its own `Access-Control-Allow-Origin: *` with no credentials, or the site fetches server-side. |
| Store hours, address, phone | **None** (addresses appear only in a code comment). | New store settings. |
| Bin price schedule | **None as data.** It exists only in cover graphics and Clover item names. | New store settings. |
| Holiday overrides | **None.** A code comment says there is no holiday calendar. | New table. |
| Flash sales / campaigns | Free text in the Flow Calendar (which ends 2026-12-26) and a Sign Studio sign type. The sale scheduler changes **Clover prices**, not content. | Phase 2: new entity, same review flow. |
| Buffer | Live. Hub to Buffer with an at-most-once guard: a `handing` log row is written *before* every `createPost`, and a retry adopts only a matching live post. Fake Buffer exists in `test-buffer-publish.mjs`. Dupont's channels: **the Fort Wayne Facebook page shared with Coliseum**, plus Google Dupont. All 8 Buffer channel slots are used (no Instagram). | Reuse the guard pattern in a mock adapter. |
| Time zones | Every store is `America/New_York`, hard-coded in about 30 places. `etWallClockToUtc(wall, tz)` already takes a zone. | Add a per-store `tz` field, defaulting to New York. |
| Sign Studio | `saved_signs`, scoped by owner. | Phase 3 only. |
| Read-only MCP | It has a few writes (supply status and Clover items), each behind a preview plus `confirmToken`, and no content writes. | Phase 3: draft-only tools through the same agent door. |

Dupont = **BL4**. Open stores: BL1 Coliseum, BL2 South Bend, BL4 Dupont, BL14 Battle Creek, BL16 Indy East. BL8 Holland is closed but still in `ALL_STORES`, so the site needs its own list of open stores.

### Earlier work found: branch `feature/shared-website-buffer` (Oct 14–15, never merged)
The design-review session built a backend sketch: `website_campaigns`, `website_photo_sets`, a public `/website/content` feed, `website-control.html`, and a `buffer_outbox`. It has 92 test assertions. **Don't merge or rebase it:**
- It is about 70 PRs behind main.
- Its `migration-078` number is already taken on main (`item_day_lines`).
- It builds a **second** Buffer delivery path beside the live one (migration-079/083). Two paths for one draft is how double posts happen, and its own doc warns about exactly that.
- Approval is admin-only. It has no hours, holidays or sale date.

**Harvest these ideas:** revision numbers for concurrent edits, rejecting skipped or repeated DST hours, a public-field allowlist, and the site clearing prices and offers when the feed fails instead of showing stale ones.

### Current bargainlane.com
- WordPress + Elementor + Astra, with the Rank Math sitemap. **17 URLs total**, no store pages.
- Rewards are Mylty (`start.mylty.co/login?id=23410`). Auction is BidFTA.
- Bin prices conflict across sources:
  - live site: $10 / $6 / $3 / $2 / $1 / $0.50;
  - mockup ("Sept 30 prices"): Fri $12 before 2 PM, $9 after, then $6 / $4 / $2 / $1 / $0.50.

  These go in settings as data, so the pilot uses test values. **Real values are needed before launch.**

---

## 2. Decision: where the website lives

**Recommendation: the publishing backend goes in the Hub; the website goes in its own repo.**

- **Backend in the Hub** (worker.js, a migration, Hub screens in index.html). Reasons:
  - Approvals, store permissions, photos and Buffer already live in the Hub worker.
  - Hub sessions and passkeys are pinned to `retjghub.com`, so a separate backend would have to re-implement auth.
  - Drafts never leave the Hub.
- **Website in a new repo** (e.g. `bargainlane-site`, kept *outside* iCloud Desktop): a small Cloudflare Worker that server-renders pages from the Hub's public JSON. Reasons:
  - **Different release rhythm.** Marketing copy tweaks shouldn't ride the Hub's deploy guard, its 2 MB worker or its `CACHE_NAME` bumps.
  - **The Hub's GitHub Pages owns www.retjghub.com** (one CNAME), and the Hub's service worker caches everything on its origin. A public site there would be served stale.
  - **SEO and launch needs:** server-rendered hours and prices are visible to Google, and the 17 WordPress URLs and QR redirects live naturally in a worker.
  - **No CORS change needed:** server-side fetch. Expiry is enforced on every render.
  - **Failure isolation:** if the Hub is down, the site shows a neutral fallback, never stale prices.
  - Same Cloudflare stack, so there's no new vendor.
- **The contract between them** is one versioned, read-only route: `GET /public/v1/stores/<code>`.

Rejected options:
- **Site inside the Hub repo** (`site/` folder): one PR could change both sides, but it collides with the Pages/CNAME/service-worker setup and mixes customer and staff release cycles.
- **A separate backend worker on the same D1:** a second deploy surface for no gain at this traffic.

The repo is public either way. That's fine for site code, which has no secrets.

---

## 3. Changes to the original plan

1. **"Work from the Hub repo":** yes for the backend; the site gets its own repo (§2).
2. **Scope discipline:** Phase 1 is about two sessions of work. Split it:
   - **1a:** server, data and tests. Covers all six required verifications. Locally provable.
   - **1b:** the Hub screens, the Dupont site page, and a click-through local demo.
3. **Buffer "drafts" vs today's model.** On 2026-10-13 the Hub was set to keep the schedule and Buffer to post at that time. Buffer *drafts* (`saveToDraft`) move scheduling into Buffer. The pilot only creates mock drafts, so this costs nothing now. **Decide before Phase 2's real Buffer test.**
4. **Overlap with the existing bins auto-draft.** Every Dupont `bins` upload already creates a Content Studio Facebook draft. Once Bin Preview also makes social drafts, Dupont would get two. Recommendation: Bin Preview becomes the single owner of social posts for pilot stores, and the auto-draft skips them. That is a one-line guard, made in Phase 2 before Dupont goes live.
5. **Emergency pull must stop the images too.** The website must use an approval-checked image route, not `/p/` (§4.4).
6. **QR inventory:** the current sitemap shows no QR destinations. Marketing has to list what's printed (Phase 3).

---

## 4. Phase 1 design (pilot: Dupont only)

### 4.1 Data: `migration-093.sql` (additive, re-runnable, applied only to local/test databases in this pass)
- `store_settings`
  - Columns: `store` (PK), `tz` (default `America/New_York`), `profile_json` (display name, address, phone, maps URL), `hours_json` (open and close per weekday), `bin_prices_json`, `preview_defaults_json`, `revision`, `updated_by`, `updated_at`.
  - `bin_prices_json` holds tiers per weekday, each `{from:"HH:MM", price}`. The Friday change is `[{from:"00:00",price:12},{from:"14:00",price:9}]`.
- `store_day_overrides`
  - Columns: `store`, `date`, `closed`, `open`, `close`, `bin_prices_json` (nullable), `note`, `created_by`, `created_at`.
  - PK is `(store, date)`. This is the holiday override for hours and/or prices.
- `bin_previews`
  - Columns: `id`, `store`, `sale_date`, `photo_ids` (JSON), `caption`, `status`, `starts_at`, `ends_at` (UTC, computed from store-local wall time), `revision`, `submitted_by/at`, `reviewed_by/at`, `pulled_by/at`, `pull_reason`, `created_at`.
  - `status` is one of `draft | submitted | approved | rejected | pulled`. "Scheduled", "live" and "expired" are worked out from the time window, never stored, so no cron is needed to show or hide one.
  - A unique index stops two live previews for the same store and sale date.
- `content_audit`: `entity`, `entity_id`, `action`, `actor_id`, `actor_email`, `at`, `detail_json`. Covers who submitted, approved, rescheduled, pulled, or edited settings.
- `social_drafts`
  - Columns: `id`, `preview_id`, `channel_key`, `status` (`handing | drafted | error | needs_check`), `remote_id`, `payload_hash`, `attempts`, `created_at`, `updated_at`.
  - **`UNIQUE(preview_id, channel_key)`** is the at-most-once guarantee.

### 4.2 Hub actions (all declared `"bl"` in `ACTION_BUSINESS`; all refuse the leaked `X-Snapshot-Secret`)
| Action | Who | Does |
|---|---|---|
| `bin-preview-save` | Manager of that store, or a reviewer | Creates or edits a draft: photos already uploaded through `photo-upload`, sale date, caption. Uses `expectedRevision` (409 if stale). |
| `bin-preview-submit` | Same | draft → submitted |
| `bin-previews` | Manager: own stores. Reviewer: all of them | List, store-scoped on the server |
| `bin-preview-review` | Reviewer | Approve (with optional start/end; defaults come from store settings), reject with a note, or reschedule. Approval queues the social drafts. |
| `bin-preview-pull` | Reviewer | Emergency unpublish with a reason. Takes effect on the next public read (≤60 s with cache). |
| `store-settings` / `store-settings-save` / `store-override-save` | Read: managers of that store. Write: reviewers | Hours, prices, overrides. Every write is audited. |

### 4.3 Permissions (server-enforced)
- **Submit** = a user whose `allowedStores` includes the store.
- **Review / pull / edit settings** = admin or superuser with Bargain Lane access. This matches who publishes today. A narrower "content reviewer" grant can come later.
- Managers can never approve, even for their own store.

### 4.4 Public read (Hub worker, path-based, returns before the auth gate, next to `/p/`)
- `GET /public/v1/stores/BL4` (GET and HEAD only; any other store returns 404; open stores only) returns:
  - profile;
  - today's hours with any override applied;
  - **the bin price in effect right now**, resolved in the store's local time;
  - the week's schedule;
  - the active preview: only `approved` and `starts_at ≤ now < ends_at`;
  - (SEO plan, Brian 2026-12-18; additive, still `version: 1`) `hours`: the usual week, `sun`…`sat` each `{open, close}`
    or null (closed that weekday), no override in it; `specialHours`: from today through today + 59, oldest first, only
    the dates whose override changes the hours (`{date, closed, open, close}`; a price-only or same-hours override is not
    listed). `week` applies overrides, so it cannot tell a holiday from a usual day; the site's schema.org Store block
    needs the two apart.
- **It never returns** drafts, names, emails, R2 keys or internal notes. Fields come from an explicit allowlist.
- `GET /public/v1/img/<previewId>/<photoId>.<ext>` checks again that the preview is active, so a pull or expiry stops the images too. 🛑 It never carries the photo's R2 UUID: that UUID is the permanent `/p/` link.
- Headers: `Cache-Control: public, max-age=60` and `Access-Control-Allow-Origin: *` without credentials.
- `/p/` stays as it is for Buffer.

### 4.5 Social drafts (mock adapter only)
On approval, the Hub works out the intended channels from a channel map: Dupont = `facebook:fortwayne` + `google:dupont`. For each one:
1. `INSERT … ON CONFLICT DO NOTHING` a `handing` row. Only the request that wins the insert calls the adapter.
2. Call `adapter.createDraft()`. In this pass that is the **mock**, which records each call; there is no Buffer code path.
3. Store `remote_id` → `drafted`.

A retry whose earlier row is `drafted` does nothing. One stuck in `handing` longer than 10 minutes becomes `needs_check` and is **never** sent again automatically. This is the live path's guard, reused as a pattern.

### 4.6 Screens
- **Hub (index.html, DESIGN.md §4.8 styling, both themes):** one "Bin Preview" page. The manager view is Upload → pick sale date → Submit, using the existing phone uploader. The reviewer view is a queue with a phone-sized preview card and Approve / Schedule / Pull. There is also a small "Store settings" panel.
- **Site (new repo):** the Dupont store page only, phone-first, in the Fresh Finds look:
  1. today's bin price and when it changes;
  2. hours today (including a holiday notice);
  3. Directions button;
  4. the active bin preview gallery;
  5. a Rewards link to Mylty.

  It falls back to a neutral page when the feed fails.

---

## 5. How success is measured (written before the code)

Each check runs against the real `worker.fetch` in the node harness with a pinned clock. No network, no Cloudflare.

| # | Check | Pass condition |
|---|---|---|
| E1 | Start / expiry | An approved preview is absent 1 s before `starts_at`, present at `starts_at`, absent at `ends_at`. Images follow the same rule. |
| E2 | Wrong-store denial | A BL2 manager gets 403 on save/submit/list for BL4, and gets 403 on review even for BL2. |
| E3 | Draft privacy | Draft, submitted and rejected previews never appear in `/public/v1`. Their image route returns 404. The response contains no emails or R2 keys (checked against an allowlist). |
| E4 | Emergency pull | After a pull the preview and its images are gone on the next read. `content_audit` has the actor and reason. |
| E5 | Price override | Friday 13:59 local → $12 and 14:00 → $9 (test values). A holiday override for that date replaces both hours and price. A DST-change week resolves correctly. |
| E6 | No duplicate draft | Approving twice, two concurrent approvals, and a retry after a "lost" adapter response each produce exactly one mock call per channel. A stuck `handing` row → `needs_check`, with zero re-sends. |
| E7 | Gate completeness | `npm test`, including `test-business-gate.mjs`, stays green with the new actions declared. The leaked secret is refused on review/pull. |
| E8 | UI | Playwright (`scripts/browser-bin-preview.mjs`, stubbed API) at 390 px and 1440 px, light and dark, contrast ≥ 4.5:1 measured. The site page gets the same checks in its repo. |

**Demo (1b), built 2026-11-25:** `scripts/demo-site-pilot.mjs` runs the real Hub worker (harness: sqlite D1, in-memory
R2) serving the built app, and the Dupont page from the site repo reading it, all in one process with made-up data.
Every outside call is refused, and sign-in is a demo-only persona page (no auth code changes).

    bash scripts/build.sh < /dev/null
    node scripts/demo-site-pilot.mjs            # this computer only: open http://127.0.0.1:8788/demo
    node scripts/demo-site-pilot.mjs --lan      # also a phone on the same Wi-Fi (it prints the address)
    node scripts/demo-site-pilot.mjs --check    # the flow below, headless; exit 1 on any failure

`SITE_DIR` points at the site repo (default `~/Projects/bargainlane-site`); `--check` needs playwright-core and Chrome.
Seeded: Dupont's page switched on with a sample address and test prices, 8 generated bin photos, and one preview for
tomorrow waiting for review. Previews there start 2 days before their sale day, so an approval shows at once.

The run-through:
1. Sign in as **Alex, Bargain Lane admin**. Bin Preview opens with "1 waiting for review".
2. Open it and **Approve**. Open the Dupont page: the sneak peek and its 3 photos are there.
3. Back in the Hub, **Pull from site** with a reason. Reload the Dupont page: the photos are gone and their links 404.
4. Change a bin price or add a holiday in **Store page settings**, save, reload the Dupont page.
5. Sign in as **Dee, Dupont manager**: she makes and submits previews for Dupont, with no review or settings controls.

---

## 6. Order of work

**1a: server and tests (first session)**
1. Fresh worktree off `origin/main`. Not this checkout: it holds the unmerged hourly-push fix.
2. Write `scripts/test-bin-preview.mjs` with E1–E7 failing.
3. Add `migration-093.sql`, the store-settings resolver (hours, price tiers, overrides, tz), the preview actions with audit, the public route and image route, and the social-draft guard with the mock adapter.
4. Run `npm test` until it's green. Add `.dev.vars` and `.env` to `.gitignore`.
5. Open a PR. Nothing is deployed: the migration and worker stay unapplied until Brian asks.

**1b: screens, site and demo (second session)**
6. Hub Bin Preview page, store settings panel, and the Playwright check (E8).
7. Create the `bargainlane-site` repo locally with no remote until approved: the Dupont page, its tests, and a fixture copy of the v1 JSON.
8. Demo script. Write up how to run it, what passed and what didn't.

---

## 7. Backlog (not in this pass)

**Phase 2**
- Home, Deals, Bargain Bins, Stores, Rewards pages.
- Flash Sales using the same review flow: eligible stores, window, images, auto-expiry.
- The auto-draft skip for pilot stores (§3.4) and the Buffer draft-vs-schedule decision (§3.3).
- Real Buffer adapter, tested in a designated test channel **after separate approval**.
- Staging rollout. 🛑 Staging is not a sandbox: it holds live Clover/Buffer/Meta credentials and runs the every-minute cron. Review it before any deploy there.
- Pilot one full Fri→Wed bin cycle and one flash sale at Dupont.

**Phase 2, slice 1 (started 2026-11-25): making the Dupont pilot real.** Dupont managers get Bin Preview (they make and
submit; admins review); the site goes to its workers.dev test address with SITE_STAGE=preview (noindex everywhere);
Brian enters Dupont's real details and switches its page on; then one real Fri→Wed cycle. Slices 2–4: social posts,
Flash Sales, the rest of the site. **Live 2026-11-25:** Dupont's page is on at the test address (Thanksgiving closed).

**Phase 2, slice 1b (LIVE 2026-11-30): retail on the store page.** Brian: "make sure retail is also highlighted if
that's a store main page". Today the page is all bins. Dupont already uploads retail photos (216 in all, 34 in the last
30 days, latest Nov 13; 88 bin photos in the same 30 days), so retail goes through the **same review flow** as bins.

- **Data, `migration-094.sql`** (Brian runs it; staging, then prod): `bin_previews.kind TEXT NOT NULL DEFAULT 'bins'`,
  `'bins'` or `'retail'`; every existing row becomes `'bins'`. The one-approved-per-day index becomes per kind
  (`store, kind, sale_date`), so a bin preview and a retail highlight can share a day. No data is rewritten. Not
  re-runnable (SQLite has no `ADD COLUMN IF NOT EXISTS`); a second run stops at the ALTER having changed nothing.
  The standing retail line lives in `store_settings.profile_json` (`retailLine`, up to 160 characters): no column.
- **Worker (backward-compatible):** `bin-preview-save` takes `kind` (default `bins`); a retail preview takes only this
  store's retail photos and a bin preview only bin photos, checked in the save, the feed and the image route.
  `bin-preview-photos` takes `type=bins|retail` (default bins). For retail, `saleDate` means "show from"; the
  default window is that day's opening to closing six days later (7 days), and reviewers can reschedule as today.
  Approving a retail highlight queues **no** social draft (social is slice 2). A profile saved without `retailLine`
  keeps the stored one, so an older page cannot wipe it.
- **Feed (stays `version: 1`, additive):** `binPreviews` becomes bins only (🛑 without that filter the live site would
  show retail photos as "Sneak peek: bins"); new `retailHighlights` (same shape, `showFrom` for `saleDate`) and
  `profile.retailLine`.
- **Site:** a "New on the shelves" card directly under Bins today / Today: the newest live retail highlight (caption +
  photos), else the standing line, else no card. Title and description mention retail. Older feeds without the
  fields render as today.
- **Hub page:** "New preview" asks Bins or Retail; the picker shows that kind's photos; list rows get a Bins/Retail
  chip (DESIGN.md §4.8); Store page settings gets the retail line. Same people as today: pilot managers make and
  submit, admins approve and pull.
- **Measured by:** a retail preview with a bin photo is refused (and the reverse); the feed's `binPreviews` never holds
  a retail highlight; a retail image URL 404s once pulled or expired and never serves a bin photo; a bin preview and a
  retail highlight approve on the same day, two retail ones don't; no social draft for retail; an old-shape profile
  save keeps `retailLine`; the site card in Chrome at phone and desktop, light and dark, contrast ≥ 4.5:1; the demo
  walks a retail highlight from submit to the page and back off. Each check fails on main.
- **Deploy order:** migration (staging, prod) → worker → site → merge the Hub page. The worker needs the column; the
  page needs the worker; the site reads either feed shape.

**Phase 2, slice 1c (LIVE 2026-11-30, site f307f072): a second store page on the preview site.** Brian: "Plan turning on the
next store's page on the preview site". Store: **BL1 Coliseum** (Brian, 2026-11-30).

- **Why BL1:** it is in the same city as Dupont, so it tests the multi-store question that matters before launch
  (a Fort Wayne shopper on the other store's page). It has 3 active managers, steady uploads (39 bin and 25 retail
  photos in the 30 days to Nov 30) and a Google Business channel already. Alternative: BL16 Indy East uploads the most
  (105 / 62) but has one manager and is a new city. BL2 has posted no retail photo since Nov 3; BL8 is closed.
- **No Hub code, migration or worker deploy.** The feed, image route and Store page settings already take any store
  (`storeOk`); an admin can pick BL1 on Bin Preview today; the feed 404s until the store's `public` is on.
- **Steps:**
  1. **Site PR** (me): `coliseum` → BL1 in `src/stores.js` (name, maps query for the fallback page). Tests drive both
     pages, and `/stores/holland` still 404s. `browser-check.mjs` walks both pages. `/` keeps redirecting to Dupont
     while the site is a preview: the Stores page is Phase 2 backlog and must exist before launch. Brian deploys the
     site from main. Until BL1 is public, `/stores/coliseum` shows the fallback page (404, noindex).
  2. **Brian, in Hub › Bin Preview › Store page settings, store BL1:** display name, address, phone, maps link,
     hours, **BL1's own** bin prices by day (not Dupont's copied), retail line, holiday closures (Christmas, New
     Year's Day). Then switch Public on.
  3. **Verify** (me): feed and page 3/3; phone width in both themes; contrast ≥ 4.5:1; Dupont unchanged.
- **Not in this slice: BL1 managers on Bin Preview** (`BIN_PREVIEW_PILOT_STORES`). Dupont hasn't run a Fri→Wed cycle
  yet (prod on Nov 30: one bin draft, never submitted), and a second store would double an untried workflow. Add BL1
  after Dupont's first cycle: a one-line page change, browser-check section 7, a cache bump.
- **Rollback:** switch BL1's Public off in the Hub. The page falls back at once; no deploy.
- **Measured by:** the site test that `/stores/coliseum` reads BL1 fails on main; the BL1 feed is 404 before
  Public and 200 after; Dupont's existing site tests pass unchanged.

**Phase 2, slice 1d (LIVE 2026-11-30, site ac6a5280): BL16 Indy East's page on the preview site.** Brian: "Plan turning on BL16
Indy East's page on the preview site". The same steps as Coliseum (slice 1c): no Hub code, migration or worker deploy.

- **What is new:** the first store outside Fort Wayne. Nothing in the site assumes Fort Wayne (the time zone comes from
  the feed, and Indianapolis keeps the same Eastern time as `America/New_York`). With two cities, `/` going to Dupont
  matters more, but it stays until the Stores page (Phase 2 backlog, needed before launch). BL16 shares a Clover
  account with the closed BL12; that does not touch the site, and its photos are filed under BL16.
- **Steps:**
  1. **Site PR** (me): `indy-east` → BL16 in `src/stores.js`, named **"Indianapolis, Indy East"** with the maps search
     "Bargain Lane Indy East Indianapolis IN" (Brian can rename it in the PR). The store-list test becomes three
     stores; new tests copy Coliseum's (reads BL16, names itself, refuses another store's feed, its own fallback),
     each failing on main; the browser check gets an Indy East pass. Brian merges and deploys the site.
  2. **Brian, in Hub › Bin Preview › Store page settings, store BL16.** From Coliseum's first go:
     - display name **"Bargain Lane Indy East"** (the page title and footer use it; Dupont's is "Bargain Lane Dupont");
     - address with a 5-digit ZIP (a ZIP+4 wraps mid-number on phones), phone, and the Google Maps link;
     - hours, and BL16's own bin prices by day;
     - a retail line that says what is new, not "New on the shelves" (that is already the card's heading);
     - Christmas and New Year's Day closures.
     Then switch Public on.
  3. **Verify** (me): feed and page 3/3, phone width in both themes, contrast, Dupont and Coliseum unchanged.
- **Not in this slice:** BL16's one manager on Bin Preview, for the same reason as BL1: after Dupont's first cycle.
- **Rollback:** BL16's Public off in the Hub.

**Phase 2, slice 1e (LIVE 2026-11-30, site 8587a762): BL14 Battle Creek's page on the preview site.** Brian: "Plan turning on
BL14 Battle Creek's page on the preview site". The same steps as Coliseum and Indy East: no Hub code, migration or
worker deploy. With it, every store on the site has a page.

- **What is new:** the first store in Michigan. Battle Creek keeps Eastern time, which is the Hub's default zone
  (`America/New_York`; the Hub validates any zone), and nothing in the site assumes Indiana. The store's name is also
  its city, so "City, Store" would read "Battle Creek, Battle Creek": the site name is **"Battle Creek, MI"** instead
  (Brian can rename it in the PR).
- **Steps:**
  1. **Site PR** (me): `battle-creek` → BL14 in `src/stores.js`, maps search "Bargain Lane Battle Creek MI". The store
     list test becomes four stores; tests copy Indy East's (reads BL14, names itself, refuses another store's feed, its
     own fallback), each failing on main; the browser check gets a Battle Creek pass. Brian merges, then deploys the
     site. 🛑 If `git pull` says "Already up to date" right after the merge, pull again before deploying: Indy East's
     first deploy shipped the old site that way.
  2. **Brian, in Hub › Bin Preview › Store page settings, store BL14:** display name "Bargain Lane Battle Creek";
     address with a 5-digit ZIP and the full street name; phone and Google Maps link; hours; BL14's own bin prices by
     day; a retail line that says what is new; Christmas and New Year's Day closures. Then switch Public on.
  3. **Verify** (me): feed and page 3/3, phone width in both themes, contrast, the other three stores unchanged.
- **Not in this slice:** BL14's two managers on Bin Preview: after Dupont's first cycle, as for BL1 and BL16.
- **Rollback:** BL14's Public off in the Hub.

**Phase 2, slice 2 (built 2026-11-30, not deployed): an approved preview becomes Buffer drafts.** Brian's decisions
(2026-11-30): **Buffer drafts** (not the Hub's Content Studio), **bins and retail**, A yes, B yes, **C: test on Battle
Creek** (South Bend is closing).

- **What is there today (read-only, 2026-11-30):** the Hub posts through Buffer already (Content Studio → Facebook and,
  for Coliseum and Dupont, Google), with guards against double posts; Buffer channels: Facebook for BL1/BL4 (one shared
  Fort Wayne page), BL14, BL16, BL2; Google for BL1, BL4, BL2 only; all 8 Buffer channels are in use. Bin Preview's own
  social path (`queueBinPreviewSocialDrafts` + `social_drafts`) was built for exactly this, but only ever ran against a
  mock. Buffer's API (developers.buffer.com, read 2026-11-30): `createPost` with `saveToDraft: true` makes a draft;
  `deletePost` removes a post; `posts` filters by status; **no idempotency key**; images must be public URLs (the Hub's
  photo links already are). A preview holds at most 10 photos, which is Buffer's Facebook limit: nothing is trimmed.
- **Design.** Approving a preview (bins or retail) creates **one Buffer draft per channel** of its store:
  - **Facebook:** the preview's caption and all its photos (≤ 10), in order.
  - **Google** (Coliseum, Dupont only): the caption without hashtags (≤ 1,500 characters, no phone number) and the
    first photo (JPEG or PNG). If Google would refuse it, that channel is skipped and the review says why.
  - The Hub never schedules or publishes them: marketing reviews and schedules them in Buffer.
  - **At most one draft per preview per channel, even after retries:** the existing guard. A `handing` row is written
    before the call; only the request that writes it calls Buffer; a lost answer becomes `needs_check` and is **never**
    re-sent automatically. A `needs_check` draft is looked up in Buffer (same channel, draft status, same text and
    photo links): found → `drafted`; not found after 10 minutes → an admin's "Send again" button (logged).
  - **Pull** deletes the preview's drafts in Buffer (`deletePost`) while they are still drafts or scheduled there. One
    Buffer has already sent can't be unposted: the review says "Already posted on Facebook: remove it there". The pull
    is logged with who pulled, as today. A pulled preview can't be edited or approved again (a new preview makes new
    drafts), so the drafts of one preview are made once.
  - **Switch, and the separate OK for the first real draft:** a worker setting `SITE_BUFFER_DRAFTS` = `off` (default)
    / `test` / `on`. `test` sends a Facebook draft only, always to **Battle Creek's Page**, whatever the store; `on` to
    the stores' channels. It ships `off`. With it off nothing is ever sent, but a pull still deletes drafts that exist.
    With your OK it goes to `test`, one real approval makes one test draft, we check it in Buffer and delete it, and
    only then `on`.
- **Screens:** the Bin Preview review lists each channel's state ("Facebook, Fort Wayne: draft in Buffer", "Google:
  skipped, phone number in the caption", "check Buffer", "deleted in Buffer"), in place of today's "Social drafts" line.
- **Data, `migration-095.sql`** (Brian runs it; staging, then prod): `social_drafts.channel_id`, `remote_state`,
  `removed_at`, `last_error` (all TEXT, additive, no table rebuild, NOT re-runnable). Without all four the worker creates
  no drafts and calls Buffer for nothing.
- **Measured by** (each fails on main; tests drive `worker.fetch` with a fake Buffer): one approval makes exactly one
  draft per channel with the right channel, text, photos and `saveToDraft`, and never `shareNow`; two approvals at
  once, and a retry, still make one; a lost answer becomes `needs_check` and is not re-sent; a found draft resolves it;
  Google skipped for a phone number, a long caption or a WebP photo, with the reason; retail and bins both; a pull
  deletes drafts and reports one already sent; switch `off` makes no Buffer call at all, `test` only to the test
  channel; nothing is ever scheduled or published; the review line in Chrome, both themes, contrast ≥ 4.5:1.
- **Deploy order:** migration-095 (staging, prod) → worker (switch `off`) → merge the Hub page → your OK → `test`,
  one draft checked and deleted → `on`.
- **To confirm (my proposals in bold):**
  - **A. Keep and finish the guarded path; drop only the mock as the live path.** Decision 3 assumed Content Studio:
    with Buffer drafts, `queueBinPreviewSocialDrafts` is the guard this needs. The fake stays for tests and the local
    demo only (a Cloudflare binding can never supply it).
  - **B. Content Studio's weekly drafts stay, with a note.** Marketing will see a store's week twice: the Hub's weekly
    bins or new-arrivals draft and the Buffer draft. The Content Studio card shows "Also in Buffer as a draft from Bin
    Preview" so only one goes out. Alternative: stop making the weekly Hub draft for a store-week that has an approved
    preview.
  - **C. The test channel is Battle Creek's Facebook** (Brian; South Bend is closing). A draft never posts.
- **Not in this slice:** Instagram; Google for Battle Creek / Indy East (no Buffer channel, all 8 used); scheduling.

**Phase 2, slice 4a (version 1 LIVE 2026-11-30, site b05e7792): the home page.** Brian: "what is the plan for a home page?" → "plan it".
Today `/` opens the Stores page, a stopgap.

- **What the home page replaces** (bargainlane.com, read 2026-11-30): nav Weekly Flyer · Bargain Bins · Auction ·
  Locations · About Us; the weekly-flyer link; 12 department image tiles; an "Indy is coming" announcement (stale: Indy
  East is open); a holiday carousel; bin prices **Fri $10 / Sat $6 / Sun $3 / Mon $2 / Tue $1 / Wed $0.50** (out of
  date: the Hub's schedule is Fri $12→$9 at 2 PM, Sat $6, Sun $4, Mon $2, Tue $1, Wed $0.50); an "Insider" email signup;
  BidFTA auctions; gift cards; Mylty rewards; Facebook, Instagram, YouTube; footer: FAQs, Return Policy, Gift Card
  Program, Loyalty, Terms, Privacy. The site has 14 pages (page-sitemap.xml), no store pages, no hours.
- **What the design asks for** (Fresh Finds, design review, home): a promo bar ("Ready to Host: 30% off furniture");
  header with "Your store" chip; green hero "Good finds. Great prices." with the dollar mascot, "Explore this week's
  finds" + "Find a store", and a promo card; a yellow strip (Everyday value · New finds each week · Shop your local
  store · Free loyalty rewards); "A little of everything" department tiles (Furniture, Apparel, Food & essentials, Home
  & more); Bargain Bins "New week. New finds." with the day-by-day price ladder and "How the bins work"; Rewards
  (Mylty) and Auctions (BidFTA) cards; an email signup; "Big finds. Happy dance."; footer (Plan your visit, More
  savings, Let's connect).
- **Version 1: what the Hub's data already supports, no Hub change** (the site reads every store's feed, as the Stores
  page does):
  1. **Hero:** eyebrow, "Good finds. Great prices.", one line, "Find your store" (→ `/stores`).
  2. **Value strip:** the four lines, static.
  3. **Bargain Bins:** the week's ladder **from the feed** (all four stores share one schedule today). If the stores'
     schedules ever differ, it says "Bin prices by store" and links each store instead of showing one ladder.
     "How the bins work" → `/bargain-bins/` (the current page until it is rebuilt).
  4. **Your stores:** the Stores page's cards (open now, today's bins, link).
  5. **New on the shelves:** the newest retail highlights across stores (through the Hub's approval-checked images);
     hidden when there are none.
  6. **Rewards + Auctions cards:** Mylty and BidFTA links, as today.
  7. **Footer:** Plan your visit · More savings · Let's connect, plus social links. Pages not rebuilt yet (weekly
     flyer, gift cards, FAQs, return policy, terms, privacy, about) link to the current bargainlane.com pages while the
     site is a preview; at launch each needs a rebuilt page or a kept old one (Phase 3 inventory).
  `/` serves this page (no more redirect); cached no longer than its shortest feed, like `/stores`; no script; phone
  first; both themes; contrast ≥ 4.5:1 measured.
- **Not in version 1, each needing something first:**
  - ~~the **mascot and the Fresh Finds wordmark**~~: LIVE 2026-12-01 (site #10, 83c02d6, version 24516edb) from Brian's
    `~/Desktop/bargainlane-art`: wordmark in every header (dark-mode copy), Buddy Lane in four poses on the home page;
  - **department tiles**: photos (the mockup's are stock) and somewhere for each tile to go (a Deals page);
  - the **email signup**: where the current "Insider" list lives (which provider), so the form can post to it;
  - the **promo bar and hero promo card**: Flash Sales (slice 3), so a promo is entered and approved in the Hub;
  - **"Your store" on the home page**: remembering the last store visited (a cookie set by the store page) changes how
    the home page is cached; later.
- **Measured by** (site repo; each fails on main): `/` answers the home page, not a redirect; the ladder matches the
  feed's week and says "by store" when two stores differ; a store switched off is not listed; an unreachable store keeps
  its card without hours and the page is not cached; retail highlights only through the image route, newest first,
  hidden when none; every link resolves to a site page or a current bargainlane.com page; the browser check at 390 and
  1440 px in both themes (no sideways scroll, contrast ≥ 4.5:1).
- **Decisions (defaults in bold):** 1. **Version 1 as above, without mascot, departments, signup or promo**; 2. the old
  bin prices on the current site are wrong today: **fix them there now** (WordPress, not this repo) or leave until
  launch; 3. the stale "Indy is coming" block: **drop it** from the new home (and from the current site, your call).

**Phase 2, slice 4b (LIVE 2026-12-01: migration-096, worker afd5c1d4, Hub #427 / 544473d, site #11 / 50745927): slides in the home page hero.** Brian asked whether "Good finds. Great
prices." would be scrollable, then "Plan slides now".

- **What exists today:**
  - The new home: one fixed hero. It scrolls away with the page and has no sideways movement.
  - bargainlane.com: no hero slider. It has two auto-rotating rows, four pictures at a time, changing every 5 s:
    - "Our top discount retail categories": 8 pictures;
    - "Top holiday bargains": 6 pictures, uploaded 2026-02.
  - Each of those pictures is a photo with the words baked in, for example "Name brand appliances $250+, Their
    prices: $500–$3,000". None links anywhere, and each picture's alt text is its file name.
- **What a slide is:**
  - Made in the Hub and reviewed like Bin Preview: submitted, then an admin approves. It shows from a start time
    and drops off by itself at its end time; a pull removes it at once.
  - The fields:
    - a photo from the Hub's photo library (served only through an approval-checked image route, like the retail
      highlights);
    - a headline, up to about 40 characters;
    - one short line;
    - our price, optional ("$1–$3");
    - a button, optional, pointing to a site page or to BidFTA or Mylty only.
  - The site draws all text as real text over or beside the photo, with contrast measured. No words inside images.
- **Where slides show:** the home page hero.
  - Slide 1 is always today's "Good finds. Great prices." with Buddy; it keeps the page's one H1.
  - Approved slides that are live now follow, in the order set in the Hub, at most 5.
  - With none live, the hero is exactly today's.
  - Slides apply chain-wide; a slide for one store names the store ("At Coliseum"). Store pages are later.
- **How it moves** (no script, keeping the site's no-script rule and strict CSP):
  - A sideways row that snaps from slide to slide (CSS scroll-snap). Swipe on a phone; trackpad, shift + wheel or
    keyboard on a computer.
  - On a phone the next slide peeks in at the edge, so the row reads as swipeable.
  - Chrome and Edge also get arrows and dots (CSS `::scroll-button` / `::scroll-marker`). Other browsers keep swipe
    only. Checked, not assumed, during the build.
  - No auto-rotate. It needs a script, and moving content needs a pause control (WCAG 2.2.2).
- **Hub side:**
  - A new table, `site_slides`, added by an additive migration.
  - Not a new kind in `bin_previews`: that table's CHECK allows only `bins`/`retail`. Widening it means a table
    rebuild, and `social_drafts` hangs off it (memory: D1 table-rebuild cascade).
  - Worker: save, submit, approve, pull, reorder.
  - Public feed `GET /public/v1/slides`: only approved slides inside their window, with image URLs.
  - Image route `/public/v1/img/slide/<slideId>/<photoId>.<ext>`. Never an R2 key: memory says an R2 UUID is a
    permanent link.
  - A Hub page next to Bin Preview.
- **Site side:**
  - Read the slides feed alongside the store feeds.
  - Render the row.
  - Cache the page no longer than the time until the next slide starts or ends.
  - If the slides feed fails, the page shows today's single hero and logs `feed_error`.
- **Deploy order:**
  1. migration
  2. worker (inert until something calls it)
  3. Hub page (Pages)
  4. site
  Two PRs in the Hub repo and one in the site repo, about two sessions.
- **Measured by** (each test fails on main):
  - The feed and the image route never return a slide that is unapproved, pulled, before its start or after its end
    (404 for the image).
  - A pull empties the feed at once.
  - At most 5 slides; a disallowed button link is refused at save.
  - Site: with no slides, the hero markup is unchanged. With slides, the hero comes first with the H1, then the slides.
  - The row is the only thing that scrolls sideways (no page-wide sideways scroll).
  - No `<script>`.
  - Images only through the image route.
  - Cache max-age ≤ seconds to the next start or end.
  - Every slide's button is reachable by Tab, and the row by keyboard.
  - Browser check at 390 and 1440 px, light and dark, contrast ≥ 4.5:1.
- **Not in this slice:**
  - store pages' own slides;
  - promo bar;
  - turning a sale-scheduler sale into a slide (`sale_schedules` holds item price changes only, no headline or photo);
  - porting the 14 current pictures (words baked in; "Their prices" claims).
- **Contract (fixed 2026-12-01, both repos build to it):**
  - Table `site_slides` (migration-096, additive, new table only):
    - `id` INTEGER PK AUTOINCREMENT; `headline` TEXT NOT NULL (≤ 40 chars); `line` TEXT (≤ 90); `price` TEXT (≤ 20,
      shown as typed, e.g. "$1–$3"); `button_label` TEXT (≤ 24); `button_url` TEXT (both or neither);
    - `store` TEXT (NULL = every store, else a BL code); `photo_id` INTEGER NOT NULL (`marketing_photos.id`: any
      store; retail, bins or event only, the `/p/` rule `PUBLIC_PHOTO_TYPES`, never team or "other"; not
      rejected. Refused at save, and re-checked by the feed and the image route on every request, so a photo whose
      type changes later drops its slide); `sort` INTEGER NOT NULL DEFAULT 0;
    - `status` TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','pulled')); `starts_at`,
      `ends_at` TEXT NOT NULL (UTC ISO; the Hub takes Eastern "YYYY-MM-DDTHH:MM", or the store's time zone for a
      one-store slide; end after start; at most 62 days);
    - `revision` INTEGER NOT NULL DEFAULT 1; `created_by`, `created_at`, `updated_at`, `approved_by`,
      `approved_at`, `pulled_by`, `pulled_at`, `pull_reason`.
  - Button links allowed: a site path (`/`, `/stores`, `/stores/<slug>`, lower-case letters, digits, `-`, `/`), or
    https on `bargainlane.com`, `www.bargainlane.com`, `start.mylty.co`, `bidfta.com` or any `*.bidfta.com`.
    Anything else is refused at save. Tightened 2026-12-01 (both sides): a path matches `^/(?!/)[a-z0-9/-]*$`
    exactly (never `//…`, which a browser reads as another host); an https link has no user, password or port as
    typed, and its host is exactly one of those.
  - Who: every action is a signed-in session (no X-Snapshot-Secret), `isSiteReviewer` (a superuser, or an admin
    whose Bargain Lane grant is admin), registered under business `bl`. There is no separate marketing role in the
    Hub; marketing work is done by admins.
  - Actions:
    - GET `site-slides`: every draft, scheduled, live and expired slide, plus pulled ones from the last 30 days, each
      with its phase (draft / scheduled / live / expired / pulled).
    - POST `site-slide-save`: `{id?, revision?, headline, line?, price?, buttonLabel?, buttonUrl?, store?, photoId,
      startsAt, endsAt}`. Creates a slide, or edits one with optimistic concurrency (a stale revision is a 409).
      Unknown keys are refused. Editing an approved slide puts it back to draft, so it leaves the site until
      approved again.
    - POST `site-slide-approve`: `{id, revision}`, a draft only, and not once its window has ended (409 `WINDOW_ENDED`).
    - POST `site-slide-pull`: `{id, reason?}`, approved only; off the site at once.
    - POST `site-slide-order`: `{ids:[…]}`, sets `sort`.
    - Hub only (the site never calls it): GET `site-slide-photos?store=<BL code>&type=retail|bins|event`, the photo
      picker's list: that store's photos of that type, rejected ones left out, id and upload time only.
    - Each write is audited (`content_audit`, entity `site_slide`) in the same batch as the change.
  - Public feed `GET /public/v1/slides`, above every auth gate like `/public/v1/stores/`, built field by field:
    ```
    { "version": 1, "generatedAt": "<iso>",
      "slides": [ { "id": 3, "headline": "…", "line": "…"|null, "price": "…"|null,
                    "button": {"label": "…", "url": "…"}|null, "store": "BL1"|null,
                    "image": "<origin>/public/v1/img/slide/3/701.jpg", "startsAt": "<iso>", "endsAt": "<iso>" } ] }
    ```
    - Only approved slides with `starts_at <= now < ends_at`, ordered by `sort`, then `starts_at`, then `id`; at most 5.
    - A one-store slide is left out while that store's page is not public. A slide whose photo cannot be served
      (rejected, unsafe type, bad key) is left out whole.
    - No slides is a 200 with `"slides": []`. Any error is a 503 `{"error":"unavailable"}` with no-store.
    - `Cache-Control: public, max-age` no longer than the next start or end of any approved slide (`siteMaxAge`).
  - Image route `/public/v1/img/slide/<slideId>/<photoId>.<ext>`: re-checks on every request that the slide is
    approved, live and uses that photo, and that a one-store slide's store is public. Same headers as the preview
    image route. Never the R2 key.
  - Site: on `/` only, read the slides feed alongside the store feeds (same `readFeed`: 6 s wait, one retry, JSON
    logs with feed `slides`).
    - A slide whose `store` is not one of the site's stores is dropped; otherwise it is labelled with the site's
      store name ("At Coliseum").
    - Slides follow the "Good finds" slide, which keeps the H1. Zero slides, or a failed feed, leaves today's hero
      markup unchanged. A failed feed also makes the page `no-store`.
    - The page's max-age is no longer than the slides feed's.
- **Decisions (defaults in bold):**
  1. **Slides made and approved in the Hub**, or fixed in the site's code (a deploy for every change).
  2. **Who makes them: admins and marketing make and approve**, or store managers make and admins approve (as Bin Preview).
  3. **No "Their prices" line in v1.** FTC 16 CFR 233.2: a compare-at price must be one at which the area's main
     retailers actually sell. Add it later with a source for each figure, or never.
  4. **Swipe only, no auto-rotate.**
  5. **The 14 current pictures stay on the old site.** If the original photos exist without the words, they can
     become slides.

**Phase 3: launch plan (written 2026-12-01).** Brian: "We want to make the site live very soon" → "Yes, plan it ... Only
work on these pages: FAQs, Return Policy, About (inside-bargain-lane), Terms, Privacy."

- **What bargainlane.com is today** (read 2026-12-01, public records only):
  - DNS at GoDaddy (ns63/ns64.domaincontrol.com); the WordPress site behind Cloudflare.
  - Email on **Google Workspace**: five Google MX records.
  - SPF `v=spf1 include:dc-aa8e722993._spfm.bargainlane.com ~all`. 🛑 It relies on a GoDaddy-made sub-record, which has
    to be copied too.
  - Google and Klaviyo verification TXT records.
  - Scripts on the old site: Google tag `GT-K825LVF7`, Meta Pixel, Klaviyo onsite (company `YypguG`, almost certainly the
    "Insider" list).
- **The 14 WordPress pages** (`page-sitemap.xml`; the "17" above was an estimate) and where each goes:

  | Old URL | At launch |
  |---|---|
  | `/` | the new home |
  | `/locations/` | 301 → `/stores` |
  | `/customer-loyalty-program/` | 301 → `/rewards` |
  | `/auction/` | 301 → https://www.whatnot.com/user/bargainlane |
  | `/indy-landing-page/` | 301 → `/stores/indy-east` |
  | `/thank-you/` | 301 → `/` |
  | `/faqs/` | **L1**: rebuilt as `/faqs` |
  | `/return-policy/` | **L1**: rebuilt as `/return-policy` |
  | `/inside-bargain-lane/` | **L1**: rebuilt as `/about` |
  | `/terms-of-service/` | **L1**: rebuilt as `/terms` |
  | `/privacy-policy/` | **L1**: rebuilt as `/privacy` |
  | `/bargain-bins/` | to rebuild (later slice) |
  | `/weekly-flyer/` | to rebuild or drop (Brian) |
  | `/gift-card-program/` | to rebuild (later slice) |

- **Slices:**
  - **L1 (now): the five pages Brian named.**
    - Text is copied from the live WordPress pages through its public REST API, as the starting point; Brian approves
      the words before merge.
    - Each old WordPress path (with and without its trailing slash) answers 301 to the new one.
    - The footer links them.
    - The privacy text is copied as-is. Its statements about cookies, analytics or email tools are flagged for Brian,
      not rewritten: the new site runs none of them until decision 2 below.
  - **L2:** the other redirects in the table, plus Bargain Bins, Gift Cards and (if kept) Weekly Flyer; sitemap.xml and
    robots.txt.
  - **L3:** tracking and email signup, per Brian's decision.
  - **L4, the switch: DONE 2026-12-03, bargainlane.com is LIVE (site 47a43c12, then 16475615).**
    1. Zone added to Cloudflare (Free; nameservers kara + sevki). The quick scan found 12 of 16 records; the missing
       `dc-aa8e722993._spfm` TXT and the three Klaviyo CNAMEs were imported; all 16 set DNS only. Bot Preference Sync
       off (it rewrites robots.txt).
    2. IT switched the nameservers at GoDaddy; zone active 19:42 UTC. Every record answered as on GoDaddy; Brian's email
       test passed (SPF and DMARC PASS).
    3. Launch: the zone's A `160.153.0.174` and www CNAME deleted, then site PR #25 deployed (custom domains
       bargainlane.com + www). Verified 3/3: live mode, every redirect, robots, sitemap, email records unchanged.
    4. Sitemap submitted in Search Console (Brian).

    🛑 Lessons: deleting the old records before attaching the domain left a ~3 minute gap that some resolvers cached
    as "no record" for up to 30 minutes (Cloudflare's SOA minimum is 1,800 s); next time attach the domain in the
    dashboard, which replaces the record in one step. The beacon also fetches `beacon.min.js/v…`, which the
    exact-file CSP blocked (fixed in site PR #27).

    Rollback: remove both custom domains from the `bargainlane-site` Worker, re-add A `bargainlane.com → 160.153.0.174`
    and CNAME `www → bargainlane.com` (DNS only). The GoDaddy WordPress hosting stays until Brian cancels it.
- **Decisions for Brian:**
  1. ~~Weekly Flyer~~ **Decided (Brian, 2026-12-03): dropped for now, "will add it later".** Its old addresses 301 to
     the home page (site PR #26).
  2. ~~Tracking~~ **Decided (Brian, 2026-12-03): Cloudflare Web Analytics only, no Google tag or Meta Pixel.** Site PR #23
     (live 069fdb21): the beacon on bargainlane.com only, once its token is set; the privacy page says so.
  3. Email signup: **later** (Brian, 2026-12-03). Klaviyo, through a form the Worker posts (no script), when it comes.
  4. Printed QR codes: no list. Every old WordPress page redirects; check the site's 404s in Workers Logs a few days
     after launch and add a redirect for any printed address that shows up.
  5. ~~Holiday hours~~ **Set 2026-12-03** in the Hub (Brian's numbers): all four stores 9 AM – 4 PM on Dec 24, closed
     Dec 25. Dec 31 and Jan 1 keep regular hours. Phone numbers not added.
  6. ~~The launch day~~ **2026-12-03.** Bin prices confirmed right by Brian the same day.
- ~~Accessibility and mobile audit~~ done 2026-12-03 (no blockers; three fixes live: site #22, Hub #434). Launched the same day.
- After launch: Sign Studio assets, AI captions, and MCP draft-only tools through the agent door.

**Photo web sizes (from the accessibility and mobile audit, 2026-12-03).** Brian: "Yes, fix all three".

- **Problem:** on a phone the home page downloads ≈ 5.9 MB of images and a store page ≈ 5.4 MB. Each Hub photo is the
  1.3–2.2 MB original, shown 98–314 px wide. The 320 px thumbnail the Hub page makes at upload is too small for the
  big photo and the slides.
- **Hub:** both public image routes (`/public/v1/img/<previewId>/…` and `/public/v1/img/slide/<slideId>/…`) take
  `?w=480` or `?w=960`. Any other `w` is a 404; no `w` is the original, as today.
  - 🛑 The approval check is unchanged and still runs first. Only then: R2 `<key without ext>.w<w>.webp`. If it is not
    there yet, the Images binding makes it once (`width` = w, `fit: scale-down`, WebP quality 80) and it is stored. It
    is then served exactly like the original: ETag/304, and the Cache API copy for ≤ 60 s, keyed by path AND width.
  - No binding, or the binding fails (9422 over the free 5,000 a month, 9432 on a legacy subscription, a format it
    can't read): the original, as today. Nothing breaks, the page is only heavier.
  - `photo-delete` also deletes the two web copies, and the 320 px thumbnail it has always left behind.
  - Cost: Images Free is 5,000 unique transformations a month. A stored copy is never made again, so each published
    photo costs at most two, once.
- **Site:** Hub photos get `src` at `?w=960` and `srcset` 480w/960w with `sizes` for each layout. The Hub deployed
  today ignores the query (its route reads the path only), so the site is safe to ship in either order.
- **Deploy:** the Hub worker (adds `[images] binding = "IMAGES"`, top level and `[env.staging]`), then the site.
- **Done when:** on a phone the home page and the Dupont page download ≥ 70% fewer image bytes; a photo pulled after its
  web copy was made is still a 404; tests cover approval-first with `w`, a bad `w`, the fallback, delete removing the
  copies, and a 304 on a web copy (each failing on main).

**Out of v1:** checkout, a rewards rebuild, unattended social publishing.

---

## 8. Decisions for Brian (the pilot proceeds on the defaults)

1. **Repo split** as in §2. Default: yes. Create the GitHub repo later, on your OK.
2. **Reviewers** = admins and superusers. District managers aren't reviewers yet.
3. **Default preview window** = noon the day before the sale date until close on the sale date, with the reviewer able to change it. Should it run through the cycle (Wednesday) instead?
4. **Real bin prices and Friday cutover time** are needed before launch, not for the pilot.
5. **Buffer drafts vs Hub-scheduled posts** (§3.3), before Phase 2's Buffer test. Decided (Brian, 2026-11-30): Buffer drafts for previews (slice 2).
6. **BL2 South Bend is not on the site** (Brian, 2026-11-30). The site has four stores: Dupont, Coliseum, Indy East,
   Battle Creek. BL2 has no site page, no Store page settings and no public feed (404), and the site's test that the
   store list is exactly those four keeps it off. Decided, not open.

## 9. Problems found in passing (not fixed)
- 🛑 The burned `X-Snapshot-Secret` passes `requireInventoryAccess`, so whoever has it can call `publish-draft` today. Rotation is already owed (ORIENT.md: Auth).
- `/p/` links work from upload onward, not from approval. That's fine for Buffer, but nothing may treat "has a /p/ link" as "approved".
- `drafts` and `publish-draft` don't check the store. That's safe only while they stay admin-only.
- Stale docs:
  - ORIENT.md still lists `district_manager` (retired in migration-029);
  - README says staging has no crons (it has two);
  - README says localhost sign-in works, but the cookie is pinned to `Domain=retjghub.com; Secure`.
