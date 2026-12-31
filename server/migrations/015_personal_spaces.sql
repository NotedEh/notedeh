-- Someone can have several encrypted Personal spaces, each with a key of its own.
-- What a browser encrypted before is tied to the id of the person, so that stays the id of their first space.
ALTER TABLE vault_entries DROP CONSTRAINT vault_entries_user_id_fkey;
ALTER TABLE vaults DROP CONSTRAINT vaults_pkey;
ALTER TABLE vaults ADD COLUMN id uuid;
UPDATE vaults SET id = user_id;
ALTER TABLE vaults ADD PRIMARY KEY (id);
-- Not encrypted: someone has to see which space is which while they are locked.
ALTER TABLE vaults ADD COLUMN name text NOT NULL DEFAULT 'Personal';
CREATE UNIQUE INDEX vaults_name ON vaults (user_id, lower(name));

ALTER TABLE vault_entries RENAME COLUMN user_id TO vault_id;
ALTER TABLE vault_entries ADD FOREIGN KEY (vault_id) REFERENCES vaults (id) ON DELETE CASCADE;

ALTER TABLE files ADD COLUMN vault_id uuid REFERENCES vaults (id) ON DELETE RESTRICT;
UPDATE files SET vault_id = vault_owner WHERE sealed AND vault_owner IN (SELECT id FROM vaults);
CREATE INDEX files_vault ON files (vault_id) WHERE vault_id IS NOT NULL;

-- Whether someone still has the space that everyone starts with, encrypted or not.
ALTER TABLE users ADD COLUMN first_space boolean NOT NULL DEFAULT true;
