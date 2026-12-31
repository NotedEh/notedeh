// People from outside the team: what they can open, whom they see, what they may do, and when their account ends.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_guests_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-guests-'));
Object.assign(process.env, { DATA_DIR: dataDir, BACKUP_DIR: path.join(dataDir, 'backups'), WEB_DIR: 'web/public' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { endAccounts } = await import('../server/guests.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
/** Ada runs the place, Bo and Cy work there. Eve and Finn are from outside. */
let ada = '', bo = '', cy = '', eve = '', finn = '';
const ids: Record<string, string> = {};
const PASSWORD = 'correct horse battery';
const DAY = 24 * 60 * 60_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': 'application/json' }) }, body: json === undefined ? undefined : JSON.stringify(json) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };
const refused = async (status: number, ...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, status, `${args[0]} ${args[1]}: ${reply.status} ${JSON.stringify(reply.body)}`); return reply.body; };
const make = async (title: string, more: object, cookie: string) => (await ok('POST', '/api/pages', cookie, { title, ...more })).page.id as string;
const join = async (name: string, invite: object, by = ada) => {
  const { path } = await ok('POST', '/api/invites', by, invite);
  const { cookie } = await call('POST', `/api/links/${path.split('/').pop()}`, '', { name, email: `${name.toLowerCase()}@example.com`, password: PASSWORD });
  ids[name] = (await ok('GET', '/api/me', cookie)).user.id;
  return cookie;
};
const signIn = (name: string) => call('POST', '/api/login', '', { email: `${name.toLowerCase()}@example.com`, password: PASSWORD });
const share = (page: string, cookie: string, people: [string, 'edit' | 'view'][], everyone = 'none', groups: object[] = []) => call('PUT', `/api/pages/${page}/access`, cookie, { everyone, people: people.map(([name, level]) => ({ id: ids[name], level })), groups });
const sees = async (page: string, cookie: string) => (await call('GET', `/api/pages/${page}`, cookie)).status === 200;
const names = async (cookie: string) => (await ok('GET', '/api/members', cookie)).members.map((member: { name: string }) => member.name);
const news = async (cookie: string) => (await ok('GET', '/api/notifications', cookie)).notifications as { kind: string; actor: string; detail: { until?: string; pages?: number } }[];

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
  ids.Ada = (await ok('GET', '/api/me', ada)).user.id;
  bo = await join('Bo', { role: 'member' });
  cy = await join('Cy', { role: 'member' });
  eve = await join('Eve', { role: 'external', endsAt: inDays(30) });
  finn = await join('Finn', { role: 'external' });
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

test('they open what is shared with them by name or through a group, and nothing else', async () => {
  const open = await make('For everyone', {}, bo);
  const project = await make('Project', {}, bo), inside = await make('Inside', { parentId: project }, bo), team = await make('Team only', { parentId: project }, bo);
  assert.deepEqual((await ok('GET', '/api/pages', eve)).pages, []);
  await share(project, ada, [['Eve', 'view']], 'edit');
  // A page inside with a rule of its own is not theirs because "everyone" can open it.
  await share(team, ada, [], 'edit');
  assert.deepEqual(await Promise.all([open, project, inside, team].map((page) => sees(page, eve))), [false, true, true, false]);
  assert.deepEqual((await ok('GET', '/api/pages', eve)).pages.map((page: { title: string; level: string }) => `${page.title} ${page.level}`).sort(), ['Inside view', 'Project view']);
  assert.deepEqual((await ok('GET', '/api/search?q=everyone', eve)).results, []);
  await refused(403, 'PATCH', `/api/pages/${inside}`, eve, { title: 'Mine now' });
  assert.equal((await ok('GET', `/api/pages/${inside}`, bo)).page.outside, true);
  assert.equal((await ok('GET', `/api/pages/${team}`, bo)).page.outside, false);
  assert.equal((await ok('GET', `/api/pages/${inside}`, eve)).page.outside, false);

  const { id: group } = await ok('POST', '/api/groups', ada, { name: 'Builders', people: [ids.Bo, ids.Finn] });
  assert.equal(await sees(project, finn), false);
  await share(project, ada, [['Eve', 'view']], 'edit', [{ id: group, level: 'edit' }]);
  assert.equal(await sees(inside, finn), true);
  await ok('PATCH', `/api/pages/${inside}`, finn, { title: 'By Finn' });
  // Out of the group, and it is gone.
  await ok('PATCH', `/api/groups/${group}`, ada, { people: [ids.Bo] });
  assert.equal(await sees(inside, finn), false);
  await ok('DELETE', `/api/groups/${group}`, ada);
});

test('they only see the people they work with, by name', async () => {
  const page = await make('Together', {}, bo);
  await share(page, ada, [['Bo', 'edit'], ['Finn', 'edit']]);
  assert.deepEqual(await names(finn), ['Bo', 'Finn']);
  assert.ok(!JSON.stringify(await ok('GET', '/api/members', finn)).includes('@'));
  await refused(404, 'GET', `/api/people/${ids.Cy}`, finn);
  const { person } = await ok('GET', `/api/people/${ids.Bo}`, finn);
  assert.deepEqual([person.name, person.email, person.timezone], ['Bo', '', '']);
  assert.equal((await ok('GET', `/api/people/${ids.Finn}`, finn)).person.email, 'finn@example.com');
  assert.deepEqual((await ok('GET', '/api/groups', finn)).groups, []);
  const access = await ok('GET', `/api/pages/${page}/access`, finn);
  assert.deepEqual([access.canManage, access.people, access.groups], [false, [], []]);
  // Someone who writes a comment there is someone they work with.
  await ok('POST', `/api/pages/${page}/comments`, ada, { body: 'Welcome', quote: '' });
  assert.deepEqual(await names(finn), ['Ada', 'Bo', 'Finn']);
  // A group on the page does not tell who is in it. One that they are in does.
  const { id: closed } = await ok('POST', '/api/groups', ada, { name: 'Board', people: [ids.Cy] });
  await share(page, ada, [['Bo', 'edit'], ['Finn', 'edit']], 'none', [{ id: closed, level: 'view' }]);
  assert.ok(!(await names(finn)).includes('Cy'));
  const { id: shared } = await ok('POST', '/api/groups', ada, { name: 'Crew', people: [ids.Cy, ids.Finn] });
  assert.ok((await names(finn)).includes('Cy'));
  for (const id of [closed, shared]) await ok('DELETE', `/api/groups/${id}`, ada);
  // Everyone else sees that they are from outside.
  const { members } = await ok('GET', '/api/members', bo);
  assert.deepEqual(members.filter((member: { external: boolean }) => member.external).map((member: { name: string }) => member.name), ['Eve', 'Finn']);
});

test('someone in a person column is known to them, by name', async () => {
  const page = await make('Tasks', { kind: 'database' }, bo);
  await ok('POST', `/api/databases/${page}/columns`, bo, { name: 'Who', type: 'person' });
  const column = (await ok('GET', `/api/databases/${page}`, bo)).columns.find((one: { type: string }) => one.type === 'person').id;
  await ok('POST', `/api/databases/${page}/rows`, bo, { title: 'Paint', values: { [column]: [ids.Cy] } });
  await share(page, ada, [['Eve', 'view']]);
  assert.ok((await names(eve)).includes('Cy'));
  await ok('DELETE', `/api/pages/${page}`, ada);
  assert.ok(!(await names(eve)).includes('Cy'));
});

test('they work inside what is shared, and cannot take it out or let others in', async () => {
  const top = await make('Site', {}, bo), other = await make('Other', {}, bo), deep = await make('Deep', { parentId: top }, bo);
  await share(top, ada, [['Bo', 'edit'], ['Eve', 'edit']]);
  await share(other, ada, [['Bo', 'edit'], ['Eve', 'edit']]);
  const theirs = await make('Notes', { parentId: top }, eve);
  assert.equal(await sees(theirs, bo), true);
  assert.equal(await sees(theirs, cy), false);
  await ok('POST', `/api/pages/${theirs}/move`, eve, { parentId: deep });
  await refused(403, 'POST', `/api/pages/${theirs}/move`, eve, { parentId: other });
  await refused(403, 'POST', `/api/pages/${theirs}/move`, eve, { parentId: null });
  await refused(403, 'POST', `/api/pages/${theirs}/move`, eve, { parentId: null, space: 'work' });
  await refused(403, 'POST', `/api/pages/${top}/move`, eve, { parentId: other });
  await refused(403, 'POST', `/api/pages/${top}/move`, eve, { parentId: null, space: 'work' });
  for (const page of [top, theirs]) {
    await refused(403, 'PUT', `/api/pages/${page}/access`, eve, { everyone: 'edit', people: [], groups: [] });
    await refused(403, 'PUT', `/api/pages/${page}/link`, eve, { inside: true });
    await refused(403, 'DELETE', `/api/pages/${page}`, eve);
    await refused(403, 'GET', `/api/export?page=${page}`, eve);
  }
  await refused(403, 'POST', '/api/pages', eve, { title: 'Top' });
  await ok('POST', `/api/pages/${top}/comments`, eve, { body: 'Hello', quote: '' });
});

test('they have My work, and no Personal', async () => {
  const mine = await make('Mine', { space: 'work' }, eve);
  assert.equal(await sees(mine, ada), false);
  const out = { parentId: null, pages: [{ id: crypto.randomUUID(), title: 'x', content: [] }], files: [] };
  for (const space of ['workspace', 'work']) await refused(403, 'POST', '/api/vault/move-out', eve, { ...out, space });
  await refused(403, 'POST', '/api/pages', eve, { title: 'x', space: 'personal' });
  await refused(403, 'POST', '/api/vaults', eve, { first: true, keys: {}, proof: 'AAAA' });
  const vaults = await ok('GET', '/api/vaults', eve);
  assert.deepEqual([vaults.first, vaults.vaults], [false, []]);
  for (const space of ['work', 'workspace', 'personal']) await refused(403, 'POST', `/api/import?space=${space}&name=a.md`, eve);
});

test('sharing with them and inviting them is a permission', async () => {
  const page = await make('Of Bo', {}, bo);
  assert.match((await refused(403, 'PUT', `/api/pages/${page}/access`, bo, { everyone: 'edit', people: [{ id: ids.Eve, level: 'view' }] })).error, /outside/);
  const { id: group } = await ok('POST', '/api/groups', ada, { name: 'Mixed', people: [ids.Eve] });
  assert.equal((await share(page, bo, [], 'edit', [{ id: group, level: 'view' }])).status, 403);
  assert.equal(await sees(page, eve), false);
  // Once they are on it, others can still change the rest.
  await share(page, ada, [['Bo', 'edit'], ['Eve', 'view']], 'edit');
  assert.equal((await share(page, bo, [['Eve', 'view'], ['Cy', 'edit']], 'view')).status, 200);
  assert.equal((await share(page, bo, [['Eve', 'view'], ['Finn', 'view']], 'view')).status, 403);
  await refused(403, 'POST', '/api/invites', bo, { role: 'external' });
  await ok('PATCH', '/api/permissions', ada, { roles: { member: { 'people.outside': 'allow' } } });
  assert.equal((await share(page, bo, [['Eve', 'view'], ['Finn', 'view']], 'view')).status, 200);
  const { path } = await ok('POST', '/api/invites', bo, { role: 'external', endsAt: inDays(10) });
  await refused(403, 'POST', '/api/invites', bo, { role: 'member' });
  // Without the permission, what it was used for is gone too.
  await ok('PATCH', '/api/permissions', ada, { roles: { member: { 'people.outside': 'none' } } });
  await refused(404, 'GET', `/api/links/${path.split('/').pop()}`, '');
  // Nobody can give people from outside more than a few things, whatever a group says.
  await refused(400, 'PATCH', '/api/permissions', ada, { roles: { external: { 'pages.top': 'allow' } } });
  await ok('PATCH', '/api/permissions', ada, { groups: { [group]: { 'pages.top': 'allow', 'people.invite': 'allow', 'people.manage': 'allow', export: 'allow' } } });
  assert.deepEqual((await ok('GET', '/api/me', eve)).user.can.sort(), ['comments', 'export']);
  await ok('PATCH', '/api/permissions', ada, { roles: { external: { comments: 'none' } } });
  assert.deepEqual((await ok('GET', '/api/me', eve)).user.can, ['export']);
  await ok('PATCH', '/api/permissions', ada, { roles: { external: { comments: 'allow' } } });
  await ok('DELETE', `/api/groups/${group}`, ada);
});

test('an admin who may change groups still needs that permission to put them in one', async () => {
  const gus = await join('Gus', { role: 'admin' });
  await ok('PATCH', '/api/permissions', ada, { roles: { admin: { 'people.outside': 'none' } } });
  const { id } = await ok('POST', '/api/groups', gus, { name: 'Inner', people: [ids.Cy] });
  await refused(403, 'PATCH', `/api/groups/${id}`, gus, { people: [ids.Cy, ids.Eve] });
  await refused(403, 'POST', '/api/groups', gus, { name: 'Another', people: [ids.Eve] });
  await ok('PATCH', `/api/groups/${id}`, ada, { people: [ids.Eve] });
  await refused(403, 'POST', '/api/groups', gus, { name: 'Another', groups: [id] });
  await ok('PATCH', `/api/groups/${id}`, gus, { name: 'Renamed', people: [ids.Eve, ids.Bo] });
  await ok('PATCH', '/api/permissions', ada, { roles: { admin: { 'people.outside': 'allow' } } });
  await ok('PATCH', `/api/members/${ids.Gus}`, ada, { disabled: true });
  await ok('DELETE', `/api/groups/${id}`, ada);
});

test('an account ends on its day, after admins heard about it', async () => {
  for (const endsAt of ['', 'soon', inDays(-1), inDays(400), 5]) await refused(400, 'POST', '/api/invites', ada, { role: 'external', endsAt });
  await endAccounts(pool, app.realtime);
  assert.equal((await news(ada)).filter((item) => item.kind.startsWith('account-')).length, 0);
  await pool.query(`UPDATE users SET ends_at = now() + interval '6 days' WHERE id = $1`, [ids.Eve]);
  await endAccounts(pool, app.realtime);
  await endAccounts(pool, app.realtime);
  const heard = (await news(ada)).filter((item) => item.kind === 'account-ending');
  assert.deepEqual(heard.map((item) => item.actor), ['Eve']);
  assert.equal((await news(bo)).filter((item) => item.kind.startsWith('account-')).length, 0);
  await refused(403, 'PATCH', `/api/members/${ids.Eve}`, eve, { endsAt: inDays(100) });
  await refused(400, 'PATCH', `/api/members/${ids.Eve}`, ada, { endsAt: inDays(400) });
  await refused(400, 'PATCH', `/api/members/${ids.Bo}`, ada, { endsAt: inDays(10) });
  await ok('PATCH', `/api/members/${ids.Eve}`, ada, { endsAt: inDays(96) });
  await endAccounts(pool, app.realtime);
  assert.equal((await news(ada)).filter((item) => item.kind === 'account-ending').length, 1);

  await pool.query(`UPDATE users SET ends_at = now() - interval '1 second' WHERE id = $1`, [ids.Eve]);
  // Also before the server gets around to turning it off.
  await refused(401, 'GET', '/api/pages', eve);
  assert.equal((await signIn('Eve')).status, 403);
  await endAccounts(pool, app.realtime);
  const [ended] = (await news(ada)).filter((item) => item.kind === 'account-ended');
  assert.deepEqual([ended.actor, ended.detail.pages], ['Eve', 1]);
  const { members } = await ok('GET', '/api/members', ada);
  assert.equal(members.find((member: { name: string }) => member.name === 'Eve').disabled, true);
  assert.equal((await pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [ids.Eve])).rowCount, 0);
  assert.ok((await ok('GET', '/api/activity', ada)).entries.some((entry: { kind: string; targetName: string; detail: { ended?: boolean } }) => entry.kind === 'turned-off' && entry.targetName === 'Eve' && entry.detail.ended));

  // Turned on again, it gets a new day, and everything is still there.
  await ok('PATCH', `/api/members/${ids.Eve}`, ada, { disabled: false });
  await endAccounts(pool, app.realtime);
  eve = (await signIn('Eve')).cookie;
  const until = Date.parse((await ok('GET', '/api/me', eve)).user.endsAt);
  assert.ok(Math.abs(until - Date.parse(inDays(90))) < DAY);
  assert.ok((await ok('GET', '/api/pages', eve)).pages.some((page: { title: string }) => page.title === 'Mine'));
});

test('an invite that outlives the account it is for does not work', async () => {
  const { path } = await ok('POST', '/api/invites', ada, { role: 'external', endsAt: inDays(1) });
  const token = path.split('/').pop();
  assert.ok((await ok('GET', `/api/links/${token}`, '')).endsAt);
  await pool.query(`UPDATE links SET account_ends = now() - interval '1 minute' WHERE account_ends < now() + interval '2 days'`);
  await refused(404, 'GET', `/api/links/${token}`, '');
  await refused(404, 'POST', `/api/links/${token}`, '', { name: 'Late', email: 'late@example.com', password: PASSWORD });
});

test('someone can change sides, but not with something in Personal', async () => {
  const page = await make('Open to all', {}, ada);
  const secret = await make('Secret', { space: 'personal' }, cy);
  assert.match((await refused(409, 'PATCH', `/api/members/${ids.Cy}`, ada, { role: 'external' })).error, /Personal/);
  await ok('DELETE', `/api/pages/${secret}`, cy);
  await refused(409, 'PATCH', `/api/members/${ids.Cy}`, ada, { role: 'external' });
  await ok('DELETE', `/api/trash/${secret}`, cy);
  assert.equal(await sees(page, cy), true);
  await ok('PATCH', `/api/members/${ids.Cy}`, ada, { role: 'external' });
  assert.equal(await sees(page, cy), false);
  assert.ok((await ok('GET', '/api/me', cy)).user.endsAt);
  await ok('PATCH', `/api/members/${ids.Cy}`, ada, { role: 'member' });
  assert.equal(await sees(page, cy), true);
  assert.equal((await ok('GET', '/api/me', cy)).user.endsAt, null);
});
