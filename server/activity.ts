// The activity log. What happens in Personal is never recorded. What happens in My work is, but without titles.
import type pg from 'pg';
import { allLevels } from './access.ts';
import type { Queryable } from './db.ts';
import { cleanLeftFiles } from './files.ts';
import { HttpError, uuid, type Router, type User } from './http.ts';
import { may } from './permissions.ts';
import { forgetOldNews } from './notifications.ts';
import { settings } from './settings.ts';

/** What can be recorded, by the groups that admins can choose from. */
const GROUPS = {
  signin: ['signed-in', 'sign-in-failed'],
  people: ['joined', 'password-changed', 'reset-link', 'reset-used', 'renamed', 'connected', 'disconnected', 'invited', 'invite-cancelled', 'role-changed', 'end-changed', 'turned-off', 'turned-on', 'work-taken', 'group-added', 'group-changed', 'group-removed', 'permissions-changed'],
  opened: ['page-opened'],
  pages: ['page-shared', 'page-moved', 'page-trashed', 'page-restored', 'page-deleted', 'link-made', 'link-changed', 'link-removed'],
  copies: ['page-copied', 'page-kept', 'exported', 'imported'],
  settings: ['settings-changed', 'personal-off', 'personal-access'],
} as const;
type Kind = (typeof GROUPS)[keyof typeof GROUPS][number];
type Entry = { actor: string | null; target?: string | null; detail?: object; ip?: string };

export async function record(db: Queryable, kind: Kind, { actor, target = null, detail = {}, ip }: Entry): Promise<void> {
  await db.query('INSERT INTO activity (kind, actor, target, detail, ip) VALUES ($1, $2, $3, $4, $5)', [kind, actor, target, JSON.stringify(detail), ip ?? null]);
}

/** The same for something done with a page. Call it while the page is where its title may or may not be told. */
export async function recordPage(db: Queryable, kind: Kind, actor: string, pageId: string, detail: object = {}): Promise<void> {
  await db.query(
    `INSERT INTO activity (kind, actor, page_id, detail)
     SELECT $1, $2, id, $4::jsonb || CASE WHEN owner_id IS NULL THEN jsonb_build_object('title', title, 'database', kind = 'database') ELSE '{"space": "work"}' END
     FROM pages WHERE id = $3 AND (owner_id IS NULL OR work)`,
    [kind, actor, pageId, JSON.stringify(detail)],
  );
}

const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;
/** Who opened what lately. Opening a page asks for it in several ways, and that is one visit. */
const visits = new Map<string, number>();

/** Someone gets to see a page of the workspace. Written down once an hour, or once a day when only the connection of an open tab came back. */
export async function recordVisit(db: Queryable, user: User, pageId: string, { again = HOUR } = {}): Promise<void> {
  const key = `${user.id} ${pageId}`;
  const last = visits.get(key);
  if (last !== undefined && Date.now() - last < again) return;
  if (visits.size > 50_000) for (const [old, at] of visits) if (Date.now() - at > DAY || visits.size > 100_000) visits.delete(old);
  visits.set(key, Date.now());
  try {
    // A synced block is a part of the page that it was made on.
    await db.query(
      `INSERT INTO activity (kind, actor, page_id, detail)
       SELECT 'page-opened', $1, h.id, jsonb_build_object('title', h.title, 'database', h.kind = 'database')
       FROM pages p JOIN pages h ON h.id = CASE WHEN p.kind = 'synced' THEN p.parent_id ELSE p.id END
       WHERE p.id = $2 AND h.owner_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.page_id = h.id AND a.actor = $1 AND a.kind = 'page-opened' AND a.at > now() - make_interval(secs => $3))`,
      [user.id, pageId, again / 1000],
    );
  } catch (error) {
    visits.delete(key);
    throw error;
  }
}

