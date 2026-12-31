// Work that was done without a connection: what the server compares when it comes in, and copies of pages on a device.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';
import * as Y from 'yjs';
import type { Block } from '../shared/merge.ts';
import { blocksIn } from '../shared/patch.ts';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_offline_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-offline-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '', cy = '', adaId = '', boId = '';

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': 'application/json' }) }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };
const make = async (title: string, more: object = {}, cookie = ada) => (await ok('POST', '/api/pages', cookie, { title, ...more })).page.id as string;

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
  const join = async (who: string, role: string) => (await call('POST', `/api/links/${(await ok('POST', '/api/invites', ada, { role, note: who })).path.split('/').pop()}`, '', { name: who, email: `${who.toLowerCase()}@example.com`, password })).cookie;
  cy = await join('Cy', 'member');
  [adaId, boId] = await Promise.all([ada, bo].map(async (one) => (await ok('GET', '/api/me', one)).user.id));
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

const p = (id: string, text: string) => ({ id, type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] });
const status = async (...args: Parameters<typeof call>) => (await call(...args)).status;

/** A database of Ada that Bo can change, with one row and a column of each kind that matters here. */
async function database() {
  const id = await make('Tasks', { kind: 'database' });
  const column = async (type: string, more: object = {}) => (await ok('POST', `/api/databases/${id}/columns`, ada, { name: type, type, ...more })).id as string;
  const columns = { text: await column('text'), number: await column('number'), person: await column('person'), tags: await column('multiselect') };
  const tag = async (name: string) => (await ok('PATCH', `/api/columns/${columns.tags}`, ada, { addOption: { name } })).option.id as string;
  const tags = [await tag('red'), await tag('green'), await tag('blue')];
  const row = (await ok('POST', `/api/databases/${id}/rows`, ada, { title: 'Row', values: { [columns.text]: 'before', [columns.tags]: [tags[0]] } })).row.id as string;
  const values = async () => (await ok('GET', `/api/databases/${id}`, ada)).rows.find((one: { id: string }) => one.id === row).values;
  const set = (cookie: string, column: string, value: unknown, was?: unknown) => ok('PATCH', `/api/rows/${row}`, cookie, { values: { [column]: value }, ...(was !== undefined && { was: { [column]: was } }) });
  return { id, columns, tags, row, values, set };
}

test('cells: what fits comes together, two answers are a question', async () => {
  const { columns, tags, row, values, set } = await database();
  await set(bo, columns.text, 'from Bo');
  // Ada was offline and had seen "before".
  assert.deepEqual((await set(ada, columns.text, 'from Ada', 'before')).clashes, { [columns.text]: { now: 'from Bo', by: 'Bo' } });
  assert.equal((await values())[columns.text], 'from Bo');
  assert.deepEqual((await set(ada, columns.text, 'from Bo', 'before')).clashes, {});
  // Another cell is no question, nor is one that nobody touched since.
  assert.deepEqual((await set(ada, columns.number, 5, null)).clashes, {});
  assert.deepEqual((await set(ada, columns.text, 'again', 'from Bo')).clashes, {});
  await set(bo, columns.tags, [tags[0], tags[1]]);
  assert.deepEqual((await set(ada, columns.tags, [tags[2]], [tags[0]])).clashes, {});
  await set(bo, columns.person, [boId], undefined);
  await set(ada, columns.person, [adaId], null);
  assert.deepEqual(await values(), { [columns.text]: 'again', [columns.number]: 5, [columns.tags]: [tags[1], tags[2]], [columns.person]: [boId, adaId] });
  // Without "was", the last one wins, as always.
  await set(bo, columns.text, 'last');
  assert.equal((await values())[columns.text], 'last');
  await ok('DELETE', `/api/columns/${columns.number}`, bo);
  assert.equal(await status('PATCH', `/api/rows/${row}`, ada, { values: { [columns.number]: 6 }, was: { [columns.number]: 5 } }), 409);
});

