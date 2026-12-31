// The databases part of the API. Runs against a throwaway database, like api.test.ts.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_db_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-db-'));
process.env.DATA_DIR = dataDir;
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '', boId = '';

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': 'application/json' }) }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };
const make = async (title: string, more: object = {}, cookie = ada) => (await ok('POST', '/api/pages', cookie, { title, kind: 'database', ...more })).page.id as string;
const open = (id: string, cookie = ada) => ok('GET', `/api/databases/${id}`, cookie);
const column = async (id: string, name: string, type: string, more: object = {}) => (await ok('POST', `/api/databases/${id}/columns`, ada, { name, type, ...more })).id as string;
const row = async (id: string, title: string, values: object = {}, cookie = ada) => (await ok('POST', `/api/databases/${id}/rows`, cookie, { title, values })).row;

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
  const password = 'correct horse battery';
  ada = (await call('POST', '/api/setup', '', { code, workspace: 'Test', name: 'Ada', email: 'ada@example.com', password })).cookie;
  const invite = (await ok('POST', '/api/invites', ada, { role: 'member', note: 'Bo' })).path;
  bo = (await call('POST', `/api/links/${invite.split('/').pop()}`, '', { name: 'Bo', email: 'bo@example.com', password })).cookie;
  boId = (await ok('GET', '/api/me', bo)).user.id;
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

test('a new database starts with a status, a table and a board', async () => {
  const data = await open(await make('Tasks'));
  assert.deepEqual(data.columns.map((c: any) => [c.name, c.type, c.options.length]), [['Status', 'select', 3]]);
  assert.deepEqual(data.views.map((v: any) => v.type), ['table', 'board']);
  assert.equal(data.views[1].config.groupBy, data.columns[0].id);
  assert.deepEqual(data.rows, []);
});

test('rows are pages, but stay out of the page tree', async () => {
  const id = await make('Tasks');
  const { id: rowId } = await row(id, 'First');
  const inside = (await ok('POST', '/api/pages', ada, { parentId: rowId, title: 'Deep' })).page.id;
  const tree = (await ok('GET', '/api/pages', ada)).pages;
  assert.equal(tree.find((p: any) => p.id === id).kind, 'database');
  assert.ok(!tree.some((p: any) => p.id === rowId || p.id === inside));
  const found = (await ok('GET', `/api/lookup?ids=${inside}`, ada)).pages;
  assert.deepEqual(new Set(found.map((p: any) => p.id)), new Set([inside, rowId, id]));
  assert.deepEqual((await ok('GET', `/api/find?q=firs&in=${id}`, ada)).pages.map((p: any) => [p.title, p.parentTitle]), [['First', 'Tasks']]);
  await ok('DELETE', `/api/pages/${rowId}`, ada);
  assert.equal((await open(id)).rows.length, 0);
  await ok('POST', `/api/trash/${rowId}/restore`, ada);
  assert.equal((await open(id)).rows.length, 1);
  assert.equal((await call('POST', '/api/pages', ada, { parentId: id, kind: 'database' })).status, 400);
  const other = await make('Other');
  assert.equal((await call('POST', `/api/pages/${other}/move`, ada, { parentId: id })).status, 400);
});

