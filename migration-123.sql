-- migration-123: Pallet Processing (Inventory › Pallet Processing, Brian 2026-12-29). A store scans a pallet, records the
-- sellable items it became and how many, and finishes it; the office then adjusts the inventory system by hand and ticks
-- it adjusted, or sends it back with a question. It replaces each store's "December Processing" Google Sheet.
--
-- pallet_items:    what a pallet can become. `pos` puts the usual ones first on the page (NULL = by name only).
-- pallet_types:    what each kind of pallet may become: anything (any_item = 1), or the item numbers in items_json.
--                  A pallet whose own number is in pallet_items can only become itself. A number in neither list can
--                  become anything, and the office sees "New pallet type". Admins edit both on the page.
-- pallet_jobs:     one row per pallet. tag NULL = no tag on it (then photo_key is set). finished_day is the Eastern day
--                  it was first finished, which is the month it is logged under. rev goes up each time it is finished,
--                  so the office can only tick the counts it was looking at.
-- pallet_lines:    the items it became. off_list = 1: not on the pallet type's list; note says what was found.
-- pallet_messages: the office's questions and the store's answers.
--
-- The item numbers and names come from the stores' registers, BL1's December 2026 sheet and the pallet tags already
-- scanned. No pallet, person or count is in this file.
--
-- Additive only: five new tables, no ALTER, no existing row touched, no foreign keys (a DROP of a parent cascades on D1
-- even with FKs off). Re-runnable: CREATE … IF NOT EXISTS and INSERT OR IGNORE, so a second run never undoes an edit.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     cd /Users/brianhoward/Projects/labor-dashboard-palletproc && npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-123.sql)"
--   production:  cd /Users/brianhoward/Projects/labor-dashboard-palletproc && npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-123.sql)"
-- Confirm (expects 5 tables, 59 items, 12 types):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('pallet_items','pallet_types','pallet_jobs','pallet_lines','pallet_messages')) AS tables, (SELECT COUNT(*) FROM pallet_items) AS items, (SELECT COUNT(*) FROM pallet_types) AS types"
-- 🔑 DEPLOY ORDER: this and the worker in either order (without these tables every pallet-* action answers 503
-- NOT_MIGRATED); the page last, with the merge.

CREATE TABLE IF NOT EXISTS pallet_items (
  item_no    TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  pos        INTEGER,
  added_by   TEXT,
  added_at   TEXT
);

CREATE TABLE IF NOT EXISTS pallet_types (
  item_no    TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  any_item   INTEGER NOT NULL DEFAULT 0 CHECK (any_item IN (0, 1)),
  items_json TEXT NOT NULL DEFAULT '[]',
  updated_by TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS pallet_jobs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  store        TEXT NOT NULL,
  tag          TEXT,
  type_no      TEXT NOT NULL,
  type_name    TEXT,                       -- as listed, or as the tag printed it for a new type
  tag_units    INTEGER NOT NULL DEFAULT 1 CHECK (tag_units >= 1),
  photo_key    TEXT,
  photo_type   TEXT,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'review', 'question', 'done', 'cancelled')),
  rev          INTEGER NOT NULL DEFAULT 0,
  why          TEXT,                       -- why the count differs from the tag
  why_note     TEXT,
  started_by   TEXT NOT NULL,
  started_at   TEXT NOT NULL,
  finished_by  TEXT,
  finished_at  TEXT,
  finished_day TEXT,
  adjusted_by  TEXT,
  adjusted_at  TEXT,
  cancelled_by TEXT,
  cancelled_at TEXT,
  start_id     TEXT                        -- the phone's id for this start, so the same press sent twice is one pallet
);
CREATE INDEX IF NOT EXISTS pallet_jobs_status ON pallet_jobs (status, store);
CREATE INDEX IF NOT EXISTS pallet_jobs_day ON pallet_jobs (store, finished_day);
CREATE INDEX IF NOT EXISTS pallet_jobs_tag ON pallet_jobs (tag);
CREATE UNIQUE INDEX IF NOT EXISTS pallet_jobs_start ON pallet_jobs (start_id);

