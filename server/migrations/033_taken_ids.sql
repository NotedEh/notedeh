-- A page made without a connection comes with an id of its own. The code in the address of a page is made from the id, so nobody may choose
-- one that leads where another page is or was. This holds the codes of pages that were deleted for good. Not those of Personal: a page that is
-- encrypted there is deleted here, and comes back under the same id when it is moved out.
CREATE TABLE taken_codes (code text PRIMARY KEY);
CREATE FUNCTION keep_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO taken_codes (code) VALUES (page_code(OLD.id)) ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER pages_keep_code AFTER DELETE ON pages FOR EACH ROW WHEN (OLD.owner_id IS NULL OR OLD.work) EXECUTE FUNCTION keep_code();

-- Only the person themselves sees what waits for an answer, so what it takes up is limited for each of them.
ALTER TABLE reviews ADD COLUMN size integer GENERATED ALWAYS AS (octet_length(data::text)) STORED;
