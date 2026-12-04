-- migration-100: Backroom Inventory, Phase 3a PR 2 — the weekly summary email's send log.
-- Plan: docs/plans/backroom-inventory.md, "Phase 3a" (E1–E8) and "PR 2 — API contract".
-- One row per send of "Weekly Backroom Inventory Summary — WkNN". The automatic send CLAIMS its row
-- first (INSERT OR IGNORE against the partial unique index below) and sends only if the claim
-- succeeded, so two overlapping cron minutes can never email anyone twice. A superuser's "Send now"
-- adds a 'manual' row each time; the unique index does not cover those.
--
-- Additive only: one new table and two indexes. No ALTER, no rebuild, no foreign keys.
-- Re-runnable: CREATE … IF NOT EXISTS throughout, so a second run changes nothing.
-- The worker can deploy first: without this table the summary actions answer 503 NOT_MIGRATED and the
-- minute cron does nothing.
-- 🛑 NOT applied anywhere yet. Staging first, and only on Brian's say-so:
--   npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote --command="$(cat migration-100.sql)"
--   npx wrangler d1 execute labor-dashboard-db --remote --command="$(cat migration-100.sql)"

CREATE TABLE IF NOT EXISTS backroom_summary_sends (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  due_date     TEXT NOT NULL,                   -- the count it summarises (YYYY-MM-DD, Eastern)
  kind         TEXT NOT NULL,                   -- 'auto' | 'manual'
  reason       TEXT NOT NULL,                   -- 'all_in' | 'fallback' | 'manual'
  by_user      TEXT,                            -- users.id of the superuser, for 'manual'
  subject      TEXT,
  claimed_at   TEXT NOT NULL,                   -- UTC ISO
  finished_at  TEXT,                            -- set once every recipient has been tried
  recipients   INTEGER NOT NULL DEFAULT 0,
  sent         INTEGER NOT NULL DEFAULT 0,      -- Resend ACCEPTED (not "delivered")
  failed       INTEGER NOT NULL DEFAULT 0,
  missing      TEXT,                            -- JSON: locations that had not counted when it went
  detail       TEXT                             -- JSON: {userId: "ok" | error text}
);
-- The claim: one automatic send per count, ever.
CREATE UNIQUE INDEX IF NOT EXISTS idx_backroom_summary_auto ON backroom_summary_sends(due_date) WHERE kind = 'auto';
CREATE INDEX IF NOT EXISTS idx_backroom_summary_due ON backroom_summary_sends(due_date);
