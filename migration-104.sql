-- Migration 104: Problem Reports, Phase 2 (2026-12-08, docs/plans/problem-reports-phase-2.md).
--
-- problem_kinds: every kind of problem seen in the last 30 days, so the worker can tell a NEW one and push it. A kind
-- is its report kind + message with the line number taken out (line numbers move with every release; the function
-- name stays). The worker fills it from problem_reports on the first report after this lands (no pushes for those),
-- and the daily 10:30 UTC cron forgets kinds not seen for 30 days. No foreign keys.
-- problem_reports.push: what became of a push candidate: 'pushed', 'not pushed' (over the 6 an hour), 'not sent'
-- (reached no device), or NULL (not a candidate).
--
-- Additive. The CREATEs are IF NOT EXISTS; the ALTER is last, and a second run stops on it with "duplicate column"
-- having changed nothing.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first, with --command= (see migration-103's header):
--   staging:     npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-104.sql)"
--   production:  npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-104.sql)"
-- Confirm (expects 6 columns, then "push" as the last of problem_reports'):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT name FROM pragma_table_info('problem_kinds'); SELECT name FROM pragma_table_info('problem_reports')"
-- 🔑 DEPLOY ORDER: this, then the worker, then the page (CLAUDE.md rule 6). The worker survives without it (a failed
-- kinds step never fails the report), but pushes only start once it is here.
CREATE TABLE IF NOT EXISTS problem_kinds (
  fingerprint  TEXT PRIMARY KEY,               -- kind + "|" + message without its line number
  kind         TEXT NOT NULL,
  sample       TEXT,                           -- the first message of this kind (already scrubbed by the page)
  first_seen   TEXT NOT NULL,                  -- UTC ISO
  last_seen    TEXT NOT NULL,
  seen         INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_problem_kinds_last_seen ON problem_kinds (last_seen);
ALTER TABLE problem_reports ADD COLUMN push TEXT;
