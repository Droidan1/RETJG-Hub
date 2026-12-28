# Klaviyo replacement, Phase 3: weekly deals campaigns from the Hub (plan, 2026-12-15)

Follows [klaviyo-replacement.md](klaviyo-replacement.md) (Phase 1, the import, LIVE) and
[klaviyo-phase-2-signup.md](klaviyo-phase-2-signup.md) (signup + welcome, LIVE).
**Goal:** a superuser composes a deals email in the Hub, sends a test to themselves, then sends or schedules it to
every mailable contact through Resend. Bounces and complaints suppress addresses on their own, every email unsubscribes
in one tap, and a send that dies halfway resumes without mailing anyone twice. When the first full send is clean,
Klaviyo can be cancelled (§11).
No figures from the contact list or Klaviyo's reports go in this file: the repo is public. Klaviyo's campaign report
is in the private backup folder.

**Split.** This is two to three sessions of work, so it ships in two parts:
- **3a (this plan):** the sending machine, the webhooks, one template, the compose page, and the warm-up.
- **3b (later, §12):** auto-drafted weekly content, per-store audiences, and click stats.

## 1. How we know it worked (evals first)

| # | Check | How |
|---|---|---|
| C1 | Only contacts mailable at send time get it (`unsubscribed_at IS NULL AND suppressed_reason IS NULL`). An unsubscribe or a bounce after the audience is taken stops that contact's email if it hasn't gone yet. | Hub test |
| C2 | Nobody gets one campaign twice. This holds if the worker dies mid-batch, the cron fires twice, or Resend answers 429 or 5xx. Each contact has its own row, and a retried batch reuses its idempotency key. | Hub test: kill between the claim and the reply, then re-tick |
| C3 | Every campaign email carries the contact's own `List-Unsubscribe` + `List-Unsubscribe-Post` (the Phase 2 URL), a visible unsubscribe link, the postal address and a one-line reason ("you joined our deals list in a store or on our website"). It has a text part and is under 90 KB of HTML (Gmail clips at 102 KB). | Hub test (fake Resend captures each email in the batch) |
| C4 | **Send** is refused until a test of the **current** content went to the sender's own Hub address. A test never goes to a contact. The confirm states how many people will get it and how many go today under the warm-up. | Hub test + browser check |
| C5 | A signed Resend webhook marks results:<br>- `email.bounced` (permanent) sets `HARD_BOUNCE`<br>- `email.complained` sets `SPAM_COMPLAINT`<br>- `email.suppressed` is recorded on the send row<br>A bad or old signature is refused. A replay (same `svix-id`) changes nothing. | Hub test with real Svix-style signatures |
| C6 | The warm-up cap holds: no campaign sends more in a day than the ramp allows. The order is most recently engaged first. | Hub test across simulated days |
| C7 | Auto-pause works. Past the thresholds (§8) the campaign pauses and superusers get an email. **Resume** is a person's choice. | Hub test |
| C8 | Rate and quota handling:<br>- at most 9 batch calls a second<br>- a rate 429 retries the same batch next minute<br>- a quota 429 pauses the campaign and alerts | Hub test |
| C9 | Superusers only, session only, `ACTION_BUSINESS` `bl`. The business-gate test lists every new action. | Hub test |
| C10 | Staging can never mail the list. When `env.APP_ORIGIN` is set (the existing staging test), the sender skips any recipient that is not `@resend.dev` and not on `MARKETING_TEST_ALLOWLIST`. | Hub test in both env shapes |
| C11 | A real campaign email to Gmail shows:<br>- SPF, DKIM and DMARC pass under the **new** team's DKIM key<br>- DKIM `h=` covers both List-Unsubscribe headers<br>- the images load<br>- it reads correctly in light and dark | Manual, Brian's inbox (Show original) |
| C12 | The compose page passes DESIGN.md checks in both themes; the preview matches what is sent. | `scripts/browser-deals-emails.mjs` |

## 2. Sending path: the Hub calls Resend's batch API (not Broadcasts)

Research is from Resend's docs and pricing, read 2026-12-15. Copies of the pages are in the session scratchpad.

