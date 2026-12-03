-- migration-099: a second Whatnot account (2026-12-03).
--
-- Brian (2026-12-03): a second Whatnot account with its own API token. Its sales add into the same
-- Whatnot totals, its shows are filed by the same start-time rule (before 3:30 PM Eastern = BL1,
-- later = BL14), and every show stays its own row, as today.
--
-- Each account is synced with its own token (WHATNOT_API_TOKEN = "main", WHATNOT_API_TOKEN_2 =
-- "second"). A show, order or product can only be read with its own seller's token, so the sync has
-- to know whose each stored row is: without it the second account's show sweep would ask for the
-- first account's scheduled shows, get a 404, and keep them as removed.
-- syncWhatnotShows / syncWhatnotOrders (worker.js, hourly cron) are the only writers.
-- NULL = "main": every row already stored is the original account's, so nothing is backfilled.
--
-- Additive: two nullable columns. Either order with the worker is safe: the worker checks for
-- `account` (PRAGMA table_info) and, until both columns exist, syncs only the original account,
-- exactly as before.
--   npx wrangler d1 execute labor-dashboard-db --remote --command="$(cat migration-099.sql)"
-- Confirm (expects `account` in both, read-only):
--   npx wrangler d1 execute labor-dashboard-db --remote --command="SELECT 'shows', name FROM pragma_table_info('whatnot_shows') WHERE name = 'account' UNION ALL SELECT 'orders', name FROM pragma_table_info('whatnot_orders') WHERE name = 'account'"
-- Rollback: ALTER TABLE whatnot_orders DROP COLUMN account; ALTER TABLE whatnot_shows DROP COLUMN account;
-- 🛑 Only safe BEFORE WHATNOT_API_TOKEN_2 is set. Once the second account has synced, dropping the
--    column OR rolling the worker back to one without it makes the original token ask for the second
--    account's rows: Whatnot answers 404, so its scheduled/live shows are kept as 'removed' and its
--    orders marked itemised with no items. Roll back after that only once the second account's rows
--    are dealt with (a production delete: rule 7, confirm first).
-- 🛑 Not idempotent (SQLite has no ADD COLUMN IF NOT EXISTS): a second run fails with
--    "duplicate column name" and changes nothing.

ALTER TABLE whatnot_shows ADD COLUMN account TEXT;    -- NULL = 'main' (WHATNOT_API_TOKEN); 'second' = WHATNOT_API_TOKEN_2
ALTER TABLE whatnot_orders ADD COLUMN account TEXT;   -- same
