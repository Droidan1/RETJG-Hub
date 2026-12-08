-- Migration 103: Problem Reports (2026-12-07, docs/plans/problem-reports.md).
--
-- problem_reports: what went wrong for someone in the Hub, sent by the page (a crash, a failed server call, a print
-- failure) or by the person (Report a problem). Read by the superuser in Admin › Hub › Problem reports; the daily
-- 10:30 UTC cron deletes rows over 30 days old.
-- 🛑 user_id has NO foreign key to users: a users-table rebuild on D1 fires ON DELETE CASCADE even with foreign keys
-- off (the same reason migration-076 gives), and a deleted person's reports should stay readable. The list LEFT JOINs.
-- user_id, role and at are set by the worker from the session and its clock, never from the request body.
-- Additive and safe to run twice (IF NOT EXISTS).
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-103.sql)"
--   production:  npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-103.sql)"
-- Confirm (expects 12 columns, id … count):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT name FROM pragma_table_info('problem_reports') ORDER BY cid"
-- 🔑 DEPLOY ORDER: this, then the worker, then the page (CLAUDE.md rule 6).
CREATE TABLE IF NOT EXISTS problem_reports (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  at           TEXT NOT NULL,                 -- UTC ISO, the worker's clock
  kind         TEXT NOT NULL CHECK (kind IN ('error', 'server', 'print', 'user')),
  user_id      TEXT NOT NULL,
  role         TEXT,                          -- the role then; 'associate' for a PIN user
  page         TEXT,                          -- the Hub page open at the time (≤ 60)
  message      TEXT,                          -- what failed, already scrubbed by the page (≤ 200)
  note         TEXT,                          -- the person's own words, Report a problem only (≤ 1,000)
  app_version  TEXT,                          -- the page's HUB_VERSION (= sw.js CACHE_NAME)
  device       TEXT,                          -- JSON: ua, screen, window, dpr, standalone, online, theme
  steps        TEXT,                          -- JSON: the last ≤ 50 steps before it, [{t, m}]
  count        INTEGER NOT NULL DEFAULT 1     -- the same report collapsed this many times
);
CREATE INDEX IF NOT EXISTS idx_problem_reports_at ON problem_reports (at);
CREATE INDEX IF NOT EXISTS idx_problem_reports_user_at ON problem_reports (user_id, at);
