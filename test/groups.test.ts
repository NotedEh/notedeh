// Groups of people, and pages that are shared with them or locked to them. Runs against a throwaway database.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import pg from 'pg';
import { WebSocket } from 'ws';
import * as Y from 'yjs';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_groups_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-groups-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { replaceContent } = await import('../shared/content.ts');
const { SCHEMA_VERSION } = await import('../shared/schema.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
/** Ada and Fay are admins. Hana and Ines work in HR, Bo does not. */
let ada = '', fay = '', hana = '', ines = '', bo = '';
let ids: Record<string, string> = {};
let hr = '';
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
const words = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] });
const image = (url: string) => ({ type: 'image', props: { url, name: 'a.png' } });
const wait = async (what: string, check: () => unknown | Promise<unknown>) => {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 50)); }
  assert.fail(`Waited too long for: ${what}`);
};
const invited = async (name: string) => {
  const { path } = await ok('POST', '/api/invites', ada, { role: 'member' });
  return (await call('POST', `/api/links/${path.split('/').pop()}`, '', { name, email: `${name.toLowerCase().replace(/\W/g, '')}@example.com`, password: PASSWORD })).cookie;
};

/** A browser tab, or something that only claims to be one. */
function open(channel: string, cookie: string) {
  class Socket extends WebSocket { constructor(url: string) { super(url, { headers: { cookie } }); } }
  const socket = new HocuspocusProviderWebsocket({ url: `${base.replace('http', 'ws')}/collab`, WebSocketPolyfill: Socket as never, delay: 50, minDelay: 50, maxDelay: 200 });
  const tab = { doc: new Y.Doc(), refused: '', heard: [] as string[], provider: null as unknown as HocuspocusProvider, close: () => { tab.provider.destroy(); socket.destroy(); } };
  tab.provider = new HocuspocusProvider({
    websocketProvider: socket, name: channel, document: tab.doc, token: SCHEMA_VERSION,
    onAuthenticationFailed: ({ reason }) => { tab.refused = reason; }, onStateless: ({ payload }) => { tab.heard.push(payload); },
  });
  tab.provider.attach();
  return tab;
}
/** Types this into a page, as this person. */
async function write(id: string, cookie: string, blocks: unknown[]): Promise<void> {
  const tab = open(id, cookie);
  await wait('sync', () => tab.provider.synced);
  tab.doc.transact(() => replaceContent(tab.doc, blocks));
  await wait('save', () => !tab.provider.hasUnsyncedChanges);
  tab.close();
  await wait('store', () => !app.realtime.isOpen(id));
}
const upload = async (page: string, cookie: string, content: string) => (await ok('POST', `/api/files?page=${page}&name=a.png`, cookie, new Blob([content]))).url as string;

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
const share = (page: string, cookie: string, everyone: string, groups: object[] = [], people: object[] = []) => call('PUT', `/api/pages/${page}/access`, cookie, { everyone, groups, people });

test('admins put groups together, and members only see what they are called', async () => {
  hr = (await ok('POST', '/api/groups', ada, { name: 'HR', people: [ids.hana] })).id;
  assert.equal((await call('POST', '/api/groups', ada, { name: ' hr ' })).status, 409);
  assert.equal((await call('POST', '/api/groups', ada, { name: '' })).status, 400);
  assert.deepEqual((await ok('GET', '/api/groups', bo)).groups, [{ id: hr, name: 'HR' }]);
  assert.deepEqual((await ok('GET', '/api/groups', ada)).groups, [{ id: hr, name: 'HR', people: [ids.hana], groups: [], choices: {}, pages: [] }]);
  for (const [method, path, body] of [['POST', '/api/groups', { name: 'Mine' }], ['PATCH', `/api/groups/${hr}`, { people: [ids.bo] }], ['DELETE', `/api/groups/${hr}`, undefined]] as const) assert.equal((await call(method, path, bo, body)).status, 403);
});

