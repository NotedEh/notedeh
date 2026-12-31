-- Whether the text of a page uses the whole window. The same for everyone who opens it.
ALTER TABLE pages ADD COLUMN wide boolean NOT NULL DEFAULT false;
