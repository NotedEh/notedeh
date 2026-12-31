// Copies of pages, and templates that new pages start from. Runs against a throwaway database.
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
const name = `noteit_test_templates_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-templates-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { docToBlocks, replaceContent } = await import('../shared/content.ts');
const { codeOf } = await import('../shared/address.ts');
const { SCHEMA_VERSION } = await import('../shared/schema.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
/** Ada is an admin. */
let ada = '', bo = '', cy = '';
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
  bo = await invited('Bo');
  cy = await invited('Cy');
  for (const [person, cookie] of Object.entries({ ada, bo, cy })) ids[person] = (await ok('GET', '/api/me', cookie)).user.id;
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

/** What is on a page, as the database has it. */
const saved = async (id: string) => (await pool.query('SELECT * FROM pages WHERE id = $1', [id])).rows[0];
const inside = async (id: string) => (await pool.query<{ id: string; title: string; kind: string }>('SELECT id, title, kind FROM pages WHERE parent_id = $1 ORDER BY position', [id])).rows;
const template = (id: string, cookie: string, value = true) => ok('PATCH', `/api/pages/${id}`, cookie, { template: value });
const offered = async (id: string, cookie: string) => (await ok('GET', `/api/templates?for=${id}`, cookie)).templates.map((page: { title: string }) => page.title);

test('a duplicate has everything that is inside, and its links lead to the copies', async () => {
  const page = await make('Project', {}, bo);
  const child = await make('Plan', { parentId: page }, bo);
  const outside = await make('Elsewhere', {}, bo);
  const tasks = await make('Tasks', { parentId: page, kind: 'database' }, bo);
  const people = await make('People', { parentId: page, kind: 'database' }, bo);
  const { columns: [status], views } = await ok('GET', `/api/databases/${tasks}`, bo);
  const { id: who } = await ok('POST', `/api/databases/${tasks}/columns`, bo, { name: 'Who', type: 'reference', targetId: people });
  await ok('POST', `/api/databases/${tasks}/columns`, bo, { name: 'Far', type: 'reference', targetId: await make('Outside', { kind: 'database' }, bo) });
  const { row: ann } = await ok('POST', `/api/databases/${people}/rows`, bo, { title: 'Ann' });
  const { row: task } = await ok('POST', `/api/databases/${tasks}/rows`, bo, { title: 'Paint', values: { [who]: [ann.id], [status.id]: status.options[1].id } });
  const picture = await upload(page, bo, 'a picture');
  await write(page, bo, [
    words('Hello'), image(picture), { type: 'pageLink', props: { pageId: child } }, { type: 'pageLink', props: { pageId: outside } }, { type: 'database', props: { databaseId: tasks, viewId: views[1].id } },
    { type: 'paragraph', content: [{ type: 'pageMention', props: { pageId: task.id } }] },
  ]);
  await ok('PATCH', `/api/pages/${page}`, bo, { icon: '🚀', wide: true });

  const { id: copy } = await ok('POST', `/api/pages/${page}/copy`, bo, {});
  const made = await saved(copy);
  assert.deepEqual([made.title, made.icon, made.wide, made.parent_id, made.template], ['Project (copy)', '🚀', true, null, false]);
  const { pages } = await ok('GET', '/api/pages', bo);
  const order = pages.filter((one: { parentId: string | null; space: string }) => one.parentId === null && one.space === 'workspace').map((one: { id: string }) => one.id);
  assert.equal(order.indexOf(copy), order.indexOf(page) + 1);
  const parts = await inside(copy);
  assert.deepEqual(parts.map((one) => one.title), ['Plan', 'Tasks', 'People']);
  const [plan, newTasks, newPeople] = parts.map((one) => one.id);
  const text = JSON.stringify(made.content);
  for (const old of [child, tasks, views[1].id, task.id]) assert.ok(!text.includes(old), 'an old address is left');
  for (const kept of [plan, newTasks, outside, picture]) assert.ok(text.includes(kept));

  const data = await ok('GET', `/api/databases/${newTasks}`, bo);
  // The reference into a database elsewhere is not copied: it would add a column over there.
  assert.deepEqual(data.columns.map((one: { name: string }) => one.name), ['Status', 'Who']);
  assert.equal(data.rows.length, 1);
  const [painted] = data.rows;
  assert.ok(text.includes(painted.id) && painted.id !== task.id);
  const [newStatus, newWho] = data.columns;
  assert.notEqual(newStatus.id, status.id);
  assert.equal(painted.values[newStatus.id], status.options[1].id);
  assert.equal(newWho.targetId, newPeople);
  assert.deepEqual(painted.values[newWho.id], [(await inside(newPeople))[0].id]);
  assert.equal(data.views.find((one: { type: string }) => one.type === 'board').config.groupBy, newStatus.id);
  assert.ok(text.includes(data.views[1].id));
  // Both live on by themselves.
  await ok('PATCH', `/api/rows/${painted.id}`, bo, { values: { [newWho.id]: [] } });
  assert.deepEqual((await ok('GET', `/api/databases/${tasks}`, bo)).rows[0].values[who], [ann.id]);
  // The file is still there when the original is gone for good.
  await ok('DELETE', `/api/pages/${page}`, bo);
  await ok('DELETE', `/api/trash/${page}`, bo);
  assert.equal((await call('GET', picture, cy)).status, 200);
  assert.ok((await ok('GET', '/api/activity', ada)).entries.some((entry: { kind: string; pageId: string }) => entry.kind === 'page-copied' && entry.pageId === page));
});

test('a copy shows nobody more than the original did', async () => {
  const top = await make('Board', {}, ada);
  const secret = await make('Quietly', { parentId: top }, ada);
  await ok('PUT', `/api/pages/${secret}/access`, ada, { everyone: 'none', people: [] });
  await make('Deeper', { parentId: secret }, ada);
  // Bo gets a copy without the page that Bo cannot open, and is told nothing about it.
  const { id: mine } = await ok('POST', `/api/pages/${top}/copy`, bo, {});
  assert.deepEqual(await inside(mine), []);
  // The admin's copy has it, and it is as closed as before.
  const { id: whole } = await ok('POST', `/api/pages/${top}/copy`, ada, {});
  const [copied] = await inside(whole);
  assert.equal(copied.title, 'Quietly');
  assert.equal((await call('GET', `/api/pages/${copied.id}`, bo)).status, 404);
  assert.equal((await call('GET', `/api/pages/${copied.id}`, ada)).status, 200);
  // A closed page stays closed when it is duplicated, and for the same people.
  const closed = await make('Closed', {}, bo);
  await ok('PUT', `/api/pages/${closed}/access`, bo, { everyone: 'none', people: [{ id: ids.cy, level: 'view' }] });
  const { id: second } = await ok('POST', `/api/pages/${closed}/copy`, bo, {});
  const access = await ok('GET', `/api/pages/${second}/access`, bo);
  assert.deepEqual([access.everyone, access.people.map((person: { id: string; level: string }) => [person.id, person.level]).sort()], ['none', [[ids.bo, 'edit'], [ids.cy, 'view']].sort()]);
  // Someone who can only read the place cannot add to it.
  const read = await make('Read only', {}, ada);
  const leaf = await make('Leaf', { parentId: read }, ada);
  await ok('PUT', `/api/pages/${read}/access`, ada, { everyone: 'view', people: [] });
  assert.equal((await call('POST', `/api/pages/${leaf}/copy`, bo, {})).status, 403);
  assert.equal((await call('POST', `/api/pages/${await make('Mine', { space: 'work' }, bo)}/copy`, ada, {})).status, 404);
});

test('an empty page starts from a template', async () => {
  const minutes = await make('Meeting', {}, bo);
  const actions = await make('Actions', { parentId: minutes }, bo);
  await write(minutes, bo, [words('Agenda'), { type: 'pageLink', props: { pageId: actions } }, { type: 'paragraph', content: [{ type: 'person', props: { userId: ids.cy, name: 'Cy' } }] }]);
  await ok('PATCH', `/api/pages/${minutes}`, bo, { icon: '📝' });
  assert.equal((await call('PATCH', `/api/pages/${minutes}`, bo, { template: 'yes' })).status, 400);
  assert.equal((await call('PATCH', `/api/pages/${await make('Table', { kind: 'database' }, bo)}`, bo, { template: true })).status, 400);
  const fresh = await make('', {}, cy);
  assert.deepEqual(await offered(fresh, cy), []);
  assert.equal((await call('POST', `/api/pages/${fresh}/fill`, cy, { template: minutes })).status, 404);
  await template(minutes, bo);
  assert.deepEqual(await offered(fresh, cy), ['Meeting']);

  const news = async () => (await pool.query('SELECT 1 FROM notifications')).rowCount;
  const before = await news();
  // Someone who has the page open sees it fill.
  const tab = open(fresh, cy);
  await wait('sync', () => tab.provider.synced);
  await ok('POST', `/api/pages/${fresh}/fill`, cy, { template: minutes });
  await wait('the text', () => JSON.stringify(docToBlocks(tab.doc)).includes('Agenda'));
  tab.close();
  const page = await saved(fresh);
  assert.deepEqual([page.title, page.icon, page.template], ['Meeting', '📝', false]);
  const [copy] = await inside(fresh);
  assert.equal(copy.title, 'Actions');
  assert.ok(JSON.stringify(page.content).includes(copy.id) && !JSON.stringify(page.content).includes(actions));
  // Whoever is named in a template is not told about each page that starts from it.
  assert.equal(await news(), before);

  // Only an empty page takes one, so nothing is ever overwritten.
  assert.equal((await call('POST', `/api/pages/${fresh}/fill`, cy, { template: minutes })).status, 409);
  const written = await make('Written', {}, cy);
  await write(written, cy, [words('Mine')]);
  assert.equal((await call('POST', `/api/pages/${written}/fill`, cy, { template: minutes })).status, 409);
  assert.match(JSON.stringify((await saved(written)).content), /Mine/);
  // An empty page inside the template itself works too, and is not part of its own copy.
  const within = await make('', { parentId: minutes }, bo);
  await ok('POST', `/api/pages/${within}/fill`, bo, { template: minutes });
  assert.deepEqual((await inside(within)).map((one) => one.title), ['Actions']);
  assert.equal((await inside(minutes)).length, 2);

  // A title that was typed already stays.
  const titled = await make('Monday', {}, cy);
  await ok('POST', `/api/pages/${titled}/fill`, cy, { template: minutes });
  assert.equal((await saved(titled)).title, 'Monday');
  // Making a page out of the template directly, and a second template like it.
  const { id: used } = await ok('POST', `/api/pages/${minutes}/copy`, cy, { use: true });
  assert.deepEqual([(await saved(used)).title, (await saved(used)).template], ['Meeting', false]);
  const { id: twin } = await ok('POST', `/api/pages/${minutes}/copy`, bo, {});
  assert.deepEqual([(await saved(twin)).title, (await saved(twin)).template], ['Meeting (copy)', true]);
  await ok('DELETE', `/api/pages/${twin}`, bo);
});

test('templates are offered to whoever can open them, and Personal keeps to itself', async () => {
  const [mine, own, hidden] = [await make('Work template', { space: 'work' }, bo), await make('Personal template', { space: 'personal' }, bo), await make('Admin template', {}, ada)];
  for (const [id, cookie] of [[mine, bo], [own, bo], [hidden, ada]]) await template(id, cookie);
  await ok('PUT', `/api/pages/${hidden}/access`, ada, { everyone: 'none', people: [] });
  const [shared, work, personal] = [await make('', {}, bo), await make('', { space: 'work' }, bo), await make('', { space: 'personal' }, bo)];
  assert.deepEqual(await offered(shared, bo), ['Meeting', 'Work template']);
  assert.deepEqual(await offered(shared, cy), ['Meeting']);
  assert.deepEqual(await offered(shared, ada), ['Admin template', 'Meeting']);
  assert.deepEqual(await offered(work, bo), ['Meeting', 'Work template']);
  assert.deepEqual(await offered(personal, bo), ['Personal template']);
  assert.equal((await call('GET', `/api/templates?for=${personal}`, ada)).status, 404);
  assert.equal((await call('GET', '/api/templates', bo)).status, 400);
  for (const [page, from, cookie, status] of [[shared, own, bo, 403], [personal, mine, bo, 403], [shared, hidden, bo, 404], [shared, mine, cy, 404], [work, mine, ada, 404]] as const) {
    assert.equal((await call('POST', `/api/pages/${page}/fill`, cookie, { template: from })).status, status);
  }
  assert.deepEqual((await saved(shared)).title, '');
  await ok('POST', `/api/pages/${work}/fill`, bo, { template: mine });
  assert.equal((await ok('GET', '/api/pages', bo)).pages.find((one: { id: string }) => one.id === work).space, 'work');
});

test('a database has templates of its own, which are not among its rows', async () => {
  const database = await make('Bugs', { kind: 'database' }, bo);
  const other = await make('Teams', { kind: 'database' }, bo);
  const { columns: [status] } = await ok('GET', `/api/databases/${database}`, bo);
  const { id: team } = await ok('POST', `/api/databases/${database}/columns`, bo, { name: 'Team', type: 'reference', targetId: other });
  const { id: owner } = await ok('POST', `/api/databases/${database}/columns`, bo, { name: 'Owner', type: 'person' });
  const { row: web } = await ok('POST', `/api/databases/${other}/rows`, bo, { title: 'Web' });
  const { row } = await ok('POST', `/api/databases/${database}/rows`, bo, { title: 'Crash', template: true, values: { [status.id]: status.options[0].id, [team]: [web.id], [owner]: [ids.cy] } });
  assert.equal(row.template, true);
  await write(row.id, bo, [words('Steps to see it')]);
  // Neither the references to it nor the export show it as a row.
  const { columns: [, back], rows: [webRow] } = await ok('GET', `/api/databases/${other}`, bo);
  assert.equal(webRow.values[back.id], undefined);
  assert.deepEqual((await ok('GET', `/api/find?q=crash&in=${database}`, bo)).pages, []);

  const { id: made } = await ok('POST', `/api/pages/${row.id}/copy`, bo, { use: true });
  const data = await ok('GET', `/api/databases/${database}`, bo);
  const crash = data.rows.find((one: { id: string }) => one.id === made);
  assert.deepEqual([crash.title, crash.template, crash.values], ['Crash', undefined, { [status.id]: status.options[0].id, [team]: [web.id], [owner]: [ids.cy] }]);
  assert.match(JSON.stringify((await saved(made)).content), /Steps to see it/);
  assert.ok((await ok('GET', '/api/notifications', cy)).notifications.some((one: { kind: string; pageId: string }) => one.kind === 'assigned' && one.pageId === made));

  // A new row is offered the templates of its database first, and keeps the values that it has.
  const { row: empty } = await ok('POST', `/api/databases/${database}/rows`, bo, { title: '', values: { [status.id]: status.options[2].id } });
  assert.equal((await offered(empty.id, bo))[0], 'Crash');
  assert.deepEqual(await offered(database, bo), ['Crash']);
  const elsewhere = await make('', {}, bo);
  assert.ok(!(await offered(elsewhere, bo)).includes('Crash'));
  await ok('POST', `/api/pages/${empty.id}/fill`, bo, { template: row.id });
  const filled = (await ok('GET', `/api/databases/${database}/rows?ids=${empty.id}`, bo)).rows[0];
  assert.deepEqual([filled.title, filled.values], ['Crash', { [status.id]: status.options[2].id, [team]: [web.id], [owner]: [ids.cy] }]);
  // Leaving out the template, which the other side does not show, does not take it off.
  await ok('PATCH', `/api/rows/${web.id}`, bo, { values: { [back.id]: [made] } });
  assert.deepEqual((await ok('GET', `/api/databases/${database}/rows?ids=${row.id}`, bo)).rows[0].values[team], [web.id]);
});

test('a page says which others lead to it, and only those that the reader can open', async () => {
  const goal = await make('Goal', {}, bo);
  const leading = async (id: string, cookie: string) => (await ok('GET', `/api/pages/${id}/backlinks`, cookie)).pages.map((page: { title: string }) => page.title).sort();
  assert.deepEqual(await leading(goal, bo), []);
  const parent = await make('Handbook', {}, bo);
  const ways: [string, unknown, object?][] = [
    ['By block', { type: 'pageLink', props: { pageId: goal } }, { parentId: parent }], ['By mention', { type: 'paragraph', content: [{ type: 'pageMention', props: { pageId: goal } }] }],
    ['By address', { type: 'paragraph', content: [{ type: 'link', href: `https://notes.example.com/page/${goal}`, content: 'there' }] }], ['By readable address', { type: 'paragraph', content: [{ type: 'link', href: `https://notes.example.com/page/an-old-title-${codeOf(goal)}?x`, content: 'there' }] }], ['Nested', { ...words('x'), children: [{ type: 'pageLink', props: { pageId: goal } }] }],
    ['Only words', words(`"pageId": "${goal}" and /page/${goal} and /page/x-${codeOf(goal)}`)], ['Mine', { type: 'pageLink', props: { pageId: goal } }, { space: 'work' }], ['Closed one', { type: 'pageLink', props: { pageId: goal } }],
  ];
  const made: Record<string, string> = {};
  for (const [title, block, more = {}] of ways) await write(made[title] = await make(title, more, bo), bo, [block]);
  await ok('PUT', `/api/pages/${made['Closed one']}/access`, bo, { everyone: 'none', people: [] });
  await write(goal, bo, [{ type: 'pageLink', props: { pageId: goal } }]);
  // A synced block counts for the page that it was made on.
  const synced = await make('', { parentId: parent, kind: 'synced' }, bo);
  await write(synced, bo, [{ type: 'pageLink', props: { pageId: goal } }]);
  assert.deepEqual(await leading(goal, bo), ['By address', 'By block', 'By mention', 'By readable address', 'Closed one', 'Handbook', 'Mine', 'Nested']);
  assert.deepEqual(await leading(goal, cy), ['By address', 'By block', 'By mention', 'By readable address', 'Handbook', 'Nested']);
  assert.deepEqual(await leading(goal, ada), ['By address', 'By block', 'By mention', 'By readable address', 'Closed one', 'Handbook', 'Nested']);
  const { pages } = await ok('GET', `/api/pages/${goal}/backlinks`, cy);
  assert.equal(pages.find((page: { title: string }) => page.title === 'By block').parentTitle, 'Handbook');
  // In the trash, or without the link, a page does not count.
  await ok('DELETE', `/api/pages/${made['By mention']}`, bo);
  await write(made.Nested, bo, [words('gone')]);
  assert.deepEqual(await leading(goal, cy), ['By address', 'By block', 'By readable address', 'Handbook']);
  // The browser finds the same in what is encrypted.
  const { leadsTo, linksIn } = await import('../shared/text.ts');
  for (const [title, block] of ways) {
    const { rows: [{ links }] } = await pool.query('SELECT links_in($1::jsonb) AS links', [JSON.stringify([block])]);
    assert.deepEqual([...linksIn([block])], links);
    assert.equal(leadsTo([block], goal), title !== 'Only words', title);
  }
  assert.equal((await call('GET', `/api/pages/${made.Mine}/backlinks`, ada)).status, 404);
});
