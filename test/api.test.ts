import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import pg from 'pg';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { FRAGMENT, SCHEMA_VERSION } from '../shared/schema.ts';

// Runs against a real Postgres. TEST_DATABASE_URL must allow creating databases.
const adminUrl = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const dbName = `noteit_test_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-'));
process.env.DATA_DIR = dataDir;
process.env.MAX_UPLOAD_MB = '1';
const { createApp } = await import('../server/app.ts');
const { docToBlocks, replaceContent } = await import('../shared/content.ts');
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');

let base = '';
let setupCode = '';
let pool: pg.Pool;
let server: Awaited<ReturnType<typeof createApp>>['server'];
let realtime: Awaited<ReturnType<typeof createApp>>['realtime'];

type Reply = { status: number; body: any; cookie: string; headers: Headers };
async function call(method: string, url: string, { cookie = '', json, raw, headers = {} }: { cookie?: string; json?: unknown; raw?: BodyInit; headers?: Record<string, string> } = {}): Promise<Reply> {
  const response = await fetch(base + url, {
    method,
    headers: { ...(cookie && { cookie }), ...(json !== undefined && { 'content-type': 'application/json' }), ...headers },
    body: json !== undefined ? JSON.stringify(json) : raw,
  });
  const body = await response.text();
  let parsed: any = body;
  try { parsed = JSON.parse(body); } catch { /* not JSON */ }
  return { status: response.status, body: parsed, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '', headers: response.headers };
}

let admin = '';
let member = '';
const PASSWORD = 'correct horse battery';
const newPage = async (parentId: string | null, title: string) => (await call('POST', '/api/pages', { cookie: admin, json: { parentId, title } })).body.page.id as string;
const tree = async () => (await call('GET', '/api/pages', { cookie: admin })).body.pages as { id: string; parentId: string | null; title: string }[];

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] });
/** Writes like the editor does: inside the structure that is already there. */
const fill = (tab: { doc: Y.Doc }, blocks: unknown[]) => tab.doc.transact(() => replaceContent(tab.doc, blocks));
const wait = async (what: string, check: () => unknown | Promise<unknown>) => {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 50)); }
  assert.fail(`Waited too long for: ${what}`);
};

/** Opens a page the way a browser tab does. */
function openPage(pageId: string, cookie: string, { version = SCHEMA_VERSION, origin = '' } = {}) {
  class Socket extends WebSocket {
    constructor(url: string) { super(url, { headers: { cookie, ...(origin && { origin }) } }); }
  }
  const socket = new HocuspocusProviderWebsocket({ url: `${base.replace('http', 'ws')}/collab`, WebSocketPolyfill: Socket, delay: 50, minDelay: 50, maxDelay: 200 });
  const tab = { doc: new Y.Doc(), refused: '', readOnly: false, provider: null as unknown as HocuspocusProvider, socket, text: () => JSON.stringify(docToBlocks(tab.doc)), close: () => { tab.provider.destroy(); socket.destroy(); } };
  tab.provider = new HocuspocusProvider({
    websocketProvider: socket, name: pageId, document: tab.doc, token: version,
    onAuthenticationFailed: ({ reason }) => { tab.refused = reason; }, onAuthenticated: ({ scope }) => { tab.refused = ''; tab.readOnly = scope === 'readonly'; },
  });
  tab.provider.attach();
  return tab;
}
const synced = (tab: ReturnType<typeof openPage>) => wait('sync', () => tab.provider.synced);
async function write(pageId: string, cookie: string, blocks: unknown[]) {
  const tab = openPage(pageId, cookie);
  await synced(tab);
  fill(tab, blocks);
  await wait('save', () => !tab.provider.hasUnsyncedChanges);
  tab.close();
}
const stored = async (id: string) => JSON.stringify((await pool.query('SELECT content FROM pages WHERE id = $1', [id])).rows[0].content);

before(async () => {
  const root = new pg.Client(adminUrl);
  await root.connect();
  await root.query(`CREATE DATABASE ${dbName}`);
  await root.end();
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  const owner = createPool(url.href);
  await migrate(owner);
  await migrate(owner); // running it again must change nothing
  pool = await dailyPool(owner);
  await owner.end();
  const log = console.log;
  console.log = (line: string) => { setupCode ||= /setup\/(\S+)/.exec(line)?.[1] ?? ''; };
  ({ server, realtime } = await createApp(pool));
  console.log = log;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  await realtime?.close();
  server?.closeAllConnections();
  await pool?.end();
  const root = new pg.Client(adminUrl);
  await root.connect();
  await root.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

test('setup needs the code from the logs and works once', async () => {
  const input = { code: 'wrong', workspace: 'Acme', name: 'Ada', email: 'Ada@Example.com', password: PASSWORD };
  assert.equal((await call('POST', '/api/setup', { json: input })).status, 403);
  assert.equal((await call('POST', '/api/setup', { json: { ...input, code: setupCode, password: 'short' } })).status, 400);
  const done = await call('POST', '/api/setup', { json: { ...input, code: setupCode } });
  assert.equal(done.status, 200);
  assert.match(done.headers.get('set-cookie')!, /HttpOnly; SameSite=Lax/);
  admin = done.cookie;
  assert.equal((await call('POST', '/api/setup', { json: { ...input, code: setupCode } })).status, 409);
  const me = (await call('GET', '/api/me', { cookie: admin })).body;
  assert.equal(me.user.role, 'super');
  assert.equal(me.user.email, 'ada@example.com');
  assert.equal(me.workspace, 'Acme');
});

test('sign-in accepts the right password only, and signing out ends the session', async () => {
  assert.equal((await call('POST', '/api/login', { json: { email: 'ada@example.com', password: 'nope nope nope' } })).status, 401);
  assert.equal((await call('POST', '/api/login', { json: { email: 'nobody@example.com', password: PASSWORD } })).status, 401);
  const login = await call('POST', '/api/login', { json: { email: ' ADA@example.com ', password: PASSWORD } });
  assert.equal(login.status, 200);
  await call('POST', '/api/logout', { cookie: login.cookie });
  assert.equal((await call('GET', '/api/pages', { cookie: login.cookie })).status, 401);
});

test('repeated wrong passwords are slowed down', async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await call('POST', '/api/login', { json: { email: 'target@example.com', password: 'guess guess' } })).status);
  assert.equal(statuses[9], 401);
  assert.equal(statuses[10], 429);
});

test('an invite works once and gives the chosen role', async () => {
  const { path: link } = (await call('POST', '/api/invites', { cookie: admin, json: { role: 'member', note: 'Bo' } })).body;
  const api = link.replace('/join/', '/api/links/');
  assert.equal((await call('GET', api)).body.kind, 'invite');
  assert.equal((await call('POST', api, { json: { name: 'Bo', email: 'ada@example.com', password: PASSWORD } })).status, 409);
  const joined = await call('POST', api, { json: { name: 'Bo', email: 'bo@example.com', password: PASSWORD } });
  assert.equal(joined.status, 200);
  member = joined.cookie;
  assert.equal((await call('POST', api, { json: { name: 'Eve', email: 'eve@example.com', password: PASSWORD } })).status, 404);
  assert.equal((await call('GET', '/api/me', { cookie: member })).body.user.role, 'member');
});

test('members cannot do admin things, and strangers cannot do anything', async () => {
  assert.equal((await call('POST', '/api/invites', { cookie: member, json: {} })).status, 403);
  for (const url of ['/api/pages', '/api/trash', '/api/members', '/files/00000000-0000-0000-0000-000000000000/a']) {
    assert.equal((await call('GET', url)).status, 401, url);
  }
});

test('the last super admin cannot be demoted or turned off', async () => {
  const { id } = (await call('GET', '/api/me', { cookie: admin })).body.user;
  assert.equal((await call('PATCH', `/api/members/${id}`, { cookie: admin, json: { role: 'member' } })).status, 409);
  assert.equal((await call('PATCH', `/api/members/${id}`, { cookie: admin, json: { disabled: true } })).status, 409);
  assert.equal((await call('GET', '/api/me', { cookie: admin })).body.user.role, 'super');
});

test('a reset link sets a new password and ends old sessions; turning an account off locks it out', async () => {
  const { id } = (await call('GET', '/api/me', { cookie: member })).body.user;
  const { path: link } = (await call('POST', `/api/members/${id}/reset`, { cookie: admin })).body;
  const reset = await call('POST', link.replace('/join/', '/api/links/'), { json: { password: 'a brand new password' } });
  assert.equal(reset.status, 200);
  assert.equal((await call('GET', '/api/pages', { cookie: member })).status, 401);
  member = reset.cookie;
  await call('PATCH', `/api/members/${id}`, { cookie: admin, json: { disabled: true } });
  assert.equal((await call('GET', '/api/pages', { cookie: member })).status, 401);
  assert.equal((await call('POST', '/api/login', { json: { email: 'bo@example.com', password: 'a brand new password' } })).status, 403);
  await call('PATCH', `/api/members/${id}`, { cookie: admin, json: { disabled: false } });
  member = (await call('POST', '/api/login', { json: { email: 'bo@example.com', password: 'a brand new password' } })).cookie;
});

test('links made by an admin end when that person stops being one', async () => {
  const join = async (role: string, name: string) => {
    const { path: link } = (await call('POST', '/api/invites', { cookie: admin, json: { role } })).body;
    const { cookie } = await call('POST', link.replace('/join/', '/api/links/'), { json: { name, email: `${name}@example.com`.toLowerCase(), password: PASSWORD } });
    return { cookie, id: (await call('GET', '/api/me', { cookie })).body.user.id };
  };
  const { id: memberId } = (await call('GET', '/api/me', { cookie: member })).body.user;
  for (const [index, change] of [{ disabled: true }, { role: 'member' }].entries()) {
    const other = await join('admin', `Other${index}`);
    const links = [(await call('POST', '/api/invites', { cookie: other.cookie, json: { role: 'admin' } })).body.path, (await call('POST', `/api/members/${memberId}/reset`, { cookie: other.cookie })).body.path].map((link) => link.replace('/join/', '/api/links/'));
    const kept = (await call('POST', '/api/invites', { cookie: admin, json: {} })).body.path.replace('/join/', '/api/links/');
    // Making someone an admin again who is one already changes nothing.
    await call('PATCH', `/api/members/${other.id}`, { cookie: admin, json: { role: 'admin' } });
    for (const link of links) assert.equal((await call('GET', link)).status, 200);
    await call('PATCH', `/api/members/${other.id}`, { cookie: admin, json: change });
    for (const link of links) assert.equal((await call('GET', link)).status, 404);
    assert.equal((await call('GET', kept)).status, 200);
    await call('PATCH', `/api/members/${other.id}`, { cookie: admin, json: { disabled: true } });
  }
});

test('requests made by another website are refused', async () => {
  for (const headers of [{ origin: 'https://evil.example' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }] as Record<string, string>[]) {
    assert.equal((await call('POST', '/api/pages', { cookie: admin, json: {}, headers })).status, 403);
  }
  assert.equal((await call('POST', '/api/pages', { cookie: admin, raw: '{}', headers: { 'content-type': 'text/plain' } })).status, 415);
});

test('pages nest, reorder, and cannot be moved inside themselves', async () => {
  const a = await newPage(null, 'A'), b = await newPage(null, 'B'), c = await newPage(a, 'C');
  await call('POST', `/api/pages/${b}/move`, { cookie: admin, json: { parentId: null, before: a } });
  assert.deepEqual((await tree()).filter((p) => p.parentId === null).map((p) => p.title), ['B', 'A']);
  assert.equal((await call('POST', `/api/pages/${a}/move`, { cookie: admin, json: { parentId: c } })).status, 400);
  assert.equal((await call('POST', `/api/pages/${a}/move`, { cookie: admin, json: { parentId: a } })).status, 400);
  await call('POST', `/api/pages/${c}/move`, { cookie: admin, json: { parentId: b } });
  assert.equal((await tree()).find((p) => p.id === c)!.parentId, b);
});

test('two people edit one page at once and both see everything', async () => {
  const id = await newPage(null, 'Shared');
  const ada = openPage(id, admin), bo = openPage(id, member);
  await Promise.all([synced(ada), synced(bo)]);
  fill(ada, [paragraph('from Ada')]);
  await wait('Ada to reach Bo', () => bo.text().includes('from Ada'));
  const line = bo.doc.getXmlFragment(FRAGMENT).toString();
  assert.match(line, /from Ada/);
  ada.provider.setAwarenessField('user', { name: 'Somebody Else', color: '#123456' });
  await wait('cursor', () => [...bo.provider.awareness!.getStates().values()].some((state) => state.user?.name === 'Ada'));
  await wait('storage', async () => (await stored(id)).includes('from Ada'));
  ada.close();
  bo.close();
});

test('a new page starts with the same first line for everyone, so nobody\'s first words are dropped', async () => {
  const id = await newPage(null, 'Blank');
  const ada = openPage(id, admin), bo = openPage(id, member);
  await Promise.all([synced(ada), synced(bo)]);
  assert.equal(ada.doc.getXmlFragment(FRAGMENT).length, 1);
  assert.equal(ada.doc.getXmlFragment(FRAGMENT).toString(), bo.doc.getXmlFragment(FRAGMENT).toString());
  ada.close();
  bo.close();
  const again = openPage(id, admin);
  await synced(again);
  assert.equal(again.doc.getXmlFragment(FRAGMENT).length, 1);
  again.close();
});

test('changes made while disconnected arrive after reconnecting', async () => {
  const id = await newPage(null, 'Offline');
  const tab = openPage(id, admin);
  await synced(tab);
  tab.socket.disconnect();
  await wait('disconnect', () => !tab.provider.synced);
  fill(tab, [paragraph('written on a train')]);
  void tab.socket.connect();
  await wait('storage', async () => (await stored(id)).includes('written on a train'));
  tab.close();
});

test('content from before live editing is converted once, and stays in the history', async () => {
  const id = await newPage(null, 'Old');
  await pool.query('UPDATE pages SET content = $2 WHERE id = $1', [id, JSON.stringify([{ id: 'x', ...paragraph('from step 1') }])]);
  const first = openPage(id, admin), second = openPage(id, member);
  await Promise.all([synced(first), synced(second)]);
  first.close();
  second.close();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const third = openPage(id, admin);
  await synced(third);
  assert.equal(third.text().split('from step 1').length, 2);
  third.close();
  assert.equal((await call('GET', `/api/pages/${id}/versions`, { cookie: admin })).body.versions.length, 1);
});

test('live connections need a session, the right site and an up-to-date app', async () => {
  const id = await newPage(null, 'Guarded');
  const attempt = (headers: Record<string, string>) => new Promise<string>((resolve) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/collab`, { headers });
    ws.on('open', () => { ws.close(); resolve('open'); });
    ws.on('error', (error) => resolve(error.message));
  });
  assert.match(await attempt({}), /401/);
  assert.match(await attempt({ cookie: admin, origin: 'https://evil.example' }), /403/);
  assert.equal(await attempt({ cookie: admin }), 'open');
  const old = openPage(id, admin, { version: 'old' });
  await wait('refusal', () => old.refused === 'outdated');
  old.close();
});

