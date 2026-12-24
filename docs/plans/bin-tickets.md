# Friday Bargain Bins tickets on bargainlane.com: plan (2026-12-02)

**Ask (Brian, 2026-12-02):** "Tickets are sold online (I want to add this feature on here)." Plan it as its own
project; build nothing yet. The pilot plan (`bargainlane-website.md`) left checkout out of v1 on purpose, so this is
new scope.

**Status (2026-12-09):** decisions made (§9); slice T1 built on branch `claude/bin-tickets-t1`, paused, uncommitted.
Nothing is deployed, migrated or charged. 🛑 migration-097 was taken by Backroom Inventory (live 2026-12-03): this
project's migration takes the next free number when T1 resumes (107 on 2026-12-09), after rebasing on main. The `/bargain-bins` page (site branch
`bins-gift-pages`, another session) already has the hook this plan ends at: `BIN_TICKETS_URL` in
`src/pages-content.js`, `null` today, which draws a "Get Friday tickets →" button once set.

---

## 1. What tickets are today (read 2026-12-02)

**Today's tickets are free spots in line, given out on TicketLeap. Nobody pays for them.**

| Fact | Source |
|---|---|
| Seller: **TicketLeap**, organizer "Bargain Lane" (`events.ticketleap.com/events/bargain-lane-6`). bargainlane.com links to it nowhere. | TicketLeap's public organizer listing API: 106 past listings |
| **Price $0.00** ("Morning Line", the only ticket type), every listing since Sept 2025. Feb – July 2025 it was $5.00 ($5.67 with fees). Listing titles like "$12 Friday" are that week's **bin** price, not the ticket's. | same, `min_price` per listing; listing page `offers` |
| **Reserved seating on seats.io**, "pick your own seat": each ticket is a numbered place in the line. Every recent listing shows **sold out**. | same, `is_seated`, `is_sold_out` |
| **Sales open Thursday 12:00 AM** (Wednesday in Thanksgiving week) and **close Friday 8:30 AM** ET. | listing `validFrom` / `validThrough` |
| **Stores:** recent listings are **Coliseum (BL1) only**. South Bend had its own until Jan 2026; Dupont only Feb and July 2025; Indy East and Battle Creek never. No listings at all from Jan 29 to Oct 29, 2026. | listing venues by month |
| **The 8:45 rule:** "Ticket holders must be in line before 8:45 AM. Those whom are not will forfeit their ticket and go to the non-ticket line." The bins page adds that late arrivals forfeit their spot without a refund. | TicketLeap listing; old WordPress `/bargain-bins/` |
| Ages 12 and up need a ticket. All four stores open at 9:00 on Fridays. | old `/bargain-bins/`; Hub feed `/public/v1/stores/<code>` |
| Not sold at the register: no POS item matches "ticket" (BL1, BL4 catalogs), no "ticket" sales at BL1, BL4, BL14, BL16 Oct 1 – Dec 1. | `retjg items`, `retjg item-sales` |
| 🛑 Every TicketLeap listing links back to `www.bargainlane.com/bins`, which is a **404** on WordPress today. | listing description |

**Answered by Brian (2026-12-09), §9:** the door scans tickets in TicketLeap's app today; only Coliseum at launch;
spots per Friday are a Hub setting, set before the first live Friday.

---

## 2. Recommendation

1. **Now, no build (T0):** point the bins page's button at TicketLeap, and have the new site answer `/bins` with a
   301 to `/bargain-bins` so TicketLeap's link stops 404ing. Both belong to the bins page's slice, not this project.
2. **Then build our own free reservations** (T1–T5): a numbered spot in line, chosen per store and per Friday on
   bargainlane.com, emailed by the Hub, checked in on a phone in the Hub. **No payment provider, no money**: that
   removes the riskiest half of this project, because there is nothing to charge.
3. **Payments only if Brian wants paid tickets again** (T6+, §8). The design leaves room for it without a rebuild.

Why build at all, when TicketLeap is free? What changes for customers and staff:
- One place: tickets on bargainlane.com, under the same store pages, instead of an unlinked third-party page.
- **Fridays make themselves.** Today each Friday is its own TicketLeap listing (and from late January to late October
  2026 there were none). The Hub would open each Friday from the store's settings, skip a Friday the
  store is closed (`store_day_overrides`), and each store turns tickets on or off.
