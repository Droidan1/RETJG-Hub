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

## 3. A separate Resend team for marketing (Phase 2 decision 7)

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
   - **Rate 429 or 5xx:** the rows stay `sending`. The next tick resends the same batch with the same key, and Resend
     drops the repeat (C2).
   - **Quota 429:** the campaign is set to `paused` with the reason, and superusers are alerted (C8).
   - **422 (one bad address):** that batch is retried as single sends, so one address can't sink 99.
   - **A batch stuck `sending` for over 20 h**, close to the key's 24 h expiry: marked `failed` with an alert. It is never
     retried blindly.
5. **Finish.** When no rows are `queued` or `sending`, the status becomes `sent`, `totals_json` is written, and
   superusers get a one-line email with the totals.

## 6. Compose page: Admin › Bargain Lane › Deals emails (superusers; grep the prefix before choosing one)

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

**Auto-pause.** A running campaign pauses itself and alerts if either holds on sends at least 24 h old:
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

## 10. Deploy order (rule 6) and what Brian does

1. **Resend:** ask support (§3), create the marketing team (Pro 100k, overage on with a cap), and create a key.
2. **Hub worker:** signup mail prefers `RESEND_MARKETING_API_KEY`. Inert until it is set.
3. **Domain move:**
   - Delete `news.bargainlane.com` from the old team and add it to the new one.
   - Put the new records in Cloudflare as DNS only. Claude in Chrome can do this on your OK, as in Phase 2.
   - Once it shows Verified: `wrangler secret put RESEND_MARKETING_API_KEY`.
   - Run a Phase 2 signup test.
4. **Webhook:** create it in the new team (events: bounced, complained, suppressed, delivered), then
   `wrangler secret put RESEND_WEBHOOK_SECRET`.
5. **migration-114.** Staging, then prod.
6. **Hub worker:** the sender, webhook and actions. They answer `NOT_MIGRATED` / `NOT_CONFIGURED` until ready.
7. **The page** (merge = live).
8. **The engagement import** on prod. Back up first, dry run, then your confirm.
9. **Postmaster Tools:** register `news.bargainlane.com` (a TXT record).
10. **The warm-up email:** test, Send, then the daily checks.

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
2. **Marketing team:** a new paid Resend team now. `news.bargainlane.com` and the signup emails move to it (§3).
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
