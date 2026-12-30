-- migration-125: a saved beat for each Jukebox song (Brian, 2026-12-29: "Also build Buddy's dance, with a saved beat for each
-- song"). Buddy dances to it on bargainlane.com while the song plays.
--
-- site_songs.beat: a JSON list, the time of every 8th beat in milliseconds, e.g. [90,4152,8209]; the beats between are evenly
--   spaced. Points and not one tempo, because the songs speed up and slow down as they go. NULL = no beat, and Buddy stands still.
--   Found on the Hub's Website › Jukebox page (after an upload, or with "Find the beat"), and corrected there by tapping along.
--
-- Additive only: one new column, no existing row touched. NOT re-runnable: ADD COLUMN fails if the column is already there, so
-- check first (expects 0 before, 1 after):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT COUNT(*) AS n FROM pragma_table_info('site_songs') WHERE name = 'beat'"
-- The worker can deploy before or after: without the column every song's beat reads as null, songs play as before, and saving a
-- beat answers 503 NO_BEAT_COLUMN.
--   npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-125.sql)"
--   npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-125.sql)"

ALTER TABLE site_songs ADD COLUMN beat TEXT;
