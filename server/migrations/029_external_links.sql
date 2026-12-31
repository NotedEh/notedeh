-- Links that let anyone read a page without signing in. The token is kept as it is, so that the link can be copied again: whoever can read this table can read the pages too.
CREATE TABLE external_links (
  page_id uuid PRIMARY KEY REFERENCES pages (id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  -- Whether the pages inside it can be read as well.
  inside boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  opened_at timestamptz
);
