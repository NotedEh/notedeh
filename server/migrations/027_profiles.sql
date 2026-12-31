-- What people say about themselves. Colleagues can read it.
ALTER TABLE users ADD COLUMN bio text NOT NULL DEFAULT '';
-- Such as America/Edmonton, or empty.
ALTER TABLE users ADD COLUMN timezone text NOT NULL DEFAULT '';
CREATE INDEX page_versions_authors ON page_versions USING gin (authors);