test('a private page is invisible to others until it is shared, and sharing takes effect at once', async () => {
  const id = await newPage(null, 'Private'), kid = await newPage(id, 'Private kid');
  const bo = (await call('GET', '/api/me', { cookie: member })).body.user.id;
  const share = (everyone: string, people: unknown[] = []) => call('PUT', `/api/pages/${id}/access`, { cookie: admin, json: { everyone, people } });
  const seenByBo = async () => (await call('GET', '/api/pages', { cookie: member })).body.pages.map((p: any) => p.id);

  const tab = openPage(kid, member);
  await synced(tab);
  assert.equal(tab.readOnly, false);
  assert.equal((await share('none')).status, 200);
  await wait('Bo to be dropped', () => tab.refused === 'no-access');
  assert.ok(!(await seenByBo()).includes(kid));
  for (const url of [`/api/pages/${id}`, `/api/pages/${kid}`, `/api/pages/${kid}/versions`, `/api/pages/${kid}/access`]) assert.equal((await call('GET', url, { cookie: member })).status, 404, url);
  for (const [method, url, json] of [['PATCH', `/api/pages/${kid}`, { title: 'x' }], ['DELETE', `/api/pages/${kid}`], ['POST', `/api/pages/${kid}/move`, {}], ['POST', '/api/pages', { parentId: kid }], ['PUT', `/api/pages/${kid}/access`, { everyone: 'edit', people: [] }]] as [string, string, unknown?][]) {
    assert.equal((await call(method, url, { cookie: member, json })).status, 404, `${method} ${url}`);
  }
  tab.close();

  await share('none', [{ id: bo, level: 'view' }]);
  const reader = openPage(kid, member);
  await synced(reader);
  assert.equal(reader.readOnly, true);
  fill(reader, [paragraph('sneaky')]);
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.ok(!(await stored(kid)).includes('sneaky'));
  assert.equal((await call('PATCH', `/api/pages/${kid}`, { cookie: member, json: { title: 'x' } })).status, 403);
  reader.close();

  // Only the subpage is shared: it shows at the top, without revealing what is above it.
  await share('none');
  await call('PUT', `/api/pages/${kid}/access`, { cookie: admin, json: { everyone: 'none', people: [{ id: bo, level: 'edit' }] } });
  const pages = (await call('GET', '/api/pages', { cookie: member })).body.pages;
  assert.equal(pages.find((p: any) => p.id === kid).parentId, null);
  assert.equal((await call('GET', `/api/pages/${kid}/access`, { cookie: member })).body.canManage, false);
  // A private page dragged to the top stays private.
  await call('PUT', `/api/pages/${kid}/access`, { cookie: admin, json: { inherit: true } });
  await call('POST', `/api/pages/${kid}/move`, { cookie: admin, json: { parentId: null } });
  assert.ok(!(await seenByBo()).includes(kid));
});

