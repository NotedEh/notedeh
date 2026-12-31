// Tries to get at what belongs to someone else: over every route, with addresses of files, on the live connection,
// and by posing as another person. Runs against a throwaway database, like api.test.ts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import pg from 'pg';
import { WebSocket } from 'ws';
import * as Y from 'yjs';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_security_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-security-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2', WEB_DIR: 'web/public' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { forgetOldActivity } = await import('../server/activity.ts');
const { codeOf } = await import('../shared/address.ts');
const { replaceContent } = await import('../shared/content.ts');
const { SCHEMA_VERSION, WORKSPACE_CHANNEL } = await import('../shared/schema.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
/** Ada is the admin. Bo has something to hide. Cy is after it, and so is Dex, who is from outside. */
let ada = '', bo = '', cy = '', dex = '', boId = '', cyId = '';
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
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const invited = async (name: string, role = 'member') => {
  const { path } = await ok('POST', '/api/invites', ada, { role });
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
const status = async (path: string, cookie: string) => (await call('GET', path, cookie)).status;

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
  dex = await invited('Dex', 'external');
  // Everything that someone from outside can ever have, so that what stops Dex is not a missing permission.
  await ok('PATCH', '/api/permissions', ada, { roles: { external: { offline: 'allow', export: 'allow', 'pages.trash': 'allow' } } });
  boId = (await ok('GET', '/api/me', bo)).user.id;
  cyId = (await ok('GET', '/api/me', cy)).user.id;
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

/** Every route that the server has, read from its source so that a new one cannot be left out here. */
async function routes(): Promise<{ method: string; path: string; access: string }[]> {
  const folder = new URL('../server/', import.meta.url);
  const files = (await readdir(folder, { recursive: true })).filter((file) => file.endsWith('.ts'));
  const all = await Promise.all(files.map(async (file) => [...(await readFile(new URL(file, folder), 'utf8')).matchAll(/router\.add\('([A-Z]+)', '([^']+)', ('[\w.-]+'|\[[^\]]*\]|\w+)/g)].map(([, method, path, access]) => ({ method, path, access: access.replace(/^'(.*)'$/, '$1') }))));
  return all.flat();
}
const filled = (path: string) => path.replace(':provider', 'google').replace(/:\w+/g, () => randomUUID());

test('every route asks who you are', async () => {
  const all = await routes();
  assert.ok(all.length > 75);
  // Adding to this list is a decision, not an accident.
  assert.deepEqual(all.filter((route) => route.access === 'public').map(({ method, path }) => `${method} ${path}`).sort(), [
    'GET /api/health', 'GET /api/links/:token', 'GET /api/logo/:kind', 'GET /api/me', 'GET /api/shared/:token', 'GET /api/shared/:token/databases/:id', 'GET /api/shared/:token/databases/:id/pictures', 'GET /api/shared/:token/files/:id/:name', 'GET /api/shared/:token/lookup', 'GET /api/shared/:token/pages/:id', 'GET /api/sso/:provider/callback', 'POST /api/demo/person', 'POST /api/links/:token', 'POST /api/login', 'POST /api/logout', 'POST /api/setup', 'POST /api/sso/:provider/start',
  ]);
  // Lets people in without a password. It only exists in a copy of the demo (demo.test.ts).
  assert.equal((await call('POST', '/api/demo/person', '', { role: 'super' })).status, 404);
  for (const { method, path, access } of all.filter((route) => !route.path.startsWith('/api/demo/'))) {
    const body = method === 'GET' || method === 'DELETE' ? undefined : {};
    if (access !== 'public') for (const cookie of ['', 'noteit=nonsense', `noteit=${boId}`]) assert.equal((await call(method, filled(path), cookie, body)).status, 401, `${method} ${path} without a session`);
    if (access !== 'public' && access !== 'member') assert.equal((await call(method, filled(path), cy, body)).status, 403, `${method} ${path} as a member`);
    // Another site, using the cookie of someone who visits it.
    if (method !== 'GET') for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://evil.example' }, { origin: 'null' }, { 'sec-fetch-site': 'same-site' }]) {
      assert.equal((await call(method, filled(path), ada, body, headers as never)).status, 403, `${method} ${path} from another site`);
    }
  }
});

/** One of everything, on a page or in a space that is closed to others. */
async function belongings(space: 'workspace' | 'work' | 'personal' | 'open') {
  const page = await make(`Secret ${space}.`, { space: space === 'open' ? 'workspace' : space }, bo);
  if (space === 'workspace') {
    // Shared with a group that Cy is not in. The one of Cy is not on the page.
    const { id } = await ok('POST', '/api/groups', ada, { name: `With Bo ${randomUUID()}`, people: [boId] });
    await ok('POST', '/api/groups', ada, { name: `With Cy ${randomUUID()}`, people: [cyId] });
    await ok('PUT', `/api/pages/${page}/access`, bo, { everyone: 'none', people: [], groups: [{ id, level: 'edit' }] });
  }
  const database = await make('Secret database', { parentId: page, kind: 'database' }, bo);
  const row = (await ok('POST', `/api/databases/${database}/rows`, bo, { title: 'Secret row' })).row.id as string;
  const { columns, views } = await ok('GET', `/api/databases/${database}`, bo);
  const { column } = await ok('POST', `/api/databases/${database}/columns`, bo, { name: 'Note', type: 'text' }).then(async (reply) => ({ column: reply.column?.id ?? (await ok('GET', `/api/databases/${database}`, bo)).columns.at(-1).id }));
  await ok('PATCH', `/api/rows/${row}`, bo, { values: { [column]: 'one' } });
  const { changes } = await ok('GET', `/api/rows/${row}/changes`, bo);
  await ok('DELETE', `/api/columns/${columns[0].id}`, bo);
  const deleted = (await pool.query('SELECT id FROM database_columns WHERE database_id = $1 AND deleted_at IS NOT NULL', [database])).rows[0].id;
  await ok('POST', `/api/databases/${database}/views`, bo, { name: 'Second', type: 'table' });
  const file = await upload(page, bo, `secret of ${space}`);
  await write(page, bo, [words('Secret words'), image(file)]);
  await ok('POST', `/api/pages/${page}/comments`, bo, { body: 'Secret remark', quote: '' });
  const { rows: [comment] } = await pool.query('SELECT c.id, c.thread_id FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.page_id = $1', [page]);
  const version = (await ok('GET', `/api/pages/${page}/versions`, bo)).versions[0].id;
  const trashed = await make('Secret waste', { parentId: page }, bo);
  await ok('DELETE', `/api/pages/${trashed}`, bo);
  // Another Personal space of Bo, which exists next to the pages above.
  const { rows: [vault] } = await pool.query("INSERT INTO vaults (id, user_id, name, keys, proof_hash) VALUES (gen_random_uuid(), $1, $2, '{}', '') RETURNING id", [boId, `Secret of ${space}`]);
  return { vault: vault.id as string, page, database, row, column, view: views[0].id as string, change: changes[0].id as string, deleted, file, thread: comment.thread_id, comment: comment.id, version, trashed };
}

test('nobody gets at the pages of someone else, over any route', async () => {
  const all = await routes();
  const mineOf: Record<string, string> = { Dex: await make('Mine', { space: 'work' }, dex) };
  const mine = await make('Mine', {}, cy);
  const adminPage = await make('Of the admin', {}, ada);
  for (const space of ['workspace', 'work', 'personal', 'open'] as const) {
    const it = await belongings(space);
    const tries: [string, string, unknown?][] = [
      ['GET /api/pages/:id', it.page], ['GET /api/pages/:id', it.trashed], ['GET /api/addresses/:code', codeOf(it.page)], ['GET /api/addresses/:code', codeOf(it.row)], ['GET /api/addresses/:code', codeOf(it.trashed)], ['PATCH /api/pages/:id', it.page, { title: 'Taken' }], ['DELETE /api/pages/:id', it.page], ['POST /api/pages/:id/move', it.page, { parentId: null }],
      ['POST /api/pages/:id/move', it.page, { parentId: mine }], ['POST /api/pages/:id/move', mine, { parentId: it.page }], ['GET /api/pages/:id/access', it.page], ['PUT /api/pages/:id/access', it.page, { everyone: 'edit', people: [] }],
      ['GET /api/pages/:id/comments', it.page], ['POST /api/pages/:id/comments', it.page, { body: 'Hello', quote: '' }], ['GET /api/pages/:id/versions', it.page], ['GET /api/pages/:id/versions/:version', `${it.page} ${it.version}`],
      ['POST /api/pages/:id/versions/:version/restore', `${it.page} ${it.version}`], ['POST /api/pages/:id/offline-version', it.page, { content: [words('Taken')] }], ['GET /api/offline/databases/:id', it.database],
      ['GET /api/pages/:id/link', it.page], ['PUT /api/pages/:id/link', it.page, { inside: true }], ['DELETE /api/pages/:id/link', it.page], ['GET /api/pages/:id/link', it.trashed],
      ['GET /api/pages/:id/backlinks', it.page], ['POST /api/pages/:id/copy', it.page, {}], ['POST /api/pages/:id/copy', it.row, { use: true }], ['POST /api/pages/:id/copy', it.trashed, {}], ['POST /api/pages/:id/fill', it.page, { template: mine }], ['POST /api/pages/:id/fill', mine, { template: it.page }],
      // The version of a closed page, asked for through a page that is open.
      ['GET /api/pages/:id/versions/:version', `${mine} ${it.version}`], ['POST /api/pages/:id/versions/:version/restore', `${mine} ${it.version}`],
      ['GET /api/databases/:id', it.database], ['GET /api/databases/:id/deleted-columns', it.database], ['GET /api/databases/:id/pictures', it.database], ['GET /api/databases/:id/rows', it.database],
      ['POST /api/databases/:id/columns', it.database, { name: 'x', type: 'text' }], ['POST /api/databases/:id/rows', it.database, { title: 'x' }], ['POST /api/databases/:id/views', it.database, { name: 'x', type: 'table' }],
      ['GET /api/rows/:id/changes', it.row], ['PATCH /api/rows/:id', it.row, { values: { [it.column]: 'two' } }], ['POST /api/changes/:id/undo', it.change, {}], ['PATCH /api/columns/:id', it.column, { name: 'x' }], ['DELETE /api/columns/:id', it.column],
      ['DELETE /api/deleted-columns/:id', it.deleted], ['POST /api/deleted-columns/:id/restore', it.deleted, {}], ['PATCH /api/views/:id', it.view, { name: 'x' }], ['DELETE /api/views/:id', it.view],
      ['PATCH /api/threads/:id', it.thread, { resolved: true }], ['POST /api/threads/:id/comments', it.thread, { body: 'Hello' }], ['PATCH /api/comments/:id', it.comment, { body: 'Changed' }], ['DELETE /api/comments/:id', it.comment],
      ['POST /api/trash/:id/restore', it.trashed, {}], ['DELETE /api/trash/:id', it.trashed], ['GET /files/:id/:name', it.file.split('/').slice(2).join(' ')], ['GET /api/vault/plain/:id', it.page],
      ['PATCH /api/vaults/:id', it.vault, { name: 'Taken' }], ['PUT /api/vaults/:id/keys', it.vault, { keys: {}, proof: 'AAAA' }], ['POST /api/vaults/:id/delete', it.vault, { name: `Secret of ${space}`, password: PASSWORD }],
      ['GET /api/vaults/:id/entries', it.vault], ['POST /api/vaults/:id/ask', it.vault, {}], ['POST /api/vaults/:id/moved', it.vault, { proof: 'AAAA' }], ['POST /api/vaults/:id/entries', it.vault, { entries: [] }], ['PUT /api/vaults/:id/files/:file', `${it.vault} ${randomUUID()}`, new Blob(['x'])],
    ];
    const covered = new Set(tries.map(([route]) => route));
    // These work on one's own things only, whatever is asked for.
    const own = ['PUT /api/vault/opened-files/:id', 'DELETE /api/me/sign-in/:provider', 'POST /api/me/chats/:service', 'POST /api/me/chats/:service/code', 'DELETE /api/me/chats/:service', 'PUT /api/reviews/:id', 'POST /api/reviews/:id/done',
      // Everyone can see it. What it must not say is tried below.
      'GET /api/people/:id'];
    for (const { method, path, access } of all) if (access === 'member' && path.includes(':')) assert.ok(covered.has(`${method} ${path}`) || own.includes(`${method} ${path}`), `${method} ${path} is not tried here`);

    const everything = async () => JSON.stringify([
      (await pool.query('SELECT id, parent_id, title, everyone, owner_id, trash_root, cells, content FROM pages WHERE id = ANY ($1) ORDER BY id', [[it.page, it.database, it.row, it.trashed]])).rows,
      (await pool.query('SELECT * FROM database_columns WHERE database_id = $1 ORDER BY id', [it.database])).rows, (await pool.query('SELECT * FROM database_views WHERE database_id = $1 ORDER BY id', [it.database])).rows,
      (await pool.query('SELECT * FROM comment_threads t JOIN comments c ON c.thread_id = t.id WHERE t.page_id = $1 ORDER BY c.id', [it.page])).rows,
    ]);
    const before = await everything();
    // Admins can open everything in the workspace, and nothing in My work and Personal. What is open to everyone is still closed to people from outside.
    for (const [who, cookie] of space === 'open' ? [['Dex', dex]] : space === 'workspace' ? [['Cy', cy], ['Dex', dex]] : [['Cy', cy], ['Dex', dex], ['the admin', ada]]) {
      for (const [route, ids, body] of tries) {
        const [method, pattern] = route.split(' ');
        const own = (value: string) => value.replaceAll(mine, mineOf[who] ?? mine);
        const given = own(ids).split(' ');
        const reply = await call(method, pattern.replace(/:\w+/g, () => given.shift()!), cookie, body && JSON.parse(own(JSON.stringify(body))));
        assert.ok(reply.status === 404 || reply.status === 403, `${route} (${space}) as ${who}: ${reply.status} ${JSON.stringify(reply.body)}`);
        assert.ok(!/secret/i.test(JSON.stringify(reply.body)), `${route} (${space}) as ${who} says too much`);
      }
      for (const [method, path, body] of [
        ['POST', '/api/pages', { parentId: it.page, title: 'x' }], ['GET', `/api/export?page=${it.page}`], ['GET', `/api/export?page=${it.row}`], ['GET', `/api/templates?for=${it.page}`], ['POST', '/api/vault/move-out', { parentId: it.page, pages: [{ id: randomUUID(), title: 'x' }] }],
      ] as const) assert.equal((await call(method, path, cookie, body)).status, who === 'Dex' && path === '/api/vault/move-out' ? 403 : 404, `${method} ${path} (${space}) as ${who}`);
      assert.equal((await call('POST', `/api/files?page=${it.page}&name=x.png`, cookie, new Blob(['x']))).status, 404);
      for (const path of ['/api/pages', '/api/trash', `/api/lookup?ids=${it.page},${it.row},${it.trashed}`, '/api/find?q=secret', '/api/search?q=secret', '/api/synced', '/api/notifications', '/api/vault/plain', '/api/vaults', `/api/people/${boId}`, `/api/databases/${it.database}/rows?ids=${it.row}`, `/api/offline/pages?ids=${it.page},${it.row},${it.trashed}`, '/api/reviews']) {
        const { body } = await call('GET', path, cookie);
        for (const secret of [it.vault, it.page, it.row, it.trashed, `Secret ${space}.`]) assert.ok(!JSON.stringify(body).includes(secret), `${path} (${space}) as ${who} shows ${secret}`);
      }
      assert.deepEqual((await ok('POST', '/api/offline/plan', cookie, { kept: [it.page, it.trashed], recent: [it.row, it.database] })).pages, []);
      for (const channel of [it.page, it.database, it.row, it.trashed, it.page.toUpperCase(), `${it.page}\0x`, ` ${it.page}`]) {
        const tab = open(channel, cookie);
        await wait(`an answer for ${channel}`, () => tab.refused || tab.provider.synced);
        assert.equal(tab.refused, 'no-access', `the live connection (${space}) as ${who}`);
        tab.close();
      }
    }
    assert.equal(await everything(), before);
    // Clean up, so that the next round only finds its own.
    await ok('DELETE', `/api/pages/${it.page}`, bo);
    void adminPage;
  }
});

test('knowing the address of a file is not enough to get at it', async () => {
  const closed = await make('Closed', { space: 'work' }, bo);
  const secret = await upload(closed, bo, 'the secret picture');
  await write(closed, bo, [image(secret)]);
  assert.equal(await status(secret, bo), 200);
  assert.equal(await status(secret, cy), 404);

  // On a page of one's own, as a picture and as a link.
  const mine = await make('Mine', {}, cy);
  await write(mine, cy, [image(secret), { type: 'paragraph', content: [{ type: 'link', href: secret, content: 'x' }] }]);
  assert.equal(await status(secret, cy), 404, 'placed on a page');
  // In a file column.
  const database = await make('Files', { kind: 'database' }, cy);
  await ok('POST', `/api/databases/${database}/columns`, cy, { name: 'File', type: 'file' });
  const { columns } = await ok('GET', `/api/databases/${database}`, cy);
  const column = columns.find((one: { type: string }) => one.type === 'file').id;
  const { row } = await ok('POST', `/api/databases/${database}/rows`, cy, { title: 'x', values: { [column]: [{ url: secret, name: 'a.png' }] } });
  assert.equal(await status(secret, cy), 404, 'placed in a cell');
  await ok('PATCH', `/api/rows/${row.id}`, cy, { values: { [column]: [] } });
  await ok('PATCH', `/api/rows/${row.id}`, cy, { values: { [column]: [{ url: secret, name: 'a.png' }] } });
  assert.equal(await status(secret, cy), 404, 'placed in a cell again');
  // In something that claims to come out of an encrypted Personal.
  const out = randomUUID();
  await ok('POST', '/api/vault/move-out', cy, { parentId: null, space: 'work', pages: [{ id: out, title: 'x', content: [image(secret)] }], files: [{ id: secret.split('/')[2], page: out }] });
  assert.equal(await status(secret, cy), 404, 'moved out of Personal');
  // By going back to a version that has it.
  const { versions } = await ok('GET', `/api/pages/${mine}/versions`, cy);
  await ok('POST', `/api/pages/${mine}/versions/${versions[0].id}/restore`, cy, {});
  assert.equal(await status(secret, cy), 404, 'restored');
  // And in an export, which reads files by itself.
  const own = await make('Own', { space: 'personal' }, cy);
  await write(own, cy, [image(secret)]);
  assert.equal(await status(secret, cy), 404, 'placed in Personal');
  // An admin exports the workspace, but this picture is in the My work of someone else.
  for (const [page, cookie] of [[own, cy], [mine, ada], [database, ada]]) {
    const zip = Buffer.from(await (await fetch(`${base}/api/export?page=${page}`, { headers: { cookie } })).arrayBuffer());
    assert.ok(zip.length > 100 && !zip.includes('the secret picture'), 'exported');
  }

  // Someone who can open it may show it to others, as with any text.
  const shared = await make('Shared', {}, bo);
  await write(shared, bo, [image(secret)]);
  await wait('Cy to see the picture', async () => (await status(secret, cy)) === 200);
  assert.ok(Buffer.from(await (await fetch(`${base}/api/export?page=${shared}`, { headers: { cookie: ada } })).arrayBuffer()).includes('the secret picture'));
  // It stays there without the page it was first on, and goes with the last page that shows it.
  await write(mine, cy, [words('Nothing')]);
  for (const page of [closed, shared]) { await ok('DELETE', `/api/pages/${page}`, bo); await ok('DELETE', `/api/trash/${page}`, bo); if (page === closed) assert.equal(await status(secret, cy), 200); }
  assert.equal(await status(secret, cy), 404);
});

test('members see the names of others and nothing more', async () => {
  const { members, invites } = await ok('GET', '/api/members', cy);
  assert.ok(members.length >= 3 && members.every((member: object) => Object.keys(member).sort().join() === 'disabled,external,id,name'));
  assert.deepEqual(invites, []);
  assert.ok((await ok('GET', '/api/members', ada)).members.every((member: { email: string }) => member.email.includes('@')));
  // Nor anywhere else that members can look.
  const page = await make('Seen by all', {}, bo);
  for (const path of ['/api/pages', `/api/pages/${page}`, `/api/pages/${page}/access`, `/api/pages/${page}/versions`, `/api/pages/${page}/comments`, '/api/notifications', '/api/search?q=seen']) {
    assert.ok(!JSON.stringify(await ok('GET', path, cy)).includes('@example.com'), path);
  }
});

test('a browser asks again before it shows a file it has kept', async () => {
  const page = await make('Picture', {}, bo);
  const file = await upload(page, bo, 'picture');
  const first = await fetch(base + file, { headers: { cookie: bo } });
  assert.match(first.headers.get('cache-control')!, /private.*no-cache/);
  const etag = first.headers.get('etag')!;
  assert.equal((await fetch(base + file, { headers: { cookie: bo, 'if-none-match': etag } })).status, 304);
  await ok('PUT', `/api/pages/${page}/access`, bo, { everyone: 'none', people: [] });
  assert.equal((await fetch(base + file, { headers: { cookie: cy, 'if-none-match': etag } })).status, 404);
  assert.equal((await fetch(base + file, { headers: { 'if-none-match': etag } })).status, 401);
});

test('the frame that draws diagrams is shut off from everything', async () => {
  const policy = (await fetch(`${base}/diagram.html`)).headers.get('content-security-policy')!.split('; ');
  // Without "allow-same-origin", the browser treats it as another site, also when someone opens it by itself.
  for (const rule of ['sandbox allow-scripts', "default-src 'none'", "script-src 'self'", "frame-ancestors 'self'"]) assert.ok(policy.includes(rule), rule);
  assert.ok(!policy.some((rule) => /^(connect|frame|font)-src|https?:/.test(rule)));
  // The rules of the app itself have not become any looser for it.
  assert.match((await fetch(`${base}/api/health`)).headers.get('content-security-policy')!, /script-src 'self'; .*frame-ancestors 'none'/);
});

test('deleting for good needs access to all of it', async () => {
  const top = await make('Top', {}, bo), hidden = await make('Hidden', { parentId: top }, bo);
  await ok('DELETE', `/api/pages/${top}`, bo);
  await pool.query(`UPDATE pages SET everyone = 'none' WHERE id = $1`, [hidden]);
  await pool.query(`INSERT INTO page_people (page_id, user_id, level) VALUES ($1, $2, 'edit')`, [hidden, boId]);
  assert.equal((await call('DELETE', `/api/trash/${top}`, cy)).status, 403);
  assert.equal(await status(`/api/pages/${hidden}`, bo), 200);
  await ok('DELETE', `/api/trash/${top}`, bo);
});

test('nobody can take the name of someone else', async () => {
  const rename = async (name: string) => (await call('PATCH', '/api/me', cy, { name })).status;
  for (const name of ['Bo', 'bo', ' BO ', 'B\u200bo', '\u202eBo', 'Bo\u2060', 'Ｂｏ', 'B\u00ado', 'Bо' /* the o is Cyrillic */]) assert.notEqual(await rename(name), 200, JSON.stringify(name));
  assert.notEqual(await rename('\u200b\u200d'), 200);
  assert.equal(await rename('Cy  Young'), 200);
  assert.equal((await ok('GET', '/api/me', cy)).user.name, 'Cy Young');
  for (const name of ['Cy', 'Борис', 'José Ñandú', '山田 太郎', "Zoë O'Hara-Smith"]) assert.equal(await rename(name), 200, name);
  assert.equal(await rename('Cy'), 200);
  const { path } = await ok('POST', '/api/invites', ada, { role: 'member' });
  assert.equal((await call('POST', `/api/links/${path.split('/').pop()}`, '', { name: 'ADA', email: 'other@example.com', password: PASSWORD })).status, 409);
});

test('a reset link closes every way in that was there before', async () => {
  const dee = await invited('Dee');
  const id = (await ok('GET', '/api/me', dee)).user.id;
  await pool.query(`INSERT INTO identities (provider, subject, user_id, label) VALUES ('google', 'someone-elses', $1, 'evil@example.com')`, [id]);
  const { path } = await ok('POST', `/api/members/${id}/reset`, ada, {});
  const fresh = await call('POST', `/api/links/${path.split('/').pop()}`, '', { password: 'another long password' });
  assert.equal(fresh.status, 200);
  assert.deepEqual(await ok('GET', '/api/me/sign-in', fresh.cookie), { password: true, connected: [] });
  assert.equal(await status('/api/pages', dee), 401);
  assert.equal((await call('POST', `/api/links/${path.split('/').pop()}`, '', { password: 'another long password' })).status, 404);

  // Turned off: no session, no sign-in and no live connection is left.
  const tab = open(WORKSPACE_CHANNEL, fresh.cookie);
  await wait('sync', () => tab.provider.synced);
  await ok('PATCH', `/api/members/${id}`, ada, { disabled: true });
  await wait('the connection to end', () => !tab.provider.synced || tab.provider.configuration.websocketProvider.status !== 'connected');
  tab.close();
  assert.equal(await status('/api/pages', fresh.cookie), 401);
  assert.equal((await call('POST', '/api/login', '', { email: 'dee@example.com', password: 'another long password' })).status, 403);
});

test('the live connection does not tell others which closed pages change', async () => {
  const tabs = { cy: open(WORKSPACE_CHANNEL, cy), bo: open(WORKSPACE_CHANNEL, bo), ada: open(WORKSPACE_CHANNEL, ada) };
  await wait('sync', () => Object.values(tabs).every((tab) => tab.provider.synced));
  const heard = (id: string) => Object.entries(tabs).filter(([, tab]) => tab.heard.some((news) => news.includes(id))).map(([who]) => who).sort();
  const open_ = await make('Open', {}, bo), work = await make('Work', { space: 'work' }, bo), diary = await make('Diary', { space: 'personal' }, bo);
  const closed = await make('Closed', {}, bo);
  await ok('PUT', `/api/pages/${closed}/access`, bo, { everyone: 'none', people: [] });
  const inside = await make('Inside', { parentId: closed }, bo);
  for (const id of [work, diary, inside]) await ok('PATCH', `/api/pages/${id}`, bo, { title: 'New' });
  await ok('PATCH', `/api/pages/${open_}`, bo, { title: 'New' });
  await wait('news', () => heard(open_).length === 3);
  assert.deepEqual(heard(work), ['bo']);
  assert.deepEqual(heard(diary), ['bo']);
  assert.deepEqual(heard(inside), ['ada', 'bo']);
  Object.values(tabs).forEach((tab) => tab.close());
});

test('on a page that several people have open, nobody can pose as another or send others anything but a cursor', async () => {
  const page = await make('Together', {}, bo);
  const one = open(page, bo), two = open(page, cy);
  await wait('sync', () => one.provider.synced && two.provider.synced);
  const seen = () => one.provider.awareness!.getStates().get(two.doc.clientID) as Record<string, any> | undefined;
  two.provider.awareness!.setLocalState({ user: { id: boId, name: 'Bo', color: 'red;position:fixed;inset:0;background:url(https://evil.example)' }, cursor: { anchor: 'nonsense', head: { type: 5 } }, more: 'x' });
  await wait('Cy to appear', seen);
  assert.equal(seen()!.user.id, cyId);
  assert.equal(seen()!.user.name, 'Cy');
  assert.match(seen()!.user.color, /^#[0-9a-f]{6}$/);
  assert.equal(seen()!.cursor ?? null, null);
  assert.equal(seen()!.more, undefined);
  const spot = { type: null, tname: 'content', item: { client: 1, clock: 2 }, assoc: -1 };
  two.provider.awareness!.setLocalStateField('cursor', { anchor: spot, head: spot });
  await wait('the cursor', () => seen()?.cursor);
  assert.deepEqual(seen()!.cursor, { anchor: spot, head: spot });

  // Speaking for the tab of someone else.
  one.provider.awareness!.setLocalState({ user: { id: boId, name: 'Bo', color: '#000000' } });
  const third = open(page, ada);
  await wait('Bo to appear', () => third.provider.awareness?.getStates().get(one.doc.clientID));
  const fake = two.provider.awareness!;
  fake.states.set(one.doc.clientID, { user: { id: cyId, name: 'Cy' } });
  fake.meta.set(one.doc.clientID, { clock: 1000, lastUpdated: Date.now() });
  fake.emit('update', [{ added: [], updated: [one.doc.clientID], removed: [] }, 'local']);
  await pause(300);
  assert.equal((third.provider.awareness!.getStates().get(one.doc.clientID) as Record<string, any>).user.name, 'Bo');
  for (const tab of [one, two, third]) tab.close();
});

test('a page that leaves Personal cannot take over a reference between other databases', async () => {
  const a = await make('A', { kind: 'database', space: 'work' }, bo);
  await ok('POST', `/api/databases/${a}/columns`, bo, { name: 'Link', type: 'reference', targetId: a });
  const relationId = (await pool.query('SELECT relation_id FROM database_columns WHERE database_id = $1 AND relation_id IS NOT NULL', [a])).rows[0].relation_id;
  const columnId = (await pool.query('SELECT id FROM database_columns WHERE database_id = $1 LIMIT 1', [a])).rows[0].id;
  const mine = randomUUID();
  const send = (column: object) => call('POST', '/api/vault/move-out', cy, { space: 'work', pages: [{ id: mine, title: 'x', kind: 'database' }], columns: [{ databaseId: mine, name: 'x', position: 1, ...column }] });
  assert.equal((await send({ id: randomUUID(), type: 'reference', targetId: mine, relationId, side: 'b' })).status, 409);
  assert.equal((await send({ id: columnId, type: 'text' })).status, 409);
});

test('the activity log has what admins should see, and nothing of what is private', async () => {
  const log = async (query = '') => (await ok('GET', `/api/activity?${query}`, ada)).entries as { id: string; kind: string; actorName: string | null; targetName: string | null; pageId: string | null; detail: any; ip: string | null; canOpen: boolean }[];
  const start = (await log())[0].id;
  const since = async (query = '') => (await log(query)).filter((entry) => BigInt(entry.id) > BigInt(start)).reverse();
  const told = async (query = '') => (await since(query)).map(({ kind, actorName, detail }) => [kind, actorName, detail.title ?? null]);

  // Personal leaves no trace at all, My work no titles.
  for (const space of ['personal', 'work']) {
    const page = await make(`Hidden ${space}`, { space }, bo);
    for (const path of ['', '/versions', '/access']) await ok('GET', `/api/pages/${page}${path}`, bo);
    await call('GET', `/api/pages/${page}`, ada);
    await ok('DELETE', `/api/pages/${page}`, bo);
    await ok('DELETE', `/api/trash/${page}`, bo);
  }
  assert.deepEqual(await told(), [['page-trashed', 'Bo', null], ['page-deleted', 'Bo', null]]);
  assert.ok(!JSON.stringify(await since()).includes('Hidden'));

  // The workspace has it all. Opening again soon after counts once, for each person.
  const plan = await make('Plan', {}, bo);
  const list = await make('List', { kind: 'database' }, bo);
  const mark = (await log())[0].id;
  const later = async (query = '') => (await log(query)).filter((entry) => BigInt(entry.id) > BigInt(mark)).reverse().map(({ kind, actorName, detail }) => [kind, actorName, detail.title ?? null]);
  for (const cookie of [bo, bo, cy, bo]) await ok('GET', `/api/pages/${plan}`, cookie);
  await ok('GET', `/api/databases/${list}`, cy);
  await ok('PUT', `/api/pages/${plan}/access`, bo, { everyone: 'none', people: [] });
  assert.equal((await call('GET', `/api/pages/${plan}`, cy)).status, 404);
  assert.deepEqual(await later(), [['page-opened', 'Bo', 'Plan'], ['page-opened', 'Cy', 'Plan'], ['page-opened', 'Cy', 'List'], ['page-shared', 'Bo', 'Plan']]);
  assert.deepEqual(await later(`page=${plan}&group=opened`), [['page-opened', 'Bo', 'Plan'], ['page-opened', 'Cy', 'Plan']]);
  assert.deepEqual(await later(`person=${boId}`), [['page-opened', 'Bo', 'Plan'], ['page-shared', 'Bo', 'Plan']]);

  // A page that leaves Personal is told as one that arrives, without where it was.
  const diary = await make('Diary page', { space: 'personal' }, bo);
  await ok('POST', `/api/pages/${diary}/move`, bo, { parentId: null, space: 'work' });
  await ok('POST', `/api/pages/${diary}/move`, bo, { parentId: null, space: 'workspace' });
  const moves = (await log('group=pages')).filter((entry) => entry.pageId === diary);
  assert.deepEqual(moves.map(({ kind, detail }) => [kind, detail.to, detail.title]), [['page-moved', 'workspace', 'Diary page']]);

  // A wrong password names the account and where it came from, but never what was typed.
  assert.equal((await call('POST', '/api/login', '', { email: 'cy@example.com', password: 'secret-typo-1' })).status, 401);
  assert.equal((await call('POST', '/api/login', '', { email: 'secret-typo-2', password: 'x' })).status, 401);
  const failed = (await log('group=signin')).slice(0, 2);
  assert.deepEqual(failed.map(({ kind, actorName, targetName }) => [kind, actorName, targetName]), [['sign-in-failed', null, null], ['sign-in-failed', null, 'Cy']]);
  assert.ok(failed[0].ip);
  assert.ok(!JSON.stringify(await log()).includes('secret-typo'));

  // Settings are told without secrets, exports before anything goes out.
  await ok('PATCH', '/api/settings', ada, { uploadMb: 60 });
  await ok('PATCH', '/api/settings', ada, { uploadMb: null });
  await fetch(`${base}/api/export?space=workspace`, { headers: { cookie: ada } }).then((response) => response.arrayBuffer());
  assert.equal((await call('GET', '/api/export?space=workspace', cy)).status, 403);
  await fetch(`${base}/api/export?space=personal`, { headers: { cookie: bo } });
  assert.deepEqual((await log('group=copies')).filter((entry) => BigInt(entry.id) > BigInt(mark)).map(({ actorName, detail }) => [actorName, detail.space]), [['Ada', 'workspace']]);
  assert.deepEqual((await log('group=settings')).slice(0, 2).map(({ detail }) => detail.changes), [{ uploadMb: null }, { uploadMb: 60 }]);

  for (const query of ['group=constructor', 'before=x', 'person=1', 'page=%27']) assert.equal((await call('GET', `/api/activity?${query}`, ada)).status, 400, query);
  assert.equal((await call('PATCH', '/api/settings', ada, { activityDays: 1 })).status, 400);
  // Old entries go, and are not shown while they wait for that.
  await pool.query(`UPDATE activity SET at = now() - interval '91 days' WHERE kind = 'page-opened'`);
  assert.deepEqual(await log('group=opened'), []);
  await forgetOldActivity(pool);
  assert.equal((await pool.query(`SELECT 1 FROM activity WHERE kind = 'page-opened'`)).rowCount, 0);
  assert.ok((await log()).length > 5);
});

test('members see what they did themselves in the activity log, and no more', async () => {
  const log = async (cookie: string, query = '') => (await ok('GET', `/api/activity?${query}`, cookie)).entries as { id: string; kind: string; actor: string | null; targetName: string | null; pageId: string | null; detail: any; canOpen: boolean }[];
  const di = await invited('Di');
  const diId = (await ok('GET', '/api/me', di)).user.id;
  const page = await make('Seen by both', {}, ada);
  for (const who of [ada, bo, di]) await ok('GET', `/api/pages/${page}`, who);
  await call('POST', '/api/login', '', { email: 'di@example.com', password: 'not this one' });
  await call('POST', '/api/login', '', { email: 'bo@example.com', password: 'not this one' });
  const mine = await log(di);
  assert.ok(mine.some((entry) => entry.kind === 'page-opened' && entry.pageId === page && entry.canOpen));
  assert.equal(mine.filter((entry) => entry.kind === 'sign-in-failed').length, 1);
  for (const entry of mine) assert.ok(entry.actor === diId || (['sign-in-failed', 'reset-link'].includes(entry.kind) && entry.targetName === 'Di'), entry.kind);
  // No filter gets around that, and none tells who else was there.
  assert.deepEqual(await log(di, `person=${boId}`), []);
  assert.deepEqual(new Set((await log(di, `page=${page}`)).map((entry) => entry.actor)), new Set([diId]));
  assert.deepEqual(await log(di, 'group=settings'), []);
  assert.ok((await log(ada, `page=${page}`)).some((entry) => entry.actor === boId));
  assert.equal((await call('GET', '/api/activity', '')).status, 401);
  // A page that is closed to them looks the same as one that is gone.
  await ok('PUT', `/api/pages/${page}/access`, ada, { everyone: 'none', people: [] });
  assert.equal((await log(di)).find((entry) => entry.pageId === page)!.canOpen, false);
  assert.ok((await log(ada)).find((entry) => entry.pageId === page)!.canOpen);
});