test('references that both sides added come together', async () => {
  const [people, tasks] = [await make('People', { kind: 'database' }), await make('Tasks', { kind: 'database' })];
  const { id: column } = await ok('POST', `/api/databases/${tasks}/columns`, ada, { name: 'Who', type: 'reference', targetId: people });
  const [x, y, z] = await Promise.all(['x', 'y', 'z'].map(async (title) => (await ok('POST', `/api/databases/${people}/rows`, ada, { title })).row.id));
  const row = (await ok('POST', `/api/databases/${tasks}/rows`, ada, { values: { [column]: [x] } })).row.id;
  await ok('PATCH', `/api/rows/${row}`, bo, { values: { [column]: [x, y] } });
  assert.deepEqual((await ok('PATCH', `/api/rows/${row}`, ada, { values: { [column]: [z] }, was: { [column]: [x] } })).clashes, {});
  assert.deepEqual(new Set((await ok('GET', `/api/databases/${tasks}`, ada)).rows[0].values[column]), new Set([y, z]));
});

test('titles, places and deleting', async () => {
  const [page, a, b] = [await make('One'), await make('A'), await make('B')];
  await ok('PATCH', `/api/pages/${page}`, bo, { title: 'Two' });
  assert.deepEqual((await ok('PATCH', `/api/pages/${page}`, ada, { title: 'Three', was: { title: 'One' } })).clashes, { title: { now: 'Two', by: 'Bo' } });
  assert.deepEqual((await ok('PATCH', `/api/pages/${page}`, ada, { icon: '🙂', was: { icon: '' } })).clashes, {});
  assert.equal((await ok('GET', `/api/pages/${page}`, ada)).page.title, 'Two');

  await ok('POST', `/api/pages/${page}/move`, bo, { parentId: a });
  assert.deepEqual((await ok('POST', `/api/pages/${page}/move`, ada, { parentId: b, was: { parentId: null } })).clash, { title: 'A' });
  assert.equal((await ok('POST', `/api/pages/${page}/move`, ada, { parentId: b, was: { parentId: a } })).clash, undefined);
  // The same move twice is fine, and one into itself never is.
  assert.equal((await ok('POST', `/api/pages/${page}/move`, ada, { parentId: b, was: { parentId: null } })).clash, undefined);
  assert.equal(await status('POST', `/api/pages/${b}/move`, ada, { parentId: page, was: { parentId: null } }), 400);

  const seen = new Date().toISOString();
  const kid = await make('Kid', { parentId: page }, bo);
  assert.deepEqual((await ok('DELETE', `/api/pages/${page}?seen=${seen}`, ada)).clash, { by: 'Bo' });
  assert.equal(await status('GET', `/api/pages/${kid}`, ada), 200);
  assert.equal((await ok('DELETE', `/api/pages/${page}?seen=${new Date(Date.now() + 1000).toISOString()}`, ada)).clash, undefined);
  assert.equal(await status('DELETE', `/api/pages/${b}?seen=yesterday`, ada), 400);
});

