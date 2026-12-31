# Klaviyo replacement, Phase 2: website signup, confirm email, welcome email (plan, 2026-12-15)

Follows [klaviyo-replacement.md](klaviyo-replacement.md) (Phase 1, the import: done 2026-12-15, #486).
**Goal:** someone on bargainlane.com can join the deals emails; they are added only after they confirm by email
(double opt-in); they then get a welcome email that any mail app can unsubscribe from in one tap. Nothing here sends
campaigns (Phase 3). Two repos: the Hub (data, email) and `bargainlane-site` (the form and pages).
No figures from the contact list go in this file: the repo is public.

## 1. How we know it worked (evals first)

| # | Check | How |
|---|---|---|
| S1 | An address joins `marketing_contacts` only after its owner presses Confirm; an unconfirmed one never does and is purged after 30 days | Hub test |
| S2 | Opening the confirm link (as a mail scanner does, GET only) confirms nothing | Hub + site tests |
| S3 | One inbox gets at most 3 confirm emails a day (Gmail dots and +tags folded); one connection can start at most 10 signups a day; the reply never says whether an address is already on the list | Hub + site tests |
| S4 | The welcome email has a visible unsubscribe link, the postal address, and `List-Unsubscribe: <https://bargainlane.com/unsubscribe/<token>>` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` | Hub test (fake Resend captures headers) |
| S5 | An RFC 8058 one-click POST to that URL (multipart or urlencoded, no cookies, no Origin) opts the address out and answers 200, never a redirect, even with bin tickets switched off and past the per-IP limit | Site test, then a real `curl` on prod |
| S6 | Opt-in rules follow §6 decision 3 exactly (re-subscribing after an unsubscribe or bounce) | Hub test, every case |
| S7 | The site still loads no third-party script; `form-action 'self'` only on the signup pages | Site test (CSP per route) |
| S8 | A real email to Gmail shows SPF, DKIM (`d=news.bargainlane.com`) and DMARC pass, and the DKIM `h=` covers both List-Unsubscribe headers | Manual check on Brian's inbox (Show original) |

## 2. Sending: a new Resend domain, `news.bargainlane.com`

- Resend recommends a subdomain for marketing (separate reputation). The root can't take Resend's default records
  anyway: Klaviyo's `send.bargainlane.com` CNAME occupies the name Resend uses. On `news`, Resend's records land at
  `resend._domainkey.news` and `send.news` (or the CNAME pair Resend now issues), so nothing collides and Google
  Workspace mail is untouched.
- The existing `_dmarc` (`p=none`) covers subdomains; DKIM `d=news.bargainlane.com` aligns with a From of
  `deals@news.bargainlane.com`. No DMARC change to launch.
- Setup (Brian, or Claude in Chrome on his OK): add the domain in Resend (no open/click tracking), copy the exact
  records from its Records tab into the Cloudflare zone as **DNS only**, wait for Verified.
- Worker var `SIGNUP_FROM = "Bargain Lane <deals@news.bargainlane.com>"`, reply-to `assistance@bargainlane.com`.
  Without it the signup routes answer 503 `NOT_CONFIGURED`: nothing ever falls back to retjghub.com.
- Warm-up is natural here (signups trickle in). Phase 3's bulk sends follow Resend's new-domain schedule.

## 3. Hub

### 3.1 Schema: migration-113 (additive; recheck the number right before pushing)
```sql
CREATE TABLE IF NOT EXISTS marketing_signups (       -- requests not yet confirmed; a row never means consent
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  email            TEXT NOT NULL CHECK (email = lower(email)),
  email_key        TEXT NOT NULL,                     -- ticketEmailKey(): Gmail dots and +tags folded, for throttling only
  store            TEXT,                              -- optional "your store" (§6 decision 5)
  consent_text     TEXT NOT NULL,                     -- the exact words beside the form
  form_version     TEXT NOT NULL,
  token_hash       TEXT NOT NULL UNIQUE,              -- SHA-256 of the confirm token; the token is only in the email
  addr_hash        TEXT,                              -- keyed, per-day hash of the connection (no raw IP stored)
  created_at       TEXT NOT NULL,
  expires_at       TEXT NOT NULL,                     -- created + 48 h
  confirmed_at     TEXT,
  confirm_email_id TEXT,
  welcome_email_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_marketing_signups_key ON marketing_signups (email_key, created_at);
CREATE INDEX IF NOT EXISTS idx_marketing_signups_addr ON marketing_signups (addr_hash, created_at);
```

### 3.2 Routes (site-to-Hub, `X-Site-Key`, in their own handler, not the ticket one)
Dispatched in `servePublicSite` beside `/public/v1/tickets/`, with the same guards: constant-time key check,
4 KB JSON, `siteOnlyKeys`, `siteOrigin` checked against `TICKET_SITE_ORIGIN`, 503 `NOT_MIGRATED` / `NOT_CONFIGURED`.
- `POST /public/v1/signup/request` `{ email, store?, siteOrigin }` + `X-Client-IP`: validates (`ticketCleanEmail`),
  throttles (S3), writes a `marketing_signups` row, sends the confirm email, answers `{ ok: true }`, the same answer
  whether the address is new, pending, subscribed or opted out (no list lookups leak).
- `POST /public/v1/signup/confirm` `{ token, confirm, siteOrigin }`: `confirm: false` returns
  `{ ok, email: masked, state }` for the page; `confirm: true` applies §6 decision 3 in one batch, sets
  `confirmed_at`, and sends the welcome email (in `waitUntil`) only if the address is newly mailable.
- The confirmed write: `source = 'website'`, `consent_text` = the form's words, `consented_at` = confirm time,
  `source_detail` = `{"doubleOptIn":true,"requestedAt":…,"form":…}`, the usual `unsubscribe_token_hash`.
- Purge: the nightly cron deletes `marketing_signups` rows unconfirmed for 30 days.

### 3.3 Emails (`ticketMail` style: escaped HTML + plain text, sent with `resendSend` and an idempotency key)
- **Confirm** (`signup-confirm-<id>`): no name; "Tap to confirm you want Bargain Lane deals emails"; the button
  links to `https://bargainlane.com/confirm/<token>`; "If you didn't ask, ignore this: nothing happens." Transactional:
  no List-Unsubscribe.
- **Welcome** (`signup-welcome-<id>`): marketing, so it carries the two List-Unsubscribe headers (Resend's `headers`
  field), a visible unsubscribe link, and the postal address (a new `BL_POSTAL_ADDRESS` constant). Content per §6
  decision 6.

### 3.4 Contract between the site and the Hub (both sides build to this)
All bodies JSON, header `X-Site-Key: SITE_TICKETS_KEY`, `X-Client-IP` on request. Unknown body keys → 400.
- `POST /public/v1/signup/request` body `{ email, store, siteOrigin }`. `store` = a Hub store code (`BL4`…) or `""`.
  Optional `form`: `"box"` (the site's first-visit sign-up box, added 2026-12-15) or `"page"` (the default, /deals).
  It sets the request's `form_version` (`deals-box-2026-12-15` or `deals-2026-12-15`), which Website › Analytics counts apart;
  any other value is 400 `INVALID` field `form`. The Hub must accept it before the site sends it.
  - 200 `{ ok: true }` for every acceptable email, whatever the list state (new, pending, subscribed, opted out,
    or throttled per inbox: then nothing is sent, the answer is the same).
  - 400 `{ ok: false, code: "INVALID", field: "email" | "store" }`.
  - 429 `{ ok: false, code: "ADDRESS_LIMIT" }`: this connection started 10 signups today (keyed, per-day hash).
  - 502 `{ ok: false, code: "EMAIL_FAILED" }`: Resend refused the confirm email (the pending row is removed).
  - 503 `NOT_CONFIGURED` (no `SIGNUP_FROM`, `SITE_TICKETS_KEY` or `TICKETS_SIGNING_KEY`) / `NOT_MIGRATED`; 401 `BAD_KEY`.
- `POST /public/v1/signup/confirm` body `{ token, confirm, siteOrigin }` (token: the 43-char base64url from the email).
  - `confirm: false` → 200 `{ ok: true, state: "pending" | "confirmed", email: <masked> }`; nothing written.
  - `confirm: true` → 200 `{ ok: true, state: "confirmed", email: <masked>, welcomed: true | false }`; repeat-safe.
  - unknown token → 404 `{ ok: false, code: "NOT_FOUND" }`; past `expires_at` and unconfirmed → 410
    `{ ok: false, code: "EXPIRED" }`.
- Confirm email link: `${siteOrigin}/confirm/<token>`. Welcome email unsubscribe link and `List-Unsubscribe`:
  `https://bargainlane.com/unsubscribe/<ticketUnsubToken(email)>` (always the canonical origin in production; the
  site origin on the workers.dev preview), `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.
- Re-subscribe rule (decision 3), applied on `confirm: true` in one batch: no row → insert subscribed; row opted out
  or suppressed for HARD_BOUNCE / INVALID_EMAIL / USER_SUPPRESSED → clear `unsubscribed_at`, `suppressed_reason`,
  `suppressed_at` and record the new consent (`consent_text`, `consented_at`, `source_detail` gets
  `{"resubscribedFrom": <old state>}`); row suppressed for SPAM_COMPLAINT → unchanged, `welcomed: false`, the page
  still says "You're in" (no list state leaks); row already mailable → unchanged, `welcomed: false`.
- Welcome email: sent only when the confirm made the address newly mailable. Content: thanks; how the bins work with
  the price ladder (the chosen store's `bin_prices_json` if a store was picked, else a short explanation + link to
  `/bargain-bins`); links to `/stores` and `/rewards`; the postal address
  `820 North Coliseum Boulevard, Fort Wayne, IN 46815`; a visible unsubscribe link.

## 4. Site (`bargainlane-site`)
- **`/deals`**: a page with the form (email, optional store, a hidden honeypot field, the consent words), served like
  the ticket pages: no-store, noindex, `form-action 'self'`, no script. Linked from the home page's card row and the
  footer (links only: cached pages keep `form-action 'none'`, so the `/rewards` CSP test stands).
- **Page copy (Brian reviewed the mockup 2026-12-15; "bin previews", never "bin prices"):**
  - `/deals`: eyebrow "Deals emails", heading "Get Bargain Lane deals", lead "New bin previews, store events and sales
    in your inbox, about once a week." Fields: Email; "Your store" (optional: "we'll send you its bin previews", first
    option "Any store"); button "Sign me up"; small print "We'll email you a link to confirm. You're added only after
    you tap it, and every email has a one-tap unsubscribe." + Privacy link.
  - `/deals/sent`: "Check your email": tap Confirm within 48 hours; check spam; nothing happens until you confirm.
  - `/confirm/<token>`: "One more tap": "Send Bargain Lane deals emails to p•••@…?" + Confirm; "Didn't ask for this?
    Just close this page: nothing happens."
  - Confirmed: "You're in!": welcome email on its way; links to this week's bin previews (home page sneak peeks),
    find your store, Rewards.
- `POST /deals` → `hubPost('/public/v1/signup/request')` (generalize `hubTicket`), Origin/Sec-Fetch-Site check, the
  4 KB body cap, a per-IP rate limit (new `[[ratelimits]]` binding; namespace ids 4301, 4302, 4401 are taken).
  Honeypot filled → the same "check your email" page, nothing sent. Then 303 to `/deals/sent`.
- **`/confirm/<token>`**: GET shows "Confirm deals emails for p•••@…" with a Confirm button (POST); POST confirms and
  shows "You're in". Expired or unknown → a plain page with a link back to `/deals`.
- **Unsubscribe fixes** (needed before any marketing email, including the welcome):
  - take `/unsubscribe/<token>` out from under the `TICKETS_LIVE` switch (today a tickets rollback would 404 every
    unsubscribe link);
  - generic wording (it now serves imported, ticket and website contacts);
  - a POST whose body is `List-Unsubscribe=One-Click` (multipart or urlencoded) skips the per-IP limit (mail
    providers post from shared addresses) and gets a blank 200;
  - the canonical `https://bargainlane.com` URL only (www/http 301s, which RFC 8058 forbids).
- **Privacy page**: the email list (what's collected, double opt-in, Resend as the sender, how to unsubscribe), plus
  the reservation and deals lines still owed from bin tickets T4.

## 5. Order, checks, risks
- **Deploy order:** migration-113 → Hub worker (routes answer NOT_MIGRATED / NOT_CONFIGURED until ready) → Resend
  domain verified + `SIGNUP_FROM` set → site. The site goes last because the Hub refuses body keys it doesn't know.
- **Tests:** Hub `scripts/test-marketing-signup.mjs` (fake Resend captures payload and headers); site
  `test/signup.test.js` (Hub faked at fetch) and `scripts/browser-signup.mjs` in both themes. Each fails on main.
- **Launch check:** Brian signs up with his own address on prod; S8 read from Gmail's Show original; S5 with a
  real `curl -X POST -d 'List-Unsubscribe=One-Click'` against his own unsubscribe link.
- 🛑 **Staging sends real email** (live Resend key): test only with our own inboxes.
- **Shared Resend account:** spam/bounce limits, suppressions and the 10 requests/second limit are team-wide, so a
  bad campaign could pause the Hub's login and ticket emails. Phase 2's volume is tiny; decide before Phase 3
  whether marketing gets its own Resend team (§6 decision 7).
- Gmail sends no complaint webhooks: register `news.bargainlane.com` in Google Postmaster Tools.

## 6. Decisions (Brian confirmed all eight, 2026-12-15)
1. **Sending address:** `deals@news.bargainlane.com` (a new subdomain), reply-to assistance@. Alternative: send from
   the root with a custom return path, keeping the old Klaviyo-era address, but sharing the root's reputation.
2. **Form placement:** a `/deals` page, linked from the home page and the footer (no form inside cached pages).
3. **Re-subscribing:** a confirmed website signup is fresh, explicit consent, so it re-subscribes an address that
   had unsubscribed or bounced (unlike a pre-ticked ticket box, which never does). A spam complaint stays: that address
   is never re-subscribed by a form.
4. **Confirm by button:** the email link opens a page with a Confirm button, so mail scanners can't confirm for
   someone (one extra tap).
5. **Fields:** email plus an optional "your store" (lets Phase 3 send each store's bin previews to its own shoppers);
   no name.
6. **Welcome email:** thanks, how the bins work (the price ladder: Brian chose to keep it, 2026-12-15), store finder
   and Rewards links. No coupon unless
   you want one (the ticket emails' per-store coupon could be reused).
7. **Before Phase 3:** a separate Resend team for marketing, so a complaint spike can't pause Hub logins.
8. **Text-message signup:** not in this phase (no texting service yet).