test('a personal space is closed to everyone but its owner, admins included', async () => {
  const mine = async (parentId: string | null = null) => (await call('POST', '/api/pages', { cookie: member, json: { parentId, personal: true, title: 'Diary' } })).body.page;
  const top = await mine(), kid = await mine(top.id);
  assert.equal(kid.space, 'personal');
  await write(kid.id, member, [paragraph('dear diary')]);
  await wait('storage', async () => (await stored(kid.id)).includes('dear diary'));
  const file = (await call('POST', `/api/files?name=secret.png&page=${kid.id}`, { cookie: member, raw: 'secret' })).body.url;
  assert.equal((await call('GET', file, { cookie: member })).status, 200);
  const version = (await call('GET', `/api/pages/${kid.id}/versions`, { cookie: member })).body.versions[0].id;
  const adminPage = await newPage(null, 'Admin page');

  const closed = async () => {
    const tab = openPage(kid.id, admin);
    await wait('refusal', () => tab.refused === 'no-access');
    assert.ok(!tab.text().includes('diary'));
    tab.close();
    for (const [method, url, json] of [
      ['GET', `/api/pages/${kid.id}`], ['GET', `/api/pages/${kid.id}/versions`], ['GET', `/api/pages/${kid.id}/versions/${version}`], ['GET', `/api/pages/${kid.id}/access`], ['GET', file],
      ['PATCH', `/api/pages/${kid.id}`, { title: 'x' }], ['PUT', `/api/pages/${kid.id}/access`, { everyone: 'edit', people: [] }], ['POST', `/api/pages/${kid.id}/versions/${version}/restore`, {}],
      ['POST', `/api/pages/${kid.id}/move`, { parentId: null, personal: false }], ['POST', `/api/pages/${adminPage}/move`, { parentId: top.id }], ['POST', '/api/pages', { parentId: top.id }],
      ['DELETE', `/api/pages/${top.id}`], ['POST', `/api/trash/${top.id}/restore`], ['DELETE', `/api/trash/${top.id}`],
    ] as [string, string, unknown?][]) assert.equal((await call(method, url, { cookie: admin, json })).status, 404, `${method} ${url}`);
    for (const url of ['/api/pages', '/api/trash']) assert.ok(!JSON.stringify((await call('GET', url, { cookie: admin })).body).includes('Diary'), url);
  };
  await closed();
  assert.equal((await call('PUT', `/api/pages/${kid.id}/access`, { cookie: member, json: { everyone: 'edit', people: [] } })).status, 400);
  await call('DELETE', `/api/pages/${top.id}`, { cookie: member });
  await closed();
  await call('POST', `/api/trash/${top.id}/restore`, { cookie: member });
  // Moving to the top level without naming a space keeps it personal.
  await call('POST', `/api/pages/${kid.id}/move`, { cookie: member, json: { parentId: null } });
  await closed();
  await call('DELETE', `/api/pages/${kid.id}`, { cookie: member });
  assert.equal((await call('DELETE', `/api/trash/${kid.id}`, { cookie: member })).status, 200);
});

