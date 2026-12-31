-- migration-116: how many of a store-day's labor hours were PTO (Brian, 2026-12-21: "add a way to show how many hours
-- were pto hours added").
--
-- daily_sales.pto_hours: the part of labor_hours that HR added as paid time off when uploading Paylocity's report on
-- Labor > Hours. It is already INSIDE labor_hours; never add the two. NULL = nobody has said (every day before this,
-- and hours typed into the grid); 0 = uploaded, no PTO.
--
-- Additive only: one nullable column, no table rebuilt, no row changed. NOT re-runnable as written: ADD COLUMN fails if
-- the column is already there, so check first (expects 0 before, 1 after):
--   cd /Users/brianhoward/Projects/labor-dashboard-hours && npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT COUNT(*) AS n FROM pragma_table_info('daily_sales') WHERE name = 'pto_hours'"
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     cd /Users/brianhoward/Projects/labor-dashboard-hours && npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-116.sql)"
--   production:  cd /Users/brianhoward/Projects/labor-dashboard-hours && npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-116.sql)"
-- DEPLOY ORDER: this first (the new worker's labor query reads the column and fails without it), then the worker, then
-- merge (the page sends pto_hours, which the old worker refuses for an admin).

ALTER TABLE daily_sales ADD COLUMN pto_hours REAL;
