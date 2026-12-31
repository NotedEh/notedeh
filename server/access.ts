import type { Queryable } from './db.ts';
import { HttpError, isAdmin, isOutside, type User } from './http.ts';
import { may } from './permissions.ts';

export type Level = 'edit' | 'view';
type Rule = Level | 'none';

/** The workspace is shared. The other two are open to their owner alone; `work` can be handed over, `personal` never. */
export type Space = 'workspace' | 'work' | 'personal';
/** The space of a row of `pages`. */
export const spaceOf = (table: string) => `CASE WHEN ${table}.owner_id IS NULL THEN 'workspace' WHEN ${table}.work THEN 'work' ELSE 'personal' END`;
export const ownerIn = (space: Space, user: User) => (space === 'workspace' ? null : user.id);

const stronger = (a: Rule | undefined, b: Rule | undefined): Level | null =>
  a === 'edit' || b === 'edit' ? 'edit' : a === 'view' || b === 'view' ? 'view' : null;

/**
 * What a person may do with every page. A page without its own rule follows the closest
 * page above it that has one: what everyone may do there, or more by name or through a group (see page_grants).
 * Admins can open and change everything in the workspace, whatever the rules say, so no page
 * is lost when someone leaves. People from outside are not part of "everyone": they get what they have by name or through
 * a group on that closest page, and nothing where no page has a rule. Pages in My work and Personal are open to their owner and nobody else.
 */
export async function allLevels(db: Queryable, user: User): Promise<Map<string, Level | null>> {
  const { rows } = await db.query<{ id: string; owner_id: string | null; parent_id: string | null; everyone: Rule | null; mine: Level | null }>(
    'SELECT p.id, p.owner_id, p.parent_id, p.everyone, g.level AS mine FROM pages p LEFT JOIN page_grants g ON g.page_id = p.id AND g.user_id = $1', [user.id],
  );
  const pages = new Map(rows.map((row) => [row.id, row]));
  const levels = new Map<string, Level | null>();
  for (const { id, owner_id } of rows) {
    if (owner_id !== null) { levels.set(id, owner_id === user.id ? 'edit' : null); continue; }
    const path: string[] = [];
    let level: Level | null = isOutside(user) ? null : 'edit';
    for (let at: string | null = id; at !== null;) {
      const known = levels.get(at);
      if (known !== undefined) { level = known; break; }
      const page: (typeof rows)[number] = pages.get(at)!;
      path.push(at);
      if (page.everyone !== null) { level = isOutside(user) ? page.mine : stronger(page.everyone, page.mine ?? undefined); break; }
      at = page.parent_id;
    }
    for (const step of path) levels.set(step, isAdmin(user) ? 'edit' : level);
  }
  return levels;
}

export async function pageLevel(db: Queryable, user: User, pageId: string): Promise<{ level: Level | null; trashed: boolean; mine: boolean; owner: string | null; space: Space; kind: string } | null> {
  const { rows } = await db.query<{ trashed: boolean; mine: boolean; owner: string | null; space: Space; kind: string; everyone: Rule | null; grant: Level | null }>(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, everyone, 0 AS depth FROM pages WHERE id = $1
       UNION ALL SELECT p.id, p.parent_id, p.everyone, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.everyone IS NULL
     )
     SELECT p.trash_root IS NOT NULL AS trashed, coalesce(p.created_by = $2, false) AS mine, p.owner_id AS owner, ${spaceOf('p')} AS space, p.kind, r.everyone,
            (SELECT level FROM page_grants WHERE page_id = r.id AND user_id = $2) AS grant
     FROM pages p LEFT JOIN LATERAL (SELECT id, everyone FROM up WHERE everyone IS NOT NULL ORDER BY depth LIMIT 1) r ON true
     WHERE p.id = $1`,
    [pageId, user.id],
  );
  const row = rows[0];
  if (!row) return null;
  const { trashed, mine, owner, space, kind } = row;
  if (owner !== null) return { level: owner === user.id ? 'edit' : null, trashed, mine, owner, space, kind };
  const level = isOutside(user) ? row.grant : isAdmin(user) || row.everyone === null ? 'edit' : stronger(row.everyone, row.grant ?? undefined);
  return { level, trashed, mine, owner, space, kind };
}

/** Who may open these pages, to ask about many people at once. Pages that are gone are open to nobody. */
export async function audience(db: Queryable, ids: string[]): Promise<(user: User, pageId: string) => boolean> {
  const { rows } = await db.query<{ id: string; owner: string | null; everyone: Rule | null; people: string[] }>(
    `WITH RECURSIVE up AS (
       SELECT id AS page, id, parent_id, everyone, 0 AS depth FROM pages WHERE id = ANY ($1::uuid[])
       UNION ALL SELECT up.page, p.id, p.parent_id, p.everyone, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.everyone IS NULL
     )
     SELECT p.id, p.owner_id AS owner, r.everyone, ARRAY(SELECT user_id FROM page_grants WHERE page_id = r.id) AS people
     FROM pages p LEFT JOIN LATERAL (SELECT id, everyone FROM up WHERE page = p.id AND everyone IS NOT NULL ORDER BY depth LIMIT 1) r ON true
     WHERE p.id = ANY ($1::uuid[])`,
    [ids],
  );
  const pages = new Map(rows.map((row) => [row.id, row]));
  return (user, pageId) => {
    const page = pages.get(pageId);
    if (!page) return false;
    if (page.owner !== null) return page.owner === user.id;
    if (isOutside(user)) return page.people.includes(user.id);
    return page.everyone !== 'none' || isAdmin(user) || page.people.includes(user.id);
  };
}

/**
 * The closed page that decides who can open this one, when it is not up to this person. Only those named on it get in.
 * Whoever can merely edit what is in there may not let others in, by sharing a page inside or by moving one out.
 */
export async function closedBy(db: Queryable, user: User, pageId: string | null): Promise<{ id: string; title: string } | null> {
  if (pageId === null || isAdmin(user)) return null;
  const { rows: [rule] } = await db.query<{ id: string; title: string; everyone: Rule; mine: boolean }>(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, title, everyone, created_by, 0 AS depth FROM pages WHERE id = $1
       UNION ALL SELECT p.id, p.parent_id, p.title, p.everyone, p.created_by, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.everyone IS NULL
     ) SELECT id, title, everyone, coalesce(created_by = $2, false) AS mine FROM up WHERE everyone IS NOT NULL ORDER BY depth LIMIT 1`,
    [pageId, user.id],
  );
  return rule && (rule.everyone === 'none' || isOutside(user)) && !rule.mine ? { id: rule.id, title: rule.title } : null;
}

/** Whether someone who manages a page may also choose who can open it. */
export const mayShare = async (db: Queryable, user: User, canManage: boolean): Promise<boolean> => canManage && (await may(db, user, 'pages.share'));

const GONE = 'That page does not exist, or you do not have access to it.';

/** Stops with a clear message unless the person may do this. A page someone cannot see looks the same as a missing one. */
export async function requireLevel(db: Queryable, user: User, pageId: string, needed: Level, { inTrash = false } = {}): Promise<{ canManage: boolean; space: Space }> {
  const found = await pageLevel(db, user, pageId);
  if (!found || found.level === null) throw new HttpError(404, GONE);
  if (found.trashed && !inTrash) throw new HttpError(404, 'That page is in the trash.');
  if (needed === 'edit' && found.level !== 'edit') throw new HttpError(403, 'You can read this page but not change it.');
  // Only pages in the workspace have sharing to manage.
  return { canManage: found.owner === null && (isAdmin(user) || (found.mine && found.level === 'edit')), space: found.space };
}
