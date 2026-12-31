-- migration-121: supply_match_skips, the "Not this order" answers (2026-12-23).
--
-- When an Amazon order arrives, the Hub suggests which open supply request it fills, and a superuser confirms with one
-- tap (worker.js supplyMatches). A suggestion is worked out each time, never stored. Only a "no" is kept, so the same
-- order is not suggested for the same request again. A "yes" is a row in supply_order_requests, as it always was.
--
-- Additive and re-runnable: one new table. No existing row is read or changed.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
--   npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-121.sql)"
-- DEPLOY ORDER: this first, then the worker, then merge (the page).
-- Without it only the suggestions fail; orders, requests and budgets work as before.

CREATE TABLE IF NOT EXISTS supply_match_skips (
  order_id   TEXT NOT NULL,
  request_id TEXT NOT NULL,
  skipped_by TEXT NOT NULL,
  skipped_at TEXT NOT NULL,
  PRIMARY KEY (order_id, request_id)
);
