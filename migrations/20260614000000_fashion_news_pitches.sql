-- Fashion news pitch queue
-- Stores scouted article ideas (Sunday agent) and tracks approval → publishing lifecycle.
-- Also in supabase/schema.sql, which is what a new Supabase project runs.

CREATE TABLE IF NOT EXISTS fashion_news_pitches (
  id           UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  batch_date   DATE NOT NULL,
  pitch_number INTEGER NOT NULL,
  headline     TEXT NOT NULL,
  angle        TEXT NOT NULL,
  why_fit      TEXT NOT NULL,
  sources      TEXT[] NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'approved', 'published')),
  notes        TEXT,
  article_slug TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

-- RLS on with no policies: only the server's service role (which bypasses
-- RLS) can read or write. The old "USING (true)" policy would have let the
-- public anon key change pitches.
ALTER TABLE fashion_news_pitches ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON fashion_news_pitches TO service_role;
