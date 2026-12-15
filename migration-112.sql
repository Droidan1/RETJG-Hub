-- migration-112: Klaviyo contacts into the Hub, Phase 1 (the import). Plan: docs/plans/klaviyo-replacement.md §2.
--
-- The company is cancelling Klaviyo, so its contacts, their consent and every opt-out move into the Hub first.
-- Four columns on marketing_contacts (migration-107, bin tickets): why an address is never mailed (a bounce, a
-- complaint) and when, Klaviyo's consent method, and the Klaviyo profile id. Two new tables: text-message consent
-- (sms_contacts, nothing sends texts yet) and one audit row per imported file (marketing_imports).
--
-- Additive only: four ADD COLUMNs and two new tables. No table is rebuilt (a DROP of a parent cascades on D1 even
-- with FKs off), no foreign keys, nothing existing changed.
--
-- 🛑 NOT re-runnable as a whole: a second run stops at the first ADD COLUMN ("duplicate column name") and changes
-- nothing. The CREATE TABLEs are IF NOT EXISTS. Check with the confirm query below instead of running it twice.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     cd /Users/brianhoward/Projects/labor-dashboard-klaviyo && npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-112.sql)"
--   production:  cd /Users/brianhoward/Projects/labor-dashboard-klaviyo && npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-112.sql)"
-- Confirm (expects cols = 4, sms > 0, imports > 0):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT (SELECT COUNT(*) FROM pragma_table_info('marketing_contacts') WHERE name IN ('suppressed_reason', 'suppressed_at', 'source_detail', 'external_id')) AS cols, (SELECT COUNT(*) FROM pragma_table_info('sms_contacts')) AS sms, (SELECT COUNT(*) FROM pragma_table_info('marketing_imports')) AS imports"
-- 🔑 DEPLOY ORDER: this, then the worker, then the page (plan §6.3). The worker is safe first too: until this runs its
-- three marketing-import actions answer 503 NOT_MIGRATED, and the ticket pages read the new column only if it is there.
-- The old worker ignores the new columns and tables.

-- Why an address is never mailed, though it may still be subscribed: HARD_BOUNCE | INVALID_EMAIL | USER_SUPPRESSED |
-- SPAM_COMPLAINT. An import never clears it.
ALTER TABLE marketing_contacts ADD COLUMN suppressed_reason TEXT;
ALTER TABLE marketing_contacts ADD COLUMN suppressed_at TEXT;      -- UTC ISO
ALTER TABLE marketing_contacts ADD COLUMN source_detail TEXT;      -- JSON: Klaviyo consent method, detail, double opt-in
ALTER TABLE marketing_contacts ADD COLUMN external_id TEXT;        -- Klaviyo profile id, for tracing one row back

-- Text-message consent, copied as Klaviyo recorded it: the proof a texting service would need later.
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

-- One row per file; the audit trail and the resume point.
CREATE TABLE IF NOT EXISTS marketing_imports (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  file_sha256  TEXT NOT NULL UNIQUE,
  source       TEXT NOT NULL,
  counts_json  TEXT NOT NULL,          -- the dry run's totals, as the page sent them
  started_by   TEXT NOT NULL,
  started_at   TEXT NOT NULL,
  finished_at  TEXT
);
