-- A conversation about a page, or about some words on it.
CREATE TABLE comment_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  -- Where the words are, as positions in the live document that move along with the text. NULL when it is about the whole page.
  anchor jsonb,
  -- The words as they were, to find them again or to show what the comment was about once they are gone.
  quote text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users (id) ON DELETE SET NULL
);
CREATE INDEX comment_threads_page ON comment_threads (page_id, created_at);

CREATE TABLE comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES comment_threads (id) ON DELETE CASCADE,
  author uuid REFERENCES users (id) ON DELETE SET NULL,
  -- Plain text. A person in it is written as @[user id].
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at timestamptz
);
CREATE INDEX comments_thread ON comments (thread_id, created_at);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('mention', 'comment', 'reply', 'assigned')),
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  comment_id uuid REFERENCES comments (id) ON DELETE CASCADE,
  actor uuid REFERENCES users (id) ON DELETE SET NULL,
  excerpt text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz
);
CREATE INDEX notifications_user ON notifications (user_id, created_at DESC);
