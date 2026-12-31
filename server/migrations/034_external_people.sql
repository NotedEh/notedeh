-- Accounts for people from outside. They only open what is shared with them by name or through a group, and end on a day.
ALTER TABLE users DROP CONSTRAINT users_role_check, ADD CONSTRAINT users_role_check CHECK (role IN ('super', 'admin', 'member', 'external'));
ALTER TABLE users ADD COLUMN ends_at timestamptz, ADD CONSTRAINT users_ends CHECK ((role = 'external') = (ends_at IS NOT NULL));
-- Whether admins heard that it ends soon.
ALTER TABLE users ADD COLUMN end_told boolean NOT NULL DEFAULT false;

-- An invite says when the account will end.
ALTER TABLE links DROP CONSTRAINT links_role_check, ADD CONSTRAINT links_role_check CHECK (role IN ('super', 'admin', 'member', 'external'));
ALTER TABLE links ADD COLUMN account_ends timestamptz;
ALTER TABLE role_permissions DROP CONSTRAINT role_permissions_role_check, ADD CONSTRAINT role_permissions_role_check CHECK (role IN ('admin', 'member', 'external'));

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (
  (page_id IS NOT NULL AND kind IN ('mention', 'comment', 'reply', 'assigned', 'moved-in', 'merged'))
  OR (page_id IS NULL AND kind IN ('personal-ending', 'personal-kept', 'personal-closed', 'personal-asked', 'personal-allowed', 'personal-refused', 'account-ending', 'account-ended'))
);
