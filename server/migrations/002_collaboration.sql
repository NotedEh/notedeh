-- The live form of a page's content. "content" stays as a readable copy, refreshed on every save.
-- It is empty until the page is first opened after this update.
ALTER TABLE pages ADD COLUMN ydoc bytea;

-- What everyone in the workspace may do here. NULL means the page follows the page above it,
-- and a top-level page without its own rule is open to everyone.
ALTER TABLE pages ADD COLUMN everyone text CHECK (everyone IN ('edit', 'view', 'none'));

-- People who get more than "everyone" does. Only used on pages that have their own rule.
CREATE TABLE page_people (
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('edit', 'view')),
  PRIMARY KEY (page_id, user_id)
);
CREATE INDEX page_people_user ON page_people (user_id);

CREATE TABLE page_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  title text NOT NULL,
  content jsonb NOT NULL,
  authors uuid[] NOT NULL DEFAULT '{}',
  started_at timestamptz NOT NULL DEFAULT now(),
  saved_at timestamptz NOT NULL DEFAULT now(),
  -- A sealed version is never updated again; the next change starts a new one.
  sealed boolean NOT NULL DEFAULT false
);
CREATE INDEX page_versions_page ON page_versions (page_id, saved_at DESC);

ALTER TABLE pages DROP COLUMN version;
