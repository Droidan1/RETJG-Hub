-- migration-098: Backroom Inventory, Phase 2 — pallet photos.
-- Plan: docs/plans/backroom-inventory.md, "Phase 2" and "Phase 2 — API contract". Look:
-- docs/backroom-inventory-preview.html (round 2). A photo belongs to one store's count for one due
-- date, tagged to a category or to the whole backroom (category_id NULL). The image and its 320px
-- thumbnail live in R2 (MEDIA) under backroom/<store>/<due>/<uuid>.<ext>; this table is the only
-- index of them, and the only way they are served is ?action=backroom-photo (gated, never public).
--
-- Kept 8 weeks (Brian, 2026-12-03): the nightly job deletes the R2 objects of photos whose due date
-- is more than 56 days old, BY THE KEYS IN THESE ROWS ONLY — never by listing the backroom/ prefix,
-- because the bucket is shared with Marketing — and then marks the row deleted. Rows are kept, so
-- the log can say a week's photos were deleted rather than that there never were any.
--
-- Additive only: one new table and its indexes. No ALTER, no rebuild, no foreign keys.
-- Re-runnable: CREATE … IF NOT EXISTS throughout, so a second run changes nothing.
-- The worker can deploy first: without this table the photo actions answer 503 NOT_MIGRATED and a
-- count reads back with no photos.
-- 🛑 NOT applied anywhere yet. Staging first, and only on Brian's say-so:
--   npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote --command="$(cat migration-098.sql)"
--   npx wrangler d1 execute labor-dashboard-db --remote --command="$(cat migration-098.sql)"

CREATE TABLE IF NOT EXISTS backroom_photos (
  id            TEXT PRIMARY KEY,                -- a UUID; also the R2 key's file name
  store         TEXT NOT NULL,
  due_date      TEXT NOT NULL,                   -- the count it belongs to (YYYY-MM-DD, Eastern)
  category_id   INTEGER,                         -- backroom_categories.id; NULL = the whole backroom
  r2_key        TEXT NOT NULL,                   -- the thumbnail is the same key ending .thumb.jpg
  content_type  TEXT NOT NULL,                   -- image/jpeg | image/png | image/webp
  bytes         INTEGER NOT NULL,
  taken_by      TEXT NOT NULL,                   -- users.id
  taken_label   TEXT NOT NULL,                   -- name or email, as the page shows it
  taken_role    TEXT NOT NULL,                   -- superuser | admin | manager | associate
  taken_at      TEXT NOT NULL,                   -- UTC ISO
  deleted_at    TEXT,                            -- set when a person deletes it or the 8-week job does
  deleted_by    TEXT                             -- a person's label, or 'retention'
);
CREATE INDEX IF NOT EXISTS idx_backroom_photos_store_due ON backroom_photos(store, due_date);
-- Partial: the nightly job reads only live photos, so already-deleted rows never cost it a read.
CREATE INDEX IF NOT EXISTS idx_backroom_photos_live_due ON backroom_photos(due_date) WHERE deleted_at IS NULL;
