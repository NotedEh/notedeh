// The demo: the sample workspace, what a copy of it may not do, and that visitors stay apart. Runs the real door, which starts real copies.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import pg from 'pg';
import { WebSocket } from 'ws';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_demo_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-demo-'));
const databaseUrl = Object.assign(new URL(url), { pathname: `/${name}` }).href;
Object.assign(process.env, { DATA_DIR: dataDir, WEB_DIR: 'web/public', DATABASE_URL: databaseUrl });
const { openDoor } = await import('../server/demo/door.ts');
const { blocksToUpdate } = await import('../shared/content.ts');
const schema = await import('../shared/schema.ts');

const root = new pg.Client({ connectionString: url });
let door: Awaited<ReturnType<typeof openDoor>>;
let base = '';

type Reply = { status: number; body: any; text: string; cookies: string[]; location: string | null };
async function call(method: string, where: string, cookie = '', json?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const raw = json instanceof Uint8Array;
  const response = await fetch(base + where, { method, redirect: 'manual', headers: { cookie, ...(json !== undefined && { 'content-type': raw ? 'application/octet-stream' : 'application/json' }), ...headers }, body: json === undefined ? undefined : raw ? json as BodyInit : JSON.stringify(json) });
  const text = await response.text();
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* a page */ }
  return { status: response.status, body, text, cookies: response.headers.getSetCookie().map((one) => one.split(';')[0]), location: response.headers.get('location') };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${reply.text.slice(0, 300)}`); return reply.body; };
/** Each from its own address, unless a test is about that. */
let visitors = 0;
const enter = async (from = `10.0.0.${++visitors}`) => {
  const reply = await call('POST', '/demo/start', '', undefined, { 'x-forwarded-for': from });
  assert.equal(reply.status, 303, reply.text);
  return { cookie: reply.cookies.join('; '), copy: door.copies.get(reply.cookies[0].split('=')[1].split('.')[0])! };
};
const listen = async (opened: typeof door) => { await new Promise<void>((resolve) => { opened.server.listen(0, '127.0.0.1', resolve); }); return `http://127.0.0.1:${(opened.server.address() as AddressInfo).port}`; };
const count = async (sql: string, ...values: unknown[]) => (await root.query(sql, values)).rowCount;
const socketTo = (cookie: string) => new Promise<{ status: number; socket: WebSocket }>((resolve) => {
  const socket = new WebSocket(`${base.replace('http', 'ws')}/collab`, { headers: { cookie } });
  socket.on('open', () => resolve({ status: 101, socket })).on('unexpected-response', (_request, answer) => resolve({ status: answer.statusCode!, socket })).on('error', () => {});
});

const limits = { copies: 4, perAddress: 2, startsPerHour: 3, idleMinutes: 30, hours: 3, copyMb: 150 };
const settings = { ...limits, closed: false, publicUrl: 'http://demo.example', databaseUrl, folder: path.join(dataDir, 'copies'), webDir: path.resolve('web/public'), trustedProxies: 1 };

