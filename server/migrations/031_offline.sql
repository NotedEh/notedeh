-- What someone wrote without a connection and that did not fit with what others changed meanwhile. It waits here for their answer.
-- Only that person gets to see it. What is in "data" is made and read by the web app.
CREATE TABLE reviews (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Not a reference: when someone deletes the page for good, what was written for it is still there to copy from.
  page_id uuid NOT NULL,
  kind text NOT NULL,
  data jsonb NOT NULL,
  -- When they last had the page as it was on the server.
  since timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reviews_user ON reviews (user_id, created_at);

-- Written without a connection, and kept as it was before it was put together with the rest.
ALTER TABLE page_versions ADD COLUMN offline boolean NOT NULL DEFAULT false;

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (
  (page_id IS NOT NULL AND kind IN ('mention', 'comment', 'reply', 'assigned', 'moved-in', 'merged'))
  OR (page_id IS NULL AND kind IN ('personal-ending', 'personal-kept', 'personal-closed', 'personal-asked', 'personal-allowed', 'personal-refused'))
);
