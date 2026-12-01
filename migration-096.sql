-- migration-096: home page hero slides for the Bargain Lane website (Phase 2, slice 4b).
-- Plan: docs/plans/bargainlane-website.md §7, "Phase 2, slice 4b" → "Contract (fixed 2026-12-01 …)".
-- A slide is made and approved in the Hub (site-slide-save / -approve / -pull / -order) and read by
-- the website through GET /public/v1/slides, only while approved and starts_at <= now < ends_at.
--
-- Additive only: one new table and its index. No ALTER, no rebuild of an existing table, no foreign
-- keys (a DROP of a parent cascades on D1 even with FKs off). Not a new kind in bin_previews: its CHECK
-- allows bins/retail only, widening it is a rebuild, and social_drafts hangs off that table.
--
-- Re-runnable: CREATE … IF NOT EXISTS throughout, so a second run changes nothing.
-- The worker can deploy first: without this table the feed answers 200 {"slides": []} and the Hub's
-- slide actions answer 503 NOT_MIGRATED.
-- 🛑 NOT applied anywhere yet. Staging first, and only on Brian's say-so:
--   npx wrangler d1 execute labor-dashboard-db-staging --remote --command="$(cat migration-096.sql)"
--   npx wrangler d1 execute labor-dashboard-db --remote --command="$(cat migration-096.sql)"

-- "scheduled", "live" and "expired" are never stored: they are worked out from starts_at/ends_at on
-- every read, so no cron shows or hides a slide.
CREATE TABLE IF NOT EXISTS site_slides (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  headline      TEXT NOT NULL,                                  -- up to 40 characters
  line          TEXT,                                           -- up to 90
  price         TEXT,                                           -- up to 20, shown as typed ("$1–$3")
  button_label  TEXT,                                           -- up to 24; both button fields or neither
  button_url    TEXT,                                           -- a site path, or https on an allowed host
  store         TEXT,                                           -- NULL = every store, else a BL code
  photo_id      INTEGER NOT NULL,                               -- marketing_photos.id: any store; retail, bins or event; not rejected
  sort          INTEGER NOT NULL DEFAULT 0,                     -- the order set in the Hub
  status        TEXT NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft','approved','pulled')),
  starts_at     TEXT NOT NULL,                                  -- UTC ISO
  ends_at       TEXT NOT NULL,                                  -- UTC ISO, after starts_at, at most 62 days later
  revision      INTEGER NOT NULL DEFAULT 1,                     -- optimistic concurrency: a stale save is a 409
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  approved_by   TEXT,
  approved_at   TEXT,
  pulled_by     TEXT,
  pulled_at     TEXT,
  pull_reason   TEXT
);
-- The feed's query: status = 'approved' AND ends_at > now.
CREATE INDEX IF NOT EXISTS idx_site_slides_live ON site_slides(status, ends_at);
