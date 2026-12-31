// Who may do what: roles, groups inside groups, and what happens when someone tries to get more.  Runs against a throwaway database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_permissions_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-permissions-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
/** Ada is the super admin and Fay an admin. Hana, Ines and Bo are members. */
let ada = '', fay = '', hana = '', ines = '', bo = '';
let ids: Record<string, string> = {};
const PASSWORD = 'correct horse battery';

async function call(method: string, path: string, cookie: string, json?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any; cookie: string }> {
  const raw = json instanceof Blob;
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': raw ? 'application/octet-stream' : 'application/json' }), ...headers }, body: json === undefined ? undefined : raw ? json : JSON.stringify(json) });
  const text = await response.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* a file */ }
  return { status: response.status, body, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };
const make = async (title: string, more: object, cookie: string) => (await ok('POST', '/api/pages', cookie, { title, ...more })).page.id as string;
const invited = async (name: string) => {
  const { path } = await ok('POST', '/api/invites', ada, { role: 'member' });
  return (await call('POST', `/api/links/${path.split('/').pop()}`, '', { name, email: `${name.toLowerCase().replace(/\W/g, '')}@example.com`, password: PASSWORD })).cookie;
};

before(async () => {
  await root.connect();
  await root.query(`CREATE DATABASE ${name}`);
  const owner = createPool(url.replace(/\/[^/]*$/, `/${name}`));
  await migrate(owner);
  pool = await dailyPool(owner);
  await owner.end();
  let code = '';
  const log = console.log;
  console.log = (...args: unknown[]) => { code = /setup\/([\w-]+)/.exec(args.join(' '))?.[1] ?? code; };
  app = await createApp(pool);
  console.log = log;
  await new Promise<void>((resolve) => { app.server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  ada = (await call('POST', '/api/setup', '', { code, workspace: 'Test', name: 'Ada', email: 'ada@example.com', password: PASSWORD })).cookie;
  hana = await invited('Hana');
  ines = await invited('Ines');
  bo = await invited('Bo');
  fay = await invited('Fay');
  for (const [person, cookie] of Object.entries({ ada, hana, ines, bo, fay })) ids[person] = (await ok('GET', '/api/me', cookie)).user.id;
  await ok('PATCH', `/api/members/${ids.fay}`, ada, { role: 'admin' });
});
after(async () => {
  app?.server.close();
  await app?.realtime.close();
  app?.server.closeAllConnections();
  await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

const { decide, reach, ALL } = await import('../shared/permissions.ts');
const mayOf = async (cookie: string) => new Set<string>((await ok('GET', '/api/me', cookie)).user.can);
const group = async (name: string, more: object = {}) => (await ok('POST', '/api/groups', ada, { name, ...more })).id as string;
const permit = (body: object, cookie = ada) => call('PATCH', '/api/permissions', cookie, body);
const refused = async (code: number, ...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, code, `${args[0]} ${args[1]} ${JSON.stringify(args[3])}: ${JSON.stringify(reply.body)}`); return reply.body.error as string; };

test('one block beats every allow, and without an allow the answer is no', () => {
  const says = (name: string, choice: 'allow' | 'none' | 'block') => ({ name, choices: { import: choice } });
  assert.deepEqual(decide('member', {}, [], 'import'), { may: false, allowedBy: [], blockedBy: [] });
  assert.deepEqual(decide('member', {}, [says('A', 'allow'), says('B', 'none')], 'import'), { may: true, allowedBy: ['A'], blockedBy: [] });
  assert.deepEqual(decide('admin', {}, [says('A', 'allow'), says('B', 'block')], 'import'), { may: false, allowedBy: ['Admins', 'A'], blockedBy: ['B'] });
  assert.equal(decide('admin', { import: 'none' }, [], 'import').may, false);
  assert.equal(decide('admin', { import: 'block' }, [says('A', 'allow')], 'import').may, false);
  // What only admins can have does nothing for a member, whatever a group says. And nothing takes away from a super admin.
  assert.equal(decide('member', {}, [{ name: 'A', choices: { 'people.manage': 'allow' } }], 'people.manage').may, false);
  assert.equal(decide('admin', { permissions: 'allow' }, [], 'permissions').may, false);
  for (const permission of ALL) assert.equal(decide('super', { [permission]: 'block' }, [{ name: 'A', choices: { [permission]: 'block' } }], permission).may, true);
  const circle: Record<string, string[]> = { a: ['b'], b: ['c'], c: ['a'] };
  assert.deepEqual([...reach(['a'], (id) => circle[id])], ['a', 'b', 'c']);
});

test('from the start: everything, all but the setup of the workspace, or the pages', async () => {
  assert.deepEqual([...await mayOf(ada)], ALL);
  const admin = await mayOf(fay);
  assert.deepEqual(ALL.filter((permission) => !admin.has(permission)), ['settings.general', 'settings.sign-in', 'settings.notifications', 'settings.personal', 'settings.files', 'settings.backups', 'permissions']);
  assert.deepEqual([...await mayOf(bo)], ['pages.top', 'pages.share', 'pages.trash', 'comments', 'offline']);
});

test('each setting takes its own permission, and nobody sees the others', async () => {
  const own: Record<string, object> = {
    'settings.general': { workspace: 'Test' }, 'settings.sign-in': { google: null }, 'settings.notifications': { mail: null }, 'settings.personal': { personalMb: 40 },
    'settings.files': { linkPreviews: false }, 'settings.backups': { backupKeep: 3 }, 'links.all': { externalLinks: 'on' },
  };
  for (const body of [{ slack: null }, { discord: null }, { address: '' }, { personalSpaces: false }, { uploadMb: 10 }, { importMb: 10 }, { backupHours: 5 }, { activityDays: 30 }]) await refused(403, 'PATCH', '/api/settings', fay, body);
  await ok('PATCH', '/api/settings', fay, { externalLinks: 'on' });
  assert.deepEqual((({ values, google, mail, chats, address }) => ({ values, google, mail, chats, address }))(await ok('GET', '/api/settings', fay)), { values: { externalLinks: 'on' }, google: null, mail: null, chats: null, address: null });
  await ok('PATCH', '/api/permissions', ada, { roles: { admin: { 'links.all': 'none' } } });
  assert.deepEqual((await ok('GET', '/api/settings', fay)).values, {});
  await refused(403, 'GET', '/api/settings', bo);
  for (const [permission, body] of Object.entries(own)) {
    await ok('PATCH', '/api/permissions', ada, { roles: { admin: { [permission]: 'allow' } } });
    for (const [other, change] of Object.entries(own)) if (other !== permission) await refused(403, 'PATCH', '/api/settings', fay, change);
    // Not together with one that they do have, either.
    await refused(403, 'PATCH', '/api/settings', fay, { ...body, ...(permission === 'settings.files' ? own['settings.backups'] : own['settings.files']) });
    assert.notEqual((await call('PATCH', '/api/settings', fay, body)).status, 403, permission);
    await ok('PATCH', '/api/permissions', ada, { roles: { admin: { [permission]: 'none' } } });
  }
  await ok('PATCH', '/api/permissions', ada, { roles: { admin: { 'links.all': 'allow' } } });
});

test('groups go inside groups, never in a circle', async () => {
  const [a, b, c] = [await group('Office'), await group('Sales'), await group('Interns', { people: [ids.bo] })];
  await ok('PATCH', `/api/groups/${a}`, ada, { groups: [b] });
  await ok('PATCH', `/api/groups/${b}`, ada, { groups: [c] });
  for (const [outer, inner] of [[a, a], [b, a], [c, a], [c, b]]) assert.match(await refused(400, 'PATCH', `/api/groups/${outer}`, ada, { groups: [inner] }), /inside itself/);
  // Two changes at once that make a circle only together.
  const [d, e] = [await group('D'), await group('E')];
  for (let i = 0; i < 5; i++) {
    const both = await Promise.all([call('PATCH', `/api/groups/${d}`, ada, { groups: [e] }), call('PATCH', `/api/groups/${e}`, ada, { groups: [d] })]);
    assert.deepEqual(both.map((reply) => reply.status).sort(), [200, 400]);
    for (const id of [d, e]) await ok('PATCH', `/api/groups/${id}`, ada, { groups: [] });
  }
  for (const name of ['Admins', 'super admin', 'MEMBERS']) await refused(409, 'POST', '/api/groups', ada, { name });

  // Bo is only in the innermost one. A page that is shared with the outermost one opens for them, and closes when the chain breaks.
  const page = await make('For the office', {}, ada);
  await ok('PUT', `/api/pages/${page}/access`, ada, { everyone: 'none', people: [], groups: [{ id: a, level: 'edit' }] });
  assert.equal((await call('PATCH', `/api/pages/${page}`, bo, { title: 'For the office!' })).status, 200);
  assert.equal((await call('GET', `/api/pages/${page}`, hana)).status, 404);
  // Less through one group than another: the least counts.
  await ok('PUT', `/api/pages/${page}/access`, ada, { everyone: 'none', people: [], groups: [{ id: a, level: 'edit' }, { id: c, level: 'view' }] });
  assert.equal((await call('PATCH', `/api/pages/${page}`, bo, { title: 'No' })).status, 403);
  await ok('PATCH', `/api/groups/${b}`, ada, { groups: [] });
  assert.equal((await call('GET', `/api/pages/${page}`, bo)).status, 200);
  await ok('PUT', `/api/pages/${page}/access`, ada, { everyone: 'none', people: [], groups: [{ id: a, level: 'edit' }] });
  assert.equal((await call('GET', `/api/pages/${page}`, bo)).status, 404);

  // The same for what they may do.
  await ok('PATCH', `/api/groups/${b}`, ada, { groups: [c] });
  await ok('PATCH', '/api/permissions', ada, { groups: { [a]: { import: 'allow' } } });
  assert.ok((await mayOf(bo)).has('import'));
  await ok('PATCH', '/api/permissions', ada, { groups: { [b]: { import: 'block' } } });
  assert.ok(!(await mayOf(bo)).has('import'));
  const { groups } = await ok('GET', '/api/groups', ada);
  const office = groups.find((one: { id: string }) => one.id === a);
  assert.deepEqual([office.groups, office.choices], [[b], { import: 'allow' }]);
  // Without the group in between, the chain ends.
  await ok('DELETE', `/api/groups/${b}`, ada);
  assert.ok(!(await mayOf(bo)).has('import'));
  assert.deepEqual((await ok('GET', '/api/groups', bo)).groups[0] && Object.keys((await ok('GET', '/api/groups', bo)).groups[0]), ['id', 'name']);
});

test('what members may do on pages can be taken away', async () => {
  const quiet = await group('Quiet', { people: [ids.bo] });
  const page = await make('Of Bo', {}, bo);
  const inside = await make('Inside', { parentId: page }, bo);
  await ok('POST', `/api/pages/${page}/comments`, bo, { body: 'Before', quote: '' });
  await ok('PATCH', '/api/permissions', ada, { groups: { [quiet]: { 'pages.top': 'block', 'pages.share': 'block', 'pages.trash': 'block', comments: 'block' } } });
  await refused(403, 'POST', '/api/pages', bo, { title: 'Top' });
  await refused(403, 'POST', `/api/pages/${inside}/move`, bo, { parentId: null });
  await refused(403, 'PUT', `/api/pages/${page}/access`, bo, { everyone: 'none', people: [], groups: [] });
  await refused(403, 'DELETE', `/api/pages/${inside}`, bo);
  // Not around it either: out of the workspace, and then away.
  await refused(403, 'POST', `/api/pages/${inside}/move`, bo, { parentId: null, space: 'work' });
  await refused(403, 'POST', `/api/pages/${page}/comments`, bo, { body: 'After', quote: '' });
  await make('Still fine', { parentId: page }, bo);
  // An admin can be stopped as well. What admins can open stays the same.
  await ok('PATCH', '/api/permissions', ada, { roles: { admin: { 'pages.share': 'block' } } });
  await refused(403, 'PUT', `/api/pages/${page}/access`, fay, { everyone: 'none', people: [], groups: [] });
  assert.equal((await call('GET', `/api/pages/${page}`, fay)).status, 200);
  await ok('PATCH', '/api/permissions', ada, { roles: { admin: { 'pages.share': 'allow' } } });
  // Their own pages stay theirs.
  const work = await make('Work', { space: 'work' }, bo);
  await ok('DELETE', `/api/pages/${work}`, bo);
  await ok('DELETE', `/api/groups/${quiet}`, ada);
  await ok('DELETE', `/api/pages/${inside}`, bo);
});

test('only super admins change permissions, and some cannot be given at all', async () => {
  for (const cookie of [fay, bo]) await refused(403, 'PATCH', '/api/permissions', cookie, { roles: { admin: { 'settings.general': 'allow' } } });
  await refused(403, 'GET', '/api/permissions', bo);
  const some = await group('Some');
  for (const body of [
    { roles: { super: { import: 'block' } } }, { roles: { owner: { import: 'allow' } } }, { roles: { admin: { permissions: 'allow' } } }, { groups: { [some]: { permissions: 'allow' } } }, { roles: { member: { 'people.manage': 'allow' } } },
    { roles: { admin: { nonsense: 'allow' } } }, { roles: { admin: { import: 'yes' } } }, { roles: { admin: { constructor: 'allow' } } }, { roles: [] }, { roles: { admin: null } }, { groups: { nonsense: { import: 'allow' } } },
  ]) assert.equal((await permit(body)).status, 400, JSON.stringify(body));
  assert.equal((await permit({ groups: { [randomUUID()]: { import: 'allow' } } })).status, 404);
  // Nothing of a change stays when a part of it is refused.
  assert.equal((await permit({ roles: { member: { import: 'allow' } }, groups: { [randomUUID()]: { import: 'allow' } } })).status, 404);
  assert.ok(!(await mayOf(bo)).has('import'));
  await ok('PATCH', '/api/permissions', ada, { roles: { member: { import: 'allow' } } });
  assert.ok((await mayOf(bo)).has('import'));
  await ok('PATCH', '/api/permissions', ada, { roles: { member: { import: 'none' } } });
  const [entry] = (await ok('GET', '/api/activity?group=people', ada)).entries;
  assert.deepEqual([entry.kind, entry.detail.changes], ['permissions-changed', [{ who: 'member', permission: 'import', choice: 'none' }]]);
  // Super admins keep everything, also inside a group that blocks it.
  await group('Nothing', { people: [ids.ada] }).then((id) => ok('PATCH', '/api/permissions', ada, { groups: { [id]: Object.fromEntries(ALL.filter((one) => one !== 'permissions').map((one) => [one, 'block'])) } }));
  assert.equal((await mayOf(ada)).size, ALL.length);
});

test('an admin cannot get more than they have', async () => {
  const strong = await group('Strong');
  const around = await group('Around', { groups: [strong] });
  const held = await group('Held back', { people: [ids.fay] });
  await ok('PATCH', '/api/permissions', ada, { groups: { [around]: { 'settings.general': 'allow' }, [held]: { activity: 'block' } } });
  // Into a group that allows more, through a group of their own, or out of one that blocks something.
  for (const id of [strong, around]) assert.match(await refused(403, 'PATCH', `/api/groups/${id}`, fay, { people: [ids.fay] }), /Name and address/);
  const mine = (await ok('POST', '/api/groups', fay, { name: 'Mine', people: [ids.fay] })).id;
  for (const id of [strong, around]) await refused(403, 'PATCH', `/api/groups/${id}`, fay, { groups: [mine] });
  await refused(403, 'PATCH', `/api/groups/${held}`, fay, { people: [] });
  await refused(403, 'DELETE', `/api/groups/${held}`, fay);
  assert.deepEqual([(await mayOf(fay)).has('settings.general'), (await mayOf(fay)).has('activity')], [false, false]);
  // Its name is not a secret or a right.
  await ok('PATCH', `/api/groups/${held}`, fay, { name: 'Held', people: [ids.fay] });
  await ok('PATCH', `/api/groups/${mine}`, fay, { people: [ids.fay, ids.bo] });

  // A super admin's account, or making one.
  for (const [method, path, body] of [
    ['POST', `/api/members/${ids.ada}/reset`, {}], ['PATCH', `/api/members/${ids.ada}`, { disabled: true }], ['PATCH', `/api/members/${ids.ada}`, { role: 'member' }],
    ['PATCH', `/api/members/${ids.fay}`, { role: 'super' }], ['PATCH', `/api/members/${ids.bo}`, { role: 'super' }], ['POST', '/api/invites', { role: 'super' }],
    // Admins may see the activity, and Fay may not: a second account would.
    ['POST', '/api/invites', { role: 'admin' }], ['PATCH', `/api/members/${ids.bo}`, { role: 'admin' }],
  ] as const) await refused(403, method, path, fay, body);
  await refused(400, 'PATCH', `/api/members/${ids.bo}`, ada, { role: 'owner' });
  await ok('POST', '/api/invites', fay, { role: 'member' });
  await ok('POST', `/api/members/${ids.bo}/reset`, fay, {});
  await ok('DELETE', `/api/groups/${held}`, ada);

  // Another admin who may do more is out of reach as well.
  await ok('PATCH', `/api/members/${ids.ines}`, ada, { role: 'admin' });
  await ok('POST', `/api/members/${ids.ines}/reset`, fay, {});
  await ok('PATCH', `/api/groups/${strong}`, ada, { people: [ids.ines] });
  await refused(403, 'POST', `/api/members/${ids.ines}/reset`, fay, {});
  await refused(403, 'PATCH', `/api/members/${ids.ines}`, fay, { disabled: true });
  // Ines has it from a group, so Ines can also hand it on.
  await ok('PATCH', `/api/groups/${strong}`, ines, { people: [ids.ines] });
  await ok('PATCH', `/api/members/${ids.ines}`, ada, { role: 'member' });
  assert.ok(!(await mayOf(ines)).has('settings.general'), 'a member gets nothing from it');
});

test('someone who may only invite makes members, and sees only their own invites', async () => {
  await ok('PATCH', '/api/permissions', ada, { roles: { member: { 'people.invite': 'allow' } } });
  await ok('POST', '/api/invites', ada, { role: 'member', note: 'From Ada' });
  const { path } = await ok('POST', '/api/invites', hana, { role: 'member', note: 'From Hana' });
  await refused(403, 'POST', '/api/invites', hana, { role: 'admin' });
  const seen = await ok('GET', '/api/members', hana);
  assert.ok(seen.members.every((member: object) => !('email' in member) && !('role' in member)));
  assert.deepEqual([seen.invites.map((invite: { note: string }) => invite.note)], [['From Hana']]);
  const other = (await ok('GET', '/api/members', ada)).invites.find((invite: { note: string }) => invite.note === 'From Ada');
  await ok('DELETE', `/api/invites/${other.id}`, hana);
  assert.ok((await ok('GET', '/api/members', ada)).invites.some((invite: { id: string }) => invite.id === other.id), 'nothing happens to the one of someone else');
  // Once they may not invite any more, a link of theirs does not work either.
  await ok('PATCH', '/api/permissions', ada, { roles: { member: { 'people.invite': 'none' } } });
  assert.equal((await call('GET', `/api/links/${path.split('/').pop()}`, '')).status, 404);
  assert.deepEqual((await ok('GET', '/api/members', hana)).invites, []);
});

test('there is always a super admin', async () => {
  await refused(409, 'PATCH', `/api/members/${ids.ada}`, ada, { role: 'admin' });
  await ok('PATCH', `/api/members/${ids.hana}`, ada, { role: 'super' });
  assert.equal((await mayOf(hana)).size, ALL.length);
  // Both step down at the same moment.
  const both = await Promise.all([call('PATCH', `/api/members/${ids.ada}`, ada, { role: 'admin' }), call('PATCH', `/api/members/${ids.hana}`, hana, { role: 'admin' })]);
  assert.deepEqual(both.map((reply) => reply.status).sort(), [200, 409]);
  await pool.query("UPDATE users SET role = 'super' WHERE id = $1", [ids.ada]);
});
