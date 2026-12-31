-- Which account at Google or elsewhere someone connected, as they would recognize it. Only for showing:
-- the address can change or move to someone else, so "subject" is what counts.
ALTER TABLE identities ADD COLUMN label text;