- The door list and check-in live in the Hub, which staff already carry, with names and counts per store.
- The data stays ours (who's coming, how many showed up), and any store can turn tickets on.

What it costs: about four sessions to a first live Friday at Coliseum, and a public form we must protect from
hoarding ourselves (§6.4), where today TicketLeap's checkout stands in the way.

---

## 3. Where it runs

**The Hub owns the reservations; the site owns the pages customers see.**

- **Hub** (`worker.js` + D1 + `index.html`): the tables, the capacity rule, the confirmation email (through
  `resendSend`, with its idempotency key), the Fridays (worked out from each store's settings, so no cron makes
  them; §6.1), and every staff screen. Reasons:
  - Staff sign-in, store scoping (`allowedStores`), the business gate (`ACTION_BUSINESS`), `store_settings`,
    `store_day_overrides` and `content_audit` already live there.
  - The Hub already has a camera QR reader: jsQR, loaded on demand by Mark Out of Stock and precached by `sw.js`.
    Door check-in reuses it.
  - D1 gives one atomic place to enforce capacity (§6.2).
- **Site** (`~/Projects/bargainlane-site`): three customer pages, server-rendered, still no client script:
  - `/tickets`: pick a store and a Friday, number of people, name, email;
  - `/tickets/sent`: "Check your email to confirm";
  - `/t/<token>`: the ticket (store, date, line number(s), how many, a short code and a QR drawn as inline SVG on the
    server). Opening it from the email confirms the reservation (§6.3).
  The site still keeps no data: it calls the Hub server to server, as it does for the store feed.

Rejected:
- **All of it in the site worker.** It has no database, no staff sign-in and no mailer; it would grow all three.
- **Customer pages served by the Hub** (`api.retjghub.com`): customers would see the staff system's domain in the
  address bar and in every email link, and the Hub's worker would start rendering public HTML.

**Changes the site needs** (each one a deliberate loosening, reviewed on its own):
1. It answers only GET and HEAD today (405 otherwise). Reserving (`/tickets`) and cancelling (`/t/<token>`) need POST.
2. Its CSP has `form-action 'none'`. The form needs `form-action 'self'`. (A paid version would also have to list
   the payment host: Chrome applies `form-action` to the redirect that follows a form post.)
3. A per-IP limit on the POST (§6.4). The Hub sees only the site's address, so the limit lives on the site.

---

## 4. For the customer, and at the door

1. **Find it.** Bargain Bins page → "Get Friday tickets →" (`BIN_TICKETS_URL` = `/tickets`). A store page shows the
   same button for a store with tickets turned on, from when sales open until they close.
2. **Reserve.** `/tickets` lists the stores with tickets and the Fridays on sale, with "N left" or "Full". Choose
   how many people (everyone 12 and up, at most 2), name, email, and the "Email me Bargain Lane deals" box (ticked
   by default, §9 decision 6). One reservation per email per Friday.
3. **Confirm.** The email says: tap to confirm within 30 minutes. Tapping opens `/t/<token>`, which confirms it and
   shows the ticket. An unconfirmed reservation frees its spots after 30 minutes.
4. **The ticket** (the page, and the confirmation email that follows): store, address, date, "be in line before
   8:45 AM or your ticket is forfeited", line number(s), the short code in large type (e.g. `K7Q-4M2`) and the QR,
   then the store's coupon if one is set (§9, decision 9).
   The email carries the code and a link, not a QR image: Gmail and most mail apps don't show SVG, and a PNG would
   need an image encoder in the worker. The code alone works at the door.
5. **At the door** (Hub, phone): any staff with that store opens **Tickets › Check in** for today's list. Three ways
   in, all landing on the same reservation:
   - scan the QR with the existing jsQR scanner. A read counts only if it is our ticket address with a well-formed
     token, the same shape-check rule Mark Out of Stock uses so the camera can't accept somebody else's QR;
   - type the short code;
   - search by name or the last 4 of the email.
   Then **Admit 1…N** (a group can arrive in parts). A second scan says "Already admitted 4 of 4 at 8:41 by Sam" in
   red, never a quiet success. At 8:45 the store can **release** the unadmitted spots (they go to the non-ticket
   line), which is the forfeit rule written down.
6. **No signal at 8:45?** The list prints (or saves as PDF) the night before, with numbers, codes and names.
   Check-ins made on paper can be ticked in the Hub later; nothing else depends on them.

---

## 5. Who runs it in the Hub

| Action | Who | Does |
|---|---|---|
| `ticket-settings` / `ticket-settings-save`: per store on/off, spots, max per reservation, sales window, line-by time | Read: that store's people. Write: admin, superuser | `ticket_settings` (migration-107), audited |
| `ticket-events` | Manager: own stores. Admin/superuser: all | The Fridays, with reserved / confirmed / admitted / spots |
| `ticket-event-save` | Manager of that store, admin | Change one Friday's spots, pause or reopen sales; `expectedRevision` |
| `ticket-event-cancel` | Manager of that store, admin | Stop sales and email everyone that this Friday is cancelled |
| `ticket-orders` | Manager: own stores | One Friday's list, for the door and for printing |
| `ticket-checkin` / `ticket-release` | Any signed-in user with that store (staff and associates through a page grant, T3: the financial gate refuses their role otherwise) | Admit n of a reservation (never more than reserved); release the unadmitted after 8:45; audited |

All declared `"bl"` in `ACTION_BUSINESS`, all refuse the leaked `X-Snapshot-Secret`. Free tickets let a store
manager run their own Friday; anything that moves money (§8) would be admin-only.

---

## 6. Data model and security

### 6.1 Tables (one additive migration, next free number at build time; Brian runs it on staging, then prod)

*As built in T1 (migration-107; written as 097 on 2026-12-02, renumbered 2026-12-09):*

- `ticket_settings`: one row per store. `enabled`, `capacity`, `max_per_order`, `opens_days_before` (1 = Thursday),
  `opens_at` (`00:00`), `closes_at` (`08:30`), `line_by` (`08:45`), `revision`, `updated_by/at`. Its own table, not a
  column on `store_settings`: an `ALTER … ADD COLUMN` can't be re-run, and nothing else reads these.
- `ticket_events`: one row per store per Friday, **made only when that Friday is first changed or reserved**.
  Until then the Friday is worked out from `ticket_settings`, so no cron creates Fridays and a store that turns
  tickets on has them at once. The row copies the settings of that moment and keeps them: changing the settings
  later never moves a Friday people have reserved for.
  `id`, `store`, `event_date` (store-local), `capacity`, `max_per_order`, `sales_open_at` / `sales_close_at` (UTC,
  from store-local wall time), `line_by`, `status` (`on_sale | paused | cancelled`), `revision`, `created_by/at`,
  `updated_by/at`. `UNIQUE(store, event_date)`. No `price_cents` (a paid version adds it in its own migration).
  A store closed that Friday (`store_day_overrides`) reads as `closed` and takes no reservations. A store with tickets
  turned off reads every coming Friday as `off`, rows included. Staff see and can change the next 4 Fridays only.
  🛑 T2's reserve route must itself check `ticket_settings.enabled` and `store_settings.public`: it takes an
  `event_id`, and a row made before tickets were turned off still exists.
- `ticket_orders`: one row per reservation.
  `id`, `event_id`, `qty`, `name`, `email` (lower-cased), `status` (`held | confirmed | expired | cancelled`),
  `form_nonce` (UNIQUE), `hold_until`, `token_hash` (UNIQUE: SHA-256 of the ticket token; the token itself is only in
  the email and the URL), `short_code` (`UNIQUE(event_id, short_code)`), `line_from` / `line_to` (its numbers),
  `admitted_qty`, `admitted_at`, `admitted_by`, `confirm_email_id`, `created_at`, `confirmed_at`, `ip_hash`.
  A partial unique index on `(event_id, email)` over live rows enforces one reservation per email per Friday.
  CHECKs: `admitted_qty <= qty`, and a `held` row always has a `hold_until` (a NULL one would never count, so its spots
  could be given twice). Both are in the table now because a CHECK can't be added later without a rebuild.
- Added after Brian's 2026-12-09 decisions (same migration; it hasn't run anywhere):
  - `ticket_settings.coupon_text`, `ticket_settings.coupon_code`: the store's current offer (decision 9).
  - `ticket_orders.marketing_opt_in` (0/1): the box as it was sent.
  - `marketing_contacts`: `email` (UNIQUE, lower-cased), `name`, `source` (`bin_tickets`), `store`, `consented_at`,
    `consent_text` (the exact wording of the box they saw), `unsubscribed_at`, `unsubscribe_token_hash`. Written
    when a reservation is **confirmed** with the box ticked, so a typo'd address never joins the list. Kept until
    they unsubscribe. A person who unticks the box and later ticks it on another reservation is added then.
    The table insists on lower-case emails and an unsubscribe hash on every row (CHECK / NOT NULL, review 2026-12-09).
    🛑 For T2: re-consent must not overwrite the first `consent_text` / `consented_at` (the proof); and whether a
    reservation with the ticked-by-default box re-adds someone who unsubscribed is Brian's call (recommended: no,
    an unsubscribe sticks).
  - The coupon is stored as typed (HTML included). 🛑 T2's email and ticket page must escape it, as the Hub does.
