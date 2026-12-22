-- migration-118: truck_pallet_events, the history of every pallet the Inventory Receiver takes in (2026-12-22, BOL 7930).
--
-- One row each time a pallet is received, edited or removed: what it held before and after, who and when. A received
-- row also keeps what the tag reader said, word for word, so a wrong quantity can be traced to the read or the edit.
-- confirmed_by / confirmed_at: a person who could see the tag said the quantity in `units` is the one printed on it.
-- The pallet's NEWEST row holds, and only while the pallet still has that quantity (truckQtyConfirmed in worker.js).
--
-- 🛑 No foreign key to truck_pallets, on purpose: a removed pallet's history must outlive it.
-- Rows are only ever added.
--
-- Additive and re-runnable: one new table and its index. Nothing rebuilt, no trucks or truck_pallets row changed.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME. --command with the "=" (a bare --file has failed with code 10000, and without the "=" the
-- leading "--" comment is read as flags):
--   npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-118.sql)"
-- DEPLOY ORDER: this first, then the worker, then merge. Without the table pallets are still received and doubtful
-- quantities still held back, but nothing can be confirmed, corrected or removed (503 NOT_MIGRATED).

CREATE TABLE IF NOT EXISTS truck_pallet_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  pallet_id    INTEGER NOT NULL,
  truck_id     INTEGER NOT NULL,
  store        TEXT    NOT NULL,
  kind         TEXT    NOT NULL CHECK (kind IN ('received', 'edited', 'removed')),
  actor        TEXT    NOT NULL,
  at           TEXT    NOT NULL,
  units        INTEGER,
  confirmed_by TEXT,
  confirmed_at TEXT,
  before_json  TEXT,
  after_json   TEXT,
  scan_raw     TEXT
);
CREATE INDEX IF NOT EXISTS idx_truck_pallet_events_pallet ON truck_pallet_events(pallet_id, id);
CREATE INDEX IF NOT EXISTS idx_truck_pallet_events_truck  ON truck_pallet_events(truck_id, id);
