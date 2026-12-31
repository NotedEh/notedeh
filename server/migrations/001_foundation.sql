CREATE TABLE workspace (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  name text NOT NULL
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- How a person proves who they are. A password is one kind of identity; single
-- sign-on adds rows here (provider 'google', 'slack', ...) without touching users.
CREATE TABLE identities (
  provider text NOT NULL,
  subject text NOT NULL,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  secret text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject),
  UNIQUE (provider, user_id)
);

-- Only a hash of each token is stored, so a leaked database holds no usable sessions or links.
CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('invite', 'reset')),
  role text CHECK (role IN ('admin', 'member')),
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  note text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK ((kind = 'invite' AND role IS NOT NULL) OR (kind = 'reset' AND user_id IS NOT NULL))
);

CREATE TABLE pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES pages (id) ON DELETE SET NULL,
  position integer NOT NULL,
  title text NOT NULL DEFAULT '',
  icon text NOT NULL DEFAULT '',
  content jsonb NOT NULL DEFAULT '[]',
  version integer NOT NULL DEFAULT 1,
  -- The page that was put in the trash and took this one with it (its own id for that page itself).
  trash_root uuid,
  trashed_at timestamptz,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_id <> id),
  CHECK ((trash_root IS NULL) = (trashed_at IS NULL))
);
CREATE INDEX pages_parent ON pages (parent_id, position);
CREATE INDEX pages_trash ON pages (trash_root) WHERE trash_root IS NOT NULL;

CREATE TABLE files (
  id uuid PRIMARY KEY,
  page_id uuid REFERENCES pages (id) ON DELETE SET NULL,
  name text NOT NULL,
  type text NOT NULL,
  size bigint NOT NULL,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_page ON files (page_id);
