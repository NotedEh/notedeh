// Comments and notifications. Runs against a throwaway database, like api.test.ts.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { FRAGMENT, SCHEMA_VERSION } from '../shared/schema.ts';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_com_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-com-'));
Object.assign(process.env, { DATA_DIR: dataDir });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { replaceContent } = await import('../shared/content.ts');
const { createApp } = await import('../server/app.ts');
const { forgetOldNews } = await import('../server/notifications.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '', cy = '', adaId = '', boId = '', cyId = '';

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': 'application/json' }) }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };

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
  adaId = (await ok('GET', '/api/me', ada)).user.id;
  const join = async (person: string) => {
    const invite = (await ok('POST', '/api/invites', ada, { role: 'member', note: person })).path;
    const { cookie } = await call('POST', `/api/links/${invite.split('/').pop()}`, '', { name: person, email: `${person.toLowerCase()}@example.com`, password });
    return { cookie, id: (await ok('GET', '/api/me', cookie)).user.id as string };
  };
  ({ cookie: bo, id: boId } = await join('Bo'));
  ({ cookie: cy, id: cyId } = await join('Cy'));
});
after(async () => {
  await app.realtime.close();
  app.server.closeAllConnections();
  app.server.close();
  await pool.end();
  await root.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

const make = async (title: string, more: object = {}, cookie = ada) => (await ok('POST', '/api/pages', cookie, { title, ...more })).page.id as string;
const inbox = async (cookie: string) => (await ok('GET', '/api/notifications', cookie)) as { unread: number; notifications: any[] };
const kinds = async (cookie: string, pageId: string) => (await inbox(cookie)).notifications.filter((news) => news.pageId === pageId).map((news) => news.kind);
const threads = async (page: string, cookie = ada) => (await ok('GET', `/api/pages/${page}/comments`, cookie)).threads as any[];
const until = async (check: () => unknown) => { for (let n = 0; n < 200; n++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 25)); } assert.fail('It did not happen in time'); };

test('a conversation: comment, answer, resolve, change and delete', async () => {
  const page = await make('Plan');
  const anchor = { start: { item: { client: 1, clock: 2 } }, end: { item: { client: 1, clock: 5 } } };
  const { id } = await ok('POST', `/api/pages/${page}/comments`, bo, { body: 'Is this right?', anchor, quote: 'some words' });
  assert.deepEqual(await kinds(ada, page), ['comment']);
  assert.deepEqual(await kinds(bo, page), []);
  await ok('POST', `/api/threads/${id}/comments`, ada, { body: 'Yes' });
  await ok('PATCH', `/api/threads/${id}`, cy, { resolved: true });
  let [thread] = await threads(page);
  assert.deepEqual([thread.anchor, thread.quote, thread.resolvedBy, thread.comments.map((one: any) => `${one.author}: ${one.body}`)], [anchor, 'some words', 'Cy', ['Bo: Is this right?', 'Ada: Yes']]);
  // An answer opens it again, and everyone in the conversation hears about it.
  await ok('POST', `/api/threads/${id}/comments`, cy, { body: 'Not quite' });
  [thread] = await threads(page);
  assert.equal(thread.resolvedAt, null);
  assert.deepEqual([await kinds(ada, page), await kinds(bo, page), await kinds(cy, page)], [['reply', 'comment'], ['reply', 'reply'], []]);

  const [first, second, third] = thread.comments.map((one: any) => one.id);
  assert.equal((await call('PATCH', `/api/comments/${first}`, ada, { body: 'Hacked' })).status, 403);
  await ok('PATCH', `/api/comments/${first}`, bo, { body: 'Is this all right?' });
  assert.equal((await call('DELETE', `/api/comments/${second}`, bo)).status, 403);
  await ok('DELETE', `/api/comments/${second}`, ada);
  assert.deepEqual(await kinds(bo, page), ['reply']);
  await ok('DELETE', `/api/comments/${third}`, ada); // an admin can
  await ok('DELETE', `/api/comments/${first}`, bo);
  assert.deepEqual(await threads(page), []);
  assert.equal((await call('POST', `/api/threads/${id}/comments`, bo, { body: 'Hello?' })).status, 404);
  for (const body of [{}, { body: '  ' }, { body: 'x'.repeat(10_001) }, { body: 'x', anchor: 'here' }, { body: 'x', anchor: { start: 'x'.repeat(3000), end: 1 } }]) assert.equal((await call('POST', `/api/pages/${page}/comments`, bo, body)).status, 400);
});

