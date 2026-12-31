-- How the workspace looks. Without a color or logo it has the standard one. Logos are small, and the sign-in page shows them.
ALTER TABLE workspace
  ADD COLUMN color text CHECK (color ~ '^#[0-9a-f]{6}$'),
  ADD COLUMN color_sidebar boolean NOT NULL DEFAULT false,
  ADD COLUMN logo bytea,
  ADD COLUMN logo_dark bytea;