test('pages move between My work and the workspace', async () => {
  const make = async (cookie: string, json: object) => (await call('POST', '/api/pages', { cookie, json })).body.page.id as string;
  const sees = async (id: string) => (await call('GET', `/api/pages/${id}`, { cookie: admin })).status === 200;
  const move = async (id: string, cookie: string, json: object) => (await call('POST', `/api/pages/${id}/move`, { cookie, json })).status;
  const top = await make(member, { title: 'Draft' }), kid = await make(member, { title: 'Part', parentId: top });
  await call('PUT', `/api/pages/${kid}/access`, { cookie: member, json: { everyone: 'edit', people: [] } });
  const tab = openPage(kid, admin);
  await synced(tab);
  assert.equal(await move(top, member, { parentId: null, space: 'work' }), 200);
  await wait('the admin to be dropped', () => tab.refused === 'no-access');
  tab.close();
  assert.equal(await sees(top) || await sees(kid), false);
  // Publishing leaves behind what was thrown away.
  const gone = await make(member, { title: 'Regret', parentId: top });
  await call('DELETE', `/api/pages/${gone}`, { cookie: member });
  assert.equal(await move(top, member, { parentId: null, personal: false }), 200);
  assert.equal(await sees(top) && await sees(kid), true);
  assert.equal(await sees(gone), false);
  await call('POST', `/api/trash/${gone}/restore`, { cookie: member });
  assert.equal(await sees(gone), false);
  // Nobody, admins included, can take what someone else made.
  assert.equal(await move(kid, admin, { parentId: null, space: 'work' }), 403);
  const shared = await newPage(null, 'Shared by Ada');
  await make(member, { title: 'By Bo', parentId: shared });
  assert.equal(await move(shared, admin, { parentId: null, space: 'work' }), 403);
});

