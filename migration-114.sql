-- migration-114: Klaviyo replacement, Phase 3a (weekly deals email campaigns). Plan: docs/plans/klaviyo-phase-3-campaigns.md §4.
--
-- A superuser composes a deals email in the Hub and sends it to every mailable contact through Resend's batch API.
-- Four new tables: the campaigns, one row per contact per campaign (the "never twice" guard, and the queue the
-- every-minute cron drains), the Resend webhook ids already handled (a retried event changes nothing), and a one-row
-- lease so only one tick sends at a time. One new
-- column on marketing_contacts: when the contact last engaged (Klaviyo's Last Open / Last Click, Loyalzoo's Last
-- purchase), which orders the warm-up most recently engaged first.
--
-- Additive only: four new tables, their three indexes and one ADD COLUMN. No table is rebuilt (a DROP of a parent
-- cascades on D1 even with FKs off), no foreign keys, nothing existing changed.
--
-- Changes from the plan's §4 draft (§14 says why): created_by / sent_by are TEXT, as users.id is; marketing_campaigns
-- gains resumed_at (the auto-pause looks only at sends after the last Resume) and ramp_day / ramp_date (the warm-up
-- counts only days that sent); the send rows gain single / attempt / attempts / send_key / attempted_at (how and when a
-- batch was last tried and under which key, so a retry re-sends the same payload under the same key, or re-checks under a new one); an index on claimed_at
-- (the day's sends of every campaign, the warm-up's one cap); and the sender's lease table.
--
-- 🛑 NOT re-runnable as a whole: the ALTER is the LAST statement, so a second run creates nothing new (IF NOT EXISTS) and
-- stops only at the ALTER ("duplicate column name"). Check with the confirm query below instead of running it twice.
--
-- ── Apply ────────────────────────────────────────────────────────────────────────────────
-- By database NAME, staging first. --command with the "=" (a bare --file has failed with code 10000, and without the
-- "=" the leading "--" comment is read as flags):
--   staging:     cd /Users/brianhoward/Projects/labor-dashboard-klaviyo && npx wrangler d1 execute labor-dashboard-db-staging --env staging --remote -y --command="$(cat migration-114.sql)"
--   production:  cd /Users/brianhoward/Projects/labor-dashboard-klaviyo && npx wrangler d1 execute labor-dashboard-db --remote -y --command="$(cat migration-114.sql)"
-- Confirm (expects campaigns = 23, sends = 15, events = 3, lease = 3, engaged = 1, idx = 3):
--   npx wrangler d1 execute labor-dashboard-db --remote --json --command="SELECT (SELECT COUNT(*) FROM pragma_table_info('marketing_campaigns')) AS campaigns, (SELECT COUNT(*) FROM pragma_table_info('marketing_campaign_sends')) AS sends, (SELECT COUNT(*) FROM pragma_table_info('resend_webhook_events')) AS events, (SELECT COUNT(*) FROM pragma_table_info('marketing_sender_lease')) AS lease, (SELECT COUNT(*) FROM pragma_table_info('marketing_contacts') WHERE name = 'last_engaged_at') AS engaged, (SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN ('idx_mcs_queue', 'idx_mcs_resend', 'idx_mcs_claimed')) AS idx"
-- 🔑 DEPLOY ORDER (plan §10, rule 6): the worker that knows about this table is safe BEFORE it runs: every campaign
-- action, the webhook and the engagement import answer 503 NOT_MIGRATED, the sender and the purge skip quietly, and the
-- Loyalzoo import leaves the new column alone until it exists. The old worker ignores the new tables and column.

CREATE TABLE IF NOT EXISTS marketing_campaigns (
  id             INTEGER PRIMARY KEY,
  uid            TEXT NOT NULL UNIQUE,            -- random; prefixes idempotency keys and tags (staging shares the team)
  name           TEXT NOT NULL,
  subject        TEXT NOT NULL,
  preheader      TEXT,
  blocks_json    TEXT NOT NULL,                   -- headline | text | button | image | small (§6)
  content_hash   TEXT NOT NULL,                   -- sha256 of subject + preheader + blocks
  test_sent_hash TEXT,                            -- must equal content_hash before Send (C4)
  audience       TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all','reached')),
  ramp           INTEGER NOT NULL DEFAULT 0,      -- 1 = warm-up caps each day (§8)
  status         TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','scheduled','sending','paused','sent','cancelled')),
  paused_reason  TEXT,
  scheduled_for  TEXT, started_at TEXT, finished_at TEXT,
  resumed_at     TEXT,                            -- the last Resume: the auto-pause counts only sends after it
  ramp_day       INTEGER NOT NULL DEFAULT 0,      -- the warm-up day it last sent on (0 = the first)…
  ramp_date      TEXT,                            -- …and that day's Eastern date: a day that sent nothing doesn't count
  totals_json    TEXT,                            -- frozen counts, kept after send rows are purged
  created_by     TEXT, sent_by TEXT,              -- users.id (TEXT in this schema; the plan's draft said INTEGER)
  created_at     TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS marketing_campaign_sends (   -- one row per contact per campaign: the "never twice" guard
  campaign_id INTEGER NOT NULL,
  contact_id  INTEGER NOT NULL,
  rank        INTEGER NOT NULL,                   -- engaged first
  status      TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','sending','sent','skipped','failed','cancelled')),
  batch_no    INTEGER, claimed_at TEXT, sent_at TEXT, resend_id TEXT,
  outcome     TEXT,                               -- delivered | bounced | complained | suppressed (webhooks)
  error       TEXT,
  single      INTEGER NOT NULL DEFAULT 0,         -- 1 = its batch was refused whole (422): it goes alone, under its own key
  attempt     TEXT CHECK (attempt IN ('clear','unclear')),  -- clear: nothing taken yet (re-check, new key); unclear: maybe taken (same payload, same key)
  attempts    INTEGER NOT NULL DEFAULT 0,         -- keys used so far: the 1st is camp-<uid>-<batch>, the nth …-r<n-1>
  send_key    TEXT,                               -- the Idempotency-Key of the attempt in flight: a retry reads it, never derives it
  attempted_at TEXT,                              -- when that attempt went: unresolved an hour later, the superusers are told
  PRIMARY KEY (campaign_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_mcs_queue ON marketing_campaign_sends(campaign_id, status, rank);
CREATE INDEX IF NOT EXISTS idx_mcs_resend ON marketing_campaign_sends(resend_id);
CREATE INDEX IF NOT EXISTS idx_mcs_claimed ON marketing_campaign_sends(claimed_at);

CREATE TABLE IF NOT EXISTS resend_webhook_events (svix_id TEXT PRIMARY KEY, type TEXT, received_at TEXT NOT NULL);

-- One sender at a time: the tick holding this row (until expires_at, renewed before every Resend call) is the only one
-- that sends, so the 9-a-second pace and the day's cap hold across overlapping ticks.
CREATE TABLE IF NOT EXISTS marketing_sender_lease (id INTEGER PRIMARY KEY CHECK (id = 1), holder TEXT NOT NULL, expires_at TEXT NOT NULL);

-- Last: a second run stops here and nowhere else.
ALTER TABLE marketing_contacts ADD COLUMN last_engaged_at TEXT;  -- UTC ISO; Klaviyo Last Open/Last Click, Loyalzoo Last purchase (§8)
