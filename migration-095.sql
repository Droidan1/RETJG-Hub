-- migration-095: slice 2 of the Bargain Lane website pilot (docs/plans/bargainlane-website.md §7).
-- An approved preview (bins or retail) becomes one Buffer DRAFT per channel of its store. social_drafts
-- (migration-093) already guards "at most one draft per preview per channel"; these columns let the
-- worker remember where each draft really went, what Buffer said, and when a pull removed it.
--
--   channel_id    the Buffer channel the draft was sent to (in test mode, the test channel, not the store's)
--   remote_state  NULL | 'refused' (Buffer said no: Send again is offered) | 'not_found' (a lost answer,
--                 still not in Buffer after 10 minutes: Send again is offered) | 'deleted' (a pull deleted
--                 it) | 'gone' (already deleted in Buffer) | 'sent' (Buffer had already posted it: remove
--                 it on the network) | 'delete_failed' (delete it in Buffer by hand)
--   removed_at    when a pull removed it from Buffer (or found it gone)
--   last_error    Buffer's own words when it refused the draft (shown in the review)
--
-- Additive only: no table rebuild (memory: D1 table-rebuild cascade). The worker checks for remote_state
-- and, without it, creates no drafts and calls Buffer for nothing, so the worker may deploy first.
--
-- 🛑 NOT re-runnable: SQLite has no ADD COLUMN IF NOT EXISTS, so a second run fails at the first ALTER
-- having changed nothing. Check first, read-only: PRAGMA table_info(social_drafts) must NOT list remote_state.
-- Run with --command="$(cat migration-095.sql)" (with the =), staging first, then prod.
ALTER TABLE social_drafts ADD COLUMN channel_id TEXT;
ALTER TABLE social_drafts ADD COLUMN remote_state TEXT;
ALTER TABLE social_drafts ADD COLUMN removed_at TEXT;
ALTER TABLE social_drafts ADD COLUMN last_error TEXT;
