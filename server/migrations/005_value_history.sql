-- What each cell of a row held before and after a change. Text of the cell is kept too, because an option
-- can be renamed or removed later. People and references are looked up when the history is read.
CREATE TABLE row_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  column_id uuid NOT NULL,
  column_name text NOT NULL,
  type text NOT NULL,
  before jsonb,
  after jsonb,
  before_text text NOT NULL,
  after_text text NOT NULL,
  author uuid REFERENCES users (id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX row_changes_page ON row_changes (page_id, changed_at DESC);
CREATE INDEX row_changes_column ON row_changes (column_id);

-- A deleted column keeps its values until someone deletes it for good. Changing the type of a column leaves
-- a deleted copy with the old values behind.
ALTER TABLE database_columns ADD COLUMN deleted_at timestamptz;
ALTER TABLE database_columns ADD COLUMN deleted_by uuid REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE database_columns ADD COLUMN converted_to text;
