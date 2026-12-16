-- Notes table in Neon Postgres (replaces Workers KV from steps 2-4).
-- Each note belongs to one user inside one organisation (org_id = tenant).

CREATE TABLE IF NOT EXISTS notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  tag TEXT NOT NULL DEFAULT 'other'
    CHECK (tag IN ('call', 'meeting', 'follow_up', 'other')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS notes_by_org_user
  ON notes (org_id, user_id, created_at DESC);
