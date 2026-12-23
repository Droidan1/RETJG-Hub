-- migration-119: supply_orders, what was actually bought for the stores and which budget it counts in (2026-12-23).
--
-- Until now a supply budget's "spent" was the cost typed into each request, and nobody typed it. Amazon's order emails
-- now fill supply_orders by themselves (scripts/amazon-order-ingest.gs → ?action=supply-email-ingest), and an order from
-- anywhere else (Sam's Club) is added in one step on the page. Spent = these rows, by the Eastern date they were ordered.
--
-- supply_orders          one row per vendor order. line = the budget it counts in: a store id, 'WHATNOT', or NULL until a
--                        person says (review says why). A removed order keeps its row, so reading its email again changes nothing.
-- supply_order_requests  which requests an order fills. One order can fill several requests, and one request can take
--                        several orders. 🛑 No foreign key on purpose: deleting a request must never delete spending.
-- supply_order_emails    every Amazon email already read, by Gmail message id, so reading one twice changes nothing.
--
-- Additive and re-runnable: three new tables and their indexes. No existing row is changed. The last two statements copy
-- any cost already typed into an ordered request, dated the day the request was sent in, which is how it counted before.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, --command with the "=" (a bare --file has failed with code 10000, and without the "=" the leading
-- "--" comment is read as flags):
--   npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-119.sql)"
-- DEPLOY ORDER: this first, then the worker, then the MCP worker, then merge (the page), then the Apps Script.
-- 🛑 The worker needs it: without these tables the budget cards and the request list answer an error.

CREATE TABLE IF NOT EXISTS supply_orders (
  id           TEXT PRIMARY KEY,
  vendor       TEXT NOT NULL,
  order_number TEXT,
  line         TEXT,
  po           TEXT,
  ship_to      TEXT,
  ordered_on   TEXT NOT NULL,
  total        REAL,
  refunded     REAL NOT NULL DEFAULT 0,
  items_json   TEXT NOT NULL DEFAULT '[]',
  note         TEXT,
  review       TEXT,
  email_id     TEXT,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  removed_by   TEXT,
  removed_at   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_supply_orders_number ON supply_orders(vendor, order_number) WHERE order_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_supply_orders_day ON supply_orders(ordered_on);

CREATE TABLE IF NOT EXISTS supply_order_requests (
  order_id   TEXT NOT NULL,
  request_id TEXT NOT NULL,
  PRIMARY KEY (order_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_supply_order_requests_request ON supply_order_requests(request_id);

CREATE TABLE IF NOT EXISTS supply_order_emails (
  message_id   TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  subject      TEXT,
  received_at  TEXT NOT NULL,
  read_at      TEXT NOT NULL,
  order_number TEXT,
  amount       REAL
);
CREATE INDEX IF NOT EXISTS idx_supply_order_emails_order ON supply_order_emails(order_number);

INSERT OR IGNORE INTO supply_orders (id, vendor, line, ordered_on, total, note, created_by, created_at, updated_by, updated_at)
  SELECT 'req_' || id, 'Other', store, substr(submitted_at, 1, 10), cost, invoice_number, user_email, updated_at, user_email, updated_at
  FROM supply_requests WHERE status = 'ordered' AND cost IS NOT NULL;
INSERT OR IGNORE INTO supply_order_requests (order_id, request_id)
  SELECT 'req_' || id, id FROM supply_requests WHERE status = 'ordered' AND cost IS NOT NULL;
