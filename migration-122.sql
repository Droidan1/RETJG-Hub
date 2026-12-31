-- migration-122: new bins, and ticket sales, on any day of the week (Brian, 2026-12-24: "I want it to be universal and
-- setup for any day of the week"; "Do the samething for the bin start day").
--
-- store_settings.bin_schedule_json: when the store's new bins start. NULL = every Friday, no week moved: what every store
--   does today. Otherwise {"day":"sun","from":"2027-01-03","before":[["usual","date"],…],"moves":{"usual":"date"}}:
--   `day` from the date `from` on (null = always), `before` the starts kept from the day before that, `moves` single weeks
--   put on another date. The prices stay in bin_prices_json by weekday; they count from the start (worker.js siteBinStarts).
-- ticket_settings.sale_days: the weekdays tickets are sold for, e.g. ["tue","sat"]. NULL = the day the store's new bins
--   start, so Friday until a store changes it.
-- ticket_events.usual_date: the sale day a row stands for when it isn't on it (a moved sale). NULL = the Friday nearest
--   event_date, which is what every row so far means, so no row needs a change.
--
-- Additive only, no foreign keys, no existing row touched. NOT re-runnable as written: ADD COLUMN fails if the column is
-- already there, so check first (expects 0 before, 3 after):
--   cd /Users/brianhoward/Projects/labor-dashboard-tickets-anyday && npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT (SELECT COUNT(*) FROM pragma_table_info('store_settings') WHERE name = 'bin_schedule_json') + (SELECT COUNT(*) FROM pragma_table_info('ticket_settings') WHERE name = 'sale_days') + (SELECT COUNT(*) FROM pragma_table_info('ticket_events') WHERE name = 'usual_date') AS n"
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     cd /Users/brianhoward/Projects/labor-dashboard-tickets-anyday && npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-122.sql)"
--   production:  cd /Users/brianhoward/Projects/labor-dashboard-tickets-anyday && npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-122.sql)"
-- 🔑 DEPLOY ORDER: this first, then the worker, the website, the Hub page (merge), the MCP worker. The worker reads all
-- three as NULL until this has run, and still sells tickets; it refuses to save a start day or sale days without it.

ALTER TABLE store_settings ADD COLUMN bin_schedule_json TEXT;
ALTER TABLE ticket_settings ADD COLUMN sale_days TEXT;
ALTER TABLE ticket_events ADD COLUMN usual_date TEXT;
