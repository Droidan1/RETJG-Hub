-- Migration 106: Problem Reports, Phase 3 — mute a kind (2026-12-08, docs/plans/problem-reports-phase-3.md).
--
-- problem_kinds.muted_at / muted_by: set when the superuser mutes a kind from Admin › Hub › Problem reports (by a
-- report; the worker works out the kind and mutes that kind only). A muted kind never pushes, the daily purge never
-- forgets it, and the list hides its reports unless Show muted is on. muted_by is a user id.
--
-- Additive. A second run stops on the first ALTER with "duplicate column", having changed nothing.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first, with --command= (see migration-103's header):
--   staging:     npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-106.sql)"
--   production:  npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-106.sql)"
-- Confirm ("muted_at", "muted_by" are the last two columns):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT name FROM pragma_table_info('problem_kinds')"
-- 🔑 DEPLOY ORDER: this, then the worker, then the page (CLAUDE.md rule 6). Before this, the worker's list and purge
-- still work (they skip muting); mute and unmute answer 503 MIGRATION_PENDING.
ALTER TABLE problem_kinds ADD COLUMN muted_at TEXT;
ALTER TABLE problem_kinds ADD COLUMN muted_by TEXT;
