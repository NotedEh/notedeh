-- Who made an imported page where it is from, and when: {"from", "by", "at", "changed"}. It is only shown, and gives nobody any rights.
ALTER TABLE pages ADD COLUMN origin jsonb;
-- The account of that person here, if there is one.
ALTER TABLE pages ADD COLUMN origin_user uuid REFERENCES users (id) ON DELETE SET NULL;
