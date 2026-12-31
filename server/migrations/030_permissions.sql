-- Three roles. Whoever was an admin could do everything, so they are super admins now.
ALTER TABLE users DROP CONSTRAINT users_role_check, ADD CONSTRAINT users_role_check CHECK (role IN ('super', 'admin', 'member'));
UPDATE users SET role = 'super' WHERE role = 'admin';
ALTER TABLE links DROP CONSTRAINT links_role_check, ADD CONSTRAINT links_role_check CHECK (role IN ('super', 'admin', 'member'));

-- What was changed about the permissions of a role. The rest is as in shared/permissions.ts.
CREATE TABLE role_permissions (
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  permission text NOT NULL,
  choice text NOT NULL CHECK (choice IN ('allow', 'none', 'block')),
  PRIMARY KEY (role, permission)
);
CREATE TABLE group_permissions (
  group_id uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  permission text NOT NULL,
  choice text NOT NULL CHECK (choice IN ('allow', 'block')),
  PRIMARY KEY (group_id, permission)
);

-- Groups in groups. server/groups.ts sees to it that there are no circles.
CREATE TABLE group_groups (
  group_id uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  inner_id uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE CHECK (inner_id <> group_id),
  PRIMARY KEY (group_id, inner_id)
);
CREATE INDEX group_groups_inner ON group_groups (inner_id);

-- Everyone who is in a group, also through a group inside it.
CREATE VIEW group_members AS
  WITH RECURSIVE inside AS (
    SELECT id AS group_id, id AS inner_id FROM groups
    UNION SELECT i.group_id, g.inner_id FROM inside i JOIN group_groups g ON g.group_id = i.inner_id
  )
  SELECT DISTINCT i.group_id, p.user_id FROM inside i JOIN group_people p ON p.group_id = i.inner_id;

-- What each person gets on a page. Their own name counts before groups. Where groups differ, the least counts.
CREATE OR REPLACE VIEW page_grants AS
  SELECT page_id, user_id, level FROM page_people
  UNION ALL
  SELECT p.page_id, m.user_id, CASE WHEN bool_or(p.level = 'view') THEN 'view' ELSE 'edit' END
  FROM page_groups p JOIN group_members m USING (group_id)
  WHERE NOT EXISTS (SELECT 1 FROM page_people n WHERE n.page_id = p.page_id AND n.user_id = m.user_id)
  GROUP BY p.page_id, m.user_id;

-- Who makes links for people outside is a permission now. The setting only says whether there can be any.
INSERT INTO role_permissions (role, permission, choice) SELECT 'member', 'links.make', 'allow' FROM settings WHERE key = 'externalLinks' AND value = '"members"';
DELETE FROM settings WHERE key = 'externalLinks' AND value <> '"none"';
