# Loyalzoo customers into the Hub (plan, 2026-12-16)

Brian, 2026-12-16: "we have a loyalty program (loyalzoo) on our POS (Clover) and each store has customer data I want
to upload … Mostly phone numbers but I want to add this data also to the Hub. Can you upload it and then make it easier
to do this like we did with Klaviyo?" Runs before Klaviyo Phase 3 (campaigns).
No figures from the exports go in this file: the repo is public. The exports live in the private backup folder.

## 1. What a Loyalzoo export is

- **One CSV per store,** from Loyalzoo's customer list. It has no store column: the store is whichever store's
  dashboard it came from.
- **The 20 columns:**
  - Customer ID, First name, Last name, Email, Phone
  - Address, Birthday, Comment
  - Last purchase, Points, Credit balance, Barcode
  - **Consent** (true/false), **Channel** (sms / email / push, the program's messaging channel)
  - Last check-in, Status (new / active / vip / slipping_away), Member since, Lifetime points, Total amount spent, Visits
- **Times** (Member since, Last purchase, Last check-in) carry no zone. They follow store hours, so they are store-local:
  Eastern for every store so far.
- **Phones** are 10 digits with no country code. A few are 9 or 11 digits; those that aren't a valid US number are skipped
  and counted.
- **One customer can belong to several stores.** Each store's Loyalzoo has its own Customer ID for them.

## 2. How we know it worked (evals first)

| # | Check | How |
|---|---|---|
| L1 | Only `Consent = true` subscribes anyone. A `false` row never subscribes anyone, and never unsubscribes a number or address that another source (Klaviyo, the website, bin tickets) gave. | Hub test, every case |
| L2 | `Consent = false` unsubscribes only what Loyalzoo itself subscribed: a later export where a member's consent went from true to false withdraws it (decision 2). | Hub test |
| L3 | An opt-out or a suppression the Hub already has always wins. Loyalzoo never re-subscribes it (the Phase 1 rule). | Hub test |
| L4 | **Phones:** E.164 `+1XXXXXXXXXX` with the NANP check; anything else is skipped and counted. **Emails:** the same normalizing as Phase 1. | Hub test |
| L5 | One person in several stores' files: one row each for phone and email. Their store is the one with the latest purchase, and every store's Customer ID is kept. | Hub test |
| L6 | Importing the same file again changes nothing. The second dry run shows 0 changes. | Hub test + prod |
| L7 | Dry run first. The prod import is Brian's click, after he has seen the dry-run totals (Destructive Operations rule 7). | Page + prod |
| L8 | Superusers only, session only. The file's contents never reach a log, an answer or the repo; only counts. | Hub test |

## 3. Where it goes

- **Consented phones → `sms_contacts`.**
  - `status` subscribed
  - `status_at` = Member since (consent is given at signup)
  - `method` `LOYALZOO_SIGNUP`, `source` `loyalzoo`
  - `method_detail` holds the store, each store's Customer ID and the consent wording
  - Nothing sends texts until Phase 4.
- **Consented emails → `marketing_contacts`.**
  - `source` `loyalzoo`, `consent_text` = Loyalzoo's sign-up wording (decision 1), `consented_at` = Member since
  - `store` = the latest-purchase store
  - `last_engaged_at` = Last purchase, if Phase 3's migration has landed; otherwise `source_detail` keeps it
  - These people get the Phase 3 emails.
- **Not imported (decision 3):** address, birthday, comment, points, credit, barcode, total spent. Loyalzoo stays the
  system of record for the program itself.
- **The audit:** one `marketing_imports` row per file, as in Phase 1 (file hash, counts, who, when).

## 4. Making it repeatable (the Phase 1 page, one more source)

- **On the page:** Admin › Bargain Lane › Contact import gets a **Source** choice (Klaviyo / Loyalzoo) and, for
  Loyalzoo, a **Store** choice. The rest is Phase 1's flow: choose the file, dry run with totals, then Import.
- **Recognising the file:** it is recognised by its header row, so a Klaviyo file can't go in as Loyalzoo or the other
  way round.
- **Re-imports:** a store's new export a month later adds new members and withdraws any whose consent went false
  (decision 2). Everything else is unchanged.
- **A sync instead of uploads** (Loyalzoo's API, if it has one) is a later option, not this plan.

## 5. Build and run order

1. **Hub:** a Loyalzoo classifier beside `mktClassify`, plus the source and store choices in the import actions and
   on the page.
   - Tests: `scripts/test-marketing-import.mjs` (L1–L8) and `scripts/browser-contact-import.mjs` in both themes.
   - No migration is needed if `last_engaged_at` waits for Phase 3.
2. **Staging:** a synthetic Loyalzoo file of the same shape.
3. **Prod (Destructive Operations rules 2 and 7):**
   - A read-only backup of `marketing_contacts` and `sms_contacts` to the private folder.
   - Each store's dry run, then Brian's confirm, then the import.
   - D1 counts must equal the dry run, and a second dry run must show 0 changes.

## 6. Decisions (Brian confirmed all five, 2026-12-16)

1. **What "Consent = true" covers:** marketing texts to the member's phone and marketing emails to their email,
   recorded with Loyalzoo's exact sign-up wording.
   - **The wording** (Brian, 2026-12-16: Loyalzoo's registration screen, as shown in its help article
     https://help.loyalzoo.com/en/articles/4933096): an **unticked** checkbox, "I agree to receive promotional sms/email
     communication". So it is an opt-in, and it covers both texts and email. This is the `consent_text`.
   - Phase 4 note: the wording carries no message frequency, "msg & data rates" or STOP line. Texting will need its own
     compliance step (e.g. a first text that says how to stop) before any marketing text goes out.
2. **Consent = false:**
   - It never subscribes anyone.
   - It unsubscribes only what Loyalzoo itself subscribed.
   - A number Klaviyo subscribed stays as it is. The export can't tell "never ticked" from "texted STOP".
3. **Loyalty details:** only what marketing needs (name, phone, email, store, member since, last purchase, visits,
   status). No addresses, birthdays, points or spend.
4. **Home store for someone in several stores:** the one with the latest purchase.
5. **Who can import:** superusers only, as in Phase 1.

## 7. Choices made while building, and the review's decisions (2026-12-16)

- **Request:** the Klaviyo actions, with `source: "loyalzoo"`, `store` (one of the worker's `ALL_STORES`; missing or
  unknown → 400 `STORE_REQUIRED`) and `asOf` (below). A row is exactly eleven text fields: `id` (Customer ID),
  `firstName`, `lastName`, `email`, `phone`, `consent`, `memberSince`, `lastPurchase`, `visits`, `status`, and `dup`
  (below); any other key is 400. A Klaviyo body is unchanged and may carry neither `store` nor `asOf`.
- **Per-store facts:** `{ <store>: { id, consent, memberSince, lastPurchase, visits, status, asOf } }`, times as UTC ISO,
  in `sms_contacts.method_detail` as `{ consentText, loyalzoo }` and in `marketing_contacts.source_detail.loyalzoo`.
- **Subscription, on rows Loyalzoo subscribed and that are still mailable:** subscribed while any store says yes; the
  last "yes" going "no" withdraws it (phone: `LOYALZOO_CONSENT_WITHDRAWN`; email: `unsubscribed_at` = now, and
  `source_detail.loyalzooWithdrawnAt` records why).
- **A. Loyalzoo never subscribes anyone again** (decision, review finding 1 and 3). A row Loyalzoo withdrew stays
  withdrawn whatever a later file says, as does any row unsubscribed or suppressed some other way; the store's details are
  recorded only ("kept"). People come back only through the website's double opt-in, whose confirm makes the row
  source `website` and takes it out of Loyalzoo's hands.
- **B. Never back in time** (finding 2). The page sends one `asOf` per file: its latest real Last purchase (Eastern,
  converted like the other times), the same on every chunk; the worker refuses a row bought after it. A file older
  than the latest finished import for its store is refused whole, dry run and import: 409 `OLDER_EXPORT` with both
  dates. A row whose store entry already has a later `asOf` is left alone, counted `olderExport`.
- **C. One file, one store.** `marketing_imports.file_sha256` holds `<sha256>:<store>` and `counts_json` holds
  `{ asOf, totals }`. A file already imported for another store is refused: 409 `FILE_FOR_ANOTHER_STORE`, dry run and
  import. The page picks the store a file's name says (coliseum or colisuem, dupont, battle creek or battlecreek,
  indy or indy east) when none is picked, and asks before a dry run for another store.
- **D. Consent given elsewhere wins over a withdrawal** (finding 4). Loyalzoo never withdraws an email with a confirmed
  website signup (`marketing_signups.confirmed_at`, matched by `ticketEmailKey`, so +tags and Gmail dots fold) or a
  ticked deals box on a confirmed bin ticket (`ticket_orders.marketing_opt_in = 1`, matched by address; recorded per
  order). Counted `kept`.
- **Other sources:** a Klaviyo phone row is left whole, because its `method_detail` is Klaviyo's consent detail copied
  verbatim as text. An email row of another source gets `source_detail.loyalzoo` merged in when its `source_detail` is
  a JSON object or empty (a bin-ticket row); text that isn't JSON, and any `SPAM_COMPLAINT` row, is left untouched.
- **Merging duplicates:** per phone and per email, a "no" outranks a "yes" (and a "yes" with its Member since one
  without); a tie keeps the first. The page sends every row, naming in `dup` the side merged away (left blank), so it
  is counted `rows.mergedDuplicates`, never "no phone" or "no email".
- **Counts:** email and text each `newSubscribed, withdrawn, updated, unchanged, kept, olderExport, skippedNoConsent`,
  plus no / bad email or phone; `rows`: `mergedDuplicates, skippedNoConsentDate, skippedNoContact`. "Changes" are new,
  withdrawn and updated; a replay shows 0 of them.
- **Times:** Eastern wall time via `etWallClockToUtc`: fall's repeated 1 am is the first (EDT), spring's missing 2 am
  reads as 3 am EDT. A "yes" with a blank or unreadable Member since is skipped and counted (`skippedNoConsentDate`),
  never given an invented consent time and never a reason to refuse the file.
- **The store picker** offers the open stores only (`adStoreOptions(false, { openOnly: true })`, from `CLOSED_STORES`).

### Second review (2026-12-16)
All four first-review findings were confirmed fixed. The fixes opened one new defect, now fixed:
- **One future-dated Last purchase could freeze a store.** It became the file's `asOf`, and every real export after it was
  refused as older.
  - The page now drops a Last purchase later than tomorrow (Eastern) from its row and says so.
  - It shows the file's date before the dry run.
  - The worker refuses an `asOf` later than now plus a day: 400 `FUTURE_AS_OF`.
- **A `dup` mark could hide real data.** A `dup` naming a side that still has a value is refused, so no real phone or
  email can be ignored by it.

**Known limit:** the bin-ticket half of rule D reads `ticket_orders`. If the planned 30-day purge of ticket emails is
ever built, it must keep the deals-box consent (or copy it to the contact) first.
