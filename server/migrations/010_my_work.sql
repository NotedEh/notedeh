-- A page with an owner is closed to everyone else. `work` tells the two kinds apart: pages in My work belong to
-- the company and go to an admin who turns off the owner's account, pages in Personal never do.
ALTER TABLE pages ADD COLUMN work boolean NOT NULL DEFAULT false;
ALTER TABLE pages ADD CHECK (owner_id IS NOT NULL OR NOT work);