/** Someone gets a copy of pages of the workspace on their device. Written down once a day for each page. */
export async function recordCopies(db: Queryable, user: User, ids: string[]): Promise<void> {
  await db.query(
    `INSERT INTO activity (kind, actor, page_id, detail)
     SELECT DISTINCT 'page-kept', $1::uuid, h.id, jsonb_build_object('title', h.title, 'database', h.kind = 'database')
     FROM pages p JOIN pages h ON h.id = CASE WHEN p.kind = 'synced' THEN p.parent_id ELSE p.id END
     WHERE p.id = ANY ($2::uuid[]) AND h.owner_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.page_id = h.id AND a.actor = $1 AND a.kind = 'page-kept' AND a.at > now() - interval '1 day')`,
    [user.id, ids],
  );
}

export async function forgetOldActivity(db: Queryable): Promise<void> {
  await db.query('DELETE FROM activity WHERE at < now() - make_interval(days => $1)', [settings.activityDays]);
}
export function scheduleForgetting(pool: pg.Pool): void {
  const run = () => {
    forgetOldActivity(pool).catch((error) => console.error('Could not clean up the activity log:', error));
    forgetOldNews(pool).catch((error) => console.error('Could not clean up old news:', error));
    cleanLeftFiles(pool).catch((error) => console.error('Could not clean up files that no page holds:', error));
  };
  run();
  setInterval(run, 6 * HOUR).unref();
}

const PAGE_SIZE = 50;

export function addActivityRoutes(router: Router, pool: pg.Pool): void {
  /**
   * Newest first. `before` is the last entry of the part that came earlier. Members get what they did themselves, and
   * who tried to get into their account.
   */
  router.add('GET', '/api/activity', 'member', async (ctx) => {
    const user = ctx.user!;
    const all = await may(pool, user, 'activity');
    const asked = (name: string) => ctx.url.searchParams.get(name) || null;
    const group = asked('group');
    if (group !== null && !Object.hasOwn(GROUPS, group)) throw new HttpError(400, 'That kind of activity does not exist.');
    const before = asked('before');
    if (before !== null && !/^\d{1,18}$/.test(before)) throw new HttpError(400, 'That place in the list does not exist.');
    const [person, page] = [asked('person'), asked('page')].map((value) => (value === null ? null : uuid(value)));
    const { rows } = await pool.query<{ id: string; pageId: string | null; live: boolean }>(
      `SELECT a.id, a.at, a.kind, a.actor, u.name AS "actorName", t.name AS "targetName", a.page_id AS "pageId", a.detail, a.ip,
              EXISTS (SELECT 1 FROM pages p WHERE p.id = a.page_id AND p.owner_id IS NULL AND p.trash_root IS NULL) AS live
       FROM activity a LEFT JOIN users u ON u.id = a.actor LEFT JOIN users t ON t.id = a.target
       WHERE a.at > now() - make_interval(days => $6)
         AND ($1::bigint IS NULL OR a.id < $1) AND ($2::uuid IS NULL OR a.actor = $2 OR a.target = $2) AND ($3::uuid IS NULL OR a.page_id = $3) AND ($4::text[] IS NULL OR a.kind = ANY ($4))
         AND ($7::uuid IS NULL OR a.actor = $7 OR (a.target = $7 AND a.kind IN ('sign-in-failed', 'reset-link', 'personal-access')))
       ORDER BY a.id DESC LIMIT $5`,
      [before, person, page, group && GROUPS[group as keyof typeof GROUPS], PAGE_SIZE + 1, settings.activityDays, all ? null : user.id],
    );
    // A link only where it leads somewhere. Whether a page that was closed to them is still there is not for members to know.
    const levels = await allLevels(pool, user);
    return { entries: rows.slice(0, PAGE_SIZE).map(({ live, ...entry }) => ({ ...entry, canOpen: live && Boolean(entry.pageId && levels.get(entry.pageId)) })), more: rows.length > PAGE_SIZE };
  });
}
