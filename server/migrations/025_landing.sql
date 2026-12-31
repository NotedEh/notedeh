-- A page that came from Personal is only open to whoever moved it and to admins. These say so until someone shares it.
ALTER TABLE pages ADD COLUMN landed_by uuid REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE pages ADD COLUMN landed_at timestamptz;

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (
  (page_id IS NOT NULL AND kind IN ('mention', 'comment', 'reply', 'assigned', 'moved-in'))
  OR (page_id IS NULL AND kind IN ('personal-ending', 'personal-kept', 'personal-closed', 'personal-asked', 'personal-allowed', 'personal-refused'))
);
