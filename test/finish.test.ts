// Search, synced blocks, export and backups. Runs against throwaway databases, like api.test.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_fin_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-fin-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { backup, listBackups, markRunning, restore } = await import('../server/backup.ts');
const { cleanLeftFiles } = await import('../server/files.ts');
const { blocksToText } = await import('../shared/text.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
/** What brings the database up to date and restores it. */
let owner: pg.Pool;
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
const titles = async (q: string, cookie = ada) => (await search(q, cookie)).map((hit) => hit.title);

async function unzip(query: string, cookie = ada): Promise<Record<string, string>> {
  const response = await fetch(`${base}/api/export?${query}`, { headers: { cookie } });
  assert.equal(response.status, 200);
  const dir = await mkdtemp(path.join(dataDir, 'zip-'));
  await writeFile(path.join(dir, 'x.zip'), Buffer.from(await response.arrayBuffer()));
  // Python's own reader checks every checksum, so this also proves that others can open the file.
  const script = 'import json,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None\nprint(json.dumps({n:z.read(n).decode("utf-8","replace") for n in z.namelist()}))';
  return JSON.parse(execFileSync('python3', ['-I', '-c', script, path.join(dir, 'x.zip')], { encoding: 'utf8' }));
}

before(async () => {
  await root.connect();
  await root.query(`CREATE DATABASE ${name}`);
  owner = createPool(url.replace(/\/[^/]*$/, `/${name}`));
  await migrate(owner);
  pool = await dailyPool(owner);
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
  await owner?.end();
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

test('search finds titles and text, with the title first', async () => {
  const text = await make('Notes'), title = await make('Zebra crossing');
  await write(text, [words('Something long before it. '.repeat(20)), words('A zebra walks by at 100% speed')]);
  const hits = await search('ZEBRA');
  assert.deepEqual(hits.map((hit) => hit.id), [title, text]);
  assert.match(hits[1].excerpt, /^…[\s\S]*A zebra walks by/);
  assert.deepEqual(await titles('walks zebra'), ['Notes']);
  assert.deepEqual(await titles('100%'), ['Notes']);
  assert.deepEqual(await titles('1%0'), []);
  assert.deepEqual(await titles('zebra_'), []);
  assert.deepEqual(await search('  '), []);
  await ok('DELETE', `/api/pages/${title}`, ada);
  assert.deepEqual(await titles('zebra'), ['Notes']);
});

test('search never shows what someone cannot open', async () => {
  const mine = await make('Bo secret giraffe', { personal: true }, bo);
  assert.deepEqual(await titles('giraffe', bo), ['Bo secret giraffe']);
  assert.deepEqual(await titles('giraffe'), []);
  await ok('PATCH', `/api/pages/${mine}`, bo, { title: 'Bo secret okapi' });
  assert.deepEqual(await titles('giraffe', bo), []);
});

test('search looks in the columns of a database', async () => {
  const id = await make('Stock', { kind: 'database' });
  const [status] = (await ok('GET', `/api/databases/${id}`, ada)).columns;
  const note = (await ok('POST', `/api/databases/${id}/columns`, ada, { name: 'Note', type: 'text' })).id;
  await ok('POST', `/api/databases/${id}/rows`, ada, { title: 'Lamp', values: { [note]: 'flickers quietly', [status.id]: status.options[1].id } });
  assert.deepEqual((await search('flickers')).map((hit) => [hit.title, hit.parentTitle]), [['Lamp', 'Stock']]);
  assert.deepEqual(await titles(`lamp ${status.options[1].name} quietly`), ['Lamp']);
  assert.deepEqual(await titles(status.options[1].id), []);
  await ok('DELETE', `/api/columns/${note}`, ada);
  assert.deepEqual(await titles('flickers'), []);
});

test('a synced block belongs to its page, also for who may read it', async () => {
  const page = await make('Diary', { personal: true }, bo);
  const block = await make('', { parentId: page, kind: 'synced' }, bo);
  await write(block, [words('walrus plans')]);
  assert.deepEqual((await search('walrus', bo)).map((hit) => hit.id), [page]);
  assert.deepEqual(await titles('walrus'), []);
  assert.equal((await call('GET', `/api/pages/${block}`, ada)).status, 404);
  assert.equal((await ok('GET', '/api/synced?q=walrus', ada)).blocks?.length ?? 0, 0);
  assert.equal((await call('POST', '/api/pages', bo, { parentId: block })).status, 400);
  assert.equal((await call('DELETE', `/api/pages/${block}`, bo)).status, 400);
  assert.equal((await call('POST', `/api/pages/${block}/move`, bo, { parentId: null })).status, 400);
  // Copied onto a page that others read, the export leaves it out just like the page does.
  const shared = await make('Shared copy');
  await write(shared, [words('before'), { type: 'synced', props: { pageId: block }, children: [] }]);
  assert.equal((await unzip(`page=${shared}`))['Shared copy.md'], '# Shared copy\n\nbefore\n');
  // On a page that Bo may export, it is there.
  const own = await make('Own copy', { personal: true }, bo);
  await write(own, [{ type: 'synced', props: { pageId: block }, children: [] }]);
  assert.match((await unzip(`page=${own}`, bo))['Own copy.md'], /walrus plans/);
  assert.deepEqual(Object.keys(await unzip(`page=${page}`, bo)), ['Diary.md']);
});

test('export keeps pages, databases, links and files together', async () => {
  const top = await make('Top: a/b');
  const child = await make('Child', { parentId: top });
  await make('child', { parentId: top });
  const id = await make('Work', { kind: 'database', parentId: top });
  const upload = await fetch(`${base}/api/files?name=${encodeURIComponent('my plan.txt')}&page=${top}`, { method: 'POST', headers: { cookie: ada }, body: 'file text' });
  const file = (await upload.json()).url as string;
  const note = (await ok('POST', `/api/databases/${id}/columns`, ada, { name: 'Note', type: 'text' })).id;
  const who = (await ok('POST', `/api/databases/${id}/columns`, ada, { name: 'Who', type: 'person' })).id;
  const { row } = await ok('POST', `/api/databases/${id}/rows`, ada, { title: 'First', values: { [note]: '=1+1, "x"', [who]: [boId] } });
  await ok('POST', `/api/databases/${id}/rows`, ada, { title: 'Empty', values: {} });
  await write(row.id, [words('row text'), { type: 'pageLink', props: { pageId: top } }]);
  await write(top, [{ type: 'pageLink', props: { pageId: child } }, { type: 'database', props: { databaseId: id } }, { type: 'file', props: { url: file, name: 'my plan.txt' } }]);
  const files = await unzip(`page=${top}`);
  const stored = Object.keys(files).find((key) => key.startsWith('files/'))!;
  assert.equal(files[stored], 'file text');
  assert.deepEqual(Object.keys(files).sort(), ['Top a b.md', 'Top a b/Child.md', 'Top a b/Work.csv', 'Top a b/Work/First.md', 'Top a b/child 2.md', stored].sort());
  assert.equal(files['Top a b.md'], `# Top: a/b\n\n[Child](Top%20a%20b/Child.md)\n\n[Work](Top%20a%20b/Work.csv)\n\n[my plan.txt](${encodeURI(stored)})\n`);
  assert.equal(files['Top a b/Work/First.md'], '# First\n\n- **Note:** =1+1, "x"\n- **Who:** Bo\n\nrow text\n\n[Top: a/b](../../Top%20a%20b.md)\n');
  assert.match(files['Top a b/Work.csv'], /^\ufeffName,Status,Note,Who\r\nFirst,,"'=1\+1, ""x""",Bo\r\nEmpty,,,\r\n$/);
});

test('export only holds what the person may open', async () => {
  const secret = await make('Bo only', { personal: true }, bo);
  assert.equal((await call('GET', `/api/export?page=${secret}`, ada)).status, 404);
  assert.ok(Object.keys(await unzip('space=personal', bo)).includes('Bo only.md'));
  assert.ok(!Object.keys(await unzip('space=workspace')).some((key) => key.startsWith('Bo only')));
  assert.equal((await call('GET', '/api/export?space=personal', ada)).status, 404);
  assert.equal((await call('GET', '/api/export', '')).status, 401);
});

test('a backup brings everything back, and only when NotedEh is stopped', async () => {
  assert.equal((await call('GET', '/api/backups', bo)).status, 403);
  const everything = async () => {
    const { rows } = await pool.query<{ table: string }>(`SELECT table_name AS table FROM information_schema.tables WHERE table_schema = 'public' AND table_name NOT IN ('sessions', 'migrations') ORDER BY 1`);
    return Object.fromEntries(await Promise.all(rows.map(async ({ table }) => [table, (await pool.query(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`)).rows])));
  };
  // An encrypted Personal comes along as it is.
  const locked = { rounds: 1, salt: 'AAAA', data: 'AAAA' };
  await ok('POST', '/api/vaults', bo, { first: true, keys: { passphrase: locked, words: locked }, proof: 'AAAA' });
  await ok('POST', `/api/vaults/${(await ok('GET', '/api/me', bo)).user.id}/entries`, bo, { entries: [{ doc: '11111111-1111-4111-8111-111111111112', data: '/wABAv8=' }] });
  await pool.query(`UPDATE workspace SET color = '#7b3fa0', color_sidebar = true, logo = '\\x89504e4700ff0a'`);
  const before = await everything();
  const { name: first, files } = await backup(pool);
  assert.equal(files, before.files.length);
  const { last } = await ok('GET', '/api/backups', ada);
  assert.equal(last.name, first);

  const extra = await make('Added later');
  const { rows: [{ id: file }] } = await pool.query('SELECT id FROM files LIMIT 1');
  const at = path.join(process.env.DATA_DIR!, 'files', file.slice(0, 2), file);
  await rm(at);
  await assert.rejects(restore(owner, first), /in use/);
  await assert.rejects(restore(owner, '../x', { replace: true }), /no backup called/);
  const stop = await markRunning(pool);
  await assert.rejects(restore(owner, first, { replace: true }), /is running/);
  assert.equal((await call('GET', `/api/pages/${extra}`, ada)).status, 200);
  stop();
  await new Promise((resolve) => setTimeout(resolve, 100));

  await restore(owner, first, { replace: true });
  // As when NotedEh starts again.
  await (await dailyPool(owner)).end();
  assert.deepEqual(await everything(), before);
  assert.ok(before.activity.length > 0);
  assert.equal(await readFile(at, 'utf8'), 'file text');
  assert.equal((await call('GET', '/api/pages', ada)).status, 401);
  ada = (await call('POST', '/api/login', '', { email: 'ada@example.com', password: 'correct horse battery' })).cookie;
  assert.deepEqual(await titles('zebra'), ['Notes']);
});

test('a link to a picture gives the picture, also from a search or the page it is on', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const sites: Record<string, [string, string | Buffer]> = {
    'cdn.example/photos/red%20fox.jpeg?x=1': ['image/jpeg', png], 'cdn.example/liar.png': ['image/png', '<svg onload="alert(1)"/>'], 'cdn.example/huge.png': ['image/png', Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)])],
    'site.example/post': ['text/html', '<meta property="og:image" content="https://cdn.example/photos/red%20fox.jpeg?x=1">'], 'site.example/text': ['text/html', '<title>Only words</title>'],
    'site.example/loop': ['text/html', '<meta property="og:image" content="/loop">'], 'site.example/inside': ['text/html', '<meta property="og:image" content="http://127.0.0.1/secret.png">'],
  };
  const stand = http.createServer((req, res) => { const [type, body] = sites[`${req.headers.host}${req.url}`] ?? []; res.writeHead(body ? 200 : 404, { 'content-type': type ?? 'text/plain' }).end(body); });
  await new Promise<void>((resolve) => { stand.listen(0, '127.0.0.1', resolve); });
  const real = https.get;
  https.get = ((url: URL, { headers }: https.RequestOptions, answer: (res: http.IncomingMessage) => void) => http.get({ host: '127.0.0.1', port: (stand.address() as AddressInfo).port, path: url.pathname + url.search, headers: { ...headers, host: url.host } }, answer)) as typeof https.get;
  const fetched = (url: string) => fetch(`${base}/api/picture`, { method: 'POST', headers: { cookie: ada, 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
  try {
    const search = `https://www.google.com/imgres?q=x&imgurl=${encodeURIComponent('https://cdn.example/photos/red%20fox.jpeg?x=1')}&imgrefurl=https%3A%2F%2Fsite.example%2Ftext`;
    for (const url of ['https://cdn.example/photos/red%20fox.jpeg?x=1', 'https://site.example/post', search]) {
      const response = await fetched(url);
      assert.equal(response.status, 200, url);
      assert.equal(response.headers.get('content-type'), 'application/octet-stream');
      // The name says what it is, whatever the site called it.
      assert.match(response.headers.get('content-disposition')!, /''red%20fox\.png$/);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    }
    await ok('PATCH', '/api/settings', ada, { uploadMb: 2 });
    for (const [url, address] of [
      ['https://cdn.example/liar.png'], ['https://cdn.example/huge.png'], ['https://cdn.example/gone.png'], ['https://site.example/text'], ['https://site.example/loop'], ['https://site.example/inside'],
      [search.replace('red%2520fox', 'gone'), 'https://cdn.example/photos/gone.jpeg?x=1'],
    ]) {
      const { status, body } = await call('POST', '/api/picture', ada, { url });
      assert.deepEqual([status, body.address], [422, address ?? url], url);
    }
    for (const url of ['http://127.0.0.1/x.png', 'http://[::1]/x.png', 'https://cdn.example:8080/x.png', 'file:///etc/passwd']) assert.equal((await call('POST', '/api/picture', ada, { url })).status, 400, url);
    assert.equal((await ok('POST', '/api/link-preview', ada, { url: 'https://cdn.example/photos/red%20fox.jpeg?x=1' })).isPicture, true);
    assert.deepEqual(await ok('POST', '/api/link-preview', ada, { url: search }).then(({ url, isPicture, title }) => [url, isPicture, title]), ['https://site.example/text', true, 'Only words']);
    await ok('PATCH', '/api/settings', ada, { linkPreviews: false });
    assert.equal((await fetched('https://cdn.example/photos/red%20fox.jpeg?x=1')).status, 422);
  } finally {
    https.get = real;
    stand.close();
    stand.closeAllConnections();
    await ok('PATCH', '/api/settings', ada, { linkPreviews: null, uploadMb: null });
  }
});

test('one odd file address on a page does not break an export', async () => {
  const id = await make('Odd');
  await write(id, [{ type: 'image', props: { url: '/files/11111111-1111-4111-8111-111111111111/%zz' }, children: [] }, words('Still here')]);
  const response = await fetch(`${base}/api/export?page=${id}`, { headers: { cookie: ada } });
  assert.ok((await response.arrayBuffer()).byteLength > 100);
});

test('old backups go, with the files that only they had', async () => {
  const pageId = await make('Files');
  const upload = async (text: string) => ((await (await fetch(`${base}/api/files?name=${text}.txt&page=${pageId}`, { method: 'POST', headers: { cookie: ada }, body: text })).json()).url as string).split('/')[2];
  const gone = await upload('gone');
  const [{ name: oldest }] = await listBackups();
  await backup(pool);
  await pool.query('DELETE FROM files WHERE id = $1', [gone]);
  const stored = async () => (await readdir(path.join(process.env.BACKUP_DIR!, 'files'), { recursive: true })).some((entry) => entry.endsWith(gone));
  // The one that is about to be restored stays, even when it is the oldest.
  await backup(pool, 'before-restore', oldest);
  assert.equal((await listBackups()).length, 3);
  assert.ok(await stored());
  await backup(pool);
  const left = await listBackups();
  assert.equal(left.length, 2);
  assert.ok(!left.some((info) => info.name === oldest));
  assert.ok(!(await stored()));
});

test('a row without text can be exported by itself, and links to one lead somewhere', async () => {
  const id = await make('Trips', { kind: 'database' });
  const note = (await ok('POST', `/api/databases/${id}/columns`, ada, { name: 'Note', type: 'text' })).id;
  const papers = (await ok('POST', `/api/databases/${id}/columns`, ada, { name: 'Papers', type: 'file' })).id;
  const row = (await ok('POST', `/api/databases/${id}/rows`, ada, { title: 'Coast', values: { [note]: 'By train' } })).row.id;
  const upload = await fetch(`${base}/api/files?name=ticket.txt&page=${row}`, { method: 'POST', headers: { cookie: ada }, body: 'seat 12' });
  await ok('PATCH', `/api/rows/${row}`, ada, { values: { [papers]: [{ url: (await upload.json()).url, name: 'ticket [1].txt' }] } });
  const alone = await unzip(`page=${row}`);
  const stored = Object.keys(alone).find((key) => key.startsWith('files/'))!;
  assert.equal(alone[stored], 'seat 12');
  assert.equal(alone['Coast.md'], `# Coast\n\n- **Note:** By train\n- **Papers:** [ticket \\[1\\].txt](${encodeURI(stored).replace(/[[\]]/g, encodeURIComponent)})\n`);

  const top = await make('Year');
  await ok('POST', `/api/pages/${id}/move`, ada, { parentId: top });
  await ok('POST', `/api/databases/${id}/rows`, ada, { title: 'Nobody links here', values: {} });
  await write(top, [{ type: 'pageLink', props: { pageId: row } }]);
  const files = await unzip(`page=${top}`);
  assert.match(files['Year.md'], /\[Coast\]\(Year\/Trips\/Coast\.md\)/);
  assert.match(files['Year/Trips/Coast.md'], /By train/);
  assert.equal(files['Year/Trips/Nobody links here.md'], undefined);
});

test('files go with the last page that needs them, wherever that is written down', async () => {
  const [page, other, history] = [await make('Album'), await make('Copy'), await make('History')];
  const database = await make('Files', { kind: 'database' });
  const column = (await ok('POST', `/api/databases/${database}/columns`, ada, { name: 'Papers', type: 'file' })).id;
  const upload = async (label: string) => (await (await fetch(`${base}/api/files?name=${label}&page=${page}`, { method: 'POST', headers: { cookie: ada }, body: label })).json()).url as string;
  const [alone, copied, old, cell, before] = [await upload('alone.txt'), await upload('copied.txt'), await upload('old.txt'), await upload('cell.txt'), await upload('before.txt')];
  const show = (url: string) => ({ type: 'file', props: { url, name: 'x' } });
  await write(page, [alone, copied, old, cell, before].map(show));
  await write(other, [{ ...words('in here'), children: [show(copied)] }]);
  await pool.query(`INSERT INTO page_versions (page_id, title, content, sealed) VALUES ($1, 'History', $2, true)`, [history, JSON.stringify([show(old)])]);
  const { row } = await ok('POST', `/api/databases/${database}/rows`, ada, { title: 'Row', values: { [column]: [{ url: before, name: 'x' }] } });
  await ok('PATCH', `/api/rows/${row.id}`, ada, { values: { [column]: [{ url: cell, name: 'x' }] } });
  await ok('DELETE', `/api/pages/${page}`, ada);
  await ok('DELETE', `/api/trash/${page}`, ada);
  const idOf = (address: string) => address.split('/')[2];
  const left = async () => (await pool.query<{ id: string }>('SELECT id FROM files WHERE id = ANY ($1::uuid[])', [[alone, copied, old, cell, before].map(idOf)])).rows.map((file) => file.id).sort();
  for (let tries = 0; tries < 100 && (await left()).length === 5; tries++) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(await left(), [copied, old, cell, before].map(idOf).sort());
});

test('files that a stop in the middle left behind go later, and no others', async () => {
  const page = await make('Kept');
  const upload = async (label: string) => (await (await fetch(`${base}/api/files?name=${label}&page=${page}`, { method: 'POST', headers: { cookie: ada }, body: label })).json()).url.split('/')[2] as string;
  const [held, lost, fresh, said] = [await upload('held'), await upload('lost'), await upload('fresh'), await upload('said')];
  await pool.query(`UPDATE files SET created_at = now() - interval '2 days' WHERE id = ANY ($1::uuid[])`, [[held, lost, said]]);
  await pool.query('UPDATE files SET page_id = NULL WHERE id = ANY ($1::uuid[])', [[lost, fresh, said]]);
  await write(page, [{ type: 'file', props: { url: `/files/${said}/said`, name: 'x' } }]);
  await cleanLeftFiles(pool);
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM files WHERE id = ANY ($1::uuid[])', [[held, lost, fresh, said]]);
  assert.deepEqual(rows.map((file) => file.id).sort(), [held, fresh, said].sort());
});
