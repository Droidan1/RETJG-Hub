-- migration-097: Backroom Inventory, Phase 1 — the weekly backroom pallet count.
-- Plan: docs/plans/backroom-inventory.md, "Phase 1". Look: docs/backroom-inventory-preview.html.
-- A store counts the pallets in its backroom once a week, by category (the 27 rows of the Google
-- Sheet it replaces). A count is identified by its DUE DATE (YYYY-MM-DD, Eastern), as the sheet's
-- date column was. Window, late and missed are worked out on every read from page_settings; no
-- cron stores them.
--
-- Additive only: five new tables, their indexes and a seed. No ALTER, no rebuild of an existing
-- table, no foreign keys (a DROP of a parent cascades on D1 even with FKs off).
--
-- Re-runnable: CREATE … IF NOT EXISTS throughout, and the seeds are INSERT OR IGNORE on explicit
-- primary keys, so a second run changes nothing — including a category an admin has since retired.
-- The worker can deploy first: without these tables every backroom action answers 503 NOT_MIGRATED.
-- 🛑 NOT applied anywhere yet. Staging first, and only on Brian's say-so:
--   npx wrangler d1 execute labor-dashboard-db-staging --remote --command="$(cat migration-097.sql)"
--   npx wrangler d1 execute labor-dashboard-db --remote --command="$(cat migration-097.sql)"

-- The category list. Admins add and retire; nothing is deleted once a count has used it, so a week
-- counted with an old list still reads back with it. A count for due date D uses the rows with
--   added_from_due <= D AND (retired_from_due IS NULL OR D < retired_from_due)
-- and a change is stamped with the next due date whose count has not opened yet (Brian, 2026-12-03:
-- "applies from the next count", so nobody's half-done list changes under them).
-- `sort` is spaced by 100 so a category added inside a group can take max+1 without renumbering.
CREATE TABLE IF NOT EXISTS backroom_categories (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,                 -- up to 40 characters
  group_name        TEXT,                          -- NULL = its own row, no group (Furniture, Rugs, …)
  sort              INTEGER NOT NULL,
  added_from_due    TEXT NOT NULL,                 -- first due date it is counted on
  retired_from_due  TEXT,                          -- first due date it is NOT counted on; NULL = in use
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,                 -- UTC ISO
  retired_by        TEXT,
  retired_at        TEXT
);

INSERT OR IGNORE INTO backroom_categories (id, name, group_name, sort, added_from_due, created_by, created_at) VALUES
  (1,  'Food & Beverage',        'Consumables', 100,  '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (2,  'HBA / Cosmetics',        'Consumables', 200,  '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (3,  'Chemicals / Cleaning',   'Consumables', 300,  '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (4,  'Pet',                    'Consumables', 400,  '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (5,  'Home Decor',             'Home',        500,  '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (6,  'Kitchen',                'Home',        600,  '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (7,  'Soft Home / Bedding',    'Home',        700,  '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (8,  'Breakables',             'Hardlines',   800,  '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (9,  'Baby',                   'Hardlines',   900,  '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (10, 'Toys',                   'Hardlines',   1000, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (11, 'Paper & Office',         'Hardlines',   1100, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (12, 'Furniture',              NULL,          1200, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (13, 'Rugs',                   NULL,          1300, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (14, 'Christmas Trees',        'Seasonal',    1400, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (15, 'Christmas GM',           'Seasonal',    1500, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (16, 'Halloween Costumes',     'Seasonal',    1600, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (17, 'Halloween GM',           'Seasonal',    1700, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (18, 'Spring / Summer',        'Seasonal',    1800, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (19, 'Other',                  'Seasonal',    1900, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (20, 'Accessories',            'Softlines',   2000, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (21, 'Bags',                   'Softlines',   2100, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (22, 'Apparel',                'Softlines',   2200, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (23, 'Coats',                  'Softlines',   2300, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (24, 'Shoes',                  'Softlines',   2400, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (25, 'Bid FTA Auction Goods',  NULL,          2500, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (26, 'Bin goods (not dumped)', NULL,          2600, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z'),
  (27, 'Other pallets',          NULL,          2700, '2000-01-01', 'migration-097', '2026-12-03T00:00:00Z');

-- One row per store, due date and category. A blank on the form is saved as 0 (Brian, 2026-12-03),
-- so a submitted week has a row for every category in its list and a missing row means "not counted".
CREATE TABLE IF NOT EXISTS backroom_counts (
  store        TEXT NOT NULL,
  due_date     TEXT NOT NULL,
  category_id  INTEGER NOT NULL,
  pallets      INTEGER NOT NULL CHECK (pallets >= 0 AND pallets <= 999),
  note         TEXT,                               -- optional, up to 200 characters
  PRIMARY KEY (store, due_date, category_id)
);
CREATE INDEX IF NOT EXISTS idx_backroom_counts_due ON backroom_counts(due_date);

-- Who submitted a store's count for a due date, and whether it came in after the deadline.
-- `late` is decided once, at the first submission; a later edit does not change it.
CREATE TABLE IF NOT EXISTS backroom_submissions (
  store              TEXT NOT NULL,
  due_date           TEXT NOT NULL,
  submitted_by       TEXT NOT NULL,                -- users.id
  submitted_label    TEXT NOT NULL,                -- associate name or email, as the log shows it
  submitted_role     TEXT NOT NULL,                -- superuser | admin | manager | associate
  submitted_at       TEXT NOT NULL,                -- UTC ISO
  late               INTEGER NOT NULL DEFAULT 0,
  edited_label       TEXT,
  edited_at          TEXT,
  PRIMARY KEY (store, due_date)
);
CREATE INDEX IF NOT EXISTS idx_backroom_submissions_due ON backroom_submissions(due_date);

-- Append-only: every submit and every edit, whole, so a re-submit that replaces a week's rows can
-- always be undone by hand (Destructive Operations rule 2).
CREATE TABLE IF NOT EXISTS backroom_submission_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  store          TEXT NOT NULL,
  due_date       TEXT NOT NULL,
  snapshot_json  TEXT NOT NULL,                    -- {"counts":{id:n},"notes":{id:text}}
  by_user        TEXT NOT NULL,
  by_label       TEXT NOT NULL,
  at             TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backroom_log_store_due ON backroom_submission_log(store, due_date);

-- Settings for a page that runs on a schedule. Phase 1 reads Backroom Inventory's due day, due time
-- and opening; Phase 2 adds photo_required and Phase 3 the reminder schedule, in the same JSON.
CREATE TABLE IF NOT EXISTS page_settings (
  page        TEXT PRIMARY KEY,
  json        TEXT NOT NULL,
  updated_by  TEXT,
  updated_at  TEXT NOT NULL
);
INSERT OR IGNORE INTO page_settings (page, json, updated_by, updated_at)
VALUES ('backroom', '{"due_dow":1,"due_time":"23:59","opens_days_before":1}', 'migration-097', '2026-12-03T00:00:00Z');
