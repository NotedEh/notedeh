// Who may do what in the workspace. What counts is in shared/permissions.ts; this reads it for one person, and changes it.
import type pg from 'pg';
import { ALL, canAllow, decide, isChoice, isOpenRole, isPermission, PERMISSIONS, roleChoice, type Choices, type OpenRole, type Permission, type Role } from '../shared/permissions.ts';
import { record } from './activity.ts';
import { transaction, type Queryable } from './db.ts';
import { HttpError, readJson, uuid, type Router, type User } from './http.ts';
import type { Realtime } from './realtime.ts';

type Someone = Pick<User, 'id' | 'role'>;

export async function permissionsOf(db: Queryable, { id, role }: Someone): Promise<Set<Permission>> {
  if (role === 'super') return new Set(ALL);
  const { rows } = await db.query<{ group: string | null; permission: string; choice: string }>(
    `WITH RECURSIVE mine AS (
       SELECT group_id AS id FROM group_people WHERE user_id = $1
       UNION SELECT g.group_id FROM group_groups g JOIN mine ON g.inner_id = mine.id
     )
     SELECT p.group_id AS "group", p.permission, p.choice FROM group_permissions p JOIN mine ON mine.id = p.group_id
     UNION ALL SELECT NULL, permission, choice FROM role_permissions WHERE role = $2`,
    [id, role],
  );
  const [changed, groups] = [{} as Choices, new Map<string, Choices>()];
  for (const { group, permission, choice } of rows) {
    // An older version may have had more of them.
    if (!isPermission(permission) || !isChoice(choice)) continue;
    if (group === null) changed[permission] = choice;
    else groups.set(group, { ...groups.get(group), [permission]: choice });
  }
  const said = [...groups].map(([name, choices]) => ({ name, choices }));
  return new Set(ALL.filter((permission) => decide(role, changed, said, permission).may));
}

export const may = async (db: Queryable, user: Someone, permission: Permission): Promise<boolean> => (await permissionsOf(db, user)).has(permission);

export async function requirePermission(db: Queryable, user: Someone, permission: Permission, message: string): Promise<void> {
  if (!(await may(db, user, permission))) throw new HttpError(403, message);
}

/** Everyone who may do this, to send them news about it. Others are left out: it is only used for what admins do. */
export async function adminsWho(db: Queryable, permission: Permission): Promise<string[]> {
  const { rows } = await db.query<Someone>(`SELECT id, role FROM users WHERE role IN ('super', 'admin') AND disabled_at IS NULL`);
  const found: string[] = [];
  for (const admin of rows) if (await may(db, admin, permission)) found.push(admin.id);
  return found;
}

export const MORE = 'This person may do more than you, so only a super admin can change their account.';

// --- Nobody gets, or gives, more than they have ---

/** Whether this person has everything that comes with a role. Only a super admin can make another one. */
export async function covers(db: Queryable, actor: Someone, role: Role): Promise<boolean> {
  if (actor.role === 'super') return true;
  if (role === 'super') return false;
  const own = await permissionsOf(db, actor);
  if (role === 'member' || role === 'external') return true;
  const { rows } = await db.query<{ permission: string; choice: string }>('SELECT permission, choice FROM role_permissions WHERE role = $1', [role]);
  const changed: Choices = Object.fromEntries(rows.filter((row) => isPermission(row.permission) && isChoice(row.choice)).map((row) => [row.permission, row.choice]));
  return ALL.every((permission) => roleChoice(role, permission, changed) !== 'allow' || !canAllow(role, permission) || own.has(permission));
}

/** Whether this person can change the account of another. With a new password for someone who may do more, they could sign in as them. */
export async function outranks(db: Queryable, actor: Someone, target: Someone): Promise<boolean> {
  if (actor.role === 'super' || actor.id === target.id) return true;
  if (target.role === 'super') return false;
  const own = await permissionsOf(db, actor);
  return [...await permissionsOf(db, target)].every((permission) => own.has(permission));
}

/**
 * Stops someone who changes who is in a group that allows or blocks something they may not do themselves. Otherwise they
 * could add themselves to one that allows more, or leave one that blocks something. What the groups around it say counts for it too.
 * `own` is what they may do before the change, because the change itself can add to that.
 */
