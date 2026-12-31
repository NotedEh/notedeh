-- Which pages the text of a page leads to: links and mentions, databases and synced blocks in it, and typed addresses.
-- Worked out by the database itself, so that it is right however the text got there. `linksIn` in shared/text.ts does the same.
CREATE FUNCTION links_in(content jsonb) RETURNS uuid[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(array_agg(DISTINCT m[1]::uuid), '{}')
  FROM regexp_matches(content::text, '"(?:(?:pageId|databaseId)": "|(?:href|url)": "[^"]*/page/)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})', 'g') m
$$;
ALTER TABLE pages ADD COLUMN links uuid[] GENERATED ALWAYS AS (links_in(content)) STORED;
CREATE INDEX pages_links ON pages USING gin (links);