test('people can manage the pages they made, and cannot lock themselves out', async () => {
  const id = (await call('POST', '/api/pages', { cookie: member, json: { title: 'Mine' } })).body.page.id;
  assert.equal((await call('PUT', `/api/pages/${id}/access`, { cookie: member, json: { everyone: 'none', people: [] } })).status, 200);
  assert.equal((await call('GET', `/api/pages/${id}`, { cookie: member })).body.page.canManage, true);
  const other = await newPage(null, 'Not mine');
  assert.equal((await call('PUT', `/api/pages/${other}/access`, { cookie: member, json: { everyone: 'none', people: [] } })).status, 403);
});

test('signing out ends live connections', async () => {
  const id = await newPage(null, 'Session');
  const { cookie } = await call('POST', '/api/login', { json: { email: 'ada@example.com', password: PASSWORD } });
  const tab = openPage(id, cookie);
  await synced(tab);
  await call('POST', '/api/logout', { cookie });
  await wait('the connection to end', () => !tab.provider.synced);
  tab.close();
});

test('history groups edits, and restoring can be undone', async () => {
  const id = await newPage(null, 'History');
  await write(id, admin, [paragraph('first draft')]);
  await wait('storage', async () => (await stored(id)).includes('first draft'));
  const versions = async () => (await call('GET', `/api/pages/${id}/versions`, { cookie: admin })).body.versions as { id: string; authors: string[] }[];
  const [first] = await versions();
  assert.deepEqual(first.authors, ['Ada']);
  await pool.query("UPDATE page_versions SET started_at = started_at - interval '1 hour' WHERE id = $1", [first.id]);
  await write(id, member, [paragraph('second draft')]);
  await wait('a second version', async () => (await versions()).length === 2);

  const open = openPage(id, member);
  await synced(open);
  assert.equal((await call('POST', `/api/pages/${id}/versions/${first.id}/restore`, { cookie: admin })).status, 200);
  await wait('the restored text to reach open tabs', () => open.text().includes('first draft') && !open.text().includes('second draft'));
  open.close();
  assert.ok(!(await stored(id)).includes('second draft'));
  const [restored, before] = await versions();
  assert.equal((await versions()).length, 3);
  assert.deepEqual(restored.authors, ['Ada']);
  assert.match(JSON.stringify((await call('GET', `/api/pages/${id}/versions/${before.id}`, { cookie: admin })).body.content), /second draft/);
});

