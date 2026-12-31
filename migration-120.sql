-- migration-120: supply_purchases, every item bought on Amazon with its product link (2026-12-23).
--
-- Brian: when a store asks for something, show what was bought before and a link to buy it again. Amazon's order emails
-- link each item to its product; the Hub now keeps that product's id (asin) from every order email it reads.
--
-- 🛑 Not spending. The budgets are supply_orders and nothing else. This table also holds orders from before December 2026,
-- which count in no budget, so nothing may add these rows up.
--
-- One row per item of an order. asin is NULL when the email gave no link; reading that email again can fill it in.
--
-- Additive and re-runnable: one new table. No existing row is read or changed.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
--   npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-120.sql)"
-- DEPLOY ORDER: this first, then the worker, then merge (the page), then the Apps Script (paste it, run backfillLinks once).
-- 🛑 The worker needs it: without this table no new Amazon order is loaded (the Apps Script keeps retrying them).

CREATE TABLE IF NOT EXISTS supply_purchases (
  order_number TEXT NOT NULL,
  name         TEXT NOT NULL,
  asin         TEXT,
  price        REAL,
  ordered_on   TEXT NOT NULL,
  PRIMARY KEY (order_number, name)
);
