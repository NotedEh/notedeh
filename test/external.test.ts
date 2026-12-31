// Tries to get at what belongs to someone else: over every route, with addresses of files, on the live connection,
// and by posing as another person. Runs against a throwaway database, like api.test.ts.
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
const name = `noteit_test_external_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-external-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2', WEB_DIR: 'web/public', TRUSTED_PROXIES: '1' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { codeOf } = await import('../shared/address.ts');
const { replaceContent } = await import('../shared/content.ts');
const { SCHEMA_VERSION } = await import('../shared/schema.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
/** Ada is the admin. Bo has something to hide. Cy is after it. */
let ada = '', bo = '', cy = '', boId = '', cyId = '';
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


const share = async (id: string, body: object = { inside: false, days: 30 }, cookie = ada) => { await ok('PUT', `/api/pages/${id}/link`, cookie, body); return (await ok('GET', `/api/pages/${id}/link`, cookie)).link.token as string; };
/** Without a session, like anyone who has the link. */
// Each time from somewhere else, because one place can only ask so often.
let visits = 0;
const visit = (token: string, path = '') => call('GET', `/api/shared/${token}${path}`, '', undefined, { 'x-forwarded-for': `10.0.${++visits >> 8}.${visits & 255}` });
/** Everything in an answer but the ids, which can have any number in them. */
const wordsOf = (body: unknown) => JSON.stringify(body).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '');
const titlesOf = async (token: string) => (await visit(token)).body.pages.map((page: { title: string }) => page.title).sort();
const allow = (role: string, choice: string) => ok('PATCH', '/api/permissions', ada, { roles: { [role]: { 'links.make': choice } } });
const setting = (value: string) => ok('PATCH', '/api/settings', ada, { externalLinks: value });

test('only admins make links at first, and only for the workspace', async () => {
  const page = await make('Of Bo', {}, bo);
  assert.equal((await call('PUT', `/api/pages/${page}/link`, bo, { inside: false })).status, 403);
  assert.deepEqual((({ manages, mayMake, link }) => ({ manages, mayMake, link }))(await ok('GET', `/api/pages/${page}/link`, bo)), { manages: true, mayMake: false, link: null });
  const token = await share(page);
  assert.match(token, /^[\w-]{32}$/);
  // Others hear that there is a link, but do not get it.
  assert.equal((await ok('GET', `/api/pages/${page}/link`, cy)).link.token, null);
  assert.equal((await ok('GET', `/api/pages/${page}/link`, cy)).link.works, true);
  assert.equal((await call('DELETE', `/api/pages/${page}/link`, cy)).status, 403);
  assert.equal((await call('GET', '/api/external-links', bo)).status, 403);
  // Whoever made the page can always stop it.
  await ok('DELETE', `/api/pages/${page}/link`, bo);
  assert.equal((await visit(token)).status, 404);
  assert.notEqual(await share(page), token, 'a new link is another one');

  await allow('member', 'allow');
  const second = await make('Also of Bo', {}, bo);
  assert.equal((await visit(await share(second, { inside: true }, bo))).status, 200);
  const third = await make('Third', {}, bo);
  assert.equal((await call('PUT', `/api/pages/${third}/link`, cy, { inside: false })).status, 403, 'not for the page of someone else');
  for (const space of ['work', 'personal']) assert.equal((await call('PUT', `/api/pages/${await make('Private', { space }, bo)}/link`, bo, { inside: false })).status, 403, space);
  // Not inside a page that others closed.
  const closed = await make('Closed', {}, ada);
  const inside = await make('Inside', { parentId: closed }, bo);
  await ok('PUT', `/api/pages/${closed}/access`, ada, { everyone: 'none', people: [{ id: boId, level: 'edit' }] });
  assert.equal((await call('PUT', `/api/pages/${inside}/link`, bo, { inside: false })).status, 403);
  await allow('member', 'none');
  for (const body of [{}, { inside: 'yes' }, { inside: true, days: 0 }, { inside: true, days: 366 }, { inside: true, days: 1.5 }, { inside: true, days: '7' }]) assert.equal((await call('PUT', `/api/pages/${third}/link`, ada, body)).status, 400, JSON.stringify(body));
  assert.equal((await call('PATCH', '/api/settings', ada, { externalLinks: 'everyone' })).status, 400);
});

test('a link stops when it expires, when it is turned off, and with the page', async () => {
  const page = await make('For a while', {}, ada);
  const token = await share(page, { inside: false, days: 7 });
  const works = async () => { const { status: code, body } = await visit(token); if (code === 404) assert.ok(!JSON.stringify(body).includes('For a while')); return code === 200; };
  assert.ok(await works());
  await pool.query(`UPDATE external_links SET expires_at = now() - interval '1 second' WHERE page_id = $1`, [page]);
  assert.ok(!(await works()));
  // Changing what it covers does not bring it back, a new date does.
  await ok('PUT', `/api/pages/${page}/link`, ada, { inside: true });
  assert.ok(!(await works()));
  await ok('PUT', `/api/pages/${page}/link`, ada, { inside: false, days: null });
  assert.ok(await works());
  await setting('none');
  assert.ok(!(await works()));
  assert.equal((await call('PUT', `/api/pages/${page}/link`, ada, { inside: false })).status, 403);
  await setting('on');
  assert.ok(await works());
  await ok('DELETE', `/api/pages/${page}`, ada);
  assert.ok(!(await works()));
  const listed = (await ok('GET', '/api/external-links', ada)).links.find((link: { id: string }) => link.id === page);
  assert.equal(listed.trashed, true);
  // The link of a page in the trash can be turned off, so that it does not come back with the page.
  await ok('DELETE', `/api/pages/${page}/link`, ada);
  await ok('POST', `/api/trash/${page}/restore`, ada, {});
  assert.ok(!(await works()));
  for (const path of ['', '/lookup?ids=', `/pages/${page}`, `/databases/${page}`, `/databases/${page}/pictures`, `/files/${page}/x`]) for (const wrong of [token, 'x', '%00', "'", '%27%20or%201=1']) assert.equal((await visit(wrong, path)).status, 404, `${wrong}${path}`);
});

test('visitors get the page, and nothing about the people or pages around it', async () => {
  const above = await make('Above', {}, ada);
  const page = await make('Guide', { parentId: above }, bo);
  const child = await make('Chapter', { parentId: page }, ada);
  const grandchild = await make('Section', { parentId: child }, ada);
  const closed = await make('Hidden chapter', { parentId: page }, ada);
  const inClosed = await make('In the hidden chapter', { parentId: closed }, ada);
  await ok('PUT', `/api/pages/${closed}/access`, ada, { everyone: 'none', people: [] });
  const trashed = await make('Old chapter', { parentId: page }, ada);
  await ok('DELETE', `/api/pages/${trashed}`, ada);
  const other = await make('Elsewhere', {}, ada);
  const synced = await make('', { parentId: page, kind: 'synced' }, ada);
  const foreign = await make('', { parentId: other, kind: 'synced' }, ada);
  await write(synced, ada, [words('Repeated words')]);
  await write(foreign, ada, [words('Not for you')]);
  await write(page, ada, [words('Welcome'), { type: 'pageLink', props: { pageId: other } }, { type: 'synced', props: { pageId: synced } }, { type: 'synced', props: { pageId: foreign } }]);
  await ok('POST', `/api/pages/${page}/comments`, bo, { body: 'A remark', quote: 'Welcome' });

  const token = await share(page);
  assert.deepEqual(await titlesOf(token), ['Guide']);
  const info = await visit(token);
  assert.equal(info.body.workspace, 'Test');
  assert.deepEqual(Object.keys(info.body.pages[0]).sort(), ['icon', 'id', 'kind', 'level', 'parentId', 'restricted', 'space', 'template', 'title', 'wide']);
  assert.equal(info.body.pages[0].parentId, null);
  const text = await visit(token, `/pages/${page}`);
  assert.ok(JSON.stringify(text.body).includes('Welcome') && !JSON.stringify(text.body).includes('remark'));
  assert.deepEqual(Object.keys(text.body), ['content']);
  assert.ok(JSON.stringify((await visit(token, `/pages/${synced}`)).body).includes('Repeated words'), 'a synced block is part of the page');
  const all = [above, child, grandchild, closed, inClosed, trashed, other, foreign];
  for (const id of all) assert.equal((await visit(token, `/pages/${id}`)).status, 404);
  assert.deepEqual((await visit(token, `/lookup?ids=${all.join()}`)).body.pages, []);
  for (const id of all) assert.deepEqual((await visit(token, `/lookup?code=${codeOf(id)}`)).body.pages, []);

  // With what is inside, but not what is closed or in the trash.
  await ok('PUT', `/api/pages/${page}/link`, ada, { inside: true });
  assert.deepEqual(await titlesOf(token), ['Chapter', 'Guide', 'Section']);
  for (const id of [child, grandchild]) assert.equal((await visit(token, `/pages/${id}`)).status, 200);
  for (const id of [above, closed, inClosed, trashed, other, foreign]) assert.equal((await visit(token, `/pages/${id}`)).status, 404);
  assert.deepEqual((await visit(token, `/lookup?ids=${grandchild}`)).body.pages.map((found: { title: string }) => found.title).sort(), ['Chapter', 'Guide', 'Section'], 'and nothing above the page');
  // Whoever works on a page inside sees that others can read along.
  assert.deepEqual((await ok('GET', `/api/pages/${grandchild}/link`, bo)).from, { id: page, title: 'Guide' });
  assert.equal((await ok('GET', `/api/pages/${closed}/link`, ada)).from, null);
  assert.equal((await ok('GET', `/api/pages/${above}/link`, ada)).from, null);
  // A page that is closed later is gone at once.
  await ok('PUT', `/api/pages/${child}/access`, ada, { everyone: 'none', people: [] });
  assert.equal((await visit(token, `/pages/${grandchild}`)).status, 404);
  // A link is no session.
  for (const cookie of [`noteit=${token}`, '']) for (const path of ['/api/pages', `/api/pages/${page}`, `/api/search?q=welcome`, `/api/export?page=${page}`, '/api/members']) assert.equal((await call('GET', path, cookie)).status, 401, path);
  const tab = open(page, `noteit=${token}`);
  await pause(400);
  assert.ok(!tab.provider.synced);
  tab.close();
});

/** A database with a column that no view shows, and a row that all of them filter out. */
async function bikes(parentId: string | null) {
  const target = await make('Staff', { kind: 'database' }, ada);
  const person = (await ok('POST', `/api/databases/${target}/rows`, ada, { title: 'Secret colleague' })).row.id;
  const id = await make('Bikes', { kind: 'database', parentId }, ada);
  const column = async (name: string, type: string, more: object = {}) => (await ok('POST', `/api/databases/${id}/columns`, ada, { name, type, ...more })).id as string;
  const [size, cost, by, file, keeper] = [await column('Size', 'text'), await column('Secret cost', 'text'), await column('By', 'person'), await column('Papers', 'file'), await column('Keeper', 'reference', { targetId: target })];
  const row = async (title: string, values: object) => (await ok('POST', `/api/databases/${id}/rows`, ada, { title, values })).row.id as string;
  const city = await row('City bike', { [size]: 'M', [cost]: 'secret 911', [by]: [boId], [keeper]: [person] });
  const gone = await row('Secret bike', { [size]: 'XXL', [by]: [cyId] });
  const { views } = await ok('GET', `/api/databases/${id}`, ada);
  const config = { filters: [{ column: size, op: 'not', value: 'XXL' }], hidden: [cost, file] };
  for (const view of views) await ok('PATCH', `/api/views/${view.id}`, ada, { config: { ...view.config, ...config } });
  return { id, city, gone, person, target, size, cost, by, file, keeper, views };
}

test('of a database, visitors get what its views show', async () => {
  const page = await make('Rental', {}, ada);
  const it = await bikes(page);
  const unused = await make('Not on the page', { kind: 'database', parentId: page }, ada);
  await write(page, ada, [{ type: 'database', props: { databaseId: it.id, viewId: '' } }, words(`"databaseId": "${unused}"`)]);
  const token = await share(page);
  const { status: code, body } = await visit(token, `/databases/${it.id}`);
  assert.equal(code, 200);
  assert.deepEqual(body.rows.map((row: { title: string }) => row.title), ['City bike']);
  assert.deepEqual(body.rows[0].values, { [it.size]: 'M', [it.by]: [boId] });
  assert.ok(!/secret|XXL|Cy|Staff/i.test(JSON.stringify(body)), JSON.stringify(body));
  assert.ok(!JSON.stringify(body).includes(it.person) && !JSON.stringify(body).includes(it.gone) && !JSON.stringify(body).includes(it.target) && !JSON.stringify(body).includes(it.cost));
  assert.deepEqual(body.people, [{ id: boId, name: 'Bo' }]);
  assert.deepEqual(Object.values(body.shown), it.views.map(() => [it.city]));
  assert.equal(body.opens, false);
  // It is a part of the page. The pages of its rows are not.
  for (const id of [it.city, it.gone, it.person]) assert.equal((await visit(token, `/pages/${id}`)).status, 404);
  for (const id of [unused, it.target, page]) assert.equal((await visit(token, `/databases/${id}`)).status, 404);

  await ok('PUT', `/api/pages/${page}/link`, ada, { inside: true });
  assert.equal((await visit(token, `/databases/${it.id}`)).body.opens, true);
  assert.equal((await visit(token, `/pages/${it.city}`)).status, 200);
  assert.equal((await visit(token, `/pages/${it.gone}`)).status, 404, 'a row that no view shows');
  assert.deepEqual((await visit(token, `/lookup?ids=${it.gone}`)).body.pages, []);
  const under = await make('Under the secret bike', { parentId: it.gone }, ada);
  assert.equal((await visit(token, `/pages/${under}`)).status, 404);
  assert.ok(!(await titlesOf(token)).some((title: string) => /bike$/i.test(title)), 'rows are not in the list of pages');
  // One view that shows it is enough.
  await ok('PATCH', `/api/views/${it.views[0].id}`, ada, { config: { ...it.views[0].config, filters: [], hidden: [] } });
  const more = (await visit(token, `/databases/${it.id}`)).body;
  assert.deepEqual(more.rows.map((row: { title: string }) => row.title), ['City bike', 'Secret bike']);
  assert.ok(it.views.length > 1 && !wordsOf(more).includes('911'), 'but a column has to be shown in all');
  assert.ok(!JSON.stringify(more).includes('Secret colleague'), 'a reference to what is not shared');
  // Rows that are closed or templates never are.
  await ok('PUT', `/api/pages/${it.city}/access`, ada, { everyone: 'none', people: [] });
  await ok('POST', `/api/databases/${it.id}/rows`, ada, { title: 'Template', template: true });
  assert.deepEqual((await visit(token, `/databases/${it.id}`)).body.rows.map((row: { title: string }) => row.title), ['Secret bike']);
});

test('visitors get the files that they are shown, and no others', async () => {
  const page = await make('With files', {}, ada);
  const it = await bikes(page);
  const other = await make('Other', {}, ada);
  const [seen, old, elsewhere] = [await upload(page, ada, 'seen'), await upload(page, ada, 'old'), await upload(other, ada, 'secret elsewhere')];
  const papers = await upload(it.city, ada, 'secret papers');
  await ok('PATCH', `/api/rows/${it.city}`, ada, { values: { [it.file]: [{ url: papers, name: 'a.png' }] } });
  await write(other, ada, [image(elsewhere)]);
  await write(page, ada, [image(seen), { type: 'database', props: { databaseId: it.id, viewId: '' } }]);
  // Someone who cannot open a file types its address on the shared page.
  const closed = await make('Closed', { space: 'work' }, bo);
  const hidden = await upload(closed, bo, 'secret of Bo');
  await write(page, ada, [image(seen), image(hidden), { type: 'database', props: { databaseId: it.id, viewId: '' } }]);
  const token = await share(page, { inside: true });
  const get = (address: string) => call('GET', address.replace('/files/', `/api/shared/${token}/files/`), '');
  assert.ok(JSON.stringify((await visit(token, `/pages/${page}`)).body).includes(seen.replace('/files/', `/api/shared/${token}/files/`)));
  assert.equal((await get(seen)).body, 'seen');
  for (const [what, address] of Object.entries({ old, elsewhere, papers, hidden })) assert.equal((await get(address)).status, 404, what);
  assert.equal((await call('GET', seen, '')).status, 401, 'not at its own address');
  const response = await fetch(`${base}${seen.replace('/files/', `/api/shared/${token}/files/`)}`);
  assert.equal(response.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  await response.text();
  // Hidden in one view is hidden in all of them.
  await ok('PATCH', `/api/views/${it.views[0].id}`, ada, { config: { ...it.views[0].config, filters: [], hidden: [] } });
  assert.equal((await get(papers)).status, 404);
  for (const view of it.views) await ok('PATCH', `/api/views/${view.id}`, ada, { config: { ...view.config, filters: [], hidden: [] } });
  await ok('POST', `/api/databases/${it.id}/views`, ada, { name: 'Calendar', type: 'calendar', config: { hidden: [it.file, it.cost] } });
  assert.equal((await get(papers)).body, 'secret papers');
  assert.ok((await visit(token, `/databases/${it.id}`)).body.rows[0].values[it.file][0].url.startsWith(`/api/shared/${token}/files/`));
  await ok('DELETE', `/api/pages/${page}/link`, ada);
  assert.equal((await get(seen)).status, 404);
});

test('the activity log knows who opened the workspace to the outside', async () => {
  const page = await make('Logged', {}, ada);
  const token = await share(page, { inside: true, days: 7 });
  await ok('PUT', `/api/pages/${page}/link`, ada, { inside: false });
  await ok('DELETE', `/api/pages/${page}/link`, ada);
  const { rows } = await pool.query('SELECT kind, detail FROM activity WHERE page_id = $1 AND kind LIKE $2 ORDER BY id', [page, 'link-%']);
  assert.deepEqual(rows.map((row) => row.kind), ['link-made', 'link-changed', 'link-removed']);
  assert.ok(!JSON.stringify(rows).includes(token));
});

test('whatever a visitor asks for, there is nothing in it that was not shared', async () => {
  // One of everything around the page, all of it called secret, and every id that the server knows tried on every route for visitors.
  const page = await make('Open page', {}, ada);
  const it = await bikes(page);
  const inside = await make('Secret inside', { parentId: page }, bo);
  await ok('PUT', `/api/pages/${inside}/access`, bo, { everyone: 'none', people: [] });
  const file = await upload(inside, bo, 'secret file');
  await write(inside, bo, [words('Secret words'), image(file)]);
  await write(it.gone, ada, [words('Secret row'), image(await upload(it.gone, ada, 'secret picture'))]);
  for (const space of ['work', 'personal', 'workspace']) await write(await make(`Secret of ${space}`, { space }, bo), bo, [words('Secret'), { type: 'pageLink', props: { pageId: page } }]);
  await ok('POST', `/api/databases/${it.id}/views`, ada, { name: 'Pictures', type: 'gallery', config: { filters: [{ column: it.size, op: 'is', value: 'M' }], hidden: [it.cost, it.file] } });
  await write(page, ada, [words('Hello'), { type: 'database', props: { databaseId: it.id, viewId: '' } }]);
  await ok('POST', `/api/pages/${page}/comments`, bo, { body: 'Secret remark', quote: 'Hello' });
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM pages UNION SELECT id FROM files UNION SELECT id FROM users UNION SELECT id FROM database_columns UNION SELECT id FROM database_views');
  assert.ok(rows.length > 60);
  for (const covers of [false, true]) {
    const token = await share(page, { inside: covers });
    let answered = 0;
    for (const { id } of rows) {
      const replies = await Promise.all([`/pages/${id}`, `/databases/${id}`, `/databases/${id}/pictures`, `/files/${id}/a.png`, `/lookup?ids=${id}`, `/lookup?code=${codeOf(id)}`].map((path) => visit(token, path)));
      for (const { status: code, body } of replies) {
        assert.ok(code === 200 || code === 404, `${code} for ${id}`);
        if (code === 200 && !(body.pages?.length === 0)) answered++;
        assert.ok(!/secret/i.test(JSON.stringify(body)), JSON.stringify(body).slice(0, 400));
      }
    }
    // The page, the database with its pictures, both looked up in two ways. With what is inside: also the one row that is shown, and the database as a page without text.
    assert.equal(answered, covers ? 11 : 7);
  }
});
