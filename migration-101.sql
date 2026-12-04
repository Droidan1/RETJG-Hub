-- Migration 101: Backroom Inventory count reminders (docs/plans/backroom-inventory.md, Phase 3).
--
-- reminder_sends: one row per (page, location, count, reminder slot), CLAIMED before anything is sent, so an
-- overlapping or retried minute can never push twice. 🛑 `store` is '' for "no store", never NULL: SQLite treats
-- NULLs as distinct in a UNIQUE index, so a NULL row would never conflict and the claim would succeed twice.
CREATE TABLE IF NOT EXISTS reminder_sends (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  page        TEXT NOT NULL,
  store       TEXT NOT NULL DEFAULT '',
  due_date    TEXT NOT NULL,
  kind        TEXT NOT NULL,          -- the slot, e.g. "d0@10:00" (due day) or "late1@10:00" (a day after)
  claimed_at  TEXT NOT NULL,
  finished_at TEXT,
  recipients  INTEGER,
  push_n      INTEGER,
  email_n     INTEGER,
  failed      INTEGER,
  detail      TEXT,
  UNIQUE (page, store, due_date, kind)
);
CREATE INDEX IF NOT EXISTS idx_reminder_sends_due ON reminder_sends(page, due_date);

-- The opt-out in Settings › Notifications ("Backroom count"), on by default, like upload_alerts.
-- ⚠️ Not idempotent: run once. A second run fails on this line only, after the table above (a no-op).
ALTER TABLE notification_preferences ADD COLUMN backroom_alerts INTEGER NOT NULL DEFAULT 1;