**Resend allows it.** Its docs say marketing email may go through the transactional API ("You may send an email that
is marketing in nature through Resend's Transactional API"). It needs a visible unsubscribe link and both
List-Unsubscribe headers, and Phase 2 already builds both.

**Why the batch API:**
- **Cheaper.** Transactional plans are billed per email: Pro is $35/mo for 100k emails, overage $0.90 per 1k. A weekly
  send to a list our size fits inside 100k a month. Broadcasts need a Marketing plan billed per contact: $180/mo up to
  25k contacts, then $250.
- **One consent store.** The Hub's table stays the only source of truth. Broadcasts need every contact copied into
  Resend and unsubscribes synced back (`contact.updated`), so there would be two stores to keep in step.
- **Our own unsubscribe.** Each email in a batch takes its own `headers`, so every contact gets their own Phase 2
  unsubscribe URL. Broadcasts have no `headers` field and use Resend's hosted page instead.

**Batch facts we build to:**
- 100 emails per call, each with its own `to`, `headers` and `tags`.
- One `Idempotency-Key` per call, which expires after 24 h.
- The whole call fails if any one email in it is invalid.
- 10 requests a second per team, shared by every key.
- Paid plans have a monthly quota only. Overage is **off** by default, and over quota the send stops with a 429.

**Tags carry ids.** Each email is tagged `campaign=<uid>` and `send=<contact id>`. Tags take only ASCII letters,
digits, `_` and `-`, so no address goes in a tag.

## 3. One Resend team (Brian, 2026-12-16: "just keep what we have today as I already pay the $35")

Superseded below: the separate team (Phase 2 decision 7) was weighed and declined. Resend support confirmed a second
team would be allowed; Brian chose to keep the current team, its paid plan and `news.bargainlane.com` where they are.
- **What that means:** campaign mail shares the team's bounce/complaint standing, suppression list, 10-requests-a-second
  limit and monthly quota with the Hub's login codes, summaries and ticket emails. The warm-up and the auto-pause at
  half of Resend's limits are the guard.
- **Quota:** weekly sends to the whole list plus the Hub's own mail can pass the plan's monthly quota. Turn on
  pay-as-you-go overage with a cap, or a quota 429 pauses the campaign (and would also refuse login codes until the
  month turns).
- **Key:** `RESEND_MARKETING_API_KEY` is a second key in the SAME team, a sending-access key restricted to
  `news.bargainlane.com`, so it can be revoked on its own and can never send as retjghub.com.
- **Webhook:** created in the same team, so it sees every email the team sends. It only acts on campaign and signup
  mail it can match (by Resend id or tags); anything else suppresses nobody.

### The original reasoning (kept for the record)

**Why:** Resend counts bounce and spam rates per team, and its acceptable-use limits are **4% bounces, 0.08%
complaints**. An account over them can be paused without warning. Suppressions and the 10/s limit are per team too.
On the current team, one bad campaign could stop Hub login codes, daily summaries and ticket emails.

**What it involves:**
- **A new team.** One login can own several teams, each with its own keys, plan and billing. An extra team needs a paid
  plan: Pro 100k at $35/mo, with overage turned on and capped.
- **The domain has to move.** A domain is active in only one team, so `news.bargainlane.com` must be deleted from the
  current team and re-added in the new one. That issues a new DKIM record for the Cloudflare zone, DNS only. The Phase 2
  confirm and welcome emails go from that domain, so they move with it.
- **A one-line question to Resend support first.** Its acceptable-use policy bans extra accounts used *to get around
  quotas*. Isolating marketing is a different purpose, but get that confirmed in writing.

**Code changes:**
- `resendSend` gets an optional key argument.
- **Campaign mail** uses only `env.RESEND_MARKETING_API_KEY`, with no fallback: until it is set, sending answers
  `NOT_CONFIGURED`, so the code ships inert.
- **Signup mail** (confirm and welcome) prefers the marketing key and falls back to `RESEND_API_KEY`. It keeps working
  today, while `news.bargainlane.com` is still in the current team, and moves over the moment the key is set.
- The Hub's other mail stays on `RESEND_API_KEY`.

**The move window:** from deleting the domain to verifying it again (minutes), a website signup gets
`502 EMAIL_FAILED`. Do it at a quiet hour.

## 4. Schema: migration-114 (additive; recheck the number right before pushing)

```sql
ALTER TABLE marketing_contacts ADD COLUMN last_engaged_at TEXT;  -- ISO; from Klaviyo Last Open/Last Click (§8)

CREATE TABLE IF NOT EXISTS marketing_campaigns (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,            -- random; prefixes idempotency keys and tags (staging shares the team)
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  preheader TEXT,
  blocks_json TEXT NOT NULL,           -- headline | text | button | image | small (§6)
  content_hash TEXT NOT NULL,          -- sha256 of subject + preheader + blocks
  test_sent_hash TEXT,                 -- must equal content_hash before Send (C4)
  audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all','reached')),
  ramp INTEGER NOT NULL DEFAULT 0,     -- 1 = warm-up caps each day (§8)
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','scheduled','sending','paused','sent','cancelled')),
  paused_reason TEXT,
  scheduled_for TEXT, started_at TEXT, finished_at TEXT,
  totals_json TEXT,                    -- frozen counts, kept after send rows are purged
  created_by INTEGER, sent_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS marketing_campaign_sends (   -- one row per contact per campaign: the "never twice" guard
  campaign_id INTEGER NOT NULL,
  contact_id INTEGER NOT NULL,
  rank INTEGER NOT NULL,               -- engaged first
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','sending','sent','skipped','failed','cancelled')),
  batch_no INTEGER, claimed_at TEXT, sent_at TEXT, resend_id TEXT,
  outcome TEXT,                        -- delivered | bounced | complained | suppressed (webhooks)
  error TEXT,
  PRIMARY KEY (campaign_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_mcs_queue ON marketing_campaign_sends(campaign_id, status, rank);
CREATE INDEX IF NOT EXISTS idx_mcs_resend ON marketing_campaign_sends(resend_id);

CREATE TABLE IF NOT EXISTS resend_webhook_events (svix_id TEXT PRIMARY KEY, type TEXT, received_at TEXT NOT NULL);
```

- No foreign keys: see the D1 rebuild-cascade lesson.
- Send rows are purged 180 days after a campaign ends; `totals_json` keeps the counts.
- The webhook dedupe rows are purged after 30 days.

## 5. The sender (the existing every-minute cron, the `retailDrainQueue` pattern)

1. **Send / scheduled time reached.** One `INSERT … SELECT` snapshots the audience into `marketing_campaign_sends`.
   - It takes mailable contacts only, ranked by `last_engaged_at DESC NULLS LAST, consented_at DESC`.
   - `reached` means only contacts already sent an earlier campaign.
   - It is one statement, so the 100-parameter limit never comes up.
2. **Each tick** (under `superviseCronJob`) handles up to 10 batches (1,000 emails), at least 110 ms apart. It stops
   early at the day's ramp cap.
3. **A batch.** One `UPDATE … RETURNING` claims 100 `queued` rows as `sending` with the next `batch_no`. It re-reads
   those contacts and marks anyone no longer mailable as `skipped` (C1).
   - It builds each email: the token from `ticketUnsubToken`, the same URL as Phase 2, and the tags.
   - It POSTs `/emails/batch` with `Idempotency-Key: camp-<uid>-<batch_no>`.
   - The reply's ids map back in order, and the rows become `sent`.
4. **Failures:**
   - **5xx, a timeout or a dropped connection** (Resend may have taken it): the rows stay `sending`. The next tick
     resends the same batch with the same key, and Resend drops the repeat (C2).
   - **Rate 429** (refused, nothing taken): next minute the rows are re-checked and the rest go under a new key,
     `camp-<uid>-<batch_no>-r<n>` (§14).
   - **Quota 429:** the campaign is set to `paused` with the reason, and superusers are alerted (C8). Resume re-checks
     the batch the same way.
   - **422 (one bad address):** that batch is retried as single sends, so one address can't sink 99.
   - **A batch stuck `sending` for over 20 h**, close to the key's 24 h expiry: marked `failed` with an alert. It is never
     retried blindly.
5. **Finish.** When no rows are `queued` or `sending`, the status becomes `sent`, `totals_json` is written, and
   superusers get a one-line email with the totals.

## 6. Compose page: Website › Deals Emails (superusers; grep the prefix before choosing one)

It was Admin › Bargain Lane › Deals emails until 2026-12-28. The same day it joined the retjg MCP: `get_website_emails`,
`save_website_email`, `change_website_email` (mcp/website.mjs), superusers only, sending always its own confirmed step.

**Fields:**
- Name, subject, preheader.
- Blocks, which reuse `ticketMail`'s kinds:
  - headline
  - text
  - button (label + `https://` URL)
  - small print
  - **image**, the one new kind, which needs alt text

**Images:**
- Uploaded on this page as JPEG/PNG (no WebP or HEIC: Outlook and older clients), at most 1 MB.
- Stored in R2 at a **stable** public path that never expires, e.g. `/public/v1/email-img/<uuid>.<ext>`.
- The website preview and slide images can't be used: they 404 once their window ends.

**Guards:**
- The page warns if the email is image-only. The old Klaviyo emails were a single flyer image, which filters and
  images-off readers punish. It asks for a headline plus a text block.
- It shows the HTML size and refuses anything over 90 KB.

**Actions:**
- **Preview:** the exact HTML that will be sent, in light and dark.
- **Send test to me:** goes to the signed-in user's Hub address only, `[TEST]` in the subject, at most 5 an hour.
- **Send / Schedule:** a `uiConfirm` (never `confirm()`) states the audience size and today's warm-up share.
- **Pause / Resume / Cancel.**

**Campaign list:** status plus sent, delivered, bounced, complained, suppressed and skipped counts, and the
unsubscribes in the 7 days after the start.

## 7. Bounce and complaint webhooks

**Route:** `POST /public/v1/resend/webhook` on the Hub. It is routed before session auth and needs no site key.

**Signature check (Svix):**
- Use the raw body. Sign `${svix-id}.${svix-timestamp}.${body}` with HMAC-SHA256, keyed by the base64 secret after
  `whsec_`.
- Compare it with each `v1,` signature, in constant time.
- Refuse a timestamp more than 5 minutes off.
- Secret: `RESEND_WEBHOOK_SECRET`.

**Dedupe:** insert `svix_id` with `ON CONFLICT DO NOTHING`, then process only if the insert landed. Resend retries
with the same id.

**Events:**
- **Permanent `email.bounced`:** contact `suppressed_reason = 'HARD_BOUNCE'` when empty; send row `bounced`.
- **`email.complained`:** `SPAM_COMPLAINT`, which overrides any other reason (Phase 2 decision 3: a form never undoes
  it).
- **`email.suppressed`:** send row only. Resend already suppressed that address on this team.
- **`email.delivered`:** count only.
- **Transient bounces and `delivery_delayed`:** ignored.

**Matching:** by `resend_id`, or for signup emails by the `to` address.
- It answers 200 to every event it has seen or doesn't need, so Resend doesn't disable the endpoint.
- It only ever *suppresses* (sets `suppressed_reason`). It never subscribes anyone.

**Gmail sends no complaints.** Register `news.bargainlane.com` in Google Postmaster Tools and read its spam rate
after each warm-up day.

## 8. Audience, warm-up, auto-pause

**Engagement data.** Add `last_engaged_at`: the latest of Klaviyo's "Last Open" / "Last Click" and Loyalzoo's
"Last purchase" (updated 2026-12-16, after the Loyalzoo import: a purchase is engagement too).
- **Loyalzoo:** the Hub already holds each store's Last purchase in `source_detail.loyalzoo`. A one-time backfill
  reads it, and every later Loyalzoo import keeps `last_engaged_at` up to date.
- **Klaviyo:** the columns are only in the private All-profiles export, not in the file Phase 1 imported. They arrive
  as a small **engagement file** (two columns, `Email` and `Last engaged`, made locally from the export) through
  Contact import, which recognises it by its header and shows a dry run first.
- Either way it only ever moves the date later, never touches consent, and is counts-only on screen.
- It is a prod data write, so Destructive Operations rules 2 and 7 apply.
- Apple Mail fakes opens, but the data is good enough to order the ramp.

**Warm-up.** `news.bargainlane.com` is new, and the list hasn't been mailed since May 2026. Resend's schedule for a new
domain is 150 on day 1, rising to 2,000 a day by day 7. We continue at about ×1.5 a day after that, until the list is
done (about two weeks).
- The vehicle is one evergreen **"Bargain Lane deals are back"** email with `ramp = 1`. Its content stays true for two
  weeks: how the bins work, store finder, Rewards, bin tickets.
- Weekly deals emails start once it finishes. Any sent meanwhile use `audience = 'reached'`.
- **Daily window:** a ramp campaign sends only between its start time of day (kept between 09:00 and 17:00 Eastern)
  and 20:00 Eastern. Nothing goes out between 20:00 and 09:00, and day 2 starts at day 1's time of day.
- **Warm-up days are days that sent.** A paused day doesn't advance the ramp, so a campaign resumed after five days
  goes on at its next step.
- **One cap for everything.** While a ramp campaign is sending, the day's cap counts every campaign's sends that day,
  and every campaign keeps to its window.
- **No cold blast.** Until a ramp campaign to `all` has finished (`sent`), a campaign to `all` must ramp: save and Send
  answer 409 `WARMUP_FIRST`. A finished ramp to `reached` doesn't count. `reached` without the ramp stays allowed.

**Auto-pause.** A running campaign pauses itself and alerts if either holds on sends at least 2 hours old:
- hard bounces ≥ 10 **and** over 2%;
- complaints ≥ 3 **and** over 0.05%.

These are half of Resend's limits.

**Check each morning during the ramp:** Postmaster spam rate, plus Resend's bounce and complaint figures for the
marketing team.

## 9. Tests, staging, launch check

**Tests:**
- **`scripts/test-marketing-campaigns.mjs`.** It drives `worker.fetch` and `scheduled()` against a fake Resend that
  covers batch, 429, quota and 422, with real Svix-style signatures. It covers C1–C10, and every case fails on main.
- **The business-gate test** gets every new action.
- **`scripts/browser-deals-emails.mjs`:** both themes; Send disabled until the current content has been tested.

**Staging:**
- Synthetic contacts at Resend's test addresses: `delivered+n@resend.dev`, plus a few `bounced@` and `complained@`.
- Run with the real marketing key, the real webhook, and auto-pause triggered on purpose.
- The guard in C10 skips everything else in the staging table.

**Launch check:**
1. A test send to Brian; read Show original (C11).
2. Ramp day 1.
3. Read the webhook rows, Postmaster and Resend's dashboard the next morning before day 2 runs.
4. On staging, upload a portrait photo taken on a phone to a draft and confirm it shows upright in the preview and the
   test email.

## 10. Deploy order (rule 6) and what Brian does

1. **Hub worker** (done 2026-12-16, ce14adca): the sender, webhook and actions; signup mail prefers
   `RESEND_MARKETING_API_KEY`. Everything answers `NOT_MIGRATED` / `NOT_CONFIGURED` until ready.
2. **migration-114** (done 2026-12-16, staging and prod, verified).
3. **Resend, the current team:** turn on overage with a cap (§3); create a sending-access key restricted to
   `news.bargainlane.com`; `wrangler secret put RESEND_MARKETING_API_KEY`. No domain move, no DNS change.
4. **Webhook** in the same team (events: bounced, complained, suppressed, delivered), URL
   `https://api.retjghub.com/public/v1/resend/webhook`, then `wrangler secret put RESEND_WEBHOOK_SECRET`.
5. **The page** (merge = live).
6. **The engagement imports** on prod: the Klaviyo engagement file, then Fill from Loyalzoo purchases. Dry run first.
7. **Postmaster Tools:** register `news.bargainlane.com` (a TXT record).
8. **Checks:** a Phase 2 signup test; a test campaign email to Brian read in Gmail (C11); a portrait photo upload.
9. **The warm-up email:** test, Send, then the daily checks.

## 11. Cancelling Klaviyo (after the warm-up finishes clean and one weekly email has gone)

- Read the unread Klaviyo helpdesk conversations, or export them.
- Take a final export. The 2026-12-15 one is already in the private folder.
- Disconnect the Shopify and Meta integrations.
- Remove Klaviyo's DNS records: `send`, `kl._domainkey`, `kl2._domainkey`.
- **Texting stops when Klaviyo goes.** The text consents are kept (Phase 1), but nothing sends texts until Phase 4.

## 12. Phase 3b (separate plan, after 3a runs a few weeks)

- **Auto-drafted weekly email:** each week, a draft from the Hub's own data (the bin ladder, store previews, retail
  highlights, bin-ticket Fridays) for a person to edit and send, like the bin-photo auto-draft.
