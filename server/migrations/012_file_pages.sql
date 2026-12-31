-- The pages that show a file, besides the one it was uploaded to. Only someone who can open the file can add a page
-- here. Looking for its address in the text of pages is not enough: anyone can type an address.
CREATE TABLE file_pages (
  file_id uuid NOT NULL REFERENCES files (id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  PRIMARY KEY (file_id, page_id)
);
CREATE INDEX file_pages_page ON file_pages (page_id);

-- What pages show now, or showed in a version or value that can be put back.
INSERT INTO file_pages (file_id, page_id)
SELECT DISTINCT f.id, shown.page_id
FROM (
  SELECT id AS page_id, content::text || cells::text AS text FROM pages
  UNION ALL SELECT page_id, content::text FROM page_versions
  UNION ALL SELECT page_id, coalesce(before::text, '') || coalesce(after::text, '') FROM row_changes WHERE type = 'file'
) shown
CROSS JOIN LATERAL regexp_matches(shown.text, '/files/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/', 'g') AS found (id)
JOIN files f ON f.id = found.id[1]::uuid
WHERE f.page_id IS DISTINCT FROM shown.page_id AND f.vault_owner IS NULL;