test('what was made offline is made once, also when it is sent twice', async () => {
  const id = randomUUID();
  for (let i = 0; i < 2; i++) assert.equal((await ok('POST', '/api/pages', ada, { id, title: 'Made on a plane' })).page.id, id);
  assert.equal((await pool.query("SELECT 1 FROM pages WHERE title = 'Made on a plane'")).rowCount, 1);
  // Someone else cannot find out what it is, or take it over.
  assert.equal(await status('POST', '/api/pages', bo, { id, title: 'Mine now' }), 409);
  await ok('PUT', `/api/pages/${id}/access`, ada, { everyone: 'none', people: [], groups: [] });
  assert.equal(await status('POST', '/api/pages', bo, { id, title: 'Mine now' }), 409);

  const tasks = await make('Tasks', { kind: 'database' });
  const row = randomUUID();
  for (let i = 0; i < 2; i++) assert.equal((await ok('POST', `/api/databases/${tasks}/rows`, ada, { id: row, title: 'Row' })).row.id, row);
  assert.equal((await ok('GET', `/api/databases/${tasks}`, ada)).rows.length, 1);

  const [comment, threadId] = [randomUUID(), randomUUID()];
  for (let i = 0; i < 2; i++) await ok('POST', `/api/pages/${tasks}/comments`, bo, { id: comment, threadId, body: 'Hello' });
  const reply = randomUUID();
  for (let i = 0; i < 2; i++) await ok('POST', `/api/threads/${threadId}/comments`, ada, { id: reply, body: 'Yes' });
  const { threads } = await ok('GET', `/api/pages/${tasks}/comments`, ada);
  assert.deepEqual(threads.map((thread: { comments: { body: string }[] }) => thread.comments.map((one) => one.body)), [['Hello', 'Yes']]);
  assert.equal(await status('POST', `/api/pages/${tasks}/comments`, ada, { id: comment, body: 'Taken' }), 409);
  assert.equal(await status('POST', `/api/pages/${tasks}/comments`, ada, { threadId, body: 'Taken' }), 409);

  const file = randomUUID();
  const send = (cookie: string, content: string) => fetch(`${base}/api/files?page=${tasks}&name=a.png&id=${file}`, { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream' }, body: content });
  assert.equal(((await (await send(ada, 'one')).json()) as { url: string }).url, `/files/${file}/a.png`);
  assert.equal((await send(ada, 'two')).status, 200);
  assert.equal((await send(bo, 'three')).status, 409);
  assert.equal(await (await fetch(`${base}/files/${file}/a.png`, { headers: { cookie: ada } })).text(), 'one');
});

test('a device gets the pages that belong on it, and only while their owner may keep copies', async () => {
  const top = await make('Top');
  const [kid, closed, other] = [await make('Kid', { parentId: top }), await make('Closed', { parentId: top }), await make('Other')];
  await ok('PUT', `/api/pages/${closed}/access`, ada, { everyone: 'none', people: [], groups: [] });
  const plan = async (cookie: string, kept: string[], recent: string[]) => (await ok('POST', '/api/offline/plan', cookie, { kept, recent })).pages.map((page: { id: string; kept: boolean }) => [page.id, page.kept]);
  assert.deepEqual(new Map(await plan(bo, [top], [other, closed])), new Map([[top, true], [kid, true], [other, false]]));
  assert.deepEqual(new Map(await plan(ada, [top], [])), new Map([[top, true], [kid, true], [closed, true]]));

  await pool.query('UPDATE pages SET content = $2 WHERE id = $1', [kid, JSON.stringify([p('k', 'On the plane')])]);
  const { pages } = await ok('GET', `/api/offline/pages?ids=${kid},${closed}`, bo);
  assert.deepEqual(pages.map((page: { id: string; content: unknown; page: { title: string } }) => [page.id, (page.content as Block[])[0].id, page.page.title]), [[kid, 'k', 'Kid']]);
  // That is in the activity log, once.
  await ok('GET', `/api/offline/pages?ids=${kid}`, bo);
  assert.equal((await ok('GET', `/api/activity?page=${kid}&group=copies`, ada)).entries.filter((entry: { kind: string }) => entry.kind === 'page-kept').length, 1);

  await ok('PATCH', '/api/permissions', ada, { roles: { member: { offline: 'none' } } });
  for (const [method, path, body] of [['POST', '/api/offline/plan', { kept: [], recent: [] }], ['GET', `/api/offline/pages?ids=${kid}`], ['GET', `/api/offline/databases/${kid}`]] as const) assert.equal(await status(method, path, bo, body), 403, path);
  assert.ok(!(await ok('GET', '/api/me', bo)).user.can.includes('offline'));
  await ok('PATCH', '/api/permissions', ada, { roles: { member: { offline: 'allow' } } });
});

test('the version from offline stays in the history, and the page itself does not change by it', async () => {
  const page = await make('Plan');
  await pool.query('UPDATE pages SET content = $2 WHERE id = $1', [page, JSON.stringify([p('a', 'As it was')])]);
  const versions = async () => (await ok('GET', `/api/pages/${page}/versions`, ada)).versions as { offline: boolean; authors: string[] }[];
  const keep = () => ok('POST', `/api/pages/${page}/offline-version`, bo, { content: [p('a', 'As Bo wrote it \0')] });
  await keep();
  const { length } = await versions();
  await keep();
  assert.equal((await versions()).length, length);
  assert.deepEqual((await versions()).filter((version) => version.offline).map((version) => version.authors), [['Bo']]);
  const state = Buffer.from((await ok('GET', `/api/offline/pages?ids=${page}`, ada)).pages[0].state, 'base64');
  assert.equal(((blocksIn(new Uint8Array(state))[0].content) as { text: string }[])[0].text, 'As it was');
  assert.ok(Y.decodeStateVector(Y.encodeStateVectorFromUpdate(new Uint8Array(state))).size > 0);
  assert.equal(await status('POST', `/api/pages/${page}/offline-version`, bo, { content: [{ type: 'nonsense' }] }), 400);
  assert.equal(await status('POST', `/api/pages/${page}/offline-version`, bo, {}), 400);
});

test('what waits for an answer is only seen by the person it waits for', async () => {
  const page = await make('Plan');
  const since = new Date(Date.now() - 1000).toISOString();
  await pool.query(`INSERT INTO page_versions (page_id, title, content, authors) VALUES ($1, 'Plan', '[]', ARRAY[$2::uuid])`, [page, adaId]);
  const id = randomUUID();
  const review = { pageId: page, kind: 'text', since, data: { mine: 'secret draft' } };
  for (let i = 0; i < 2; i++) await ok('PUT', `/api/reviews/${id}`, bo, review);
  await ok('PUT', `/api/reviews/${id}`, cy, { ...review, data: { mine: 'taken' } });
  assert.deepEqual((await ok('GET', '/api/reviews', bo)).reviews.map((one: any) => [one.id, one.title, one.level, one.data.mine]), [[id, 'Plan', 'edit', 'secret draft']]);
  for (const cookie of [ada, cy]) assert.deepEqual((await ok('GET', '/api/reviews', cookie)).reviews, []);
  await ok('POST', `/api/reviews/${id}/done`, cy, { changed: true });
  assert.equal((await ok('GET', '/api/reviews', bo)).reviews.length, 1);

  // Once the page is closed to them, they keep what they wrote but do not hear about the page.
  await ok('PUT', `/api/pages/${page}/access`, ada, { everyone: 'none', people: [], groups: [] });
  await ok('PATCH', `/api/pages/${page}`, ada, { title: 'Secret plan' });
  assert.deepEqual((await ok('GET', '/api/reviews', bo)).reviews.map((one: any) => [one.title, one.level, one.data.mine]), [[null, null, 'secret draft']]);
  await ok('PUT', `/api/pages/${page}/access`, ada, { everyone: 'edit', people: [], groups: [] });

  await ok('POST', `/api/reviews/${id}/done`, bo, { changed: true });
  assert.deepEqual((await ok('GET', '/api/reviews', bo)).reviews, []);
  const merged = async (cookie: string) => (await ok('GET', '/api/notifications', cookie)).notifications.filter((one: { kind: string }) => one.kind === 'merged').length;
  assert.deepEqual([await merged(ada), await merged(cy)], [1, 0]);
  // The whole text of a long page that was closed meanwhile.
  await ok('PUT', `/api/reviews/${randomUUID()}`, cy, { ...review, data: { mine: 'x'.repeat(5_000_000) } });
  for (const wrong of [{ ...review, kind: 'other' }, { ...review, since: 'then' }, { ...review, data: null }, { ...review, pageId: 'x' }]) assert.equal(await status('PUT', `/api/reviews/${randomUUID()}`, bo, wrong), 400);
});