before(async () => {
  await root.connect();
  await root.query(`CREATE DATABASE ${name}`);
  door = await openDoor(settings);
  base = await listen(door);
});
after(async () => {
  if (door?.server.listening) await door.close({ clean: true });
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

test('the sample workspace shows one of everything that a page can hold', async () => {
  const db = new pg.Client({ connectionString: databaseUrl.replace(name, `${name}_demo_sample`) });
  await db.connect();
  const { rows } = await db.query<{ title: string; content: any[]; ydoc: Buffer | null; kind: string }>('SELECT title, content, ydoc, kind FROM pages');
  const { rows: [{ views, columns, roles, files, notes, versions, threads }] } = await db.query(
    `SELECT (SELECT array_agg(DISTINCT type) FROM database_views) AS views, (SELECT array_agg(DISTINCT type) FROM database_columns) AS columns, (SELECT array_agg(DISTINCT role) FROM users) AS roles,
       (SELECT count(*)::int FROM files) AS files, (SELECT count(*)::int FROM notifications WHERE read_at IS NULL) AS notes, (SELECT max(n)::int FROM (SELECT count(*) AS n FROM page_versions GROUP BY page_id) v) AS versions, (SELECT count(*)::int FROM comment_threads WHERE anchor IS NOT NULL) AS threads`);
  const { rows: secrets } = await db.query('SELECT 1 FROM sessions UNION ALL SELECT 1 FROM identities UNION ALL SELECT 1 FROM links');
  await db.end();
  const said = JSON.stringify(rows.map((page) => page.content));
  const types = Object.values(schema).flatMap((one) => (typeof one === 'object' && 'type' in one ? [one.type as string] : []));
  for (const type of [...types, 'heading', 'quote', 'codeBlock', 'table', 'image', 'video', 'audio', 'file', 'divider', 'bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem']) assert.ok(said.includes(`"type":"${type}"`) || said.includes(`"type": "${type}"`), `the sample has no ${type}`);
  for (const page of rows) if (page.content.length > 0) { blocksToUpdate(page.content); assert.ok(page.ydoc, page.title); }
  const { VIEW_TYPES, COLUMN_TYPES } = await import('../shared/database.ts');
  assert.deepEqual([[...VIEW_TYPES].filter((type) => !views.includes(type)), [...COLUMN_TYPES].filter((type) => !columns.includes(type)), roles.length], [[], [], 4]);
  assert.ok(files >= 8 && notes >= 4 && versions >= 3 && threads >= 2);
  assert.equal(secrets.length, 0, 'nobody can sign in with something that is in every copy');
});

test('everything in the server that contacts another machine stops in a demo', async () => {
  const known = ['chat/services.ts', 'link-preview.ts', 'mail/smtp.ts', 'sso.ts'];
  const found: string[] = [];
  for (const file of await readdir('server', { recursive: true })) {
    if (!file.endsWith('.ts') || file.startsWith('demo/')) continue;
    const code = await readFile(path.join('server', file), 'utf8');
    if (!/(?<![\w.])fetch\(|from 'node:(net|tls|https|http2|dgram|child_process)'|import http[ ,]/.test(code.replace(/import type .*|import \{ (createServer|type )[^}]*\} from 'node:http'/g, ''))) continue;
    found.push(file);
    assert.ok(code.includes('stayInside();'), `${file} contacts others without asking whether this is a demo`);
  }
  assert.deepEqual(found.sort(), known);
});

test('a visitor gets in with one click, and a second person with a link', async () => {
  for (const where of ['/', '/page/something', '/admin']) assert.match((await call('GET', where)).text, /Start the demo/);
  assert.deepEqual([(await call('GET', '/api/me')).status, (await call('GET', '/api/me')).body.demo], [410, 'ended']);
  // Another website cannot start one, or end the one that is open.
  for (const where of ['/demo/start', '/demo/again']) assert.equal((await call('POST', where, '', undefined, { origin: 'https://evil.example' })).status, 500);
  assert.equal((await call('GET', '/demo/start')).location, '/');

  const { cookie, copy } = await enter();
  const me = await ok('GET', '/api/me', cookie);
  assert.deepEqual([me.user.role, me.demo.id, me.demo.people.length, me.workspace], ['super', copy.id, 6, 'Quillfeather Canoes']);
  assert.ok(!JSON.stringify(me).includes(copy.key) && !JSON.stringify(me).includes(copy.secret));
  assert.ok((await ok('GET', '/api/pages', cookie)).pages.length > 15);

  const link = new URL(me.demo.link).pathname;
  assert.match((await call('GET', link)).text, /was written by that person/);
  const second = (await call('POST', link)).cookies.join('; ');
  assert.equal((await ok('GET', '/api/me', second)).user.role, 'member');
  for (const wrong of [`${link}x`, link.replace(copy.id, '0'.repeat(16)), `/demo/join/${copy.id}.${copy.secret}`]) assert.equal((await call('POST', wrong)).status, 404);

  // Going on as someone else, who sees less.
  const jonah = me.demo.people.find((person: { role: string }) => person.role === 'external');
  const outside = `${cookie.split('; ')[0]}; ${(await call('POST', '/api/demo/person', cookie, { id: jonah.id })).cookies[0]}`;
  assert.deepEqual((await ok('GET', '/api/pages', outside)).pages.map((page: { title: string }) => page.title), ['Spring catalogue']);

  const { status, socket } = await socketTo(cookie);
  assert.equal(status, 101);
  assert.equal((await socketTo(cookie.split('; ')[1])).status, 410);
  assert.equal((await socketTo(cookie.split('; ')[0])).status, 401);
  const closed = new Promise((resolve) => { socket.on('close', resolve); });
  await door.copies.end(copy);
  await closed;
  assert.equal((await call('GET', '/api/me', cookie)).status, 410);
  assert.match((await call('GET', '/', cookie)).text, /Start the demo/);
});

test('what would leave the demo, or ask for a password, is off for its super admin too', async () => {
  const { cookie, copy } = await enter();
  const { user, demo } = await ok('GET', '/api/me', cookie);
  const { pages } = await ok('GET', '/api/pages', cookie);
  const mail = { host: 'mail.example.com', port: 587, security: 'starttls', user: '', password: '', from: 'a@example.com', words: true };
  const off: [string, string, unknown?][] = [
    ['POST', '/api/invites', { role: 'member' }], ['POST', `/api/members/${demo.people[1].id}/reset`], ['POST', '/api/me/password', { password: 'correct horse battery' }], ['POST', '/api/login', { email: 'a@example.com', password: 'x' }],
    ['POST', '/api/setup', {}], ['POST', '/api/links/abc', {}], ['POST', '/api/sso/google/start', {}], ['GET', '/api/sso/google/callback'], ['PUT', `/api/pages/${pages[0].id}/link`, {}], ['POST', '/api/link-preview', { url: 'https://example.com' }],
    ['POST', '/api/picture', { url: 'https://example.com/a.png' }], ['POST', '/api/me/chats/slack', {}], ['POST', '/api/me/chats/slack/code', {}],
    ...([['mail', mail], ['slack', { token: 'xoxb-1', words: true }], ['discord', { token: 'x', words: true }], ['google', { clientId: 'a', clientSecret: 'b' }], ['address', base], ['linkPreviews', true], ['externalLinks', 'on'], ['uploadMb', 5000], ['importMb', 5000], ['backupHours', 1], ['backupKeep', 3]] as const)
      .map(([key, value]): [string, string, unknown] => ['PATCH', '/api/settings', { [key]: value }]),
  ];
  for (const [method, where, body] of off) {
    const reply = await call(method, where, cookie, body);
    assert.deepEqual([reply.status, reply.body.error], [403, 'This is switched off in the demo.'], `${method} ${where} ${JSON.stringify(body)}`);
  }
  await ok('PATCH', '/api/settings', cookie, { workspace: 'My canoes', activityDays: 40 });
  // Files: two megabytes each, and not without end.
  const file = (mb: number) => call('POST', `/api/files?page=${pages[0].id}&name=a.png`, cookie, new Uint8Array(mb * 1024 * 1024));
  assert.equal((await file(3)).status, 413);
  const sent = [];
  for (let n = 0; n < 11; n++) sent.push((await file(1.9)).status);
  assert.deepEqual([sent[0], sent.at(-1)], [200, 413]);
  // Markdown is read without a second thread here.
  const imported = await call('POST', '/api/import?name=a.md', cookie, new TextEncoder().encode('# Hello\n\nSome *words*.'));
  assert.equal(imported.status, 200, imported.text);

  // Past the door, nothing answers. And the door does not hand on what a visitor made up.
  const past = (headers: Record<string, string>) => new Promise<number>((resolve) => { http.get({ socketPath: copy.socket, path: '/api/me', headers }, (answer) => { answer.resume(); resolve(answer.statusCode!); }); });
  assert.deepEqual([await past({}), await past({ 'x-notedeh-demo': 'x' }), await past({ 'x-notedeh-demo': copy.key })], [403, 403, 200]);
  assert.equal((await ok('GET', '/api/me', cookie, undefined, { 'x-notedeh-demo': 'x' })).user.id, user.id);
  await door.copies.end(copy);
});

test('one copy cannot reach another, the door, or anything else on the machine', { skip: process.platform !== 'linux' }, async () => {
  const [mine, other] = [await enter(), await enter()];
  // With the cookies of one, nobody is signed in at the other, even though both came from the same sample.
  const mixed = `${other.cookie.split('; ')[0]}; ${mine.cookie.split('; ')[1]}`;
  assert.equal((await ok('GET', '/api/me', mixed)).user, null);
  assert.equal((await call('GET', '/api/me', `notedeh-demo=${other.copy.id}.${mine.copy.secret}`)).status, 410);

  // What someone could do who takes over the process of a copy.
  const environment = Object.fromEntries((await readFile(`/proc/${mine.copy.process.pid}/environ`, 'utf8')).split('\0').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  assert.ok(!Object.values(environment).some((value) => value.includes(new URL(url).password) && value.startsWith('postgres://postgres')));
  const connect = async (database: string) => {
    const client = new pg.Client({ connectionString: Object.assign(new URL(environment.DATABASE_URL), { pathname: `/${database}` }).href });
    await client.connect();
    return client;
  };
  for (const database of [name, `${name}_demo_sample`, `${name}_demo_${other.copy.id}`]) await assert.rejects(connect(database), /permission denied for database/, database);
  const own = await connect(`${name}_demo_${mine.copy.id}`);
  for (const sql of ['CREATE TABLE mine (id int)', 'DROP TABLE users', "UPDATE migrations SET name = 'x'", 'CREATE ROLE someone', 'CREATE DATABASE another', "COPY users TO PROGRAM 'cat'", "SELECT pg_read_file('/etc/passwd')", `SET ROLE postgres`, 'SELECT rolpassword FROM pg_authid']) await assert.rejects(own.query(sql), /permission denied|must be owner|must be/i, sql);
  await own.end();

  const probe = path.join(dataDir, 'copies', mine.copy.id, 'probe.mjs');
  await writeFile(probe, `import fs from 'node:fs'; import { execSync } from 'node:child_process'; import { Worker } from 'node:worker_threads';
    const can = (work) => { try { work(); return true; } catch { return false; } };
    console.log(JSON.stringify([
      can(() => fs.readdirSync(${JSON.stringify(path.join(dataDir, 'copies', mine.copy.id))})), can(() => fs.readFileSync('/proc/${process.pid}/environ')), can(() => fs.readFileSync('/etc/passwd')),
      can(() => fs.readdirSync(${JSON.stringify(path.join(dataDir, 'copies', other.copy.id))})), can(() => fs.readdirSync(${JSON.stringify(path.join(dataDir, 'copies', 'sample'))})),
      can(() => fs.writeFileSync(${JSON.stringify(path.resolve('server/main.ts.tmp'))}, '')), can(() => execSync('id')), can(() => new Worker('1', { eval: true })),
    ]));`);
  const args = mine.copy.process.spawnargs.slice(1, -1);
  const { stdout } = await promisify(execFile)(process.execPath, [...args, probe]);
  assert.deepEqual(JSON.parse(stdout), [true, false, false, false, false, false, false, false]);
  await Promise.all([door.copies.end(mine.copy), door.copies.end(other.copy)]);
});

test('there are limits, and a copy that ends leaves nothing', async () => {
  const from = '10.9.9.9';
  const first = await enter(from);
  const second = await enter(from);
  const refused = await call('POST', '/demo/start', '', undefined, { 'x-forwarded-for': from });
  assert.equal(refused.status, 429);
  assert.match(refused.text, /many demos from your internet address/);
  // Starting over makes room for itself, but not without end.
  const again = await call('POST', '/demo/again', second.cookie, undefined, { 'x-forwarded-for': from });
  assert.equal(again.status, 303);
  assert.equal(door.copies.get(second.copy.id), undefined);
  assert.equal((await call('POST', '/demo/again', again.cookies.join('; '), undefined, { 'x-forwarded-for': from })).status, 429);
  await ok('GET', '/api/me', again.cookies.join('; '));
  assert.equal(door.copies.count, 2);

  const others = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => call('POST', '/demo/start', '', undefined, { 'x-forwarded-for': `10.8.0.${n}` })));
  assert.equal(others.filter((reply) => reply.status === 303).length, 2, 'four at once, and two were there');
  assert.match(others.find((reply) => reply.status === 200)!.text, /in use right now/);
  assert.deepEqual(await ok('GET', '/demo/status'), { open: true, copies: 4, most: 4 });

  // Nobody came in, so they go soon. Then one that was used, but not for a while.
  await ok('GET', '/api/pages', first.cookie);
  await door.copies.sweep(Date.now() + 5 * 60_000);
  assert.deepEqual([door.copies.count, Boolean(door.copies.get(first.copy.id))], [1, true]);
  const { socket } = await socketTo(first.cookie);
  await door.copies.sweep(Date.now() + 40 * 60_000);
  assert.equal(door.copies.count, 1, 'a tab is still open');
  socket.close();
  while (first.copy.open.size > 0) await new Promise((resolve) => setTimeout(resolve, 10));
  await door.copies.sweep(Date.now() + 40 * 60_000);
  assert.equal(door.copies.count, 0);
  assert.equal(await count('SELECT 1 FROM pg_database WHERE datname = $1 UNION ALL SELECT 1 FROM pg_roles WHERE rolname = $1', `${name}_demo_${first.copy.id}`), 0);
  await assert.rejects(access(path.join(dataDir, 'copies', first.copy.id)));

  // After its time it ends, whoever is there. One that hangs or stops ends as well.
  const last = await enter();
  await ok('GET', '/api/pages', last.cookie);
  const tab = await socketTo(last.cookie);
  await door.copies.sweep(Date.now() + 3.1 * 3600_000);
  assert.equal(door.copies.count, 0);
  tab.socket.terminate();
  const crashed = await enter();
  crashed.copy.process.kill('SIGKILL');
  for (let n = 0; n < 100 && door.copies.count > 0; n++) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await call('GET', '/api/me', crashed.cookie)).status, 410);
});

