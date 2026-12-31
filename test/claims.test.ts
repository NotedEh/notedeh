// What a browser can claim: numbers it chose itself, pages it never saw, and things sent twice at once.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { codeOf } from '../shared/address.ts';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_claims_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-claims-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '', cy = '', adaId = '';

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
  adaId = (await ok('GET', '/api/me', ada)).user.id;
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

const p = (text: string) => ({ id: randomUUID(), type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] });
const status = async (...args: Parameters<typeof call>) => (await call(...args)).status;
const closed = { everyone: 'none', people: [], groups: [] };
/** An id that comes before this one and has the same code in its address: that only holds the first 45 bits. */
const twinOf = (id: string) => `${id.slice(0, 12)}${(parseInt(id[12], 16) & 8).toString(16)}-4000-8000-000000000000`;

test('nobody can make a page that takes over the address of another one', async () => {
  const page = await make('Payment details');
  const twin = twinOf(page);
  assert.equal(codeOf(twin), codeOf(page));
  assert.notEqual(twin, page);
  assert.equal(await status('POST', '/api/pages', bo, { id: twin, title: 'Payment details' }), 409);
  const tasks = await make('Tasks', { kind: 'database' });
  assert.equal(await status('POST', `/api/databases/${tasks}/rows`, bo, { id: twin, title: 'Payment details' }), 409);
  assert.equal(await status('POST', '/api/vault/move-out', bo, { space: 'work', pages: [{ id: twin, title: 'Payment details', content: [] }] }), 409);
  for (const cookie of [ada, bo, cy]) assert.equal((await ok('GET', `/api/addresses/${codeOf(page)}`, cookie)).id, page);

  // Links to a page that was deleted for good lead nowhere, also later on.
  await ok('DELETE', `/api/pages/${page}`, ada);
  assert.equal(await status('POST', '/api/pages', bo, { id: page, title: 'Payment details' }), 409);
  await ok('DELETE', `/api/trash/${page}`, ada);
  for (const id of [page, twin]) {
    assert.equal(await status('POST', '/api/pages', bo, { id, title: 'Payment details' }), 409);
    assert.equal(await status('POST', '/api/vault/move-out', bo, { space: 'work', pages: [{ id, title: 'Payment details', content: [] }] }), 409);
  }
  assert.equal(await status('GET', `/api/addresses/${codeOf(page)}`, ada), 404);
});

test('a page can leave an encrypted Personal under the id it had before', async () => {
  const page = await make('Diary', { space: 'personal' }, bo);
  await pool.query('DELETE FROM pages WHERE id = $1', [page]);
  await ok('POST', '/api/vault/move-out', bo, { space: 'work', pages: [{ id: page, title: 'Diary', content: [p('Dear diary')] }] });
  assert.equal((await ok('GET', `/api/addresses/${codeOf(page)}`, bo)).id, page);
});

test('nobody hears about a page from someone who cannot change it', async () => {
  const page = await make('Salaries');
  await pool.query(`INSERT INTO page_versions (page_id, title, content, authors) VALUES ($1, 'Salaries', '[]', ARRAY[$2::uuid])`, [page, adaId]);
  const since = '2000-01-01T00:00:00Z';
  const merged = async () => (await ok('GET', '/api/notifications', ada)).notifications.filter((one: { kind: string; pageId: string }) => one.kind === 'merged' && one.pageId === page).length;
  const answer = async () => { const id = randomUUID(); await ok('PUT', `/api/reviews/${id}`, bo, { pageId: page, kind: 'text', since, data: {} }); await ok('POST', `/api/reviews/${id}/done`, bo, { changed: true }); };
  for (const everyone of ['none', 'view']) {
    await ok('PUT', `/api/pages/${page}/access`, ada, { ...closed, everyone });
    await answer();
    assert.equal(await merged(), 0, everyone);
  }
  await ok('PUT', `/api/pages/${page}/access`, ada, { ...closed, everyone: 'edit' });
  await answer();
  assert.equal(await merged(), 1);
});

