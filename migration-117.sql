-- migration-117: ats_items, the ATS page's item list (Brian, 2026-12-22: "start building the ATS page in the Hub").
--
-- One row per item somebody has sorted: which section it shows under, the unit it is counted in, and a note. The
-- QUANTITIES are never here: they come from the newest SkuStack bin export (syncAts, KV ats:export). An item in the
-- export with no row here, or with section NULL, shows under Unassigned.
--
-- 🛑 This repo is public: the first load of the list (item names, notes) is a separate file kept OUT of the repo.
--
-- Additive and re-runnable: one new table, nothing rebuilt, no row changed.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME. --command with the "=" (a bare --file has failed with code 10000, and without the "=" the
-- leading "--" comment is read as flags):
--   npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-117.sql)"
-- DEPLOY ORDER: this first (without the table the page answers "not set up yet"), then the worker, then merge.

CREATE TABLE IF NOT EXISTS ats_items (
  item_id    TEXT PRIMARY KEY,
  name       TEXT NOT NULL DEFAULT '',
  section    TEXT,
  uom        TEXT,
  notes      TEXT NOT NULL DEFAULT '',
  sort       INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
