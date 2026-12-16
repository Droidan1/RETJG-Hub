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
