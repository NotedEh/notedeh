// My work, Personal and handing pages over. Runs against throwaway databases, like api.test.ts.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_spaces_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-spaces-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { blocksToText } = await import('../shared/text.ts');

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
const make = async (title: string, more: object = {}, cookie = ada) => (await ok('POST', '/api/pages', cookie, { title, ...more })).page.id as string;
const words = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] });
/** What saving in the editor does. */
const write = (id: string, blocks: unknown[]) => pool.query('UPDATE pages SET content = $2, body = $3, ydoc = NULL WHERE id = $1', [id, JSON.stringify(blocks), blocksToText(blocks)]);
const search = async (q: string, cookie = ada) => (await ok('GET', `/api/search?q=${encodeURIComponent(q)}`, cookie)).results as { id: string; title: string; excerpt: string; parentTitle: string | null }[];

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

const move = async (id: string, cookie: string, to: object) => (await call('POST', `/api/pages/${id}/move`, cookie, to)).status;
const spaces = async (cookie: string) => new Map((await ok('GET', '/api/pages', cookie)).pages.map((page: { id: string; space: string }) => [page.id, page.space]));
const work = async (cookie = ada) => (await ok('GET', '/api/members', cookie)).members.find((member: { id: string }) => member.id === boId).workPages;
const PASSWORD = 'correct horse battery';

test('My work is closed to everyone else, and separate from Personal', async () => {
  const report = await make('Quarterly zebra', { space: 'work' }, bo), diary = await make('Diary zebra', { space: 'personal' }, bo);
  const part = await make('Part zebra', { parentId: report }, bo);
  await write(part, [words('stripes')]);
  assert.deepEqual([...(await spaces(bo))].filter(([id]) => [report, diary, part].includes(id as string)).map(([, space]) => space).sort(), ['personal', 'work', 'work']);
  const seen = await spaces(ada);
  for (const id of [report, diary, part]) assert.ok(!seen.has(id));
  for (const [method, url, json] of [
    ['GET', `/api/pages/${part}`], ['PATCH', `/api/pages/${part}`, { title: 'x' }], ['GET', `/api/pages/${part}/versions`], ['GET', `/api/pages/${part}/comments`], ['GET', `/api/export?page=${report}`],
    ['POST', `/api/pages/${part}/move`, { parentId: null, space: 'work' }], ['POST', `/api/pages/${part}/move`, { parentId: null, space: 'workspace' }], ['DELETE', `/api/pages/${report}`], ['POST', '/api/pages', { parentId: report }],
  ] as [string, string, unknown?][]) assert.equal((await call(method, url, ada, json)).status, 404, `${method} ${url}`);
  assert.deepEqual(await search('zebra'), []);
  assert.deepEqual(await search('stripes'), []);
  assert.equal((await search('zebra', bo)).length, 3);
  assert.equal((await call('GET', '/api/export?space=work', ada)).status, 404);
  // Members do not take pages of the workspace out, not even their own.
  for (const query of ['', '?space=workspace', '?space=work', `?page=${report}`, `?page=${part}`]) assert.equal((await call('GET', `/api/export${query}`, bo)).status, 403, query);
  for (const query of ['?space=personal', `?page=${diary}`]) assert.equal((await fetch(`${base}/api/export${query}`, { headers: { cookie: bo } })).status, 200, query);
  assert.equal((await call('PUT', `/api/pages/${report}/access`, bo, { everyone: 'edit', people: [] })).status, 400);
  assert.equal((await call('POST', '/api/pages', bo, { title: 'x', space: 'other' })).status, 400);
  // The order in one space does not count pages of another.
  const a = await make('A', { space: 'work' }, bo), b = await make('B', { space: 'work' }, bo);
  assert.equal(await move(b, bo, { parentId: null, before: a }), 200);
  const order = (await ok('GET', '/api/pages', bo)).pages.filter((page: { space: string; parentId: string | null }) => page.space === 'work' && !page.parentId).map((page: { title: string }) => page.title);
  assert.deepEqual(order, ['Quarterly zebra', 'B', 'A']);
  for (const id of [a, b]) await ok('DELETE', `/api/pages/${id}`, bo);
  for (const id of [a, b]) await ok('DELETE', `/api/trash/${id}`, bo);
});

test('tabs from before the update still reach the space they mean', async () => {
  const old = await make('Old tab', { personal: true }, bo);
  assert.equal((await spaces(bo)).get(old), 'personal');
  assert.equal(await move(old, bo, { parentId: null, personal: false }), 200);
  assert.equal((await spaces(bo)).get(old), 'workspace');
});