test('a section that is locked to a group is closed to others everywhere, with everything inside', async () => {
  const top = await make('Zebra files', {}, ada);
  const inside = await make('Zebra salaries', { parentId: top }, ada);
  const table = await make('Zebra people', { parentId: inside, kind: 'database' }, ada);
  const { row } = await ok('POST', `/api/databases/${table}/rows`, ada, { title: 'Zebra row' });
  const file = await upload(inside, ada, 'zebra');
  await write(inside, ada, [words('Zebra stripes'), image(file)]);
  assert.equal((await share(top, ada, 'none', [{ id: hr, level: 'view' }])).status, 200);

  const sees = async (cookie: string) => ({
    pages: (await ok('GET', '/api/pages', cookie)).pages.filter((page: { title: string }) => /Zebra/.test(page.title)).length,
    lookup: (await ok('GET', `/api/lookup?ids=${inside},${row.id}`, cookie)).pages.filter((page: { id: string }) => [inside, row.id].includes(page.id)).length,
    search: (await ok('GET', '/api/search?q=zebra', cookie)).results.length > 0, find: (await ok('GET', '/api/find?q=zebra', cookie)).pages.length > 0,
    page: (await call('GET', `/api/pages/${inside}`, cookie)).status, table: (await call('GET', `/api/databases/${table}`, cookie)).status, file: (await call('GET', file, cookie)).status,
    comments: (await call('GET', `/api/pages/${inside}/comments`, cookie)).status, change: (await call('PATCH', `/api/pages/${inside}`, cookie, { title: 'Zebra salaries' })).status,
  });
  const all = { pages: 3, lookup: 2, search: true, find: true, page: 200, table: 200, file: 200, comments: 200 };
  assert.deepEqual(await sees(hana), { ...all, change: 403 });
  assert.deepEqual(await sees(bo), { pages: 0, lookup: 0, search: false, find: false, page: 404, table: 404, file: 404, comments: 404, change: 404 });
  // Admins are never limited, also not one who is in the group with less.
  await ok('PATCH', `/api/groups/${hr}`, ada, { people: [ids.hana, ids.fay] });
  assert.deepEqual(await sees(fay), { ...all, change: 200 });
  assert.equal((await share(top, fay, 'none', [{ id: hr, level: 'view' }], [{ id: ids.fay, level: 'view' }])).status, 200);
  assert.deepEqual(await sees(fay), { ...all, change: 200 });

  // Their own name on the page counts before the group.
  await share(top, ada, 'none', [{ id: hr, level: 'edit' }], [{ id: ids.hana, level: 'view' }]);
  assert.deepEqual(await sees(hana), { ...all, change: 403 });
  await share(top, ada, 'none', [{ id: hr, level: 'view' }], [{ id: ids.hana, level: 'edit' }]);
  assert.deepEqual(await sees(hana), { ...all, change: 200 });
  await share(top, ada, 'none', [{ id: hr, level: 'edit' }], [{ id: ids.hana, level: 'view' }]);
  const access = await ok('GET', `/api/pages/${inside}/access`, hana);
  assert.deepEqual([access.own, access.canManage, access.from.id, access.everyone, access.groups, access.people.map((person: { name: string }) => person.name)], [false, false, top, 'none', [{ id: hr, name: 'HR', level: 'edit' }], ['Hana']]);
  assert.deepEqual((await ok('GET', '/api/groups', ada)).groups[0].pages, [{ id: top, title: 'Zebra files', level: 'edit' }]);
  await share(top, ada, 'none', [{ id: hr, level: 'edit' }]);

  // Who is mentioned in there and may not open it hears nothing.
  await ok('POST', `/api/pages/${inside}/comments`, hana, { body: `@[${ids.bo}] @[${ids.fay}] look`, quote: '' });
  assert.ok(!/Zebra|look/.test(JSON.stringify(await ok('GET', '/api/notifications', bo))));
  assert.ok(JSON.stringify(await ok('GET', '/api/notifications', fay)).includes('Zebra salaries'));
});