- **Per-store audiences.** A store from the website signup, plus Klaviyo's "Store Location". That field is a messy
  multi-value list and needs a name-to-store map, with closed stores removed.
- **Click stats.** Resend click tracking is per domain and its own docs say it can hurt inbox placement, so the
  alternative is our own redirect through bargainlane.com. Either one feeds `last_engaged_at`, followed by a sunset rule
  for contacts who never engage.
- **"View in browser,"** and email images served from bargainlane.com instead of the Hub's domain.

## 13. Decisions (Brian confirmed all eight, 2026-12-16)

1. **Sending path:** the Hub sends through Resend's batch API with our own unsubscribe (about $35/mo).
   - Alternative: Resend Broadcasts. It costs $180–250/mo and copies the list into Resend, with unsubscribes synced
     back.
2. **Marketing team:** ~~a new paid Resend team~~ — declined 2026-12-16: one team, the current paid plan, a domain-restricted second key (§3).
   This turns Phase 2 decision 7 into a cost and a short signup outage.
3. **Warm-up:** a two-week "deals are back" email, ramped engaged-first. Weekly deals emails start after it.
   - Alternative: weekly deals from week one, sent only to the part of the list already reached.
4. **Who gets it:** everyone mailable, most recently engaged first, with never-engaged contacts last behind the
   auto-pause.
   - Alternative: hold back contacts with no Klaviyo open or click since a chosen date until a later re-engagement
     email.
   - No outside list-cleaning service either way: that would send every address to a third party.
