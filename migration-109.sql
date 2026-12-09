-- migration-109: Mark Out of Stock — whole pallets, and the pallet list they are costed from.
--
-- Brian, 2026-12-09: "add FW2 to the MOS page and since this is a warehouse they also need the ability to MOS a
-- pallet (allow for all stores too). Also need to add in the admin tools a way to add pallet names (bulk upload
-- also) and the cost for those pallets." A pallet is marked out by scanning its tag (the Bin Dump read) or picking
-- it from this list; its cost per pallet comes from here and is SNAPSHOTTED onto the mos_entries row, the way a
-- sticker's category cost is (migration-062), so a later price change never rewrites a past month.
--
-- Additive only, no foreign keys (a DROP of a parent cascades on D1 even with FKs off).
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-109.sql)"
--   production:  npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-109.sql)"
-- Confirm (expects two rows: mos_pallets, kind):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mos_pallets' UNION ALL SELECT name FROM pragma_table_info('mos_entries') WHERE name = 'kind'"
--
-- 🛑 NOT RE-RUNNABLE AS A WHOLE. The CREATEs take IF NOT EXISTS; the ALTER cannot, and a second run stops on
-- `duplicate column name: kind`. That error means the column is already there — check with the query above.
--
-- 🔑 DEPLOY ORDER: THIS FIRST, then the worker, then the page. The new worker reads and writes mos_entries.kind on
-- every MOS list and save, so before this runs it would refuse them. The old worker names its columns, so it is
-- unaffected by the new one.

-- ── The pallet list (Admin › Bargain Lane › MOS pallets) ────────────────────────────────
-- name_key is the name upper-cased with its spaces collapsed: "Pallet Amazon  ind8" and "PALLET AMAZON IND8" are one
-- pallet, so a bulk upload updates it rather than adding a twin, and a tag read matches it.
-- item_no is the tag's "Item:" (optional): a scan matches on it first, because a number survives a photo better than
-- a wrapped two-line name. NOT unique: one item number can cover more than one named pallet.
-- cost_cents: what one pallet costs us, in cents. Required — a pallet with no cost would write off nothing.
CREATE TABLE IF NOT EXISTS mos_pallets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  name_key    TEXT    NOT NULL UNIQUE,
  item_no     TEXT,
  cost_cents  INTEGER NOT NULL CHECK (cost_cents >= 0),
  updated_by  TEXT,
  updated_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mos_pallets_item ON mos_pallets(item_no);

-- ── What a line is ──────────────────────────────────────────────────────────────────────
-- NULL = a shelf sticker (every row before this migration, and the ordinary case after it); 'pallet' = whole
-- pallets: qty counts pallets, unit_cost_cents is the pallet's cost, unit_price_cents is NULL (a pallet has no
-- retail price), code is the tag's barcode or 'PALLET', description is the pallet's name.
ALTER TABLE mos_entries ADD COLUMN kind TEXT;
