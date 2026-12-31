-- Where someone gets their news in Slack or Discord: a private conversation with the app, confirmed with a code.
CREATE TABLE chats (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  service text NOT NULL CHECK (service IN ('slack', 'discord')),
  channel text NOT NULL,
  -- What the person calls it: an email address or a user name. Only for showing.
  label text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  told_at timestamptz,
  -- When the service said that it cannot reach this person any more. Nothing is sent from then on.
  failed_at timestamptz,
  PRIMARY KEY (user_id, service)
);