5. **Engagement import:** yes. Add `last_engaged_at` from Klaviyo's Last Open/Last Click to order the ramp (a prod
   write, your confirm).
6. **Tracking:** no open or click tracking in 3a. The page shows delivered, bounced, complaints and unsubscribes.
   Click stats come in 3b.
7. **From name:** "The Bargain Lane", the name subscribers saw on three years of Klaviyo emails, for both campaign
   and signup mail, at `deals@news.bargainlane.com`.
   - Alternative: keep "Bargain Lane" (Phase 2's current name).
8. **Who can send:** superusers only, like the import. Composing a draft could open to marketing admins later.

## 14. Choices made while building 3a's server half (2026-12-16, revised after the review)

Where §4–§8 left room, and the review's decisions. The page half (§6's compose page, C12's browser check) is separate.
- **Schema (migration-114):** as §4, plus:
  - `created_by` / `sent_by` are TEXT, as `users.id` is.
  - campaigns: `resumed_at` (the auto-pause counts only sends after the last Resume), and `ramp_day` / `ramp_date` (the
    warm-up day, moved by the first claim of a new Eastern day).
  - send rows: `single`, `attempt` (`clear` | `unclear`), `attempts`, `send_key` (below).
  - an index on `claimed_at` (every campaign's sends today), and a one-row `marketing_sender_lease` table.
  - The ALTER is the last statement, so a re-run stops only there.
- **Batch numbers** are the batch's first rank (unique per campaign). A claim holds only if that rank is still the queue's
  head and the campaign is still sending, so a Pause stops new claims mid-tick.
- **One sender at a time:** a tick takes the lease (2 minutes, renewed before every Resend call), so overlapping ticks
  never both send. Every claim, re-check and in-flight mark is one statement with a "this tick still holds the lease"
  condition: a tick that lost it writes nothing and sends nothing. Alerts wait until the lease is let go, so a slow
  email can't hold it. Calls are 115 ms apart: at 110 a second still holds 10 (0…990 ms), at 115 it holds 9. Every
  Resend call times out at 15 s (`resendSend` too, for all Hub mail); a timeout counts as unclear.
- **Retries:** before an attempt goes, it is marked in flight (`unclear`) and its Idempotency-Key stored on the rows
  (`send_key`); a retry reads the key from the rows, never derives it.
  - **Unclear stays unclear.** Once an attempt may have been taken (a timeout, a dropped connection, a 5xx, 409
    `concurrent_idempotent_requests`), only a 2xx (sent) or a 409 `invalid_idempotent_request` (failed, alert) ends
    it. Any other answer to the replay (a rate or quota 429, 401, 403, 422, 5xx) keeps the same rows and the same key
    for the next try, with no re-check; a quota 429, 401 or 403 still pauses. The 20-hour rule fails one that never
    resolves.
  - **Clear:** after a refusal of a first try under a key (429 rate or quota, 401, 403, a 422), nothing was taken:
    every row is re-checked (mailable, the staging guard, the token below) and the rest go under a new key,
    `camp-<uid>-<batch>-r<n>`.
  - A claimed batch starts clear, so it is checked just before its first send.
  - **By design, a replay skips the mailability re-check** (the payload must match its key): someone who unsubscribes
    while their batch is unclear (at most 20 hours) may still get that one email.
  - An unclear batch still unresolved an hour after it went alerts the superusers once ("waiting on Resend; sending is
    held"), by campaign and batch id.
- **`resendSend`** answers 409 `concurrent_idempotent_requests` by waiting 1.5 s and asking again under the same key
  (within its 3 tries). What doesn't resolve (that 409, a 5xx, a timeout) comes back `{ ok: false, unclear: true }`:
  notification_log records `unclear`, and the signup's confirm request keeps its row (the site still gets 502). The
  ticket hold is still given back: keeping it would lock the person out until it expires.
- **A 422 batch** is split: each email goes alone under `camp-<uid>-<batch>-<contact>`, counting against the 10 calls a
  tick. A single refused 422 fails that row.
- **SEND_ERRORS** (counted in D1): a batch's single sends refused for at least 5 rows and over 80%, or the campaign at
  least 20 failed rows and over half of all it has tried. A stuck or conflicted batch counts as failed rows.
- **Other answers:** 409 `invalid_idempotent_request` fails the batch and alerts, never re-keyed. 401/403 and anything
  unknown pause (`RESEND_REFUSED`); a 403 or 429 whose name says quota pauses `QUOTA`.
- **Token check:** before a send, a contact whose unsubscribe token doesn't hash to its stored
  `unsubscribe_token_hash` (a changed `TICKETS_SIGNING_KEY`, say) is skipped (`token`), with one alert per campaign.
- **Cancel:** a scheduled campaign goes back to a draft (content and test kept); a started one is `cancelled`, its queued
  and in-flight rows too. A batch Resend already took still lands as `sent`.
- **Test sends:** 5 an hour per person, reserved by a `notification_log` row (`campaign-test`). Any superuser's test of
  the current content unlocks Send (the hash is what's checked, not who).
- **Images:** JPEG or PNG, at most 1 MB uploaded.
  - With the `IMAGES` binding (production and staging have it): re-encoded upright (Images applies the EXIF
    orientation), at most 1200 px wide, JPEG stays JPEG and PNG stays PNG, the real size recorded. Images keeps only the
    EXIF copyright tag; the APP1/APP13 strip removes that too.
  - Without it, or when Images fails: a JPEG's APP1 (EXIF, GPS, XMP) and APP13 (IPTC) segments are dropped, and a photo
    turned by its EXIF orientation (2–8: sideways, upside down or mirrored once the tag is gone) is refused, 415 `ROTATED`.
  - A PNG keeps only IHDR, PLTE, IDAT, IEND, tRNS, gAMA, cHRM, sRGB, iCCP and pHYs, byte for byte (text, XMP, eXIf, tIME,
    unknown chunks and anything after IEND are dropped), with or without Images.
  - They never expire, and there is no delete action.
- **Webhook:** matches by Resend id, then by the email's tags (`campaign` + `send`) when the id isn't written yet, then
  signup emails by `marketing_signups.confirm_email_id` / `welcome_email_id`, suppressing by the event's `to`. Mail it
  can't match (a Hub login email) suppresses nobody. Outcomes only climb: delivered < suppressed < bounced < complained.
- **Engagement file:** through Contact import as `source: "engagement"` (rows `{ email, lastEngaged }`), the Loyalzoo
  pattern. It only updates contacts the Hub has. The Loyalzoo backfill is its own action with `apply: false | true`.
- **Staging:** the confirm's count uses the same guard, so it says what staging would send. Unsubscribe links always use
  bargainlane.com (a staging token does nothing there).
- **For the page:** `marketing-campaigns` answers `configured.missing` (the names not set, of `RESEND_MARKETING_API_KEY`,
  `SIGNUP_FROM`, `TICKETS_SIGNING_KEY`, `RESEND_WEBHOOK_SECRET`, `MEDIA`) and `warmedUp` (WARMUP_FIRST's own test);
  `marketing-campaign-get`'s `audienceNow` adds `window` ({from, to} Eastern, or null) and `firstSendAt` (when the first
  emails can go, from its scheduled time or now; null once started).
- **Branding (2026-12-16, Brian: "Why isn't there any images like our logo or mascot and our colors in the email?"):**
  - Campaigns and the signup welcome use `brandMail`: a cream (#fffbef) page, a brand-green (#3bb54a) header band with
    the logo PNG (200 px, alt "Bargain Lane", linking to https://bargainlane.com), a white card (max 600 px, 2 px navy
    #13304f edge), navy text and bold Arial/Helvetica headlines, navy buttons as the site's `.btn`, small print in the
    site's dim #3d5875, and a cream footer with the reason line, the unsubscribe link, the postal address, Facebook and
    Instagram. `color-scheme` / `supported-color-schemes` light only. Tables and inline styles only; pictures by URL.
    The plain-text part starts "The Bargain Lane". The confirm and ticket emails stay plain (`ticketMail`).
  - Contrast, measured: navy on white 13.43, navy on cream 12.98, dim on white 7.37, dim on cream 7.12, white on navy
    13.43, the logo's alt text (images off) navy on green 5.05.
  - Image blocks: the Hub's `/public/v1/email-img/` OR exactly `https://bargainlane.com/brand/email-<name>-v<n>.png`
    (`CAMPAIGN_BRAND_IMG`: https, that host, no query, ≤ 200 characters). The website's art isn't in R2, so Save skips
    the R2 check for it. The page's **Add Buddy** (waving, thumbs up) inserts one, 160 × 235 / 160 × 242.
  - The PNGs are the website's (bargainlane-site `scripts/make-email-images.mjs`): `email-logo-v1.png` 400 × 160 (on a
    cream tile, so a darkened email still shows it), `email-buddy-waving-v1.png` 320 × 470, `email-buddy-thumbs-up-v1.png`
    320 × 484. Versioned and never overwritten (a change is -v2, and the worker's URL with it); `_headers` caches
    `/brand/email-*` a year, immutable.
  - 🛑 **Deploy order: the site's PNGs live first, then the Hub worker.** A worker that names them before they are served
    sends every email (and every welcome) with a broken logo. Check `https://bargainlane.com/brand/email-logo-v1.png`
    answers 200 `image/png` with `max-age=31536000, immutable` before deploying the worker; the page (merge) after the
    worker, as its Add Buddy saves are refused by the old worker.
- **Not built:** an MCP tool. CLAUDE.md's Website work rule covers the website's `handleSite*Action` handlers; email
  campaigns aren't website content, and Contact import has none either. `reached` reads send rows, so after the 180-day
  purge an old campaign no longer counts as reached.