test('joining and leaving a group takes effect at once, in open tabs too', async () => {
  const page = (await ok('GET', '/api/find?q=zebra salaries', ada)).pages[0].id as string;
  assert.equal((await call('GET', `/api/pages/${page}`, ines)).status, 404);
  await ok('PATCH', `/api/groups/${hr}`, ada, { people: [ids.hana, ids.ines] });
  const tab = open(page, ines);
  await wait('sync', () => tab.provider.synced);
  await ok('PATCH', `/api/groups/${hr}`, ada, { people: [ids.hana] });
  await wait('Ines to be dropped', () => tab.refused === 'no-access');
  tab.close();
  assert.equal((await call('GET', `/api/pages/${page}`, ines)).status, 404);
  assert.equal((await call('GET', `/api/pages/${page}`, hana)).status, 200);
});

test('someone who may only edit in a locked section cannot let others in', async () => {
  const top = (await ok('GET', '/api/find?q=zebra files', ada)).pages[0].id as string;
  const own = await make('Zebra note', { parentId: top }, hana);
  const access = await ok('GET', `/api/pages/${own}/access`, hana);
  assert.deepEqual([access.canManage, access.closed], [false, true]);
  assert.equal((await share(own, hana, 'edit')).status, 403);
  assert.equal((await call('POST', `/api/pages/${own}/move`, hana, { parentId: null })).status, 403);
  assert.equal((await call('POST', `/api/pages/${own}/move`, hana, { parentId: null, space: 'work' })).status, 403);
  const open = await make('Elsewhere', {}, hana);
  assert.equal((await call('POST', `/api/pages/${own}/move`, hana, { parentId: open })).status, 403);
  // Around in the section is fine, and an admin can do all of it.
  const other = await make('Zebra other', { parentId: top }, ada);
  assert.equal((await call('POST', `/api/pages/${own}/move`, hana, { parentId: other })).status, 200);
  assert.equal((await share(own, ada, 'edit')).status, 200);
  assert.equal((await call('GET', `/api/pages/${own}`, bo)).status, 200);
  assert.equal((await call('POST', `/api/pages/${own}/move`, ada, { parentId: open })).status, 200);
  // Whoever locked a page decides about it.
  await ok('POST', '/api/groups', ada, { name: 'Board', people: [ids.ines] });
  const board = (await ok('GET', '/api/groups', hana)).groups.find((group: { name: string }) => group.name === 'Board').id;
  const plans = await make('Plans', {}, hana);
  assert.equal((await share(plans, hana, 'none', [{ id: board, level: 'view' }])).status, 200);
  assert.equal((await call('GET', `/api/pages/${plans}`, ines)).status, 200);
  assert.equal((await call('GET', `/api/pages/${plans}`, bo)).status, 404);
  const step = await make('Step', { parentId: plans }, hana);
  assert.equal((await call('POST', `/api/pages/${step}/move`, hana, { parentId: null })).status, 200);
  // It takes along who could open it.
  assert.equal((await call('GET', `/api/pages/${step}`, bo)).status, 404);
  assert.equal((await call('GET', `/api/pages/${step}`, ines)).status, 200);
});

test('without the group a locked page stays locked, and the log says what happened', async () => {
  const top = (await ok('GET', '/api/find?q=zebra files', ada)).pages[0].id as string;
  await ok('PATCH', `/api/groups/${hr}`, ada, { name: 'People team' });
  await ok('DELETE', `/api/groups/${hr}`, ada);
  assert.equal((await call('GET', `/api/pages/${top}`, hana)).status, 404);
  assert.equal((await call('GET', `/api/pages/${top}`, bo)).status, 404);
  assert.equal((await call('GET', `/api/pages/${top}`, fay)).status, 200);
  const { entries } = await ok('GET', '/api/activity?group=people', ada);
  const kinds = entries.filter((entry: { kind: string }) => entry.kind.startsWith('group-')).map((entry: { kind: string; detail: { name: string } }) => `${entry.kind} ${entry.detail.name}`);
  assert.deepEqual(kinds.slice(0, 2), ['group-removed People team', 'group-changed People team']);
  assert.ok(kinds.includes('group-added HR'));
  const shared = (await ok('GET', `/api/activity?group=pages&page=${top}`, ada)).entries.filter((entry: { kind: string }) => entry.kind === 'page-shared');
  assert.deepEqual(shared[0].detail.groups, [{ name: 'HR', level: 'edit' }]);
});