CREATE TABLE IF NOT EXISTS pallet_lines (
  pallet_id  INTEGER NOT NULL,
  item_no    TEXT NOT NULL,
  units      INTEGER NOT NULL DEFAULT 0 CHECK (units >= 0),
  off_list   INTEGER NOT NULL DEFAULT 0 CHECK (off_list IN (0, 1)),
  note       TEXT,
  added_at   TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  save_id    TEXT NOT NULL,                -- the phone's id for the save that wrote this count
  PRIMARY KEY (pallet_id, item_no)
);

CREATE TABLE IF NOT EXISTS pallet_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  pallet_id   INTEGER NOT NULL,
  from_office INTEGER NOT NULL CHECK (from_office IN (0, 1)),
  body        TEXT NOT NULL,
  sent_by     TEXT NOT NULL,
  sent_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS pallet_messages_pallet ON pallet_messages (pallet_id);

INSERT OR IGNORE INTO pallet_items (item_no, name, pos) VALUES
  ('50251', 'FG BL FURNITURE - RTA - TABLES/STANDS', 1),
  ('10392', 'FG BL HOME - HOME DECOR', 2),
  ('10377', 'FG BL SEASONAL - CHRISTMAS - GM', 3),
  ('50055', 'FG BL HOME - BEDDING & PILLOWS', 4),
  ('10390', 'FG BL HOME - KITCHEN', 5),
  ('14279', 'FG BL SEASONAL - SPRING/SUMMER', 6),
  ('10379', 'FG BL SEASONAL - HALLOWEEN - GM', 7),
  ('50073', 'FG BL HARDLINES - LUGGAGE', 8),
  ('10380', 'FG BL SEASONAL - HALLOWEEN - CANDY', NULL),
  ('10381', 'FG BL SEASONAL - VALENTINES - GM', NULL),
  ('10382', 'FG BL SEASONAL - OTHER SEASONS', NULL),
  ('10383', 'FG BL SEASONAL - EASTER - GM', NULL),
  ('14289', 'FG BALSAM CHRISTMAS TREES B', NULL),
  ('30125', 'FG VALENTINES FOOD', NULL),
  ('50050', 'FG BL SEASONAL - BACK TO SCHOOL', NULL),
  ('50074', 'FG BL SEASONAL - HALLOWEEN - COSTUMES', NULL),
  ('50349', 'FG BL SEASONAL - HALLOWEEN - SINGLES', NULL),
  ('50373', 'FG BL SEASONAL - CHRISTMAS - SINGLES', NULL),
  ('50393', 'FG BL SEASONAL - EASTER - SINGLES', NULL),
  ('50394', 'FG BL SEASONAL - VALENTINES - SINGLES', NULL),
  ('10385', 'FG BL SOFTLINES - APPAREL', NULL),
  ('10395', 'FG BL SOFTLINES - SHOES', NULL),
  ('10400', 'FG BL SOFTLINES - ACCESSORIES', NULL),
  ('10393', 'FG BL HARDLINES - TOYS', NULL),
  ('10396', 'FG BL HARDLINES - GENERAL MERCHANDISE', NULL),
  ('10403', 'FG BL HARDLINES - OFFICE PRODUCTS', NULL),
  ('10404', 'FG BL HARDLINES - ELECTRONICS', NULL),
  ('14160', 'APPLIANCES - BL STORES', NULL),
  ('14281', 'FG BL HARDLINES - BABY', NULL),
  ('30121', 'FG BL HAMILTON BEACH', NULL),
  ('50100', 'FG BL HARDLINES - SPORTING GOODS', NULL),
  ('50054', 'FG BL HOME - BATH', NULL),
  ('50056', 'FG BL HOME - RUGS', NULL),
  ('50266', 'FG BL HOME - DECORATIVE PILLOWS', NULL),
  ('50061', 'FG BL FURNITURE - UPHOLSTERY', NULL),
  ('50252', 'FG BL FURNITURE - RTA - CHAIRS', NULL),
  ('10389', 'FG BL CONSUMABLES - CHEMICALS', NULL),
  ('10391', 'FG BL CONSUMABLES - PET', NULL),
  ('10398', 'FG BL CONSUMABLES - HBA - MEDS', NULL),
  ('10399', 'FG BL CONSUMABLES - PAPER', NULL),
  ('50053', 'FG BL CONSUMABLES - HOUSEKEEPING', NULL),
  ('50010', 'FG BL CONSUMABLES - HBA - SUNCARE', NULL),
  ('50027', 'FG BL CONSUMABLES - HBA - PAIN', NULL),
  ('50028', 'FG BL CONSUMABLES - HBA - HAIRCARE', NULL),
  ('50029', 'FG BL CONSUMABLES - HBA - FACE', NULL),
  ('50030', 'FG BL CONSUMABLES - HBA - ORAL', NULL),
  ('50031', 'FG BL CONSUMABLES - HBA - HYGIENE', NULL),
  ('50032', 'FG BL CONSUMABLES - HBA - ALLERGY/COUGH/FLU', NULL),
  ('50066', 'FG BL CONSUMABLES - HBA - COSMETICS', NULL),
  ('50002', 'FG BL CONSUMABLES - FOOD - BEVERAGES', NULL),
  ('50003', 'FG BL CONSUMABLES - FOOD - CANDY', NULL),
  ('50004', 'FG BL CONSUMABLES - FOOD - SINGLES', NULL),
  ('50005', 'FG BL CONSUMABLES - FOOD - CANNED GOODS', NULL),
  ('50006', 'FG BL CONSUMABLES - FOOD - BREAKFAST', NULL),
  ('50007', 'FG BL CONSUMABLES - FOOD - SNACKS', NULL),
  ('50008', 'FG BL CONSUMABLES - FOOD - PANTRY', NULL),
  ('50038', 'FG BL CONSUMABLES - FOOD - CONDIMENTS', NULL),
  ('50250', 'FG BL CONSUMABLES - FOOD - FROZEN', NULL),
  ('50259', 'FG BL CONSUMABLES - FOOD - COFFEE & TEA', NULL);

