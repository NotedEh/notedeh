-- Set on every page in someone's personal space, not only the top one, so no query can overlook it.
-- Such a page is open to its owner alone: not to admins, and not to anyone it was shared with before.
-- Accounts are turned off, never deleted. RESTRICT makes sure that a deletion could not publish these pages.
ALTER TABLE pages ADD COLUMN owner_id uuid REFERENCES users (id) ON DELETE RESTRICT;
ALTER TABLE pages ADD CHECK (owner_id IS NULL OR everyone IS NULL);
CREATE INDEX pages_owner ON pages (owner_id) WHERE owner_id IS NOT NULL;
