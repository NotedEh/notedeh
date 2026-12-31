-- The code at the end of a page's address. `codeOf` in shared/address.ts does the same.
CREATE FUNCTION page_code(id uuid) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT string_agg(substr('0123456789abcdefghjkmnpqrstvwxyz', ((bits >> (5 * at)) & 31)::int + 1, 1), '' ORDER BY at DESC)
  FROM (SELECT ('x' || substr(replace(id::text, '-', ''), 1, 12))::bit(48)::bigint >> 3 AS bits) b, generate_series(0, 8) at
$$;
CREATE INDEX pages_code ON pages (page_code(id));

-- Typed addresses in the text of a page, next to `links_in`, which finds everything that has an id. `codesIn` in shared/address.ts does the same.
CREATE FUNCTION link_codes_in(content jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(array_agg(DISTINCT m[1]), '{}')
  FROM regexp_matches(content::text, '"(?:href|url)": "[^"]*/page/(?:[^"/?#]*-)?([0-9a-hjkmnp-tv-z]{9})(?=["/?#])', 'g') m
$$;
ALTER TABLE pages ADD COLUMN link_codes text[] GENERATED ALWAYS AS (link_codes_in(content)) STORED;
CREATE INDEX pages_link_codes ON pages USING gin (link_codes);
