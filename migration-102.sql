-- Migration 102: one-time photo upload links (website MCP tools, 2026-12-07).
--
-- photo_upload_links: a link retjg-mcp makes (create_website_photo_upload_link) so a person can add ONE photo to one
-- store's library from their phone or computer: https://api.retjghub.com/u/<token>, 15 minutes, store and type preset.
-- 🛑 Only the token's SHA-256 is kept, never the token. A link is spent by one conditional UPDATE (used_at IS NULL), so
-- it stores exactly one photo however many times the form is sent. Additive and safe to run twice.
CREATE TABLE IF NOT EXISTS photo_upload_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash  TEXT NOT NULL UNIQUE,   -- hex SHA-256 of the link's token
  store       TEXT NOT NULL,
  photo_type  TEXT NOT NULL,          -- retail | bins | event (the types the site may show)
  note        TEXT,
  created_by  TEXT NOT NULL,          -- the agent's user (email); the photo is filed as theirs
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT,                   -- set when a photo is claimed; NULL again if storing it failed
  photo_id    INTEGER                 -- marketing_photos.id once stored
);
