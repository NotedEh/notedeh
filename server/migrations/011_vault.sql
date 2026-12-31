-- Personal, encrypted in the browser. The server keeps what is in here without being able to read it.
CREATE TABLE vaults (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE RESTRICT,
  -- The key of the vault, locked once with the passphrase and once with the recovery words.
  keys jsonb NOT NULL,
  -- Hash of a secret that only someone with the opened key can make. Needed to replace `keys`.
  proof_hash bytea NOT NULL,
  -- The number of the last entry, counted here so that entries become visible in order.
  seq bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Each document is the sum of its entries. Now and then the browser replaces them by a single one.
CREATE TABLE vault_entries (
  user_id uuid NOT NULL REFERENCES vaults (user_id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  doc uuid NOT NULL,
  data bytea NOT NULL,
  PRIMARY KEY (user_id, seq)
);
CREATE INDEX vault_entries_doc ON vault_entries (user_id, doc, seq);

-- `vault_owner` may open the file. `sealed` says that it is encrypted, and then name and type are not known here.
ALTER TABLE files ADD COLUMN vault_owner uuid REFERENCES users (id) ON DELETE RESTRICT;
ALTER TABLE files ADD COLUMN sealed boolean NOT NULL DEFAULT false;
