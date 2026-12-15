# Klaviyo replacement: contacts into the Hub (plan, 2026-12-15)

**Why:** the company is cancelling Klaviyo. Its contacts, their consent and every opt-out have to live in the Hub
before the account closes. This plan covers **Phase 1, the import**, in full; later phases are outlined at the end.

**Starting point:**
- Brian exported every Klaviyo profile on 2026-12-15 with all fields, and a later export was byte-identical. The
  file stays on Brian's Mac outside the repo and iCloud; nothing from it goes into git, logs or test fixtures.
  Counts are deliberately not written here (this repo is public); the dry run shows them.
- The Hub already has `marketing_contacts` (migration-107, bin tickets): email-keyed, consent words and time, a
  signed unsubscribe link per row, and Brian's rule (2026-12-09) that **an unsubscribe sticks**.

## 1. How we know it worked (evals first)

| # | Check | How |
|---|---|---|
| E1 | The import changes D1 by exactly the dry run's counts | the page's summary after − before equals the dry run's new/now counts; plus a read-only `SELECT … GROUP BY source` on prod |
| E2 | No address that is opted out or suppressed in Klaviyo **or** the Hub comes out mailable | test: every conflict case in §3.3 |
| E3 | Existing bin-ticket rows keep their original consent words and time | test, plus a read-only before/after on prod |
| E4 | Running the same file again changes 0 rows | test (replay every chunk), and a second dry run on prod |
| E5 | Every text-consent row has an E.164 phone, its status, method and time; opt-outs are kept | test |
| E6 | The import can't run without a signed-in superuser; the public `X-Snapshot-Secret` reaches none of it | test |
| E7 | A file with a status or suppression value we don't know is refused whole at the dry run | test |

## 2. Schema: migration-112 (additive only; recheck the number right before pushing)

No table is rebuilt (see the D1 cascade memory), so nothing that exists can be lost.

```sql
ALTER TABLE marketing_contacts ADD COLUMN suppressed_reason TEXT;  -- HARD_BOUNCE | INVALID_EMAIL | USER_SUPPRESSED | SPAM_COMPLAINT
ALTER TABLE marketing_contacts ADD COLUMN suppressed_at TEXT;
ALTER TABLE marketing_contacts ADD COLUMN source_detail TEXT;      -- JSON: Klaviyo consent method, detail, double opt-in
ALTER TABLE marketing_contacts ADD COLUMN external_id TEXT;        -- Klaviyo profile id, for tracing one row back

CREATE TABLE IF NOT EXISTS sms_contacts (
  phone          TEXT PRIMARY KEY CHECK (phone GLOB '+[1-9][0-9]*'),   -- E.164
  email          TEXT,
  name           TEXT,
  status         TEXT NOT NULL CHECK (status IN ('subscribed', 'unsubscribed')),
  status_at      TEXT NOT NULL,          -- when consent was given or withdrawn (UTC ISO)
  method         TEXT,                   -- e.g. KLAVIYO_FORM, TEXT (keyword), LIST_IMPORT, CARRIER_DEACTIVATION
  method_detail  TEXT,
  source         TEXT NOT NULL,          -- 'klaviyo'
  external_id    TEXT,
  updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS marketing_imports (   -- one row per file; the audit trail and the resume point
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  file_sha256  TEXT NOT NULL UNIQUE,
  source       TEXT NOT NULL,
  counts_json  TEXT NOT NULL,          -- the dry run's totals, as the page sent them
  started_by   TEXT NOT NULL,
  started_at   TEXT NOT NULL,
  finished_at  TEXT
);
```

`ticketHasTables` only checks that `marketing_contacts` has columns, so it is unaffected.

## 3. What each Klaviyo profile becomes

