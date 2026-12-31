-- The language someone chose. Without one, it is the language of their browser, or else what admins chose for everyone.
ALTER TABLE users ADD COLUMN language text;