test('pages move out of Personal and never back, with what is inside them', async () => {
  const top = await make('Mover', { space: 'personal' }, bo), kid = await make('Mover kid', { parentId: top }, bo);
  for (const space of ['work', 'workspace', 'work', 'workspace']) {
    assert.equal(await move(top, bo, { parentId: null, space }), 200);
    const now = await spaces(bo);
    assert.deepEqual([now.get(top), now.get(kid)], [space, space]);
    assert.equal((await spaces(ada)).has(kid), space === 'workspace');
    // Not to the top of Personal, not into a page there, and not a part of it on its own.
    const diary = await make('Diary page', { space: 'personal' }, bo);
    for (const id of [top, kid]) {
      for (const to of [{ parentId: null, space: 'personal' }, { parentId: null, personal: true }, { parentId: diary }]) assert.equal(await move(id, bo, to), 403);
    }
    assert.equal((await spaces(bo)).get(kid), space);
  }
  // Following a parent into another space.
  const folder = await make('Folder', { space: 'work' }, bo);
  assert.equal(await move(top, bo, { parentId: folder }), 200);
  assert.equal((await spaces(bo)).get(kid), 'work');
  // What someone else made cannot be taken away from them.
  const shared = await make('By Ada');
  for (const space of ['work', 'personal']) assert.equal(await move(shared, bo, { parentId: null, space }), 403);
});

test('databases in My work and Personal cannot refer to each other', async () => {
  const [mine, job] = [await make('Private list', { kind: 'database', space: 'personal' }, bo), await make('Job list', { kind: 'database', space: 'work' }, bo)];
  assert.equal((await call('POST', `/api/databases/${job}/columns`, bo, { name: 'Ref', type: 'reference', targetId: mine })).status, 400);
  assert.equal((await call('POST', `/api/databases/${mine}/columns`, bo, { name: 'Ref', type: 'reference', targetId: job })).status, 400);
});

test('an admin can take over My work only once the account is off, and never Personal', async () => {
  const take = (cookie: string, id = boId) => call('POST', `/api/members/${id}/take-work`, cookie, {});
  const { rows: before } = await pool.query<{ id: string; work: boolean }>('SELECT id, work FROM pages WHERE owner_id = $1', [boId]);
  const thrown = await make('Thrown away', { space: 'work' }, bo);
  await ok('DELETE', `/api/pages/${thrown}`, bo);
  const jobs = before.filter((page) => page.work).map((page) => page.id), own = before.filter((page) => !page.work).map((page) => page.id);
  assert.ok(jobs.length > 3 && own.length > 1);
  assert.equal(await work(), jobs.length + 1);
  assert.equal(await work(bo), undefined);

  assert.equal((await take(ada)).status, 409);
  assert.equal((await take(bo)).status, 403);
  assert.equal((await call('POST', `/api/members/00000000-0000-4000-8000-000000000000/take-work`, ada, {})).status, 404);
  await ok('PATCH', `/api/members/${boId}`, ada, { disabled: true });
  assert.ok(!(await spaces(ada)).has(jobs[0]), 'turning off alone opens nothing');

  const { pageId } = (await take(ada)).body;
  const { pages } = await ok('GET', '/api/pages', ada);
  const folder = pages.find((page: { id: string }) => page.id === pageId);
  assert.deepEqual([folder.title, folder.space, folder.parentId], ['Work of Bo', 'work', null]);
  const inside = pages.filter((page: { parentId: string }) => page.parentId === pageId).map((page: { title: string }) => page.title);
  assert.deepEqual(inside.sort(), ['Folder', 'Job list', 'Quarterly zebra']);
  for (const id of jobs) assert.equal((await call('GET', `/api/pages/${id}`, ada)).status, 200);
  for (const id of own) assert.equal((await call('GET', `/api/pages/${id}`, ada)).status, 404);
  assert.deepEqual((await search('zebra')).map((hit) => hit.title).sort(), ['Part zebra', 'Quarterly zebra']);
  await ok('POST', `/api/trash/${thrown}/restore`, ada);
  assert.equal((await spaces(ada)).get(thrown), 'work');
  assert.equal((await take(ada)).status, 409);

  // Not to somewhere the next admin could not get them back from.
  assert.equal(await move(jobs[0], ada, { parentId: null, space: 'personal' }), 403);
  assert.equal(await move(pageId, ada, { parentId: null, space: 'personal' }), 403);
  // Sharing them is fine.
  assert.equal(await move(pageId, ada, { parentId: null, space: 'workspace' }), 200);

  await ok('PATCH', `/api/members/${boId}`, ada, { disabled: false });
  bo = (await call('POST', '/api/login', '', { email: 'bo@example.com', password: PASSWORD })).cookie;
  assert.equal(await work(), 0);
  const back = await spaces(bo);
  assert.ok([...back.values()].includes('personal'));
  assert.ok(!back.has(thrown));
});