-- Brian, 2026-12-29: a seasonal pallet makes seasonal items only, a TJX pallet can be anything, HOME KITCHEN makes KITCHEN,
-- BAGS makes ACCESSORIES "and so on"; and "For FGP TJX - SEASONAL - SCG: add all the seasonal pairings".
INSERT OR IGNORE INTO pallet_types (item_no, name, any_item, items_json) VALUES
  ('50202', 'PALLET TJX', 1, '[]'),
  ('50430', 'FGP TJX - SEASONAL - SCG', 0, '["10377","10379","10380","10381","10382","10383","14279","14289","30125","50050","50074","50349","50373","50393","50394"]'),
  ('50429', 'FGP TJX - SEASONAL - SHG', 0, '["10377","10379","10380","10381","10382","10383","14279","14289","30125","50050","50074","50349","50373","50393","50394"]'),
  ('50359', 'FGP TJX - SEASONAL - VALENTINES', 0, '["30125"]'),
  ('50186', 'FGP TJX - HOME - SMALL SOFT', 0, '["50055"]'),
  ('50311', 'FGP TJX - OTHER - TOYS', 0, '["10393"]'),
  ('50306', 'FGP TJX - OTHER - HOME KITCHEN', 0, '["10390"]'),
  ('50305', 'FGP TJX - OTHER - HOME DECOR', 0, '["10392"]'),
  ('50310', 'FGP TJX - OTHER - BAGS', 0, '["10400"]'),
  ('14256', 'TRUCKLOAD PAPER', 0, '["10399"]'),
  ('30326', 'FG T HOME DECOR', 0, '["10392"]'),
  ('30335', 'FG THROW AWAY', 1, '[]');
