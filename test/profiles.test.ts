// My work, Personal and handing pages over. Runs against throwaway databases, like api.test.ts.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_profiles_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-profiles-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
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

const profile = async (id: string, cookie: string) => ok('GET', `/api/people/${id}`, cookie);
const titles = async (id: string, cookie: string) => (await profile(id, cookie)).pages.map((page: { title: string }) => page.title);
const idOf = async (cookie: string) => (await ok('GET', '/api/me', cookie)).user.id as string;

test('people say something about themselves, and colleagues see how to reach them', async () => {
  assert.deepEqual((await profile(boId, bo)).person, { id: boId, name: 'Bo', role: 'member', bio: '', timezone: '', disabled: false, email: 'bo@example.com' });
  await ok('PUT', '/api/me/profile', bo, { bio: ' Fixes bikes.\nAsk me. ', timezone: 'America/Edmonton' });
  const seen = (await profile(boId, ada)).person;
  assert.deepEqual([seen.bio, seen.timezone, seen.email], ['Fixes bikes.\nAsk me.', 'America/Edmonton', 'bo@example.com']);
  const admin = await profile(await idOf(ada), bo);
  assert.equal(admin.person.email, 'ada@example.com');
  // Names are all that members get about everyone at once.
  assert.ok(!JSON.stringify(await ok('GET', '/api/members', bo)).includes('@'));
  assert.equal((await call('GET', `/api/people/${boId}`, '')).status, 401);
  for (const wrong of [{ bio: 'x'.repeat(501), timezone: '' }, { bio: '', timezone: 'Mars/Base' }, { bio: '', timezone: '<b>' }, { bio: 1, timezone: '' }, { bio: '' }]) assert.equal((await call('PUT', '/api/me/profile', bo, wrong)).status, 400);
  assert.equal((await profile(boId, bo)).person.bio, 'Fixes bikes.\nAsk me.');
  await ok('PUT', '/api/me/profile', bo, { bio: '', timezone: '' });
  assert.equal((await call('GET', '/api/people/00000000-0000-4000-8000-000000000000', ada)).status, 404);
  assert.equal((await call('GET', '/api/people/bo', ada)).status, 400);
});

test('a profile lists what someone worked on, as far as the one who looks can open it', async () => {
  const adaId = await idOf(ada);
  const own = await make('Bike manual', {}, bo);
  const other = await make('Prices');
  await ok('PATCH', `/api/pages/${other}`, bo, { title: 'Prices 2027' });
  await make('Only Bo works here', { space: 'work' }, bo);
  await make('Only Bo reads this', { space: 'personal' }, bo);
  const later = await make('Written with others');
  await pool.query(`INSERT INTO page_versions (page_id, title, content, authors) VALUES ($1, 'Written with others', '[]', $2)`, [later, [adaId, boId]]);
  const expected = ['Written with others', 'Prices 2027', 'Bike manual'];
  assert.deepEqual(await titles(boId, ada), expected, 'the last one first');
  assert.deepEqual(await titles(boId, bo), expected, 'what is private is not in here for its owner either');

  // A closed page, and one inside it, are not there for someone who cannot open them. Nor is the title of the page around one that they can.
  const closed = await make('Salaries');
  const inside = await make('Bonuses', { parentId: closed });
  const shared = await make('Open to Bo', { parentId: closed });
  await pool.query(`UPDATE pages SET everyone = 'none' WHERE id = $1`, [closed]);
  await pool.query(`UPDATE pages SET everyone = 'view' WHERE id = $1`, [shared]);
  const seen = await profile(adaId, bo);
  assert.ok(!JSON.stringify(seen).match(/Salaries|Bonuses/), inside);
  assert.equal(seen.pages.find((page: { id: string }) => page.id === shared).parentTitle, null);
  assert.equal((await profile(adaId, ada)).pages.find((page: { id: string }) => page.id === shared).parentTitle, 'Salaries');

  await ok('DELETE', `/api/pages/${own}`, bo);
  assert.deepEqual(await titles(boId, ada), expected.slice(0, 2), 'the trash is not work');
});

test('importing pages is not working on them, changing them is', async () => {
  const id = await make('From Outline');
  await pool.query(`UPDATE pages SET origin = '{"from": "Outline", "by": "Grace", "at": null, "changed": null}', updated_at = created_at WHERE id = $1`, [id]);
  const adaId = await idOf(ada);
  assert.ok(!(await titles(adaId, ada)).includes('From Outline'));
  await ok('PATCH', `/api/pages/${id}`, ada, { title: 'From Outline, better' });
  assert.ok((await titles(adaId, ada)).includes('From Outline, better'));
});

test('the address of a page works under any title, for those who can open it', async () => {
  const { codeOf } = await import('../shared/address.ts');
  const { rows } = await pool.query('SELECT id, page_code(id) AS code FROM pages UNION SELECT u, page_code(u) FROM (SELECT gen_random_uuid() AS u FROM generate_series(1, 200)) r');
  for (const { id, code } of rows) assert.equal(codeOf(id), code, 'the database agrees with the browser');
  const id = await make('Holiday plan');
  const find = (cookie: string) => call('GET', `/api/addresses/${codeOf(id)}`, cookie);
  assert.deepEqual((await find(bo)).body, { id });
  await ok('PATCH', `/api/pages/${id}`, ada, { title: 'Summer plan' });
  assert.deepEqual((await find(bo)).body, { id });
  await pool.query(`UPDATE pages SET everyone = 'none' WHERE id = $1`, [id]);
  const closed = await find(bo), none = await call('GET', '/api/addresses/000000000', bo);
  assert.deepEqual([closed.status, closed.body], [404, none.body]);
  assert.deepEqual((await find(ada)).body, { id });
});