export async function requireGroup(db: Queryable, actor: Someone, groupId: string, own: Set<Permission>): Promise<void> {
  if (actor.role === 'super') return;
  const { rows } = await db.query<{ permission: string }>(
    `WITH RECURSIVE up AS (SELECT $1::uuid AS id UNION SELECT g.group_id FROM group_groups g JOIN up ON g.inner_id = up.id)
     SELECT DISTINCT p.permission FROM group_permissions p JOIN up ON up.id = p.group_id`,
    [groupId],
  );
  const missing = rows.map((row) => row.permission).filter(isPermission).filter((permission) => !own.has(permission));
  if (missing.length > 0) throw new HttpError(403, 'Only a super admin can change this group, because it decides about something that you may not do yourself, such as: {what}.', { values: { what: { text: PERMISSIONS[missing[0]].label } } });
}

// --- The matrix ---

const readChoices = (value: unknown, who: OpenRole | 'group'): Map<Permission, 'allow' | 'none' | 'block'> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'The permissions are not valid.');
  return new Map(Object.entries(value).map(([permission, choice]) => {
    if (!isPermission(permission) || !isChoice(choice)) throw new HttpError(400, 'That permission does not exist.');
    if (PERMISSIONS[permission].fixed || (choice === 'allow' && !canAllow(who, permission))) throw new HttpError(400, who === 'external' ? '“{what}” is not for people from outside.' : who === 'member' ? '“{what}” is not for members.' : '“{what}” is only for super admins.', { values: { what: { text: PERMISSIONS[permission].label } } });
    return [permission, choice];
  }));
};

export function addPermissionRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  /** What the roles say. What groups say comes with the groups. */
  router.add('GET', '/api/permissions', ['groups', 'people.manage', 'permissions'], async () => {
    const { rows } = await pool.query<{ role: OpenRole; permission: string; choice: string }>('SELECT role, permission, choice FROM role_permissions');
    const roles: Record<OpenRole, Choices> = { admin: {}, member: {}, external: {} };
    for (const { role, permission, choice } of rows) if (isPermission(permission) && isChoice(choice)) roles[role][permission] = choice;
    return { roles };
  });

  /** Changes what is named: `roles` by name and `groups` by id, each with what they say about a permission. */
  router.add('PATCH', '/api/permissions', 'permissions', async (ctx) => {
    const body = await readJson(ctx);
    const part = (value: unknown): [string, unknown][] => {
      if (value === undefined) return [];
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'The permissions are not valid.');
      return Object.entries(value);
    };
    const roles = part(body.roles).map(([role, choices]) => {
      if (!isOpenRole(role)) throw new HttpError(400, 'What super admins may do cannot be changed.');
      return [role, readChoices(choices, role)] as const;
    });
    const groups = part(body.groups).map(([id, choices]) => [uuid(id, 'group'), readChoices(choices, 'group')] as const);
    await transaction(pool, async (db) => {
      const changes: { who: string; permission: Permission; choice: string }[] = [];
      for (const [role, choices] of roles) for (const [permission, choice] of choices) {
        await db.query('INSERT INTO role_permissions (role, permission, choice) VALUES ($1, $2, $3) ON CONFLICT (role, permission) DO UPDATE SET choice = excluded.choice', [role, permission, choice]);
        changes.push({ who: role, permission, choice });
      }
      for (const [id, choices] of groups) {
        const { rows: [group] } = await db.query<{ name: string }>('SELECT name FROM groups WHERE id = $1 FOR UPDATE', [id]);
        if (!group) throw new HttpError(404, 'That group no longer exists.');
        for (const [permission, choice] of choices) {
          if (choice === 'none') await db.query('DELETE FROM group_permissions WHERE group_id = $1 AND permission = $2', [id, permission]);
          else await db.query('INSERT INTO group_permissions (group_id, permission, choice) VALUES ($1, $2, $3) ON CONFLICT (group_id, permission) DO UPDATE SET choice = excluded.choice', [id, permission, choice]);
          changes.push({ who: group.name, permission, choice });
        }
      }
      if (changes.length > 0) await record(db, 'permissions-changed', { actor: ctx.user!.id, detail: { changes } });
    });
    // Every open tab asks again what its person may do.
    realtime.announce('name');
  });
}
