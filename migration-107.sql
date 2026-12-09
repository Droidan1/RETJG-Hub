-- migration-107: Friday Bargain Bins tickets (free reservations) for the Bargain Lane website.
-- Plan: docs/plans/bin-tickets.md §6.1. Slice T1 uses ticket_settings and ticket_events; T2 writes
-- ticket_orders (made here so the whole project needs one migration, and so T1's counts can read it).
--
-- A store's ticket settings make its Fridays: a Friday has no row until someone changes it or (T2)
-- reserves a spot, so no cron has to create them. A row, once made, keeps its own spots and window.
--
-- Additive only: four new tables and their indexes. No ALTER, no rebuild of an existing table, no
-- foreign keys (a DROP of a parent cascades on D1 even with FKs off).
--
-- Re-runnable: CREATE … IF NOT EXISTS throughout, so a second run changes nothing.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     cd /Users/brianhoward/Projects/labor-dashboard-bin-tickets && npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-107.sql)"
--   production:  cd /Users/brianhoward/Projects/labor-dashboard-bin-tickets && npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-107.sql)"
-- Confirm (expects ticket_events, ticket_orders, ticket_settings, marketing_contacts):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'ticket_%' OR name = 'marketing_contacts') ORDER BY name"
-- 🔑 DEPLOY ORDER: the worker can go first (until this runs, its ticket actions answer 503 NOT_MIGRATED and the
-- public feed lists no stores); then this; the page ships with the merge.
-- The worker can deploy first: without these tables GET /public/v1/tickets answers 200 {"stores": []}
-- and the Hub's ticket actions answer 503 NOT_MIGRATED.

-- One row per store. Times are store-local "HH:MM"; the Friday's window is worked out from them.
CREATE TABLE IF NOT EXISTS ticket_settings (
  store             TEXT PRIMARY KEY,
  enabled           INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  capacity          INTEGER NOT NULL DEFAULT 0 CHECK (capacity >= 0),
  max_per_order     INTEGER NOT NULL DEFAULT 2 CHECK (max_per_order >= 1),
  opens_days_before INTEGER NOT NULL DEFAULT 1 CHECK (opens_days_before BETWEEN 0 AND 6),
  opens_at          TEXT NOT NULL DEFAULT '00:00',
  closes_at         TEXT NOT NULL DEFAULT '08:30',
  line_by           TEXT NOT NULL DEFAULT '08:45',
  coupon_text       TEXT,                   -- the store's current offer, on the ticket email and page (plan §9.9)
  coupon_code       TEXT,                   -- rung at the register as a Clover discount of its own name
  revision          INTEGER NOT NULL DEFAULT 1,
  updated_by        TEXT,
  updated_at        TEXT
);

-- One row per store per Friday, made the first time that Friday is changed or reserved.
CREATE TABLE IF NOT EXISTS ticket_events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  store          TEXT NOT NULL,
  event_date     TEXT NOT NULL,            -- the store-local Friday, YYYY-MM-DD
  capacity       INTEGER NOT NULL CHECK (capacity >= 0),
  max_per_order  INTEGER NOT NULL CHECK (max_per_order >= 1),
  sales_open_at  TEXT NOT NULL,            -- UTC ISO
  sales_close_at TEXT NOT NULL,            -- UTC ISO
  line_by        TEXT NOT NULL,            -- store-local HH:MM
  status         TEXT NOT NULL DEFAULT 'on_sale' CHECK (status IN ('on_sale', 'paused', 'cancelled')),
  revision       INTEGER NOT NULL DEFAULT 1,
  created_by     TEXT,
  created_at     TEXT NOT NULL,
  updated_by     TEXT,
  updated_at     TEXT,
  UNIQUE (store, event_date)
);

-- One row per reservation (slice T2). The ticket token itself is never stored: only its SHA-256.
CREATE TABLE IF NOT EXISTS ticket_orders (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id         INTEGER NOT NULL,
  qty              INTEGER NOT NULL CHECK (qty >= 1),
  name             TEXT,                   -- NULL once purged
  email            TEXT CHECK (email = lower(email)), -- lower-cased (checked: SQLite compares case-sensitively); NULL once purged
  status           TEXT NOT NULL CHECK (status IN ('held', 'confirmed', 'expired', 'cancelled')),
  form_nonce       TEXT NOT NULL UNIQUE,
  hold_until       TEXT,                   -- UTC ISO; a held row stops counting after it
  token_hash       TEXT NOT NULL UNIQUE,
  short_code       TEXT NOT NULL,
  line_from        INTEGER,
  line_to          INTEGER,
  admitted_qty     INTEGER NOT NULL DEFAULT 0 CHECK (admitted_qty >= 0),
  admitted_at      TEXT,
  admitted_by      TEXT,
  released_at      TEXT,
  released_by      TEXT,
  hold_email_id    TEXT,
  confirm_email_id TEXT,
  ip_hash          TEXT,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (marketing_opt_in IN (0, 1)), -- the deals box as sent
  created_at       TEXT NOT NULL,
  confirmed_at     TEXT,
  cancelled_at     TEXT,
  cancelled_by     TEXT,
  purged_at        TEXT,
  UNIQUE (event_id, short_code),
  -- Never admit more people than reserved; a hold always has an end (a NULL hold_until would never
  -- count, so its spots could be given twice). CHECKs can't be added later without a table rebuild.
  CHECK (admitted_qty <= qty),
  CHECK (status <> 'held' OR hold_until IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_ticket_orders_event ON ticket_orders (event_id, status);
-- One live reservation per email per Friday. A hold past hold_until is set to 'expired' before a new one.
CREATE UNIQUE INDEX IF NOT EXISTS idx_ticket_orders_email ON ticket_orders (event_id, email) WHERE status IN ('held', 'confirmed');

-- People who ticked "Email me Bargain Lane deals" on a reservation (plan §6.1, §9.6). Written when the
-- reservation is CONFIRMED (slice T2), so a mistyped address never joins. Kept until they unsubscribe;
-- the reservation's own name and email are still cleared 30 days after its Friday.
CREATE TABLE IF NOT EXISTS marketing_contacts (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  email                  TEXT NOT NULL UNIQUE CHECK (email = lower(email)), -- so A@x.com can't dodge a@x.com's unsubscribe
  name                   TEXT,
  source                 TEXT NOT NULL,          -- 'bin_tickets'
  store                  TEXT,                   -- the store of the reservation that added them
  ticket_order_id        INTEGER,                -- that reservation
  consent_text           TEXT NOT NULL,          -- the exact words of the box they saw
  consented_at           TEXT NOT NULL,          -- UTC ISO
  unsubscribe_token_hash TEXT NOT NULL UNIQUE,   -- SHA-256; the token itself is only in the emails. Every row has a working link
  unsubscribed_at        TEXT,
  updated_at             TEXT
);
