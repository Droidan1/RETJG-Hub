-- migration-124: the Bargain Lane Jukebox (Brian, 2026-12-29): songs people play on bargainlane.com/jukebox, and the
-- one the home page's player plays. Uploaded and switched on in the Hub (Website › Jukebox, handleSiteSongAction), read by
-- the website through GET /public/v1/songs and /public/v1/song/<id>.mp3. Free to play: nothing here is for sale.
--
-- Additive only: two new tables. No ALTER, no rebuild, no foreign keys (a DROP of a parent cascades on D1 even with FKs off).
-- Re-runnable: CREATE … IF NOT EXISTS, so a second run changes nothing.
-- The worker can deploy first: without these tables the feed answers 200 {"songs": [], "home": null} and the Hub's
-- actions answer 503 NOT_MIGRATED.
--   npx wrangler d1 execute labor-dashboard-db-staging --remote --command="$(cat migration-124.sql)"
--   npx wrangler d1 execute labor-dashboard-db --remote --command="$(cat migration-124.sql)"

CREATE TABLE IF NOT EXISTS site_songs (
  -- AUTOINCREMENT: a deleted song's number is never used again, so an old link can't play a different song.
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,                                       -- up to 80 characters, shown as typed
  r2_key      TEXT NOT NULL,                                       -- jukebox/<uuid>.mp3, the audio only (its tags are stripped)
  bytes       INTEGER NOT NULL,
  seconds     INTEGER NOT NULL,
  on_site     INTEGER NOT NULL DEFAULT 0 CHECK (on_site IN (0, 1)), -- a new song stays off until someone switches it on
  sort        INTEGER NOT NULL DEFAULT 0,                          -- the order set in the Hub
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- One row: the home page's player. No row reads as shown, with no song picked.
CREATE TABLE IF NOT EXISTS site_player (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  show        INTEGER NOT NULL DEFAULT 1 CHECK (show IN (0, 1)),
  song_id     INTEGER,                                             -- site_songs.id; cleared when that song goes off or is deleted
  updated_by  TEXT,
  updated_at  TEXT
);
