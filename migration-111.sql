-- migration-111: Live Sales › Show Planner budgets (2026-12-10, docs/plans/show-planner.md § Budgets).
--
-- Brian, 2026-12-10: "build the goal budget upload next" — a weekly or monthly total per location, uploaded by an
-- admin and shown in the planner next to the planned goals. Show goals stay typed by hand; nothing here changes
-- live_show_plans. Before this there was no live budget anywhere: the store budgets in the budget Sheet include
-- live sales and are not split out.
--
-- Additive only: one new table, no foreign keys, nothing existing altered.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-111.sql)"
--   production:  npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-111.sql)"
-- Confirm (expects one row):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'live_plan_budgets'"
--
-- Re-runnable: CREATE TABLE IF NOT EXISTS.
--
-- 🔑 DEPLOY ORDER: this, then the worker, then the page. Until this runs the worker's planner read returns
-- `budgets: null` (the planner works as before) and the budget writes answer 503 "migration-111 not applied".
-- Rollback: DROP TABLE live_plan_budgets (it holds only budgets).

-- period: 'week' (period_start = that week's Sunday, the fiscal week) or 'month' (period_start = the 1st).
-- store: BL1 (Coliseum) or BL14 (Battle Creek), the locations Whatnot shows file to.
-- amount: the sales budget in dollars for that location and period, 0 or more.
CREATE TABLE IF NOT EXISTS live_plan_budgets (
  period        TEXT NOT NULL CHECK (period IN ('week', 'month')),
  period_start  TEXT NOT NULL,
  store         TEXT NOT NULL,
  amount        REAL NOT NULL CHECK (amount >= 0),
  updated_by    TEXT,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (period, period_start, store)
);
