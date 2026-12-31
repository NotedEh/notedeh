-- An admin can turn Personal off. When its time is up, encrypted spaces are closed: their owner can take everything to
-- My work or delete it, and only read it again for a while when an admin allows that.
ALTER TABLE vaults ADD COLUMN closed_at timestamptz;
-- The owner asked to read it again, and may say why.
ALTER TABLE vaults ADD COLUMN asked_at timestamptz;
ALTER TABLE vaults ADD COLUMN asked_for text NOT NULL DEFAULT '';
ALTER TABLE vaults ADD COLUMN open_until timestamptz;
-- What is encrypted is tied to the id that the space had then. A closed first space gets another one, so that its owner
-- can start with an empty one when Personal is turned on again.
ALTER TABLE vaults ADD COLUMN sealed_as uuid;
DROP INDEX vaults_name;
CREATE UNIQUE INDEX vaults_name ON vaults (user_id, lower(name)) WHERE closed_at IS NULL;
