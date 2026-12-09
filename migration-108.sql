-- migration-108: Friday Bargain Bins tickets, slice T2 — line numbers (docs/plans/bin-tickets.md §6.2).
--
-- ticket_numbers: one row per place in line a confirmed reservation holds. Numbers are drawn at random when a
-- reservation is confirmed (Brian, 2026-12-09: "Customer is given a random number"); a party of 2 holds two rows.
-- The PRIMARY KEY is what makes a number one person's: two confirmations that draw the same number at the same
-- moment can't both write it (the loser's batch fails whole and draws again). ticket_orders.line_from / line_to
-- repeat the numbers for reading; this table is the guard.
-- A cancelled reservation's rows are deleted, so its numbers can be drawn again.
--
-- Additive only, no foreign keys (a DROP of a parent cascades on D1 even with FKs off). Re-runnable.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     cd /Users/brianhoward/Projects/labor-dashboard-bin-tickets && npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-108.sql)"
--   production:  cd /Users/brianhoward/Projects/labor-dashboard-bin-tickets && npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-108.sql)"
-- Confirm (expects event_id, number, order_id):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT name FROM pragma_table_info('ticket_numbers') ORDER BY cid"
-- 🔑 DEPLOY ORDER: the worker can go first (its reservation routes answer 503 NOT_MIGRATED until this runs).

CREATE TABLE IF NOT EXISTS ticket_numbers (
  event_id INTEGER NOT NULL,
  number   INTEGER NOT NULL CHECK (number >= 1),
  order_id INTEGER NOT NULL,
  PRIMARY KEY (event_id, number)
);
CREATE INDEX IF NOT EXISTS idx_ticket_numbers_order ON ticket_numbers (order_id);
