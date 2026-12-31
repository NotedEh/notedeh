// Groups of people, which can hold other groups. Pages are shared with them like with single people (see access.ts), and they can say what people may do (see permissions.ts).
import type pg from 'pg';
import { isPermission, reach, ROLES, type Choices } from '../shared/permissions.ts';
import { record } from './activity.ts';
import { transaction, type Queryable } from './db.ts';
import { outsiders, requireForOutsiders } from './guests.ts';
import { HttpError, isOutside, readJson, text, uuid, type Router } from './http.ts';
import { permissionsOf, requireGroup } from './permissions.ts';
import type { Realtime } from './realtime.ts';

const readName = (value: unknown) => {
  const name = text(value, 'Name', { min: 1, max: 100 });
  // In the matrix, two columns with the same name would be told apart by nothing.
  if (Object.values(ROLES).some(({ one, many }) => [one, many].some((taken) => taken.toLowerCase() === name.toLowerCase()))) throw new HttpError(409, 'There is a “{name}” in every workspace already. Choose another name.', { values: { name } });
  return name;
};
const readIds = (value: unknown, what: 'person' | 'group'): string[] => {
  if (!Array.isArray(value) || value.length > 10_000) throw new HttpError(400, what === 'person' ? 'The list of people is missing.' : 'The list of groups is missing.');
  return [...new Set(value.map((id) => uuid(id, what)))];
};
const named = <T>(change: Promise<T>): Promise<T> => change.catch((error) => { throw error.constraint === 'groups_name' ? new HttpError(409, 'There is a group with that name already.') : error; });

/** Makes these the people of a group, and says who is new and who is no longer in it. */
async function setPeople(db: Queryable, id: string, people: string[]): Promise<{ added: string[]; removed: string[] }> {
  const { rows: removed } = await db.query<{ id: string }>('DELETE FROM group_people WHERE group_id = $1 AND user_id <> ALL ($2::uuid[]) RETURNING user_id AS id', [id, people]);
  const { rows: added } = await db.query<{ id: string }>('INSERT INTO group_people (group_id, user_id) SELECT $1, id FROM users WHERE id = ANY ($2::uuid[]) ON CONFLICT DO NOTHING RETURNING user_id AS id', [id, people]);
  return { added: added.map((person) => person.id), removed: removed.map((person) => person.id) };
}

/** Makes these the groups inside a group. The caller holds the lock, so that two changes at once cannot make a circle. */
async function setInner(db: Queryable, id: string, inner: string[]): Promise<{ in: string[]; out: string[] }> {
  const { rows: links } = await db.query<{ outer: string; inner: string }>('SELECT group_id AS outer, inner_id AS inner FROM group_groups WHERE group_id <> $1', [id]);
  const below = reach(inner, (one) => links.filter((link) => link.outer === one).map((link) => link.inner));
  if (below.has(id)) throw new HttpError(400, 'A group cannot be inside itself, also not through another group.');
  const { rows: out } = await db.query<{ name: string }>('WITH gone AS (DELETE FROM group_groups WHERE group_id = $1 AND inner_id <> ALL ($2::uuid[]) RETURNING inner_id) SELECT name FROM gone JOIN groups ON id = inner_id ORDER BY lower(name)', [id, inner]);
  const { rows: added } = await db.query<{ name: string }>('WITH made AS (INSERT INTO group_groups (group_id, inner_id) SELECT $1, id FROM groups WHERE id = ANY ($2::uuid[]) ON CONFLICT DO NOTHING RETURNING inner_id) SELECT name FROM made JOIN groups ON id = inner_id ORDER BY lower(name)', [id, inner]);
  return { in: added.map((group) => group.name), out: out.map((group) => group.name) };
}
const lockGroups = (db: Queryable) => db.query('LOCK TABLE group_groups IN SHARE ROW EXCLUSIVE MODE');