test('mentions in comments reach people once, and only those who can open the page', async () => {
  const page = await make('Quarter', {}, bo);
  await ok('PUT', `/api/pages/${page}/access`, bo, { everyone: 'none', people: [{ id: adaId, level: 'view' }] });
  const reply = await ok('POST', `/api/pages/${page}/comments`, bo, { body: `@[${adaId}] and @[${cyId}], and @[${adaId}] again. @[${boId}]` });
  assert.deepEqual(reply.unreached, [cyId]);
  assert.deepEqual([await kinds(ada, page), await kinds(bo, page), await kinds(cy, page)], [['mention'], [], []]);
  for (const [method, path] of [['GET', `/api/pages/${page}/comments`], ['POST', `/api/pages/${page}/comments`], ['POST', `/api/threads/${reply.id}/comments`], ['PATCH', `/api/threads/${reply.id}`]]) {
    assert.equal((await call(method, path, cy, method === 'GET' ? undefined : { body: 'x', resolved: true })).status, 404);
  }
  // Saving it again tells only those who have not heard about it yet.
  await ok('PUT', `/api/pages/${page}/access`, bo, { everyone: 'view', people: [] });
  const [{ comments: [comment] }] = await threads(page, bo);
  await ok('PATCH', `/api/comments/${comment.id}`, bo, { body: `@[${adaId}] @[${cyId}]` });
  await ok('PATCH', `/api/comments/${comment.id}`, bo, { body: `Now @[${adaId}] @[${cyId}]` });
  assert.deepEqual([await kinds(ada, page), await kinds(cy, page)], [['mention'], ['mention']]);
  // Who can only read can still take part. Who loses access no longer sees the news either.
  await ok('POST', `/api/threads/${reply.id}/comments`, cy, { body: 'Hi' });
  await ok('PUT', `/api/pages/${page}/access`, bo, { everyone: 'none', people: [] });
  assert.deepEqual(await kinds(cy, page), []);
});

test('news can be read, and goes away with its page', async () => {
  const page = await make('News');
  for (const body of ['One', 'Two', 'Three']) await ok('POST', `/api/pages/${page}/comments`, bo, { body });
  const { unread, notifications } = await inbox(ada);
  const mine = notifications.filter((news) => news.pageId === page);
  assert.deepEqual(mine.map((news) => news.excerpt), ['Three', 'Two', 'One']);
  await ok('POST', '/api/notifications/read', bo, { ids: [mine[0].id] }); // not theirs
  assert.equal((await inbox(ada)).unread, unread);
  await ok('POST', '/api/notifications/read', ada, { ids: [mine[0].id] });
  assert.equal((await inbox(ada)).unread, unread - 1);
  await ok('POST', '/api/notifications/read', ada, {});
  assert.equal((await inbox(ada)).unread, 0);
  await ok('DELETE', `/api/pages/${page}`, ada);
  assert.deepEqual(await kinds(ada, page), []);
  assert.equal((await call('GET', `/api/pages/${page}/comments`, ada)).status, 404);
});

test('being put in a person column is news', async () => {
  const database = await make('Tasks', { kind: 'database' });
  const { id: column } = await ok('POST', `/api/databases/${database}/columns`, ada, { name: 'Owner', type: 'person' });
  const { row } = await ok('POST', `/api/databases/${database}/rows`, ada, { title: 'Write', values: { [column]: [boId] } });
  await ok('PATCH', `/api/rows/${row.id}`, ada, { values: { [column]: [boId, cyId, adaId] } });
  await ok('PATCH', `/api/rows/${row.id}`, ada, { values: { [column]: [cyId] } });
  assert.deepEqual([await kinds(ada, row.id), await kinds(bo, row.id), await kinds(cy, row.id)], [[], ['assigned'], ['assigned']]);
  assert.equal((await inbox(bo)).notifications[0].excerpt, 'Owner');
});

