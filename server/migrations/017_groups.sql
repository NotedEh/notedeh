-- Groups of people, to share pages with all of them at once.
CREATE TABLE groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX groups_name ON groups (lower(name));

CREATE TABLE group_people (
  group_id uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX group_people_user ON group_people (user_id);

-- Like page_people: only used on pages that have their own rule.
CREATE TABLE page_groups (
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('edit', 'view')),
  PRIMARY KEY (page_id, group_id)
);
CREATE INDEX page_groups_group ON page_groups (group_id);

-- What each person gets on a page, by name or through groups. The most counts.
CREATE VIEW page_grants AS
  SELECT page_id, user_id, CASE WHEN bool_or(level = 'edit') THEN 'edit' ELSE 'view' END AS level
  FROM (
    SELECT page_id, user_id, level FROM page_people
    UNION ALL SELECT p.page_id, m.user_id, p.level FROM page_groups p JOIN group_people m USING (group_id)
  ) grants
  GROUP BY page_id, user_id;
