-- migration-110: Live Sales › Show Planner (2026-12-10, docs/plans/show-planner.md).
--
-- Brian, 2026-12-10: "For the Live sales Business, I want to build a new Show Planner page. This allows users to
-- plan shows for the week or month." Admins plan Whatnot shows ahead of time (day, start, length, title, account,
-- hosts, goal, prep); the page matches each plan to the Whatnot show it became (whatnot_shows, hourly sync) when it
-- is read. Whatnot's API cannot create a show, so nothing here is sent to Whatnot.
--
-- Additive only: three new tables, no foreign keys (a DROP of a parent cascades on D1 even with FKs off), nothing
-- existing is altered.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-110.sql)"
--   production:  npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-110.sql)"
-- Confirm (expects three rows):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('live_show_plans', 'live_plan_days_off', 'live_plan_settings')"
--
-- Re-runnable: every statement is IF NOT EXISTS.
--
-- 🔑 DEPLOY ORDER: this, then the worker, then the page. Until this runs the worker's planner reads answer 503
-- "migration-110 not applied" and its writes refuse; nothing else reads these tables. Rollback: drop the three
-- tables (they hold only plans, so nothing else is lost).

-- ── One planned show ─────────────────────────────────────────────────────────────────────
-- show_date: Eastern YYYY-MM-DD. start_min: Eastern minutes after midnight (2:00 PM = 840). mins: planned length.
-- store: BL1 before 3:30 PM Eastern, else BL14 (whatnotStoreFor's rule), always recomputed by the worker from
--   start_min; stored so a range read can filter by store.
-- account: 'main' (WHATNOT_API_TOKEN) or 'second' (WHATNOT_API_TOKEN_2), as whatnot_shows.account.
-- hosts: a JSON array of names from the planner's plain host list (live_plan_settings 'hosts'); several allowed.
-- goal / goal_source: the sales goal in dollars, NULL = none; 'manual' (typed) today, 'budget' once a budget
--   upload exists.
-- whatnot_id: the Whatnot show this plan is pinned to (an adopted "From Whatnot" show, or one picked by hand).
--   NULL = matched by account, day and start time when read. UNIQUE so two plans never claim one show.
-- revision: +1 on every save, so a save from an older copy of the plan is refused instead of overwriting.
CREATE TABLE IF NOT EXISTS live_show_plans (
  id           TEXT    PRIMARY KEY,
  show_date    TEXT    NOT NULL,
  start_min    INTEGER NOT NULL CHECK (start_min >= 0 AND start_min < 1440),
  mins         INTEGER NOT NULL CHECK (mins > 0 AND mins <= 720),
  store        TEXT    NOT NULL,
  account      TEXT    NOT NULL DEFAULT 'main',
  title        TEXT    NOT NULL,
  price        INTEGER,
  theme        TEXT,
  hosts        TEXT    NOT NULL DEFAULT '[]',
  goal         REAL,
  goal_source  TEXT    NOT NULL DEFAULT 'manual',
  pulled       INTEGER NOT NULL DEFAULT 0,
  item_count   INTEGER,
  notes        TEXT,
  whatnot_id   TEXT    UNIQUE,
  revision     INTEGER NOT NULL DEFAULT 1,
  created_by   TEXT,
  created_at   TEXT    NOT NULL,
  updated_by   TEXT,
  updated_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_show_plans_date ON live_show_plans (show_date, start_min);

-- ── A day a location runs no shows on purpose (so Needs attention does not flag it) ──────
CREATE TABLE IF NOT EXISTS live_plan_days_off (
  show_date   TEXT NOT NULL,
  store       TEXT NOT NULL,
  updated_by  TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (show_date, store)
);

-- ── Planner settings, one JSON value per key ─────────────────────────────────────────────
-- 'hosts':      ["Name", …] — the plain list the host picker offers.
-- 'usual_days': {"BL1": [1,2,3,4,5], "BL14": [0,1,2,3,4,5,6]} — weekdays (0 = Sunday) a location normally runs
--               shows; a usual day with no show is an "open day". Unset = that default.
CREATE TABLE IF NOT EXISTS live_plan_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_by  TEXT,
  updated_at  TEXT NOT NULL
);