- `content_audit` (exists): every staff action.
- **Retention:** on reservations, names and emails are cleared 30 days after the Friday (counts stay); people who
  opted in keep their row in `marketing_contacts`. The Privacy page says both (§9, decision 6).

### 6.2 A Friday can't be overfilled

- **One statement decides.** The reservation is written by
  `INSERT … SELECT … WHERE (SELECT COALESCE(SUM(qty),0) FROM ticket_orders WHERE event_id = ? AND (status =
  'confirmed' OR (status = 'held' AND hold_until > ?))) + ? <= capacity AND <event on sale now>`.
  It is one SQLite statement, so another reservation can't land between the count and the write; `changes()` says
  whether it won. A conditional write of this kind (`INSERT … SELECT … WHERE changes() = 1` in a batch) was proven on
  real D1 for `store-settings-save` on staging, 2026-11-24; this exact statement gets its own concurrency test in T2
  and one run on staging D1 before going live.
- **Holds free themselves:** a `held` row past `hold_until` stops counting. No cron has to release it.
  🛑 `hold_until` is always written by `toISOString()`. The times are compared as text, and `…:00Z` sorts after
  `…:00.000Z`, so a hand-written time without milliseconds would hold its spots a moment too long (T1's test hit it).
- **Line numbers are random** (decision 3), drawn when the reservation is confirmed, from the numbers 1…capacity
  still free, with `crypto.getRandomValues`. A party of 2 gets two numbers side by side when a free pair exists,
  otherwise two separate numbers (with single random numbers taken, side-by-side pairs run out before spots do).
  The draw and the write are one statement guarded by `UNIQUE` on the numbers, retried on a clash, so two
  confirmations at once can't get the same number. Because numbers are random, reserving at 12:00:01 earns no
  better place than reserving at noon, only a spot.

### 6.3 Idempotent, and confirmed by email

- `/tickets` renders a random `form_nonce` into the form. The Hub uses it as the reservation's unique key: a double
  tap or a resubmit gets the same reservation back, not a second one.
- The email is sent with Resend's idempotency key `ticket-hold-<id>` (and `ticket-ok-<id>`), so a retry can't send it
  twice.
- **Opening `/t/<token>` confirms a held reservation.** A mail scanner that opens the link first confirms it too;
  that is fine, because what the step proves is that the inbox exists. A typo'd or made-up address never confirms,
  so its spots come back after 30 minutes instead of being lost for the morning.

### 6.4 The public surface, and hoarding

Hub routes above the auth gate, next to `/public/v1/stores`, each built from an allowlist, never a row:
- `GET /public/v1/tickets`: on-sale Fridays for site stores: store, date, entry time, left/full.
- `POST /public/v1/tickets/reserve`: `{event_id, qty, name, email, form_nonce}` → `{sent: true}` or a reason
  (`full`, `closed`, `too_many`, `already_reserved`, `invalid`). Checks: qty 1..`max_per_order`, email shape, name
  length, event on sale now.
- `GET /public/v1/tickets/t/<token>`: confirms if held, then returns store, date, qty, numbers, short code, admitted
  count, status. No email; first name only. (A GET with an effect, on purpose: §6.3. Confirming twice is a no-op.)
- `POST /public/v1/tickets/t/<token>/cancel`: frees the spots until sales close; after that, refused.

**Hoarding is the real risk.** Spots are free and run out every week, so a person or a script that takes 40 spots
costs them nothing. The site can't use a CAPTCHA (no script), so the defences are:
- one reservation per email per Friday, and `max_per_order` (2, decision 4);
- email confirmation (§6.3), so fake addresses hold nothing for long;
- a per-IP limit on reservations at the site (Cloudflare's rate-limit binding or a WAF rule; to be chosen and
  checked against Cloudflare's docs in T2);
- the admin list shows reservations per IP hash and per email domain, so a pattern is visible, and one tap
  cancels a reservation.
If that isn't enough, Turnstile on the `/tickets` page alone is the next step; it needs a script and a CSP
exception on that one page, so it waits until there is a reason.

Every `/tickets` and `/t/` response is `no-store` and `noindex`.

---

## 7. The 8:45 rule, cancellations and no-shows

- **Late = forfeit**, as TicketLeap says today: not in line before 8:45 AM, the ticket is void and they join the
  non-ticket line. In the Hub that is the **Release** button (§4.5); the ticket page then says "Forfeited".
- **Customer can't come:** the ticket page has "Cancel my reservation" (a POST form, no script) until sales close;
  the spots return to the pool. Nothing to refund.
- **Store cancels a Friday:** everyone is emailed.
- Tickets are void after their Friday.
- If tickets are ever paid again, refunds follow §8.

---

## 8. Payments: only if tickets are sold for money again

Tickets cost $5 from February to July 2025 ($5.67 with TicketLeap's fees). If they are paid again, these are the
options (public docs read 2026-12-02; nothing was called or signed up for):

| | Stripe Checkout | Clover Hosted Checkout | Stay on a ticket seller (TicketLeap, Eventbrite, Ticket Tailor) |
|---|---|---|---|
| Setup | One account; store id in `metadata` | One Ecommerce key **and** one webhook secret per store (4 + 4) | None beyond today |
| Fee on a $5 ticket | 2.9% + 30¢ ≈ $0.45 | Your Clover contract's card-not-present rate (3.5% + 10¢ ≈ $0.28 is widely reported, not on a Clover page) | TicketLeap $0.67 (2025, buyer-paid); Eventbrite ≈ $2.18; Ticket Tailor ≈ $0.65 + processor |
| Where the money lands | Stripe, paid out in 2 business days | Each store's Clover account | The seller's payouts |
| In the Hub's sales | No; would arrive as its own channel, like auction sales | 🛑 **Probably yes, as store sales.** Clover's FAQ reads Hosted Checkout details from an order (that it always makes one is unconfirmed), and the Hub's four Clover order pulls filter only by time and `state=locked`, never by order source, so tickets would need filtering out | No |
| Hold while paying | `expires_at` 30 min – 24 h, `/expire` to end early, `checkout.session.expired` event | Fixed 15 min; no expired event, no session-status endpoint | Seller's |
| Webhook | `Stripe-Signature` HMAC-SHA256 over `t.rawBody`, 5-min tolerance, retried up to 3 days | `Clover-Signature` HMAC-SHA256 over `t.rawBody`; docs say the header "can" be included; retries undocumented; community reports of silent webhooks, so every payment would be re-read from `/v3/…/payments/<id>` | n/a |
| Idempotency on create | `Idempotency-Key`, kept ≥ 24 h | None | n/a |
| Refunds | `POST /v1/refunds`; the original fee isn't returned | Which refund call fits Hosted Checkout is **unconfirmed** (`/v1/orders/<id>/returns` vs the Dashboard) | Seller's |
| Safe testing | Test-mode keys can't charge a card | Clover's sandbox merchant only. 🛑 The Hub's staging worker holds the **live** Clover credentials, so staging is not a safe place to try it | n/a |

**If tickets are paid again: Stripe Checkout**, with a 30-minute hold, the store in `metadata`, and the order's id as
the `Idempotency-Key`. It is the only option whose holds, retries, idempotency and test mode are all documented.
Clover's one real advantage, money landing in each store's own account, comes with eight secrets, a 15-minute
fixed hold, a webhook the docs don't promise, and tickets mixed into store sales.

Rules that would hold for any paid version:
- No card data on our side: a redirect to the provider's page; no card fields, script or iframe on ours.
- The price comes from the Friday's row in whole cents, never from the form; the webhook checks amount and
  currency before marking an order paid. A hold lasts as long as the payment page can still be paid.
- Webhooks: signature over the raw body checked first, a timestamp tolerance, constant-time compare; the event id
  recorded so a retry does nothing twice. A sweep on the existing every-minute cron settles any order still pending
  past its hold by asking the provider.
- An order that still gets paid for a full Friday is refunded automatically, with an email and an admin alert.
- Refunds, price and capacity become admin-only (they move money).
- Test mode only until Brian says otherwise; live keys set by Brian (`wrangler secret put`), on prod only. The first
  real charge is Brian's own ticket, refunded.
- A new provider call ships only after one real test-mode call of the same shape (lesson 2026-11-30: a fake
  accepted a query the real API refused), and the tests' fake refuses what the real API refuses.
- Needs its own migration (payment fields, a `payment_events` table) and the site's CSP gains the payment host in
  `form-action`.

---

## 9. Decisions (Brian, 2026-12-02 and 2026-12-09)

1. **Build our own free reservations** (2026-12-02), not only a TicketLeap link.
2. **Coliseum only at launch.** Other stores later, by their switch in the Hub.
3. **Line numbers are random** (Brian: "Customer is given a random number"), drawn at confirmation (§6.2).
4. **At most 2 people per reservation.** Spots per Friday: a Hub setting, set before the first live Friday.
5. **The door scans tickets in TicketLeap's app today**, so the Hub's scan check-in (T3) replaces that step one
   for one.
6. **Brian wants a marketing list** from ticket names and emails, for marketing emails to customers.
   - A box on the form, **ticked by default**: "Email me Bargain Lane deals". Ticked → saved to
     `marketing_contacts` with when and what they agreed to (§6.1).
   - Every marketing email carries an unsubscribe link and the business's postal address (CAN-SPAM).
   - ⚠️ Accepted risk: a ticked-by-default box brings more spam complaints than an unticked one, and complaints
     against the sending domain can push **ticket** emails into spam. T2 plans the mitigation: marketing (when it
     comes) sends from its own subdomain, so its complaints don't land on the ticket sender.
   - Reservations of people who untick: names and emails cleared 30 days after the Friday.
   - **Collect now, send later:** this project only builds the list. How to send campaigns is its own project.
7. **Email confirmation first**, with a 30-minute hold.
8. **Free.** Paid only on Brian's word (§8).
9. **A coupon on the ticket email:** one offer and code per store, typed in the Hub (e.g. "$5 off $25, code
   BINS5") and changed any week; shown on the confirmation email and the ticket page. Cashiers ring it as a Clover
   discount with its own name, so the Hub's Discounts page counts its uses. Not one-time codes: Clover can't check
   those at the register.

---

## 10. Slices (each ends verified; none moves money)

| Slice | What | Verified by |
|---|---|---|
| **T0** (bins slice) | `BIN_TICKETS_URL` → TicketLeap's organizer page; `/bins` → 301 `/bargain-bins`. | Site tests: button renders with the URL; `/bins` 301s; live 3/3 |
| **T1** | Hub: migration-107; ticket settings per store; Fridays from settings (no cron); `GET /public/v1/tickets`; the Bin Tickets page (Fridays, pause/spots, settings). | `scripts/test-bin-tickets.mjs` (real `worker.fetch`, pinned clock): sales open Thu 00:00 / close Fri 08:30 store-local, a DST week, a closed Friday reads closed, the row keeps its spots, holds count until they run out, wrong-store 403, deployed-before-migration 503; gate test green; `scripts/browser-bin-tickets.mjs` at 390/1440 px in both themes |
| **T2** | Reservations end to end: site `/tickets`, `/tickets/sent`, `/t/<token>`; reserve, email, confirm, cancel; capacity and random line numbers; the deals box → `marketing_contacts` on confirm; the coupon on the email and ticket; per-IP limit. | Two buyers for the last spot → exactly one wins; nonce resubmit → one reservation; same email twice → refused; hold expiry frees spots; each email once (idempotency key); site pages in both themes, no script, CSP changed only as §3 says; one run of the capacity statement on staging D1 |
| **T3** | Door: Check in (scan, code, search), admit counts, Release at 8:45, printable list. | Browser check with the stubbed API: a foreign QR refused; over-admit refused; second scan shows "already admitted"; print view on one page |
| **T4** | Review and words: a fresh-eyes security review of the public routes; Brian approves the page and email text, the Privacy lines and the defaults. | Findings closed or listed |
| **T5** | Live at Coliseum for one Friday, TicketLeap listing not created that week; `BIN_TICKETS_URL` → `/tickets`. | The Friday's reservations, emails and check-ins visible in the Hub; prod deploy rules (byte-compare, 3/3); the store's count of admitted vs the line |
| **T6+** | Only on Brian's word: other stores; paid tickets (§8). | Per §8 |

About four sessions to T5. T0 is worth doing whether or not the rest goes ahead.

---

## 10a. T2 as built (2026-12-09)

- **Hub** (`worker.js`, migration-108): `POST /public/v1/tickets/{reserve,order,cancel,unsubscribe}`, refused without
  `X-Site-Key` = secret `SITE_TICKETS_KEY` (503 `NOT_CONFIGURED` until it is set). Reserve takes store + date (a
  Friday with no row gets one from the settings, `created_by = 'website'`), refuses a store with tickets off or off the
  website, and writes the hold in one statement. `ticket_numbers (event_id, number)` PRIMARY KEY makes a number one
  reservation's; a collision fails the batch and draws again. The tickets feed gains `dealsLabel` (the box's words =
  the stored consent text) and each store's `timezone`.
- **Emails**: from `env.TICKETS_FROM` (default `Bargain Lane <noreply@retjghub.com>`; set it to an address on a
  Resend-verified `mail.bargainlane.com` before go-live), reply-to assistance@bargainlane.com; keys `ticket-hold-<id>`,
  `ticket-ok-<id>`. A hold whose email fails is deleted (spots back, the same form can retry). The ticket email has
  an unsubscribe link when they are on the deals list; its token is an HMAC of the address (same link every time).
- **Site**: `/tickets` (one form per store on sale; deals box ticked by default), `/tickets/sent`, `/ticket/<token>`
  (+ `/cancel`, a page that asks first), `/unsubscribe/<token>` (a visit only asks; the button unsubscribes). Origin
  checked on every post; `TICKETS_LIMIT` 5 posts/min per address; `referrer-policy: same-origin` (no-referrer makes
  Chrome send `Origin: null` on our own posts). Live only with `TICKETS_LIVE = "1"`.
- **After the security review (2026-12-09)**: once per Friday per address (Brian: a cancel is final, `pat+tag@` =
  `pat@`; `ticket_email_keys` in migration-108, an expired hold gives its address back); a hold never outlasts the
  close of sales (nothing confirms after the line forms); at most 5 unconfirmed holds per address (IPv6 /64) per
  Friday (replaced 2026-12-11, below); unsubscribe links and address hashes signed by a Hub-only secret `TICKETS_SIGNING_KEY` (never rotated
  casually: a new key breaks every sent unsubscribe link); names are letters, spaces and `' . -` (no link-like names
  in emails) and the hold email carries no name; the ticket email is sent in `waitUntil`. Brian kept the deals consent
  as the ticked box on the form (a mail scanner confirming a ticket for an address someone else typed is accepted).
  Open: on staging D1, check a double confirm leaves no orphan `ticket_numbers` rows (the `changes() = 1` chain).
- **Not in T2**: the QR (with the scanner, T3); the 30-day purge of names and emails (needs Brian's explicit OK: it
  deletes data); `BIN_TICKETS_URL` → `/tickets` (T5).

## 10b. T3 as built (2026-12-09)

- **The ticket's QR** says `BLT1:<store>:<YYYY-MM-DD>:<code>`, drawn by the site's server (the `qrcode` package's
  encoder core). 🛑 Not the ticket's link: its token is the customer's only credential (it can cancel), and a QR is
  read from across the line or a screenshot. A ticket all in, forfeited, or whose Friday has passed shows no QR.
- **The door** (Hub Website › Check in, page `bin-checkin`): one Friday's list for a store, a ticket found by its QR
  or typed code, Admit 1…N (optimistic on the admitted count: a second scan gets "already in" with who and when),
  Release after the line-by time and Restore one ticket released by mistake (managers, admins, superusers only),
  Print list (numbers, names and people only). Associates and staff get it by page grant: view = list, edit = admit.
  The list refreshes every minute and when the app comes back to the front.
- Paper check-ins: tick them in the Hub before tapping Release; a ticket released by mistake is restored by a manager.

## 10c. T5 plan: live at Coliseum for one Friday (written 2026-12-09)

**Goal:** one Friday where Coliseum's line tickets come only from bargainlane.com/tickets and are checked in on the
Hub's Check in page, with TicketLeap not used that week. Then decide: keep going weekly, or roll back.

**Brian's decisions (2026-12-09):** the Friday is **December 18** (sales open Thu Dec 17 at **4 PM** ET: Brian set it
2026-12-11, the default is 12 AM; everything below done by **Wed Dec 16**); **bargainlane.com only** that Friday (no TicketLeap event); emails launch from
**noreply@retjghub.com** as "Bargain Lane" (mail.bargainlane.com later, one setting); spots per Friday: Brian sets
them in the Hub before the week.

**The link to market:** `https://bargainlane.com/tickets`, the same every week (Fridays make themselves from the Hub
settings). Until the switch below it is a 404 on bargainlane.com; it already works on the test address.

### Before the week (Brian unless noted)
1. **Pick the Friday.** Sales open the Thursday before at 12:00 AM ET, so everything below is done by Wednesday.
   Christmas Friday (Dec 25): if the store is closed, add the closure in the Hub and that Friday reads "closed".
2. **TicketLeap for that Friday:** in TicketLeap's organizer dashboard, check whether that Friday's event already
   exists (its public page loads events by script, so this can't be seen from outside). If it exists and nothing is
   reserved, unpublish or delete it; if anyone already holds a TicketLeap ticket for it, either honour those at the
   door that day (the door then checks two lists: avoid) or cancel and tell them the new link. Simplest: create no
   TicketLeap event for that Friday. Keep the TicketLeap account (the fallback); don't create the next week's until
   the decision after the Friday. If the organizer page lets you, add one line: "Friday tickets: bargainlane.com/tickets".
3. **T4 done:** the page and email wording approved; the Privacy page's lines (reservations, the deals list); the
   sender (`mail.bargainlane.com` in Resend, then `TICKETS_FROM`; or launch on `noreply@retjghub.com` and switch later).
4. **Coliseum set up in Hub › Bin Tickets:** spots per Friday (TicketLeap's count), at most 2 per reservation,
   line-by 8:45, optional coupon. Every other store stays off (the switch below is for the whole site; only stores
   with tickets on show).
5. **Door staff:** Admin › People › Associates › "Bin ticket check-in" (View or Edit) for whoever works the door; a
   manager on shift for Release at 8:45. Five-minute run-through on a test ticket.
6. **Discoverability (Claude, site PR):** Coliseum's store page gets a "Friday tickets" button while sales are open; a
   footer link; a printable QR poster of `bargainlane.com/tickets` for the store (like the Rewards QR).

### The switch (Claude prepares one site PR; Brian merges and deploys, any day that week before Thursday 12 AM)
As built (site branch `bin-tickets-golive`, 2026-12-09): `TICKETS_LIVE` takes a UTC start time, and the site's
`wrangler.toml [vars]` sets `TICKETS_LIVE = "2026-12-11T13:30:00Z"`: live from Friday Dec 11, 8:30 AM ET, after that
Friday's sales close, because Coliseum is already switched on in the Hub and Dec 11's tickets go on sale Thursday
Dec 10. So the deploy can land any day before; nothing changes on bargainlane.com until 8:30 AM Friday. From then:
- bargainlane.com/tickets, /ticket/<token> and /unsubscribe/<token> answer on the live site;
- `BIN_TICKETS_URL = 'https://bargainlane.com/tickets'` (src/pages-content.js; its test pins the value): the Bargain
  Bins page shows "Get Friday tickets →";
- Coliseum's store page shows a "Friday bin tickets" box while its Friday is upcoming, on sale or full (from the
  Hub's tickets feed; a feed failure drops the box, never the page), and every footer gets "Friday bin tickets".
- Print files: `scripts/make-tickets-qr.mjs` writes the QR and a Letter poster to
  `~/Desktop/bargainlane-art/Tickets QR/`, read back with Chrome's barcode reader as `https://bargainlane.com/tickets`.
- Verify after deploy (Claude): bargainlane.com/tickets 200 three times in a row, the bins button links there, the
  site byte-identical to main. Before Thursday the page says "Tickets open Thursday at 4 PM": safe to promote early. Went live by itself
  2026-12-11 (3 passes).
- One live test by Brian before Thursday is not possible (nothing on sale until Thursday 4 PM); test on Thursday
  just after 4 PM with an address that won't need a real ticket (once per address per Friday, a cancel is final).

### The week
- **Thursday 4 PM:** sales open. Claude checks Thursday evening (read-only counts: reservations, confirmed, holds,
  emails sent; problem reports; Resend delivery): if emails aren't arriving, fix or roll back the same evening.
- **Thursday evening:** print the list from Check in (names and numbers) as the no-signal backup.
- **Friday at the door:** scan or type codes, Admit; at 8:45 a manager taps Release; anyone left joins the regular line.
- **Friday afternoon (Claude):** the review: reserved / confirmed / admitted / released, emails bounced, anything
  that went wrong; Brian decides: weekly from now (retire TicketLeap), or back to TicketLeap.

### Rolling back (any time)
Remove `TICKETS_LIVE` (or set it to anything but "1" or a past start time) in one site deploy: /tickets is a 404
again and the bins button, the store-page box and the footer link all go with it (they follow the same switch). Reservations already made stay in the Hub; the door can still check them in. Re-open
TicketLeap for the following Friday.

### Abuse limits, tightened 2026-12-11 (Brian: "Is there any bot protection for tickets?")
Two holes one person could use by hand: Gmail ignores dots and answers `googlemail.com`, so one inbox had dozens of
spellings, each a reservation of 2; and only UNCONFIRMED holds counted per connection, so confirming each one let a
connection keep reserving. Now `ticketEmailKey` folds Gmail's dots and `googlemail.com` (`p.a.t+x@googlemail.com` =
`pat@gmail.com`; the ticket still goes to the address as typed), and a connection (IPv6 /64) may hold at most 4 live
reservations a Friday, confirmed or held (`TICKET_ORDERS_PER_ADDRESS`, refusal `ADDRESS_LIMIT`; cancelled and expired
don't count). Still open on purpose: no human check (Cloudflare Turnstile would need a script on the no-script
/tickets page), and a domain that forwards every address to one inbox. Watch the Check in list on Dec 18.

### Check-in closes at a set time (2026-12-17)
Brian: "I want the ticket on Friday to stop being able to be checked in at 9 am that morning." Before this, a ticket
could be checked in all Friday unless a manager tapped Release (and a manager could Restore one after). Now each store
has **Check-in closes** in Hub › Bin Tickets (migration-115 `ticket_settings.checkin_closes`, default 09:00, must be
after the line-by time), read live at the door. From that time `ticket-admit` and `ticket-unrelease` answer 409
`CHECKIN_CLOSED` ("Check-in closed at 9:00 AM."), for everyone, managers and admins included (Brian: a hard stop, no
override); the Check in page shows it in the subtitle and drops every Admit and Restore at that moment (by the
server's clock, not the phone's); the customer's ticket page then reads Forfeited for whoever isn't in. Release at the
line-by time works as before.

### Moving a sale to another day (2026-12-24)
Brian: "add the feature for user to change or edit the ticket sale day. So if we have to change the day from Friday to
Saturday." Hub › Bin Tickets has **Change day** on each coming week.

- **Where it can go:** any day from the Tuesday before that Friday to the Monday after (`ticketWeekSpan`), so every date
  belongs to one week and a week has one sale. Not a day gone by, a day the store is closed, or one whose sales would
  already be over. The Hub sends the days it allows (`moveTo`); the page offers only those.
- **What moves with it:** the sales window and the line-by time are worked out again for the new day from the store's
  ticket settings (Coliseum: opens 4 PM the day before, closes 8:30 AM). Spots and a pause stay as they were.
- **🛑 Only while nobody holds a spot.** The emails and the QR name the day, so a week with a reservation (or a live
  30-minute hold) answers 409 `HAS_RESERVATIONS`. The UPDATE checks it again, so a reservation landing at that moment
  wins. Moving a week people have already reserved would mean emailing them: not built, Brian's call.
- **Who:** the people who can already change that store's Fridays.
- **No migration.** A moved sale is a `ticket_events` row whose `event_date` isn't a Friday; `ticketEventInsert` writes one
  row a week at most, so a move and the website can't make two sales. The audit row is `move`, from and to.
- **Where it shows:** the public feed (still under the key `friday`: a contract with the site), the emails' words, the Check
  in page and its door list. A page left open on the old day is told, or taken to, the new one.
- **Order:** worker first (it works with the old page), then the page. The site's words follow the day in a PR of its own
  (bargainlane-site `claude/ticket-day-words`); until that is live the site shows the right date under "Friday" headings.
- Bin prices don't move with it: they follow the store's own weekday prices.

### Any day of the week (2026-12-24)
Brian: "I want it to be universal and setup for any day of the week." "Do the samething for the bin start day … if we are
closed on friday or just want to change the start of the bin on a Sunday." This replaces the Friday-only rules above.

- **Bin start day** (Store Settings, admins): `store_settings.bin_schedule_json`, `{day, from, before, moves}`; null is every
  Friday. `siteBinStarts` is the one list of starts. One week moves up to three days either way (`binMove`); a new weekday
  starts on a date picked from the ones offered (`binStart`), and the weeks before it keep the days they are on.
- **Prices are counted from the start.** `bin_prices_json` stays by weekday, and the start weekday's prices are the first
  day's: a week moved to Saturday opens at Friday's price. A new start day carries the prices over. One-off days still win.
- **Ticket sales** (Bin Tickets): `ticket_settings.sale_days` null follows the bin start; a list of weekdays is one sale on
  each. Following, a sale moves with its bin week, its spots and a pause with it (**Change day** is refused, `FOLLOWS_BINS`);
  picked, one moves on its own.
- **🛑 A day somebody reserved never changes.** `ticket_events.usual_date` is the date a moved sale stands for (null on rows
  from before: their Friday). A bin week with reserved spots can't move, and the same UPDATE checks it again. Sale days
  changed under a reserved day: that day stays, marked as kept. The reservation's own INSERT
  checks both settings revisions, so one being written while the days change is refused, or tried again if its day is still on.
- **A start day still to come:** `siteBinNow` is the one in effect; customers are told that one until the new one's first
  week (`from`). The Hub says both. New prices saved with it start right away, and the page says so.
- **Every week has its own name** (`usual`, what a save finds it by): a new start day renames a moved week it would collide with.
- **Feeds:** the store feed adds `bins {startDay, weeks: [this week, next]}`, every day with its prices; the tickets feed adds
  `sales` (every open sale, or the next one) and `saleDays`. `friday` is still the first sale, for a site from before this.
- **Order:** migration-122 → worker → website → the page → MCP worker. The worker runs without the migration (only the new
  settings answer 503 `NOT_MIGRATED`) and with the old page and site; the site runs with the old worker. 🛑 Change a start
  day only once the website is live: until then it draws every ladder Friday to Wednesday.
- **Rolling back:** the worker before this ignores the three columns. A new start day's prices stay right (they are stored by
  weekday), but one-week moves are forgotten and every ticket sale is on Friday again.

### Risks
Email landing in spam (test Gmail, Outlook and Yahoo before Thursday); a 4 PM rush (5 posts a minute per address,
4 reservations per address, one reservation per inbox per Friday); a household of more than 4 reservations sharing one
connection (refused; rare); phones at the door without camera
permission (type the code instead); no signal (the printed list).

## 11. Out of scope

- Choosing a seat on a map; waves or time slots (a `slot` column can come later).
- Wallet passes, SMS.
- Feeding anything into the Hub's store sales.
