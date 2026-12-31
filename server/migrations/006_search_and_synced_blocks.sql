-- A synced block keeps its text in a page of its own, inside the page it was made on. It never shows up as a page.
ALTER TABLE pages DROP CONSTRAINT pages_kind_check;
ALTER TABLE pages ADD CONSTRAINT pages_kind_check CHECK (kind IN ('page', 'database', 'synced'));

-- The words on a page, for search. Refreshed on every save, along with "content".
ALTER TABLE pages ADD COLUMN body text NOT NULL DEFAULT '';
UPDATE pages p SET body = coalesce((SELECT string_agg(t #>> '{}', ' ') FROM jsonb_path_query(p.content, 'strict $.**.text ? (@.type() == "string")') t), '') WHERE content <> '[]';

-- Trigrams find parts of words, in every language, without knowing which one it is.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
ALTER TABLE pages ADD COLUMN search_text text GENERATED ALWAYS AS (lower(title || E'\n' || body)) STORED;
CREATE INDEX pages_search ON pages USING gin (search_text gin_trgm_ops);