test('mentions written on a page are news, live, and restoring a version is not', async () => {
  const page = await make('Notes');
  const open = async (cookie: string, name: string, onStateless = (_payload: string) => {}) => {
    const socket = new HocuspocusProviderWebsocket({ url: `${base.replace('http', 'ws')}/collab`, WebSocketPolyfill: class extends WebSocket { constructor(url: string) { super(url, { headers: { cookie } }); } } as never });
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({ websocketProvider: socket, name, document: doc, token: SCHEMA_VERSION, onStateless: ({ payload }) => onStateless(payload) });
    provider.attach();
    await until(() => provider.isSynced);
    return { doc, close: () => { provider.destroy(); socket.destroy(); } };
  };
  const heard: string[] = [];
  const others: string[] = [];
  const onPage: string[] = [];
  const connections = [await open(bo, 'workspace', (payload) => heard.push(payload)), await open(cy, 'workspace', (payload) => others.push(payload)), await open(ada, page, (payload) => onPage.push(payload))];
  const { doc } = connections[2];
  const person = { type: 'person', props: { userId: boId, name: 'Bo' } };
  const line = (...content: unknown[]) => ({ type: 'paragraph', content });
  doc.transact(() => replaceContent(doc, [line({ type: 'text', text: 'Ask ', styles: {} }, person), line({ type: 'text', text: 'Plain', styles: {} })]));
  await until(async () => (await kinds(bo, page)).length === 1);
  const news = (await inbox(bo)).notifications[0];
  assert.deepEqual([news.kind, news.actor, news.excerpt, news.threadId], ['mention', 'Ada', 'Ask @Bo', null]);
  await until(() => heard.includes('notifications'));
  assert.ok(!others.includes('notifications'));

  // Taken out, and back in through the history: no second message.
  const saved = async (count: number) => until(async () => (await pool.query(`SELECT content::text LIKE '%"person"%' AS has FROM pages WHERE id = $1`, [page])).rows[0].has === (count > 0));
  const { versions } = await ok('GET', `/api/pages/${page}/versions`, ada);
  await pool.query('UPDATE page_versions SET sealed = true WHERE page_id = $1', [page]);
  doc.transact(() => replaceContent(doc, [line({ type: 'text', text: 'Nothing', styles: {} })]));
  await saved(0);
  await pool.query(`UPDATE notifications SET created_at = now() - interval '1 hour' WHERE page_id = $1`, [page]);
  await ok('POST', `/api/pages/${page}/versions/${versions[0].id}/restore`, ada);
  await saved(1);
  assert.equal(doc.getXmlFragment(FRAGMENT).toString().includes('Ask'), true);
  assert.deepEqual(await kinds(bo, page), ['mention']);
  // A second mention is one.
  doc.transact(() => replaceContent(doc, [line(person), line(person)]));
  await until(async () => (await kinds(bo, page)).length === 2);

  // Whoever wrote last is who changed the page last, also when they were the first to begin.
  const other = await open(cy, page);
  const type = (to: Y.Doc, text: string) => to.transact(() => replaceContent(to, [line({ type: 'text', text, styles: {} })]));
  type(doc, 'Ada');
  await until(() => other.doc.getXmlFragment(FRAGMENT).toString().includes('Ada'));
  type(other.doc, 'Cy');
  await until(() => doc.getXmlFragment(FRAGMENT).toString().includes('Cy'));
  type(doc, 'Ada again');
  await until(async () => (await pool.query(`SELECT content::text LIKE '%Ada again%' AS has FROM pages WHERE id = $1`, [page])).rows[0].has);
  assert.equal((await pool.query('SELECT updated_by FROM pages WHERE id = $1', [page])).rows[0].updated_by, adaId);
  other.close();

  await ok('POST', `/api/pages/${page}/comments`, bo, { body: 'Hi' });
  await until(() => onPage.includes('comments'));
  connections.forEach((connection) => connection.close());
});

test('news goes away after 90 days, also for someone who hears nothing new', async () => {
  const page = await make('Old');
  for (const body of ['Old', 'New']) await ok('POST', `/api/pages/${page}/comments`, bo, { body });
  await pool.query(`UPDATE notifications SET created_at = now() - interval '91 days' WHERE excerpt = 'Old' OR comment_id IN (SELECT id FROM comments WHERE body = 'Old')`);
  await forgetOldNews(pool);
  assert.deepEqual((await inbox(ada)).notifications.filter((news) => news.pageId === page).map((news) => news.excerpt), ['New']);
});
