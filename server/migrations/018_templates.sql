-- A page that new pages can start with a copy of. It stays where it is, so whoever can open it there can use it.
ALTER TABLE pages ADD COLUMN template boolean NOT NULL DEFAULT false;
CREATE INDEX pages_template ON pages (id) WHERE template;
