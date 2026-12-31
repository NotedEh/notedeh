ALTER TABLE database_views DROP CONSTRAINT database_views_type_check;
ALTER TABLE database_views ADD CONSTRAINT database_views_type_check CHECK (type IN ('table', 'board', 'list', 'gallery', 'calendar'));