test('a demo that is closed says so and starts nothing', async () => {
  await door.close();
  const closed = await openDoor({ ...settings, closed: true, folder: path.join(dataDir, 'closed') });
  const here = base;
  try {
    base = await listen(closed);
    assert.match((await call('GET', '/')).text, /closed right now/);
    assert.match((await call('POST', '/demo/start')).text, /closed right now/);
    assert.equal(closed.copies.count, 0);
    // What was left from before is gone as well.
    assert.equal(await count('SELECT 1 FROM pg_database WHERE datname LIKE $1', `${name}\\_demo\\_%`), 0);
  } finally { base = here; await closed.close(); }
});

test('the sample workspace only goes into an empty NotedEh', async () => {
  const target = `${name}_test`;
  await root.query(`CREATE DATABASE ${target}`);
  try {
    const fill = async (more = {}) => (await promisify(execFile)(process.execPath, ['server/demo/fill.ts'], { env: { PATH: process.env.PATH, DATABASE_URL: databaseUrl.replace(name, target), DATA_DIR: path.join(dataDir, 'test'), ...more } })).stdout;
    assert.match(await fill({ SAMPLE_PASSWORD: 'correct horse battery' }), /mara@example.com \(super\)/);
    assert.match(await fill(), /left out/);
    await assert.rejects(fill({ SAMPLE_PASSWORD: 'short' }), /at least 10 characters/);
  } finally { await root.query(`DROP DATABASE ${target} WITH (FORCE)`); }
});