### 3.1 Email (`marketing_contacts`, `source = 'klaviyo'`)
Email is trimmed and lowercased (the table's CHECK). Rules apply in this order; the first match wins:

| Klaviyo profile | Hub row |
|---|---|
| `Email Marketing Consent` = UNSUBSCRIBED, **or** `Email Suppressions` holds UNSUBSCRIBE or SPAM_COMPLAINT | opted out: `unsubscribed_at` = the consent timestamp (else suppression timestamp); SPAM_COMPLAINT also sets `suppressed_reason` |
| SUBSCRIBED and suppressed for HARD_BOUNCE, INVALID_EMAIL or USER_SUPPRESSED | kept, never mailed: `suppressed_reason`, `suppressed_at` |
| SUBSCRIBED, no suppression | subscribed: `consented_at` = consent timestamp, `consent_text` = "Klaviyo: <method>[ — <detail>]" |
| NEVER_SUBSCRIBED, suppressed for HARD_BOUNCE / INVALID_EMAIL / USER_SUPPRESSED | **no new row**, but an existing Hub row for that address gets the suppression (guarded `UPDATE`): decision 1, a suppression on either side wins (review 2026-12-15) |
| NEVER_SUBSCRIBED with no opt-out or suppression | **not imported**: no consent to keep and nothing to honour; it stays in the backup file |
| no email | email table skipped (may still go to §3.2) |

`consent_text` and `consented_at` are NOT NULL: an opted-out row gets `consented_at` = its `unsubscribed_at` and
`consent_text` = "Imported from Klaviyo already opted out; original consent not recorded" (see §4a).
Every new row gets its `unsubscribe_token_hash` from `ticketUnsubToken` (the same signed link the ticket emails use),
so any future email to it carries a working unsubscribe.

### 3.2 Text messages (`sms_contacts`)
Only profiles whose `sms_marketing_consent` is SUBSCRIBED or UNSUBSCRIBED and whose phone parses to E.164. Status,
`sms_marketing_consent_timestamp`, `SMS Marketing Consent Method` and its detail are copied as they are: that is the
consent proof a texting service would need later. Nothing sends texts in this phase.

### 3.3 When the Hub already has the address (bin tickets)
**An opt-out on either side wins; otherwise the first consent is kept.**

| Hub row | Klaviyo says | Result |
|---|---|---|
| subscribed | subscribed | unchanged (ticket consent kept; an import touches an existing row only to opt it out or suppress it) |
| subscribed | opted out | `unsubscribed_at` set from Klaviyo |
| subscribed | suppressed (bounce etc.) | `suppressed_reason`/`_at` set |
| opted out | subscribed | unchanged: the unsubscribe sticks |
| opted out | opted out | unchanged |
| suppressed | anything | suppression never cleared by an import |

Every write is an upsert whose `WHERE` makes a repeat a no-op, so a retried or replayed chunk changes nothing (E4).
That is the protection against a double write, rather than a token (lesson 2026-12-07).

## 4. How it runs: a Hub page, not a script

**Admin › Contact import** (superuser only; a session, never the snapshot secret, since that secret is public).
1. Brian picks the CSV. The page parses it in the browser (small RFC 4180 parser: quotes, commas and line breaks
   in fields, BOM) and keeps only the columns in §3. The full file never leaves the Mac.
2. **Dry run:** the page sends the normalized rows in chunks to `?action=marketing-import-preview`. The worker
   classifies each row against D1 and writes nothing. The page shows the totals: new subscribed, new opted out,
   new suppressed, existing rows that change, unchanged, skipped (by reason), SMS subscribed/opted out, and any
   unknown values (which block step 3).
3. **Import:** one button, after the dry run, with a confirm dialog (`uiConfirm`, not `confirm()`). It sends the
   same chunks to `?action=marketing-import`. If the connection drops, running the import again is safe:
   every write is a no-op the second time.
4. The page ends with the D1 counts read back (E1).

Both actions are in `ACTION_BUSINESS` as `bl`, POST only, and answer 503 NOT_MIGRATED before migration-112.
One prepared statement per row (well under D1's 100 bound parameters). The chunk size (start at 500) is set by a
staging run with a synthetic file of the same size, because a fake D1 accepts shapes the real one refuses.

**Small ticket change:** a suppressed address is treated like an opted-out one when the ticket page decides
whether to show "You're on our deals emails" (`worker.js` deals lookups at the two `SELECT unsubscribed_at` sites).

## 4a. Contract between the page and the worker

**File check (page).** Required columns, each mapped to a row field: `Klaviyo ID`→`id`, `Email`→`email`,
`First Name`→`firstName`, `Last Name`→`lastName`, `Phone Number`→`phone`, `Email Marketing Consent`→`emailConsent`,
`Email Marketing Consent Timestamp`→`emailConsentAt`, `Email Marketing Consent Method`→`emailMethod`,
`Email Marketing Consent Method Detail`→`emailMethodDetail`, `Email Marketing Double Opted In`→`doubleOptIn`,
`Email Suppressions`→`suppressions`, `Email Suppressions Timestamp`→`suppressionsAt`,
`sms_marketing_consent`→`smsConsent`, `sms_marketing_consent_timestamp`→`smsConsentAt`,
`SMS Marketing Consent Method`→`smsMethod`, `SMS Marketing Consent Method Detail`→`smsMethodDetail`.
A missing column refuses the file and names it. Values are sent trimmed, as strings, blank = `""`.
Before chunking, the page merges duplicates **per channel** and shows how many it merged: each lowercased email
is sent once, with the email side of its most restrictive row (opted out > suppressed > subscribed > never
subscribed); each phone (as E.164) is sent once, with the text side of its most restrictive row (UNSUBSCRIBED >
SUBSCRIBED > anything else). Ties keep the earlier row. A row that keeps only its phone goes with email "" (counted
as `skippedNoEmail`). Merging whole rows would drop a distinct email when two people share a phone, or keep a
text consent over a text opt-out.

**Value formats seen in the real export** (so the worker accepts exactly these and calls anything else unknown):
- timestamps `YYYY-MM-DD HH:MM:SS EST` or `… EDT` (EST = UTC−5, EDT = UTC−4); `UTC` is also accepted.
- `suppressions` and `suppressionsAt`: JSON arrays as text (`[]`, `["HARD_BOUNCE"]`, `["<timestamp>"]`), same order.
- `doubleOptIn`: `True`, `False` or blank.
- phones: `+<digits>`, 10 digits, 11 digits starting with 1, or `(999)999-9999`. E.164: a leading `+` keeps
  its 8–15 digits; 10 digits → `+1…`; 11 starting with 1 → `+…`; anything else is skipped as a bad phone.

**Requests.** `POST ?action=marketing-import-preview` and `POST ?action=marketing-import`, body
`{ source: "klaviyo", fileSha256: <64 hex>, chunkIndex, chunkCount, rows: [≤ 500], totals? }`
(`totals` = `{ email, sms }`, the dry run's summed count objects, only on the import's chunk 0; stored in
`marketing_imports.counts_json`). More than 500 rows → 400
`TOO_MANY_ROWS`. The page sends chunks one at a time, in order.

**Response (both):**
```json
{ "ok": true, "chunkIndex": 0,
  "email": { "newSubscribed": 0, "newUnsubscribed": 0, "newSuppressed": 0, "nowUnsubscribed": 0, "nowSuppressed": 0,
             "unchanged": 0, "skippedNeverSubscribed": 0, "skippedNoEmail": 0, "skippedBadEmail": 0 },
  "sms":   { "newSubscribed": 0, "newUnsubscribed": 0, "nowUnsubscribed": 0, "unchanged": 0,
             "skippedNoConsent": 0, "skippedBadPhone": 0 },
  "unknown": [ { "field": "emailConsent", "value": "PENDING", "count": 1 } ] }
```
The preview classifies against D1 and writes nothing. The import counts what it actually changed (from
`meta.changes`). A chunk with any `unknown` is refused by the import (422 `UNKNOWN_VALUES`, nothing written);
`unknown` never echoes an email, phone or name. Errors: 403 `SESSION_ONLY` (no signed-in user), 403
`SUPERUSER_ONLY`, 405 (not POST), 400 (bad body), 503 `NOT_MIGRATED`, 503 `NOT_CONFIGURED`
(no `TICKETS_SIGNING_KEY`, which signs every new row's unsubscribe link).

`GET ?action=marketing-contacts-summary` (superuser): `{ ok, email: { subscribed, unsubscribed, suppressed,
bySource: { <source>: n } }, sms: { subscribed, unsubscribed }, imports: [{ file: <first 12 hex>, source, startedBy,
startedAt, finishedAt }] }`. The page shows it before a dry run and after an import (E1).

**Fixed after review (2026-12-15):**
- The page refuses a data row whose cell count differs from the header's (names the line number only).
- In the page's merge, a row holding any value the worker doesn't know (consent word, suppression reason,
  non-list suppressions cell, text consent word) outranks everything, so it is the row sent and the worker refuses
  it; a never-subscribed row with a HARD_BOUNCE/INVALID_EMAIL/USER_SUPPRESSED suppression ranks as suppressed.
- When a phone's winning text side comes from a different profile than the row that kept the email, it is sent as
  its own row (email "") with that profile's `id` and name, so `sms_contacts.external_id` traces to the profile
  whose consent it records.
- Phones: a `+1` number must be a valid NANP number (`+1` then `[2-9]XX[2-9]XXXXXX`); other countries keep 8–15
  digits. 10 digits / 11 starting with 1 become `+1…` only if valid NANP.
- `unknown` echoes a value only if it matches `^[A-Z][A-Z0-9_]{0,39}$` (Klaviyo's status words) or the timestamp
  shape; anything else shows a placeholder, so a shifted free-text value can't leak.
- Known limit, accepted: a malformed timestamp, double opt-in or suppression-times cell on a duplicate row that
  LOSES the merge is dropped rather than refused. It can't make anyone more mailable (the sent row is the most
  restrictive one, and all of its own fields are checked); the real export has no duplicate emails.

**Clarified while building (2026-12-15):** a SUBSCRIBED or suppressed email, or a SUBSCRIBED text consent, with a
blank timestamp is `unknown` (refused): inventing a consent time is not allowed. Rows are strict: all 16 fields
present as strings, no other keys. `totals` is required on the import's chunk 0 only (≤ 8 KB). Merge ranking:
opted out > suppressed > subscribed > never subscribed. A blank method gives `consent_text` "Klaviyo".
A suppressed address that reserves a bin ticket gets `deals: null` on the ticket page (no deals line at all), not
"unsubscribed", whose site wording says they unsubscribed.

**Rules the worker applies** are §3 exactly. Opted-out rows: `consented_at` = `unsubscribed_at` (the column is
NOT NULL) and `consent_text` = "Imported from Klaviyo already opted out; original consent not recorded". Times:
`unsubscribed_at` = `emailConsentAt` when `emailConsent` is UNSUBSCRIBED (that timestamp is the opt-out), otherwise
the UNSUBSCRIBE/SPAM_COMPLAINT suppression's time (for a SUBSCRIBED profile `emailConsentAt` is when they joined),
else now; `suppressed_at` = that
suppression's time, else now. Writes: new rows `INSERT … ON CONFLICT (email) DO NOTHING`; opt-outs `UPDATE …
WHERE email = ? AND unsubscribed_at IS NULL`; suppressions `… AND unsubscribed_at IS NULL AND suppressed_reason IS
NULL`; SMS likewise keyed by phone. `marketing_imports`: chunk 0 inserts (`ON CONFLICT (file_sha256) DO NOTHING`),
the last chunk sets `finished_at` if still NULL.

## 5. Tests and checks
- `scripts/test-marketing-import.mjs`, driving `worker.fetch`: every row of §3.1 and §3.3; unknown values refused;
  replay changes 0; ticket consent preserved; session-only (secret refused), non-superuser 403, NOT_MIGRATED 503;
  E.164 and email normalization; a chunk over the parameter limit can't happen. Each fails on main.
- CSV parser unit cases (quoted commas, embedded line breaks, BOM, blank lines).
- `scripts/browser-contact-import.mjs`: both themes; Import disabled until a clean dry run; totals render.
- Staging: the full flow with a **synthetic** file of the same shape and size. The real file goes to prod only.

## 6. Running it on prod (Destructive Operations)
1. Rule 7: a prod data write. Brian confirms after seeing the dry-run totals on prod.
2. Rule 2: before the import, a read-only export of the current `marketing_contacts` to the private backup folder.
   The import never deletes and never changes consent words, so that export is the undo.
3. Rule 6, deploy order: migration-112 (additive; the old worker ignores it) → worker → page (merge).
   The worker is safe first too: the actions answer NOT_MIGRATED until the migration runs.
4. Rule 4: after the import, D1 counts must equal the dry run (E1), and a second dry run must show 0 changes (E4).
5. Only after that: Klaviyo can be cancelled as far as contacts are concerned.

## 7. Decisions (Brian confirmed all four, 2026-12-15)
1. An opt-out on either side wins, even over a newer bin-ticket tick (matches "an unsubscribe sticks").
2. Never-subscribed profiles are not imported.
3. Text-message consents are imported now, though nothing sends texts yet.
4. Superusers only run the import.

## 8. Later phases (separate plans)
- **2. Signup + welcome** (planned in [klaviyo-phase-2-signup.md](klaviyo-phase-2-signup.md)): a form on bargainlane.com posting to the Hub; a confirm email (double opt-in) and a
  welcome email via Resend, sent from bargainlane.com (needs Resend's DNS records in the bargainlane.com zone).
- **3. Campaigns:** compose, test send, confirm, batched sending through Resend; one-click unsubscribe headers
  (`List-Unsubscribe` + `List-Unsubscribe-Post`); bounce and complaint webhooks that set `suppressed_reason`;
  a send log. Restart with recently engaged contacts first: many subscribers came from list imports and nothing
  has been sent for months, which risks spam folders.
- **4. Optional:** texting (provider, toll-free verification, STOP/HELP), Facebook audience sync.
- **At cancellation:** remove Klaviyo's DNS records from bargainlane.com (`send`, `kl._domainkey`, `kl2._domainkey`).