test('each column takes only what fits it', async () => {
  const id = await make('Typed');
  const status = (await open(id)).columns[0];
  const text = await column(id, 'Text', 'text'), number = await column(id, 'Number', 'number'), date = await column(id, 'Date', 'date');
  const done = await column(id, 'Done', 'checkbox'), who = await column(id, 'Who', 'person'), files = await column(id, 'Files', 'file');
  const good = { [text]: 'hi', [number]: 0, [date]: '2028-02-29', [done]: true, [who]: [boId], [status.id]: status.options[1].id };
  const { id: rowId, values } = await row(id, 'Row', good);
  assert.deepEqual(values, good);
  const set = (json: object) => call('PATCH', `/api/rows/${rowId}`, ada, { values: json });
  for (const bad of [{ [number]: '5' }, { [date]: '2027-02-29' }, { [done]: 'yes' }, { [who]: ['bo'] }, { [status.id]: 'nope' }, { [text]: 5 }, { [files]: [{ url: 'https://x.example/a', name: 'a' }] }]) {
    assert.equal((await set(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await set({ [boId]: 'x' })).status, 409);
  // Cells change on their own, so edits to different ones do not undo each other.
  await Promise.all([set({ [text]: 'new' }), set({ [number]: 7 }), set({ [done]: false }), set({ [date]: null })]);
  assert.deepEqual((await open(id)).rows[0].values, { [text]: 'new', [number]: 7, [who]: [boId], [status.id]: status.options[1].id });
});

test('references show up on both sides', async () => {
  const people = await make('Clients'), work = await make('Projects');
  const ref = await column(work, 'Client', 'reference', { targetId: people });
  const back = (await open(people)).columns.at(-1);
  assert.deepEqual([back.name, back.type, back.targetId], ['Projects', 'reference', work]);
  const acme = await row(people, 'Acme'), beta = await row(people, 'Beta');
  const site = await row(work, 'Website', { [ref]: [acme.id] });
  let clients = await open(people);
  assert.deepEqual(clients.rows.map((r: any) => r.values[back.id]), [[site.id], undefined]);
  assert.equal(clients.related[site.id].title, 'Website');
  // Changed from the other side.
  await ok('PATCH', `/api/rows/${beta.id}`, ada, { values: { [back.id]: [site.id] } });
  assert.deepEqual((await open(work)).rows[0].values[ref], [acme.id, beta.id]);
  assert.equal((await call('PATCH', `/api/rows/${site.id}`, ada, { values: { [ref]: [site.id] } })).status, 400);

  // A hidden client is not shown to Bo, and Bo's edits do not cut the link.
  await ok('PUT', `/api/pages/${acme.id}/access`, ada, { everyone: 'none', people: [] });
  const seen = await open(work, bo);
  assert.deepEqual(seen.rows[0].values[ref], [beta.id]);
  assert.ok(!JSON.stringify(seen).includes('Acme') && !JSON.stringify(await open(people, bo)).includes('Acme'));
  assert.ok(!JSON.stringify(await ok('GET', '/api/find?q=acme', bo)).includes('Acme'));
  await ok('PATCH', `/api/rows/${site.id}`, bo, { values: { [ref]: [] } });
  assert.deepEqual((await open(work)).rows[0].values[ref], [acme.id]);

  // In the trash it disappears, and comes back when restored.
  await ok('DELETE', `/api/pages/${acme.id}`, ada);
  assert.equal((await open(work)).rows[0].values[ref], undefined);
  await ok('POST', `/api/trash/${acme.id}/restore`, ada);
  assert.deepEqual((await open(work)).rows[0].values[ref], [acme.id]);

  await ok('DELETE', `/api/columns/${back.id}`, ada);
  assert.ok(!(await open(work)).columns.some((c: any) => c.id === ref));
});

test('a database can refer to itself, and deleting the other one removes the column', async () => {
  const id = await make('Tasks');
  const blocks = await column(id, 'Blocks', 'reference', { targetId: id, backName: 'Blocked by' });
  const a = await row(id, 'A'), b = await row(id, 'B', { [blocks]: [a.id] });
  const data = await open(id);
  const blockedBy = data.columns.find((c: any) => c.name === 'Blocked by').id;
  assert.deepEqual(data.rows.find((r: any) => r.id === a.id).values, { [blockedBy]: [b.id] });
  const other = await make('Gone soon');
  const ref = await column(id, 'Other', 'reference', { targetId: other });
  await ok('DELETE', `/api/pages/${other}`, ada);
  await ok('DELETE', `/api/trash/${other}`, ada);
  assert.ok(!(await open(id)).columns.some((c: any) => c.id === ref));
});

test('options can be added, renamed and removed', async () => {
  const id = await make('Tags');
  const tags = await column(id, 'Tags', 'multiselect');
  const add = async (name: string) => (await ok('PATCH', `/api/columns/${tags}`, ada, { addOption: { name } })).option.id;
  const [red, blue] = await Promise.all([add('Red'), add('Blue')]);
  assert.equal(await add('red'), red);
  await row(id, 'Both', { [tags]: [red, blue] });
  await row(id, 'One', { [tags]: [red] });
  await ok('PATCH', `/api/columns/${tags}`, ada, { option: { id: blue, name: 'Navy', color: 'purple' } });
  await ok('PATCH', `/api/columns/${tags}`, ada, { removeOption: red });
  const data = await open(id);
  assert.deepEqual(data.columns.at(-1).options, [{ id: blue, name: 'Navy', color: 'purple' }]);
  assert.deepEqual(data.rows.map((r: any) => r.values), [{ [tags]: [blue] }, {}]);
  const { id: status, options } = data.columns[0];
  await row(id, 'S', { [status]: options[0].id });
  await ok('PATCH', `/api/columns/${status}`, ada, { removeOption: options[0].id });
  assert.deepEqual((await open(id)).rows[2].values, {});
});

test('changing the type of a column carries its values over', async () => {
  const id = await make('Convert');
  const col = await column(id, 'Value', 'text');
  for (const value of ['12', 'red, blue', '1,5 00']) await row(id, value, { [col]: value });
  const type = async (to: string) => { await ok('PATCH', `/api/columns/${col}`, ada, { type: to }); const data = await open(id); return [data.columns.at(-1), data.rows.map((r: any) => r.values[col])]; };
  const [tags, picked] = await type('multiselect');
  assert.deepEqual(tags.options.map((o: any) => o.name), ['12', 'red', 'blue', '1', '5 00']);
  assert.equal(picked[1].length, 2);
  assert.deepEqual((await type('text'))[1], ['12', 'red, blue', '1, 5 00']);
  assert.deepEqual((await type('number'))[1], [12, undefined, 1500]);
  assert.equal((await call('PATCH', `/api/columns/${col}`, ada, { type: 'person' })).status, 400);
});

test('columns reorder and views keep their settings', async () => {
  const id = await make('Views');
  const a = await column(id, 'A', 'text'), b = await column(id, 'B', 'text');
  await ok('PATCH', `/api/columns/${b}`, ada, { before: a });
  assert.deepEqual((await open(id)).columns.map((c: any) => c.name), ['Status', 'B', 'A']);
  const [table, board] = (await open(id)).views;
  await Promise.all([
    ok('PATCH', `/api/views/${table.id}`, ada, { config: { sorts: [{ column: a, direction: 'desc' }] } }),
    ok('PATCH', `/api/views/${table.id}`, bo, { config: { filters: [{ column: b, op: 'contains', value: 'x' }] } }),
  ]);
  const saved = (await open(id)).views[0].config;
  assert.equal(saved.sorts.length + saved.filters.length, 2);
  await ok('DELETE', `/api/views/${board.id}`, ada);
  assert.equal((await call('DELETE', `/api/views/${table.id}`, ada)).status, 400);
});

test('readers cannot change a database, and hidden rows stay hidden', async () => {
  const id = await make('Read only');
  const { columns, views } = await open(id);
  const secret = await row(id, 'Secret'), plain = await row(id, 'Plain');
  await ok('PUT', `/api/pages/${secret.id}/access`, ada, { everyone: 'none', people: [] });
  assert.deepEqual((await open(id, bo)).rows.map((r: any) => r.title), ['Plain']);
  await ok('PUT', `/api/pages/${id}/access`, ada, { everyone: 'view', people: [] });
  assert.equal((await open(id, bo)).level, 'view');
  for (const [method, url, json] of [
    ['POST', `/api/databases/${id}/rows`, { title: 'x' }], ['PATCH', `/api/rows/${plain.id}`, { values: {} }], ['POST', `/api/databases/${id}/columns`, { name: 'x', type: 'text' }],
    ['PATCH', `/api/columns/${columns[0].id}`, { name: 'x' }], ['DELETE', `/api/columns/${columns[0].id}`], ['POST', `/api/databases/${id}/views`, { name: 'x' }],
    ['PATCH', `/api/views/${views[0].id}`, { name: 'x' }], ['DELETE', `/api/views/${views[0].id}`],
  ] as [string, string, unknown?][]) assert.equal((await call(method, url, bo, json)).status, 403, `${method} ${url}`);
  await ok('PUT', `/api/pages/${id}/access`, ada, { everyone: 'none', people: [] });
  for (const url of [`/api/databases/${id}`, `/api/databases/${id}/rows?ids=${plain.id}`]) assert.equal((await call('GET', url, bo)).status, 404);
  assert.equal((await call('PATCH', `/api/views/${views[0].id}`, bo, { name: 'x' })).status, 404);
});

test('a personal database stays personal', async () => {
  const mine = await make('Diary', { personal: true }, bo);
  const entry = await row(mine, 'Monday', {}, bo);
  for (const url of [`/api/databases/${mine}`, `/api/pages/${entry.id}`]) assert.equal((await call('GET', url, ada)).status, 404);
  assert.deepEqual((await ok('GET', `/api/lookup?ids=${entry.id},${mine}`, ada)).pages, []);
  assert.deepEqual((await ok('GET', '/api/find?q=monday', ada)).pages, []);
  const shared = await make('Shared', {}, bo);
  assert.equal((await call('POST', `/api/databases/${mine}/columns`, bo, { name: 'Ref', type: 'reference', targetId: shared })).status, 400);
  assert.equal((await call('POST', `/api/databases/${shared}/columns`, ada, { name: 'Ref', type: 'reference', targetId: mine })).status, 404);
});

test('a page can move into a database and out again', async () => {
  const id = await make('Inbox');
  const status = (await open(id)).columns[0];
  const page = (await ok('POST', '/api/pages', ada, { title: 'Loose' })).page.id;
  await ok('POST', `/api/pages/${page}/move`, ada, { parentId: id });
  await ok('PATCH', `/api/rows/${page}`, ada, { values: { [status.id]: status.options[0].id } });
  assert.equal((await open(id)).rows.length, 1);
  await ok('POST', `/api/pages/${page}/move`, ada, { parentId: null });
  assert.equal((await open(id)).rows.length, 0);
  assert.equal((await call('PATCH', `/api/rows/${page}`, ada, { values: {} })).status, 409);
  const [x, y] = [await row(id, 'X'), await row(id, 'Y')];
  await ok('POST', `/api/pages/${y.id}/move`, ada, { parentId: id, before: x.id });
  assert.deepEqual((await open(id)).rows.map((r: any) => r.title), ['Y', 'X']);
});

const changes = async (id: string, cookie = ada) => (await ok('GET', `/api/rows/${id}/changes`, cookie)).changes.map((c: any) => ({ ...c, short: [c.name, c.before, c.after, c.author] }));

test('values have a history that can be undone', async () => {
  const id = await make('History');
  const [status] = (await open(id)).columns;
  const who = await column(id, 'Who', 'person');
  const { id: rowId } = await row(id, 'Row', { [status.id]: status.options[0].id });
  assert.deepEqual(await changes(rowId), [], 'what a row starts with is not a change');
  const set = (values: object, cookie = ada) => ok('PATCH', `/api/rows/${rowId}`, cookie, { values });
  await set({ [status.id]: status.options[1].id });
  await set({ [status.id]: status.options[2].id });
  await set({ [who]: [boId] }, bo);
  assert.deepEqual((await changes(rowId)).map((c: any) => c.short), [['Who', '', 'Bo', 'Bo'], ['Status', 'To do', 'Done', 'Ada']]);
  await set({ [status.id]: status.options[0].id });
  assert.equal((await changes(rowId)).length, 1, 'a change taken back right away leaves nothing');
  await set({ [status.id]: status.options[2].id }, bo);
  const [last] = await changes(rowId);
  await ok('POST', `/api/changes/${last.id}/undo`, ada);
  assert.equal((await open(id)).rows[0].values[status.id], status.options[0].id);
  assert.deepEqual((await changes(rowId))[0].short, ['Status', 'Done', 'To do', 'Ada']);

  // An option that is removed stays readable, but cannot be put back.
  await ok('PATCH', `/api/columns/${status.id}`, ada, { removeOption: status.options[0].id });
  const [removed] = await changes(rowId);
  assert.deepEqual(removed.short, ['Status', 'To do', '', 'Ada']);
  assert.equal((await call('POST', `/api/changes/${removed.id}/undo`, ada)).status, 409);

  await ok('PUT', `/api/pages/${id}/access`, ada, { everyone: 'view', people: [] });
  assert.equal((await changes(rowId, bo)).length, 4);
  assert.equal((await call('POST', `/api/changes/${last.id}/undo`, bo)).status, 403);
  await ok('PUT', `/api/pages/${id}/access`, ada, { everyone: 'none', people: [] });
  assert.equal((await call('GET', `/api/rows/${rowId}/changes`, bo)).status, 404);
  assert.equal((await call('POST', `/api/changes/${last.id}/undo`, bo)).status, 404);
});

test('references have a history on both sides, without what a person may not see', async () => {
  const people = await make('Clients'), work = await make('Projects');
  const ref = await column(work, 'Client', 'reference', { targetId: people });
  const acme = await row(people, 'Acme'), beta = await row(people, 'Beta'), site = await row(work, 'Site');
  await ok('PATCH', `/api/rows/${site.id}`, ada, { values: { [ref]: [acme.id, beta.id] } });
  assert.deepEqual((await changes(site.id))[0].short, ['Client', '', 'Acme, Beta', 'Ada']);
  const [back] = await changes(acme.id);
  assert.deepEqual(back.short, ['Projects', '', 'Site', 'Ada']);
  await ok('PUT', `/api/pages/${acme.id}/access`, ada, { everyone: 'none', people: [] });
  assert.deepEqual((await changes(site.id, bo))[0].short, ['Client', '', 'Beta', 'Ada']);
  await ok('POST', `/api/changes/${back.id}/undo`, ada);
  assert.deepEqual((await open(work)).rows[0].values[ref], [beta.id]);
});

test('deleted columns come back with their values, or go for good', async () => {
  const id = await make('Columns'), other = await make('Other');
  const note = await column(id, 'Note', 'text'), ref = await column(id, 'Link', 'reference', { targetId: other });
  const target = await row(other, 'Target');
  const { id: rowId } = await row(id, 'Row', { [note]: 'keep me', [ref]: [target.id] });
  const deleted = async (of = id) => (await ok('GET', `/api/databases/${of}/deleted-columns`, ada)).columns;
  await ok('DELETE', `/api/columns/${note}`, ada);
  await ok('DELETE', `/api/columns/${ref}`, ada);
  let data = await open(id);
  assert.deepEqual([data.columns.length, data.rows[0].values], [1, {}]);
  assert.equal((await call('PATCH', `/api/rows/${rowId}`, ada, { values: { [note]: 'x' } })).status, 409);
  assert.equal((await call('PATCH', `/api/columns/${note}`, ada, { name: 'x' })).status, 404);
  assert.equal((await deleted(other)).length, 1);
  await column(id, 'Note', 'number');
  for (const col of await deleted()) await ok('POST', `/api/deleted-columns/${col.id}/restore`, ada);
  data = await open(id);
  assert.deepEqual(data.rows[0].values, { [note]: 'keep me', [ref]: [target.id] });
  assert.equal(data.columns.find((c: any) => c.id === note).name, 'Note 2');
  assert.equal((await open(other)).rows[0].values[(await open(other)).columns.at(-1).id][0], rowId);

  // Changing the type keeps the old values too.
  await ok('PATCH', `/api/columns/${note}`, ada, { type: 'number' });
  assert.equal((await open(id)).rows[0].values[note], undefined);
  const [old] = await deleted();
  assert.deepEqual([old.type, old.convertedTo, old.deletedBy], ['text', 'number', 'Ada']);
  await ok('POST', `/api/deleted-columns/${old.id}/restore`, ada);
  assert.equal((await open(id)).rows[0].values[old.id], 'keep me');

  await ok('DELETE', `/api/columns/${old.id}`, ada);
  await ok('DELETE', `/api/columns/${ref}`, ada);
  assert.equal((await call('DELETE', `/api/deleted-columns/${note}`, ada)).status, 404, 'only a deleted column can go for good');
  for (const col of await deleted()) await ok('DELETE', `/api/deleted-columns/${col.id}`, ada);
  assert.deepEqual([await deleted(), await deleted(other)], [[], []]);
  assert.ok(!JSON.stringify((await pool.query('SELECT cells FROM pages WHERE id = $1', [rowId])).rows).includes('keep me'));
  assert.equal((await pool.query('SELECT 1 FROM row_links WHERE a = $1 OR b = $1', [rowId])).rowCount, 0);
});

test('list, gallery and calendar views keep their settings', async () => {
  const id = await make('Trips');
  for (const type of ['list', 'gallery', 'calendar']) await ok('POST', `/api/databases/${id}/views`, ada, { name: type, type, config: { dateBy: 'some-column', cover: null } });
  assert.equal((await call('POST', `/api/databases/${id}/views`, ada, { name: 'x', type: 'timeline' })).status, 400);
  let { views } = await open(id);
  assert.deepEqual(views.slice(2).map((view: any) => [view.type, view.config.dateBy, view.config.cover]), [['list', 'some-column', null], ['gallery', 'some-column', null], ['calendar', 'some-column', null]]);
  await ok('PATCH', `/api/views/${views[3].id}`, ada, { config: { cover: 'page' } });
  ({ views } = await open(id));
  assert.deepEqual([views[3].config.cover, views[3].config.dateBy], ['page', 'some-column']);
});

test('a gallery gets the first picture of each page, but only of pages that the reader may open', async () => {
  const id = await make('Places');
  const rows = [await row(id, 'Nested'), await row(id, 'Plain'), await row(id, 'Hidden')].map((one) => one.id);
  const image = (url: string) => ({ type: 'image', props: { url }, children: [] });
  const write = (page: string, blocks: unknown[]) => pool.query('UPDATE pages SET content = $2 WHERE id = $1', [page, JSON.stringify(blocks)]);
  await write(rows[0], [image(''), { type: 'paragraph', content: [], children: [image('/files/first.png')] }, image('https://example.com/second.png')]);
  await write(rows[1], [{ type: 'paragraph', content: [{ type: 'text', text: 'image', styles: {} }], children: [] }]);
  await write(rows[2], [image('/files/secret.png')]);
  await ok('PUT', `/api/pages/${rows[2]}/access`, ada, { everyone: 'none', people: [] });
  const pictures = async (cookie: string) => (await ok('GET', `/api/databases/${id}/pictures?ids=${rows.join()}`, cookie)).pictures;
  assert.deepEqual(await pictures(ada), { [rows[0]]: '/files/first.png', [rows[2]]: '/files/secret.png' });
  assert.deepEqual(await pictures(bo), { [rows[0]]: '/files/first.png' });
});
