-- Lets the daily publish job finish approved pitches that were not written
-- (e.g. the inbound function hit its time limit), without losing Karen's notes.
alter table fashion_news_pitches add column if not exists approved_at timestamptz;
alter table fashion_news_pitches add column if not exists last_error  text;
