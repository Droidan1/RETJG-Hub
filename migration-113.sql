-- migration-113: Klaviyo replacement, Phase 2 (website signup with double opt-in). Plan: docs/plans/klaviyo-phase-2-signup.md §3.1.
--
-- Someone on bargainlane.com asks for the deals emails: the site posts to the Hub (POST /public/v1/signup/request), which
-- writes one row here and emails a confirm link. Only pressing Confirm on the page that link opens
-- (POST /public/v1/signup/confirm, confirm: true) adds or re-subscribes the address in marketing_contacts. A row here is a
-- request, never consent. Unconfirmed rows are deleted by the nightly cron after 30 days.
--
-- Additive only: one new table and its two indexes. No ALTER, no rebuild of an existing table, no foreign keys (a DROP
-- of a parent cascades on D1 even with FKs off).
--
-- Re-runnable: CREATE … IF NOT EXISTS throughout, so a second run changes nothing.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     cd /Users/brianhoward/Projects/labor-dashboard-klaviyo && npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-113.sql)"
--   production:  cd /Users/brianhoward/Projects/labor-dashboard-klaviyo && npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-113.sql)"
-- Confirm (expects cols = 13, idx = 2):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT (SELECT COUNT(*) FROM pragma_table_info('marketing_signups')) AS cols, (SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN ('idx_marketing_signups_key', 'idx_marketing_signups_addr')) AS idx"
-- 🔑 DEPLOY ORDER (plan §5): this, then the Hub worker, then the Resend domain verified and SIGNUP_FROM set, then the
-- site. The worker is safe first too: until this runs both signup routes answer 503 NOT_MIGRATED, and without
-- SIGNUP_FROM they answer 503 NOT_CONFIGURED. The old worker ignores the new table. The site goes last because the Hub
-- refuses body keys it doesn't know.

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