test('trash takes subpages along, restores them, and keeps separately deleted ones apart', async () => {
  const top = await newPage(null, 'Top'), kid = await newPage(top, 'Kid'), other = await newPage(top, 'Other');
  await call('DELETE', `/api/pages/${other}`, { cookie: admin });
  await call('DELETE', `/api/pages/${top}`, { cookie: admin });
  const ids = (await tree()).map((p) => p.id);
  assert.ok(!ids.includes(top) && !ids.includes(kid));
  const trash = (await call('GET', '/api/trash', { cookie: admin })).body.pages;
  assert.equal(trash.find((p: any) => p.id === top).subpages, 1);
  assert.equal((await call('POST', '/api/pages', { cookie: admin, json: { parentId: top } })).status, 404);
  // The parent is still in the trash, so this one returns at the top level.
  await call('POST', `/api/trash/${other}/restore`, { cookie: admin });
  assert.equal((await tree()).find((p) => p.id === other)!.parentId, null);
  await call('POST', `/api/trash/${top}/restore`, { cookie: admin });
  assert.equal((await tree()).find((p) => p.id === kid)!.parentId, top);
});

test('files are private, never run as web pages, and go away with their page', async () => {
  const page = await newPage(null, 'Files'), copy = await newPage(null, 'Copy');
  const upload = (name: string, raw: BodyInit) => call('POST', `/api/files?page=${page}&name=${encodeURIComponent(name)}`, { cookie: admin, raw, headers: { 'content-type': 'application/octet-stream' } });
  const html = await upload('../../evil "é.html', '<script>1</script>');
  assert.equal(html.status, 200);
  assert.equal(html.body.name, 'evil "é.html');
  const got = await call('GET', html.body.url, { cookie: member });
  assert.equal(got.headers.get('content-type'), 'application/octet-stream');
  assert.match(got.headers.get('content-disposition')!, /^attachment/);
  assert.match(got.headers.get('content-security-policy')!, /sandbox/);
  assert.equal((await call('GET', html.body.url)).status, 401);
  const png = await upload('dot.png', 'png');
  assert.match((await call('GET', png.body.url, { cookie: member })).headers.get('content-disposition')!, /^inline/);
  await call('PUT', `/api/pages/${page}/access`, { cookie: admin, json: { everyone: 'none', people: [] } });
  assert.equal((await call('GET', png.body.url, { cookie: member })).status, 404);

  const onDisk = async () => (await readdir(path.join(dataDir, 'files'), { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).length;
  assert.equal(await onDisk(), 2);
  const big = await upload('big.bin', new Uint8Array(1024 * 1024 + 1)).catch(() => null);
  if (big) assert.equal(big.status, 413);
  assert.equal(await onDisk(), 2);

  // The picture is also used on another page, so it outlives this one.
  await write(copy, admin, [{ type: 'image', props: { url: png.body.url } }]);
  await wait('storage', async () => (await stored(copy)).includes(png.body.url));
  await call('DELETE', `/api/pages/${page}`, { cookie: admin });
  assert.equal((await call('DELETE', `/api/trash/${page}`, { cookie: admin })).status, 200);
  assert.equal((await call('GET', png.body.url, { cookie: admin })).status, 200);
  assert.equal((await call('GET', html.body.url, { cookie: admin })).status, 404);
  // Files are cleaned up after the answer.
  await wait('the file to go', async () => (await onDisk()) === 1);
});

test('the width of a page is kept, without counting as an edit', async () => {
  const { page } = (await call('POST', '/api/pages', { cookie: admin, json: { title: 'Wide' } })).body;
  assert.equal(page.wide, false);
  const before = (await call('GET', `/api/pages/${page.id}`, { cookie: admin })).body.page.updatedAt;
  assert.equal((await call('PATCH', `/api/pages/${page.id}`, { cookie: admin, json: { wide: true } })).status, 200);
  assert.equal((await call('PATCH', `/api/pages/${page.id}`, { cookie: admin, json: { wide: 'yes' } })).status, 400);
  assert.equal((await call('GET', '/api/pages', { cookie: admin })).body.pages.find((one: { id: string }) => one.id === page.id).wide, true);
  assert.equal((await call('GET', `/api/pages/${page.id}`, { cookie: admin })).body.page.updatedAt, before);
});

async function join(name: string): Promise<string> {
  const { path: link } = (await call('POST', '/api/invites', { cookie: admin, json: { role: 'member' } })).body;
  return (await call('POST', link.replace('/join/', '/api/links/'), { json: { name, email: `${name.toLowerCase()}@example.com`, password: PASSWORD } })).cookie;
}

test('a page tells who made it and who changed it last, a database also when that was in a row', async () => {
  const cookie = await join('Edith');
  const info = async (id: string) => (await call('GET', `/api/pages/${id}`, { cookie: admin })).body.page;
  const id = await newPage(null, 'Minutes');
  const made = await info(id);
  assert.deepEqual([made.createdBy, made.updatedBy, made.origin], ['Ada', 'Ada', null]);
  assert.ok(Date.parse(made.createdAt) <= Date.now());
  assert.equal((await call('PATCH', `/api/pages/${id}`, { cookie, json: { title: 'Minutes of May' } })).status, 200);
  const changed = await info(id);
  assert.deepEqual([changed.createdBy, changed.updatedBy, changed.createdAt], ['Ada', 'Edith', made.createdAt]);
  assert.ok(changed.updatedAt > made.updatedAt);

  const database = (await call('POST', '/api/pages', { cookie: admin, json: { parentId: null, title: 'Tasks', kind: 'database' } })).body.page.id as string;
  const row = await newPage(database, 'First');
  assert.equal((await info(database)).updatedBy, 'Ada');
  await call('PATCH', `/api/pages/${row}`, { cookie, json: { title: 'First thing' } });
  assert.deepEqual([(await info(database)).updatedBy, (await info(database)).updatedAt], ['Edith', (await info(row)).updatedAt]);
});

test('whoever may edit an imported page can put the note about the import away, for everyone', async () => {
  const cookie = await join('Fay');
  const id = await newPage(null, 'From elsewhere');
  const put = async (who: string, json: object = { importSeen: true }) => (await call('PATCH', `/api/pages/${id}`, { cookie: who, json })).status;
  const origin = async () => (await call('GET', `/api/pages/${id}`, { cookie: admin })).body.page.origin;
  assert.equal(await put(admin), 200);
  assert.equal(await origin(), null, 'a page that was made here gets no note');
  await pool.query(`UPDATE pages SET origin = '{"from": "Outline", "by": "Grace", "at": null, "changed": null}', everyone = 'view' WHERE id = $1`, [id]);
  assert.equal(await put(cookie), 403);
  assert.equal(await put(admin, { importSeen: false }), 400);
  assert.equal((await origin()).seen, undefined);
  const before = (await pool.query('SELECT updated_at FROM pages WHERE id = $1', [id])).rows[0].updated_at;
  assert.equal(await put(admin), 200);
  assert.deepEqual(await origin(), { from: 'Outline', by: 'Grace', at: null, changed: null, seen: true });
  assert.deepEqual((await pool.query('SELECT updated_at FROM pages WHERE id = $1', [id])).rows[0].updated_at, before, 'it is not an edit');
});

test('admins see what the installation runs on', async () => {
  const { status, body } = await call('GET', '/api/system', { cookie: admin });
  assert.equal(status, 200);
  assert.match(body.version, /^\d+\.\d+\.\d+$/);
  assert.equal(body.node, process.versions.node);
  assert.match(body.postgres, /^\d+/);
  assert.ok(body.databaseBytes > 0 && body.people > 0 && body.freeBytes > 0);
});
