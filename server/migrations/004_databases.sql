-- A database is a page that shows the pages directly inside it as rows. Rows are ordinary pages,
-- so content, sharing, history, trash and files work for them without anything extra.
ALTER TABLE pages ADD COLUMN kind text NOT NULL DEFAULT 'page' CHECK (kind IN ('page', 'database'));
-- What a row holds, by column id. Empty cells are absent. References are in row_links instead.
ALTER TABLE pages ADD COLUMN cells jsonb NOT NULL DEFAULT '{}';

CREATE TABLE database_columns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  database_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  position integer NOT NULL,
  name text NOT NULL,
  type text NOT NULL,
  options jsonb NOT NULL DEFAULT '[]',
  -- A reference is a pair of columns, one in each database, that share a relation and see it from opposite sides.
  target_id uuid REFERENCES pages (id) ON DELETE CASCADE,
  relation_id uuid,
  side text CHECK (side IN ('a', 'b')),
  CHECK ((type = 'reference') = (target_id IS NOT NULL AND relation_id IS NOT NULL AND side IS NOT NULL)),
  UNIQUE (relation_id, side)
);
CREATE INDEX database_columns_database ON database_columns (database_id, position);
CREATE INDEX database_columns_target ON database_columns (target_id) WHERE target_id IS NOT NULL;

CREATE TABLE row_links (
  relation_id uuid NOT NULL,
  a uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  b uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (relation_id, a, b)
);
CREATE INDEX row_links_a ON row_links (a);
CREATE INDEX row_links_b ON row_links (b);

CREATE TABLE database_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  database_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  position integer NOT NULL,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('table', 'board')),
  config jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX database_views_database ON database_views (database_id, position);
