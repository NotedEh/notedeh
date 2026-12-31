// People from outside the team. They have accounts like others, but only open pages that were shared with them by name or
// through a group (server/access.ts), only see the people they work with, and their accounts end on a day.
import type pg from 'pg';
import { allLevels } from './access.ts';
import { record } from './activity.ts';
import { LOCK_ACCOUNTS, transaction, type Queryable } from './db.ts';
import { HttpError, isOutside, type User } from './http.ts';
import { sendNotices } from './notifications.ts';
import { adminsWho, may } from './permissions.ts';
import type { Realtime } from './realtime.ts';

const DAY = 24 * 60 * 60_000;
/** How long an account lasts when nobody says anything else, and how much longer after "Extend". */
const USUAL_DAYS = 90;
const MAX_DAYS = 366;
/** When admins hear that an account ends. */
const WARN_DAYS = 7;

export const usualEnd = () => new Date(Date.now() + USUAL_DAYS * DAY);
/** The day that an account ends, as someone chose it. */
export function readEnd(value: unknown): Date {
  const end = typeof value === 'string' && value.length < 40 ? new Date(value) : null;
  if (!end || Number.isNaN(end.getTime())) throw new HttpError(400, 'Choose the day on which the account ends.');
  if (end.getTime() <= Date.now()) throw new HttpError(400, 'The day on which the account ends has to be in the future.');
  if (end.getTime() > Date.now() + MAX_DAYS * DAY) throw new HttpError(400, 'An account for someone from outside can last a year at most. It can be extended later.');
  return end;
}
/** Whoever chooses a day that is near knows that it is. */
export const isNear = (end: Date): boolean => end.getTime() <= Date.now() + WARN_DAYS * DAY;

/**
 * The people that someone from outside works with, themselves included: those whose name is on a page they can open, and
 * those in a group they were put in. The members of other groups that a page is shared with stay unknown to them.
 */
export async function peopleOf(db: Queryable, user: User): Promise<Set<string>> {
  const levels = await allLevels(db, user);
  const { rows } = await db.query<{ id: string }>(
    `WITH open AS (SELECT p.id, p.parent_id, p.created_by, p.updated_by, p.cells FROM pages p WHERE p.id = ANY ($2::uuid[]) AND p.owner_id IS NULL AND p.trash_root IS NULL)
     SELECT DISTINCT found.id FROM (
       SELECT $1::uuid AS id
       UNION ALL SELECT s.user_id FROM page_people s JOIN page_grants g ON g.page_id = s.page_id AND g.user_id = $1 JOIN pages p ON p.id = s.page_id WHERE p.trash_root IS NULL
       UNION ALL SELECT m.user_id FROM group_people mine JOIN group_members m USING (group_id) WHERE mine.user_id = $1
       UNION ALL SELECT created_by FROM open UNION ALL SELECT updated_by FROM open
       UNION ALL SELECT unnest(v.authors) FROM page_versions v JOIN open ON open.id = v.page_id
       UNION ALL SELECT c.author FROM comments c JOIN comment_threads t ON t.id = c.thread_id JOIN open ON open.id = t.page_id
       UNION ALL SELECT c.author FROM row_changes c JOIN open ON open.id = c.page_id
       UNION ALL SELECT one.id::uuid FROM open JOIN database_columns c ON c.database_id = open.parent_id AND c.type = 'person' AND c.deleted_at IS NULL
         CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(open.cells -> c.id::text) = 'array' THEN open.cells -> c.id::text ELSE '[]' END) AS one (id) WHERE one.id ~ '^[0-9a-f-]{36}$'
     ) found JOIN users u ON u.id = found.id`,
    [user.id, [...levels.keys()].filter((id) => levels.get(id))],
  );
  return new Set(rows.map((row) => row.id));
}