export function addGroupRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  /** Whoever shares a page needs the names. Who is in a group, and what it can open and do, is for those who can change groups or permissions. */
  router.add('GET', '/api/groups', 'member', async (ctx) => {
    if (isOutside(ctx.user!)) return { groups: [] };
    const own = await permissionsOf(pool, ctx.user!);
    if (!own.has('groups') && !own.has('people.manage')) return { groups: (await pool.query('SELECT id, name FROM groups ORDER BY lower(name)')).rows };
    const { rows } = await pool.query<{ choices: Choices }>(
      `SELECT g.id, g.name, ARRAY(SELECT user_id FROM group_people WHERE group_id = g.id) AS people, ARRAY(SELECT inner_id FROM group_groups WHERE group_id = g.id) AS groups,
              (SELECT coalesce(jsonb_object_agg(permission, choice), '{}') FROM group_permissions WHERE group_id = g.id) AS choices,
              (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'level', s.level) ORDER BY lower(p.title), p.id), '[]')
               FROM page_groups s JOIN pages p ON p.id = s.page_id WHERE s.group_id = g.id AND p.trash_root IS NULL) AS pages
       FROM groups g ORDER BY lower(g.name)`,
    );
    return { groups: rows.map((group) => ({ ...group, choices: Object.fromEntries(Object.entries(group.choices).filter(([permission]) => isPermission(permission))) })) };
  });

  /** Someone in or out of a group can open other pages from now on, in tabs that are open too. */
  const accessChanged = async () => {
    await realtime.recheck();
    realtime.announce();
    // What people may do can be another thing now as well.
    realtime.announce('name');
  };

  router.add('POST', '/api/groups', 'groups', async (ctx) => {
    const body = await readJson(ctx);
    const name = readName(body.name);
    const people = readIds(body.people ?? [], 'person');
    const inner = readIds(body.groups ?? [], 'group');
    return named(transaction(pool, async (db) => {
      await lockGroups(db);
      const { rows: [group] } = await db.query<{ id: string }>('INSERT INTO groups (name) VALUES ($1) RETURNING id', [name]);
      const { added } = await setPeople(db, group.id, people);
      await requireForOutsiders(db, ctx.user!, [], await outsiders(db, people, inner));
      await record(db, 'group-added', { actor: ctx.user!.id, detail: { name, added, in: (await setInner(db, group.id, inner)).in } });
      return group;
    }));
  });

  router.add('PATCH', '/api/groups/:id', 'groups', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    const name = body.name === undefined ? null : readName(body.name);
    const people = body.people === undefined ? null : readIds(body.people, 'person');
    const inner = body.groups === undefined ? null : readIds(body.groups, 'group');
    await named(transaction(pool, async (db) => {
      await lockGroups(db);
      const own = await permissionsOf(db, ctx.user!);
      const { rows: [before] } = await db.query<{ name: string }>('SELECT name FROM groups WHERE id = $1 FOR UPDATE', [id]);
      if (!before) throw new HttpError(404, 'That group no longer exists.');
      const guests = await outsiders(db, [], [id]);
      if (name !== null) await db.query('UPDATE groups SET name = $2 WHERE id = $1', [id, name]);
      const changes = { ...(people ? await setPeople(db, id, people) : { added: [], removed: [] }), ...(inner ? await setInner(db, id, inner) : { in: [], out: [] }) };
      const moved = Object.values(changes).some((list) => list.length > 0);
      // Refused only when something changes, so that a new name can still be saved. The change is undone with it.
      if (moved) {
        await requireGroup(db, ctx.user!, id, own);
        // The group may be on pages already.
        await requireForOutsiders(db, ctx.user!, guests, await outsiders(db, [], [id]));
      }
      const from = name !== null && name !== before.name ? before.name : undefined;
      if (from !== undefined || moved) await record(db, 'group-changed', { actor: ctx.user!.id, detail: { name: name ?? before.name, from, ...changes } });
    }));
    await accessChanged();
  });

  /** Pages that only this group could open stay closed to its people. Admins can still open them. */
  router.add('DELETE', '/api/groups/:id', 'groups', async (ctx) => {
    await transaction(pool, async (db) => {
      const id = uuid(ctx.params.id);
      await lockGroups(db);
      await requireGroup(db, ctx.user!, id, await permissionsOf(db, ctx.user!));
      const { rows: [group] } = await db.query<{ name: string }>('DELETE FROM groups WHERE id = $1 RETURNING name', [id]);
      if (!group) throw new HttpError(404, 'That group no longer exists.');
      await record(db, 'group-removed', { actor: ctx.user!.id, detail: { name: group.name } });
    });
    await accessChanged();
  });
}
