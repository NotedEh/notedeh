-- Notifications that go to people outside the app as well, and ones that are not about a page.
ALTER TABLE notifications ALTER COLUMN page_id DROP NOT NULL;
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (
  (page_id IS NOT NULL AND kind IN ('mention', 'comment', 'reply', 'assigned'))
  OR (page_id IS NULL AND kind IN ('personal-ending', 'personal-kept', 'personal-closed', 'personal-asked', 'personal-allowed', 'personal-refused'))
);
-- What there is to say about one without a page, such as a date.
ALTER TABLE notifications ADD COLUMN detail jsonb NOT NULL DEFAULT '{}';
-- The ways it was sent on, such as 'email'.
ALTER TABLE notifications ADD COLUMN sent text[] NOT NULL DEFAULT '{}';
CREATE INDEX notifications_waiting ON notifications (created_at) WHERE read_at IS NULL;

-- What someone does not want to get outside the app: a kind of news, such as 'comment', or a way, such as 'email'.
ALTER TABLE users ADD COLUMN quiet text[] NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN mailed_at timestamptz;