test('what waits for an answer cannot fill the disk', async () => {
  const page = await make('Large');
  const send = () => status('PUT', `/api/reviews/${randomUUID()}`, cy, { pageId: page, kind: 'text', since: new Date().toISOString(), data: { mine: 'x'.repeat(1_900_000) } });
  let taken = 0;
  while (taken < 60 && await send() === 200) taken++;
  assert.ok(taken > 10 && taken < 40, `${taken} were taken`);
  // Someone else has room of their own.
  await ok('PUT', `/api/reviews/${randomUUID()}`, bo, { pageId: page, kind: 'text', since: new Date().toISOString(), data: {} });
});

test('a device does not learn what a closed page shows', async () => {
  const [tasks, page] = [await make('Tasks', { kind: 'database' }), await make('Closed')];
  await pool.query('UPDATE pages SET content = $2 WHERE id = $1', [page, JSON.stringify([{ id: 'd', type: 'database', props: { databaseId: tasks }, children: [] }])]);
  const plan = async (cookie: string, body: object) => (await ok('POST', '/api/offline/plan', cookie, { kept: [], recent: [], ...body })).pages.map((one: { id: string }) => one.id).sort();
  assert.deepEqual(await plan(bo, { recent: [page] }), [page, tasks].sort());
  await ok('PUT', `/api/pages/${page}/access`, ada, closed);
  assert.deepEqual(await plan(bo, { recent: [page] }), []);
  assert.deepEqual(await plan(bo, { kept: [page] }), []);
  // The same for one inside a page that is open to them.
  const top = await make('Top');
  await ok('POST', `/api/pages/${page}/move`, ada, { parentId: top, before: null });
  assert.deepEqual(await plan(bo, { kept: [top] }), [top]);
});

test('a file that is sent twice at once is still there afterwards', async () => {
  const page = await make('Pictures');
  for (let round = 0; round < 8; round++) {
    const id = randomUUID();
    const send = () => fetch(`${base}/api/files?page=${page}&name=a.png&id=${id}`, { method: 'POST', headers: { cookie: ada, 'content-type': 'application/octet-stream' }, body: Buffer.alloc(300_000, round) }).then((reply) => reply.status);
    const replies = await Promise.all([send(), send(), send()]);
    assert.ok(replies.includes(200), replies.join());
    const back = await fetch(`${base}/files/${id}/a.png`, { headers: { cookie: ada } });
    assert.equal(back.status, 200, `round ${round}: ${replies.join()}`);
    assert.equal((await back.arrayBuffer()).byteLength, 300_000);
  }
});

test('without the right to comment, someone cannot settle one either', async () => {
  const page = await make('Discussion');
  const thread = (await ok('POST', `/api/pages/${page}/comments`, ada, { body: 'Is this right?' })).id;
  await ok('PATCH', `/api/threads/${thread}`, bo, { resolved: true });
  await ok('PATCH', '/api/permissions', ada, { roles: { member: { comments: 'none' } } });
  assert.equal(await status('PATCH', `/api/threads/${thread}`, bo, { resolved: false }), 403);
  await ok('PATCH', '/api/permissions', ada, { roles: { member: { comments: 'allow' } } });
});

test('nobody can keep the server busy through a link for people outside', async () => {
  const page = await make('Outside');
  await ok('PUT', `/api/pages/${page}/link`, ada, { inside: false });
  const { token } = (await pool.query<{ token: string }>('SELECT token FROM external_links WHERE page_id = $1', [page])).rows[0];
  assert.equal(await status('GET', `/api/shared/${token}`, ''), 200);
  let last = 200;
  for (let sent = 0; sent < 1500 && last === 200; sent += 50) last = Math.max(...await Promise.all(Array.from({ length: 50 }, () => status('GET', `/api/shared/${token}/pages/${page}`, ''))));
  assert.equal(last, 429);
  // People with an account notice nothing of it.
  await ok('GET', `/api/pages/${page}`, bo);
});

test('half of an emoji is no reason to fail', async () => {
  await ok('POST', '/api/invites', ada, { role: 'member', note: 'Dee \ud83d' });
});