/** The people from outside among these, and in these groups. */
export async function outsiders(db: Queryable, people: string[], groups: string[]): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM users WHERE role = 'external' AND (id = ANY ($1::uuid[]) OR id IN (SELECT user_id FROM group_members WHERE group_id = ANY ($2::uuid[])))`, [people, groups]);
  return rows.map((row) => row.id);
}
/** The people from outside who can open what follows the rule of this page. */
export async function grantedOutside(db: Queryable, rulePage: string | undefined): Promise<string[]> {
  if (!rulePage) return [];
  return (await db.query<{ id: string }>(`SELECT u.id FROM page_grants g JOIN users u ON u.id = g.user_id WHERE g.page_id = $1 AND u.role = 'external' AND u.disabled_at IS NULL`, [rulePage])).rows.map((row) => row.id);
}
export const openToOutside = async (db: Queryable, rulePage: string | undefined): Promise<boolean> => (await grantedOutside(db, rulePage)).length > 0;
/** Letting people from outside at something they could not open before is a permission of its own. */
export async function requireForOutsiders(db: Queryable, user: User, before: string[], after: string[]): Promise<void> {
  if (after.every((id) => before.includes(id)) || await may(db, user, 'people.outside')) return;
  throw new HttpError(403, 'You do not have permission to share with people from outside.');
}

/** Someone with something in Personal cannot become a person from outside, because they could not get at it any more. */
export async function requireNoPersonal(db: Queryable, id: string): Promise<void> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM pages WHERE owner_id = $1 AND NOT work UNION ALL
     SELECT 1 FROM vaults v WHERE v.user_id = $1 AND (EXISTS (SELECT 1 FROM vault_entries WHERE vault_id = v.id) OR EXISTS (SELECT 1 FROM files WHERE vault_id = v.id)) LIMIT 1`, [id]);
  if (rowCount) throw new HttpError(409, 'This person still has something in Personal, which people from outside do not have. Ask them to move it to My work or delete it first, also from the trash.');
  await db.query('DELETE FROM vaults WHERE user_id = $1', [id]);
}
export const refuseOutside = (user: User): void => { if (isOutside(user)) throw new HttpError(403, 'Accounts for people from outside have no Personal space. Use My work instead.'); };

/** Turns off an account, in a way that leaves no way back in. */
export async function turnOff(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query('UPDATE users SET disabled_at = now() WHERE id = $1 AND disabled_at IS NULL', [id]);
  await db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
  await db.query('DELETE FROM links WHERE user_id = $1 OR created_by = $1', [id]);
  return Boolean(rowCount);
}

/** Turns off the accounts whose day has come, and tells admins about those that end soon. */
export async function endAccounts(pool: pg.Pool, realtime: Realtime): Promise<void> {
  const due = `role = 'external' AND disabled_at IS NULL AND (ends_at <= now() OR (NOT end_told AND ends_at <= now() + make_interval(days => ${WARN_DAYS})))`;
  if (!(await pool.query(`SELECT 1 FROM users WHERE ${due} LIMIT 1`)).rowCount) return;
  const ended = await transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ACCOUNTS]);
    const { rows } = await db.query<{ id: string; over: boolean; until: Date; pages: number }>(
      `SELECT id, ends_at <= now() AS over, ends_at AS until, (SELECT count(*)::int FROM pages p WHERE p.owner_id = users.id AND p.work AND p.kind <> 'synced') AS pages FROM users WHERE ${due} FOR UPDATE`);
    const admins = await adminsWho(db, 'people.manage');
    for (const { id, over, until, pages } of rows) {
      if (over) {
        await turnOff(db, id);
        await record(db, 'turned-off', { actor: null, target: id, detail: { ended: true } });
      }
      await db.query('UPDATE users SET end_told = true WHERE id = $1', [id]);
      await sendNotices(db, realtime, admins.map((userId) => ({ userId, kind: over ? 'account-ended' as const : 'account-ending' as const, actor: id, detail: over ? { pages } : { until: until.toISOString() } })));
    }
    return rows.some((row) => row.over);
  });
  if (!ended) return;
  await realtime.recheck();
  realtime.announce('members');
}
export function scheduleEnds(pool: pg.Pool, realtime: Realtime): void {
  const run = () => { endAccounts(pool, realtime).catch((error) => console.error('Could not end the accounts that are due:', error)); };
  run();
  setInterval(run, 60_000).unref();
}
