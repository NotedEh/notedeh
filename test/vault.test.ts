// Personal, encrypted in the browser. Runs the browser's own code here against a real server and a throwaway database,
// then looks for readable text in everything that the server keeps.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_vault_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-vault-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { blocksToText } = await import('../shared/text.ts');
const { replaceContent, docToBlocks } = await import('../shared/content.ts');
const { planExport } = await import('../shared/export.ts');
const { settings } = await import('../server/settings.ts');
const { ApiError } = await import('../web/src/api.ts');
const { makeKeys, makeWords, openWith, relock, seal, unseal, unknownWord } = await import('../web/src/vault/crypto.ts');
const { Sync } = await import('../web/src/vault/sync.ts');
const { Personal } = await import('../web/src/vault/model.ts');
type Vault = InstanceType<typeof Personal>;
type Opened = Awaited<ReturnType<typeof makeKeys>>['opened'];

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', adaId = '', bo = '', boId = '';
const PASSWORD = 'correct horse battery';

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const raw = json instanceof Blob;
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': raw ? 'application/octet-stream' : 'application/json' }) }, body: json === undefined ? undefined : raw ? json : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };
/** What api() does in the browser for requests that go to the server. */
const callAs = (cookie: string) => async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  if (method === 'FILE') return await fetch(base + path, { headers: { cookie } }) as T;
  const reply = await call(method, path, cookie, body);
  if (reply.status !== 200) throw new ApiError(reply.status, reply.body.error);
  return reply.body as T;
};
const people = () => new Map([[adaId, 'Ada'], [boId, 'Bo']]);
/** Another tab or device of someone. */
const device = async (cookie: string, user: string, opened: Opened) => { const vault = new Personal(new Sync(callAs(cookie), opened.key, user), callAs(cookie), people); await vault.ready; return vault; };
/** What api() does in the browser: Personal answers first, then the server. */
const ask = async (vault: Vault, cookie: string, method: string, path: string, body?: unknown): Promise<any> => { const own = await vault.handle(method, path, body); return own ? own.value : callAs(cookie)(method, path, body); };
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] });
const type = async (vault: Vault, id: string, blocks: unknown[]) => { const text = vault.openText(id); await text.ready; text.doc.transact(() => replaceContent(text.doc, blocks)); text.close(); await vault.sync.flush(); };
const read = async (vault: Vault, id: string) => { const text = vault.openText(id); await text.ready; const found = blocksToText(docToBlocks(text.doc)); text.close(); return found; };

/** Every place where the server keeps something, as one long text. */
async function everything(): Promise<string> {
  const { rows: tables } = await pool.query<{ table: string }>(`SELECT quote_ident(tablename) AS table FROM pg_tables WHERE schemaname = 'public'`);
  let all = '';
  for (const { table } of tables) for (const { row, bytes } of (await pool.query(`SELECT to_jsonb(t)::text AS row, NULL AS bytes FROM ${table} t`)).rows) all += row + (bytes ?? '');
  for (const { data } of (await pool.query('SELECT data FROM vault_entries')).rows) all += data.toString('latin1');
  for (const { ydoc } of (await pool.query('SELECT ydoc FROM pages WHERE ydoc IS NOT NULL')).rows) all += ydoc.toString('latin1');
  const files = path.join(dataDir, 'data');
  for (const file of await readdir(files, { recursive: true, withFileTypes: true }).catch(() => [])) if (file.isFile()) all += (await readFile(path.join(file.parentPath, file.name))).toString('latin1');
  return all;
}

let opened: Opened;
let vault: Vault;
const words = makeWords();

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
  const invite = (await ok('POST', '/api/invites', ada, { role: 'member', note: 'Bo' })).path;
  bo = (await call('POST', `/api/links/${invite.split('/').pop()}`, '', { name: 'Bo', email: 'bo@example.com', password: PASSWORD })).cookie;
  adaId = (await ok('GET', '/api/me', ada)).user.id;
  boId = (await ok('GET', '/api/me', bo)).user.id;
});
after(async () => {
  vault?.sync.end();
  app?.server.close();
  await app?.realtime.close();
  app?.server.closeAllConnections();
  await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

test('keys open with the passphrase or the words, and with nothing else', async () => {
  const made = await makeKeys('a long passphrase', words);
  assert.equal((await openWith(made.keys, 'passphrase', ' a long passphrase '))?.proof, made.opened.proof);
  assert.equal((await openWith(made.keys, 'words', words.toUpperCase().replaceAll(' ', ',  ')))?.proof, made.opened.proof);
  assert.equal(await openWith(made.keys, 'passphrase', 'a long passphrasf'), null);
  assert.equal(await openWith(made.keys, 'words', words.split(' ').reverse().join(' ')), null);
  assert.equal(unknownWord(`${words} noteit`), 'noteit');
  const changed = await relock(made.keys, made.opened, 'passphrase', 'another passphrase');
  assert.equal(await openWith(changed, 'passphrase', 'a long passphrase'), null);
  assert.ok(await openWith(changed, 'passphrase', 'another passphrase'));
  assert.ok(await openWith(changed, 'words', words));
  assert.equal(made.opened.key.extractable, false);
  // Something encrypted for one place does not open in another.
  const bytes = new TextEncoder().encode('hello') as Uint8Array<ArrayBuffer>;
  const sealed = await seal(made.opened.key, 'one', bytes);
  assert.deepEqual(await unseal(made.opened.key, 'one', sealed), bytes);
  await assert.rejects(unseal(made.opened.key, 'two', sealed));
});

test('pages from before are encrypted with everything that belongs to them', async () => {
  const make = async (title: string, more: object = {}) => (await ok('POST', '/api/pages', bo, { title, space: 'personal', ...more })).page.id as string;
  const page = await make('Oldsecret title');
  const child = await make('Oldsecret child', { parentId: page });
  const database = await make('Oldsecret database', { kind: 'database' });
  const { columns } = await ok('GET', `/api/databases/${database}`, bo);
  const { row } = await ok('POST', `/api/databases/${database}/rows`, bo, { title: 'Oldsecret row', values: { [columns[0].id]: columns[0].options[1].id } });
  const target = await make('Oldsecret target', { kind: 'database' });
  const { row: other } = await ok('POST', `/api/databases/${target}/rows`, bo, { title: 'Oldsecret other' });
  const { id: reference } = await ok('POST', `/api/databases/${database}/columns`, bo, { name: 'Oldsecret reference', type: 'reference', targetId: target });
  await ok('PATCH', `/api/rows/${row.id}`, bo, { values: { [reference]: [other.id] } });
  const file = await ok('POST', `/api/files?page=${page}&name=${encodeURIComponent('Oldsecret note.txt')}`, bo, new Blob(['Oldsecret in a file']));
  const blocks = [paragraph('Oldsecret text'), { type: 'file', props: { url: file.url, name: file.name }, children: [] }];
  await pool.query('UPDATE pages SET content = $2, body = $3, ydoc = NULL WHERE id = $1', [page, JSON.stringify(blocks), blocksToText(blocks)]);
  await pool.query(`INSERT INTO page_versions (page_id, title, content) VALUES ($1, 'Oldsecret before', $2)`, [page, JSON.stringify([paragraph('Oldsecret version')])]);
  const comment = await call('POST', `/api/pages/${page}/comments`, bo, { body: 'Oldsecret remark' });
  assert.equal(comment.status, 200, JSON.stringify(comment.body));
  await ok('DELETE', `/api/pages/${child}`, bo);
  assert.match(await everything(), /Oldsecret/);

  const made = await makeKeys('the passphrase of bo', words);
  opened = made.opened;
  await ok('POST', '/api/vaults', bo, { first: true, keys: made.keys, proof: opened.proof });
  assert.equal((await call('POST', '/api/vaults', bo, { first: true, keys: made.keys, proof: opened.proof })).status, 409);
  vault = await device(bo, boId, opened);
  await vault.adopt();

  assert.doesNotMatch(await everything(), /Oldsecret/i);
  assert.equal((await ok('GET', '/api/vaults', bo)).plain, 0);
  assert.equal((await fetch(base + file.url, { headers: { cookie: bo } })).status, 404);
  assert.deepEqual(vault.tree().map((one) => one.title).sort(), ['Oldsecret database', 'Oldsecret target', 'Oldsecret title']);
  assert.match(await read(vault, page), /Oldsecret text[^]*Oldsecret remark/);
  const { versions } = await ask(vault, bo, 'GET', `/api/pages/${page}/versions`);
  assert.equal(blocksToText((await ask(vault, bo, 'GET', `/api/pages/${page}/versions/${versions.at(-1).id}`)).content), 'Oldsecret version');
  const data = await ask(vault, bo, 'GET', `/api/databases/${database}`);
  assert.equal(data.rows[0].values[columns[0].id], columns[0].options[1].id);
  assert.deepEqual(data.rows[0].values[reference], [other.id]);
  assert.equal(data.related[other.id].title, 'Oldsecret other');
  assert.deepEqual((await ask(vault, bo, 'GET', '/api/trash')).pages.map((one: { title: string }) => one.title), ['Oldsecret child']);

  // The file is there under another address, and only opens with the key.
  const source = vault.exportSource(page);
  const parts = new Map<string, string>();
  await planExport(source).write(async (at, content) => { parts.set(at, typeof content === 'string' ? content : Buffer.from(content).toString()); });
  assert.ok([...parts.values()].includes('Oldsecret in a file'), [...parts.keys()].join());
  assert.match([...parts.values()].join('\n'), /Oldsecret text/);
  // Nothing in Personal is made without encryption from now on.
  assert.equal((await call('POST', '/api/pages', bo, { title: 'x', space: 'personal' })).status, 409);
});

let secret = '';
test('writing, searching and history happen without the server reading along', async () => {
  secret = (await ask(vault, bo, 'POST', '/api/pages', { title: 'Newsecret plan', space: 'personal' })).page.id;
  await type(vault, secret, [paragraph('Newsecret paragraph about badgers')]);
  const [found] = (await ask(vault, bo, 'GET', '/api/search?q=badgers')).results;
  assert.equal(found.id, secret);
  assert.equal((await ask(vault, bo, 'GET', '/api/find?q=newsecret')).pages[0].id, secret);
  await ask(vault, bo, 'PATCH', `/api/pages/${secret}`, { title: 'Newsecret plan B' });
  const { versions } = await ask(vault, bo, 'GET', `/api/pages/${secret}/versions`);
  assert.equal(versions.length, 1);
  await type(vault, secret, [paragraph('Newsecret second')]);
  await vault.settle();
  assert.equal(await read(vault, secret), 'Newsecret second');

  // Another device sees it, and both can write at the same time.
  const phone = await device(bo, boId, opened);
  assert.equal(phone.tree().find((page) => page.id === secret)?.title, 'Newsecret plan B');
  const [here, there] = [vault.openText(secret), phone.openText(secret)];
  await Promise.all([here.ready, there.ready]);
  await ask(phone, bo, 'PATCH', `/api/pages/${secret}`, { icon: '🦡' });
  await ask(vault, bo, 'PATCH', `/api/pages/${secret}`, { title: 'Newsecret plan C' });
  there.doc.transact(() => replaceContent(there.doc, [paragraph('Newsecret from the phone')]));
  await Promise.all([phone.settle(), vault.settle()]);
  await Promise.all([phone.sync.pull(), vault.sync.pull()]);
  assert.equal(blocksToText(docToBlocks(here.doc)), 'Newsecret from the phone');
  for (const one of [vault, phone]) { const page = one.tree().find((item) => item.id === secret)!; assert.deepEqual([page.title, page.icon], ['Newsecret plan C', '🦡']); }
  here.close(); there.close();
  await Promise.all([phone.settle(), vault.settle()]);
  phone.sync.end();
  assert.doesNotMatch(await everything(), /Newsecret|badger/i);
});

test('databases, files and the trash work in the browser', async () => {
  const id = (await ask(vault, bo, 'POST', '/api/pages', { title: 'Newsecret table', kind: 'database', space: 'personal' })).page.id;
  const at = `/api/databases/${id}`;
  const { id: number } = await ask(vault, bo, 'POST', `${at}/columns`, { name: 'Newsecret number', type: 'number' });
  const { row } = await ask(vault, bo, 'POST', `${at}/rows`, { title: 'Newsecret one', values: { [number]: 4 } });
  await ask(vault, bo, 'PATCH', `/api/rows/${row.id}`, { values: { [number]: 5 } });
  const { changes } = await ask(vault, bo, 'GET', `/api/rows/${row.id}/changes`);
  assert.deepEqual([changes[0].before, changes[0].after], ['4', '5']);
  await ask(vault, bo, 'POST', `/api/changes/${changes[0].id}/undo`);
  assert.equal((await ask(vault, bo, 'GET', at)).rows[0].values[number], 4);
  await assert.rejects(ask(vault, bo, 'PATCH', `/api/rows/${row.id}`, { values: { [number]: 'many' } }));
  await ask(vault, bo, 'PATCH', `/api/columns/${number}`, { type: 'text' });
  assert.equal((await ask(vault, bo, 'GET', at)).rows[0].values[number], '4');
  await ask(vault, bo, 'DELETE', `/api/columns/${number}`);
  assert.ok((await ask(vault, bo, 'GET', `${at}/deleted-columns`)).columns.length >= 1);
  await ask(vault, bo, 'POST', `/api/deleted-columns/${number}/restore`);
  assert.equal((await ask(vault, bo, 'GET', at)).rows[0].values[number], '4');

  const file = await ask(vault, bo, 'POST', `/api/files?page=${row.id}&name=Newsecret.txt`, new Blob(['Newsecret file']));
  const fileId = file.url.split('/')[2];
  assert.equal(Buffer.from((await vault.openFile(fileId))!.bytes).toString(), 'Newsecret file');
  assert.equal((await fetch(base + file.url, { headers: { cookie: ada } })).status, 404);
  await vault.settle();
  assert.doesNotMatch(await everything(), /Newsecret/i);

  await ask(vault, bo, 'DELETE', `/api/pages/${id}`);
  assert.equal(vault.tree().some((page) => page.id === id), false);
  await ask(vault, bo, 'POST', `/api/trash/${id}/restore`);
  assert.equal((await ask(vault, bo, 'GET', at)).rows.length, 1);
  await ask(vault, bo, 'DELETE', `/api/pages/${id}`);
  await ask(vault, bo, 'DELETE', `/api/trash/${id}`);
  await vault.settle();
  assert.equal((await fetch(base + file.url, { headers: { cookie: bo } })).status, 404);
  assert.equal((await pool.query('SELECT 1 FROM vault_entries WHERE doc = $1', [row.id])).rowCount, 0);
});

test('nobody else gets in, and whoever resets the password gets nothing readable', async () => {
  const entries = await ok('GET', `/api/vaults/${boId}/entries?docs=${secret}:0`, bo);
  assert.ok(entries.entries.length > 0);
  assert.equal((await call('GET', `/api/vaults/${boId}/entries?docs=${secret}:0`, ada)).status, 404);
  assert.equal((await call('GET', `/api/pages/${secret}`, ada)).status, 404);
  assert.equal((await call('GET', '/api/vaults', '')).status, 401);

  // An admin resets the password and signs in as Bo. The key is still locked, and cannot be replaced.
  const { path: link } = await ok('POST', `/api/members/${boId}/reset`, ada);
  const intruder = (await call('POST', `/api/links/${link.split('/').pop()}`, '', { password: 'taken over by admin' })).cookie;
  assert.ok(intruder);
  const { vaults: [{ keys }] } = await ok('GET', '/api/vaults', intruder);
  assert.equal(await openWith(keys, 'passphrase', 'taken over by admin'), null);
  const own = await makeKeys('taken over by admin', makeWords());
  assert.equal((await call('PUT', `/api/vaults/${boId}/keys`, intruder, { keys: own.keys, proof: own.opened.proof })).status, 403);
  assert.doesNotMatch(JSON.stringify([(await call('GET', '/api/search?q=badgers', intruder)).body, (await call('GET', '/api/vault/plain', intruder)).body, (await call('GET', `/api/pages/${secret}`, intruder)).body]), /Newsecret/);
  assert.equal((await fetch(`${base}/api/export?page=${secret}`, { headers: { cookie: intruder } })).status, 404);
  bo = intruder; // resetting signed the old browser out
  vault.sync.end();
  vault = await device(bo, boId, (await openWith(keys, 'words', words))!);
  assert.equal(await read(vault, secret), 'Newsecret from the phone');
});

test('what the server swaps or changes does not open', async () => {
  const before = (await pool.query('SELECT seq, doc, data FROM vault_entries WHERE doc = $1', [secret])).rows;
  const fresh = async () => { const again = await device(bo, boId, opened); const text = again.openText(secret); try { await text.ready; return 'opened'; } catch { return 'refused'; } finally { again.sync.end(); } };
  assert.equal(await fresh(), 'opened');
  const other = (await pool.query('SELECT data FROM vault_entries WHERE doc <> $1 LIMIT 1', [secret])).rows[0].data;
  await pool.query('UPDATE vault_entries SET data = $2 WHERE doc = $1', [secret, other]);
  assert.equal(await fresh(), 'refused');
  const changed = Buffer.from(before[0].data);
  changed[changed.length - 1] ^= 1;
  await pool.query('UPDATE vault_entries SET data = $2 WHERE doc = $1', [secret, changed]);
  assert.equal(await fresh(), 'refused');
  for (const { seq, data } of before) await pool.query('UPDATE vault_entries SET data = $2 WHERE seq = $1 AND vault_id = $3', [seq, data, boId]);
  assert.equal(await fresh(), 'opened');
});

test('pages move out with their current version only, and nothing moves in', async () => {
  const page = (await ask(vault, bo, 'POST', '/api/pages', { title: 'Leaving', space: 'personal' })).page.id;
  await type(vault, page, [paragraph('Regretted words')]);
  const file = await ask(vault, bo, 'POST', `/api/files?page=${page}&name=plan.txt`, new Blob(['the plan']));
  await type(vault, page, [paragraph('Final words'), { type: 'file', props: { url: file.url, name: file.name }, children: [] }]);
  const table = (await ask(vault, bo, 'POST', '/api/pages', { title: 'Table', kind: 'database', parentId: page })).page.id;
  const { columns } = await ask(vault, bo, 'GET', `/api/databases/${table}`);
  const { row } = await ask(vault, bo, 'POST', `/api/databases/${table}/rows`, { title: 'A row', values: { [columns[0].id]: columns[0].options[2].id } });
  await ask(vault, bo, 'PATCH', `/api/pages/${page}`, { wide: true });
  await ask(vault, bo, 'POST', `/api/pages/${page}/move`, { parentId: null, space: 'work' });
  assert.equal((await ok('GET', '/api/pages', bo)).pages.find((one: { id: string }) => one.id === page).wide, true);
  assert.equal(vault.has(page) || vault.has(row.id), false);
  const all = await everything();
  assert.match(all, /Final words/);
  assert.doesNotMatch(all, /Regretted words/);
  const { page: moved } = await ok('GET', `/api/pages/${page}`, bo);
  assert.equal(moved.title, 'Leaving');
  const { rows: [{ content }] } = await pool.query('SELECT content FROM pages WHERE id = $1', [page]);
  const address = /\/files\/[^"]+/.exec(JSON.stringify(content))![0];
  assert.equal(await (await fetch(base + address, { headers: { cookie: bo } })).text(), 'the plan');
  assert.equal((await ok('GET', `/api/databases/${table}`, bo)).rows[0].values[columns[0].id], columns[0].options[2].id);
  await assert.rejects(ask(vault, bo, 'POST', `/api/pages/${page}/move`, { parentId: null, space: 'personal' }), /stay with the workspace/);
  await assert.rejects(ask(vault, bo, 'POST', `/api/pages/${page}/move`, { parentId: secret }), /stay with the workspace/);
  assert.equal((await ask(vault, bo, 'GET', '/api/pages')).pages.filter((one: { id: string }) => one.id === page).length, 1);
});

test('long documents are written anew, and answers come in parts', async () => {
  const id = (await ask(vault, bo, 'POST', '/api/pages', { title: 'Long', space: 'personal' })).page.id;
  const text = vault.openText(id);
  await text.ready;
  for (let index = 0; index < 45; index++) { text.doc.transact(() => replaceContent(text.doc, [paragraph(`Step ${index}`)])); await vault.sync.flush(); }
  text.close();
  await vault.settle();
  const count = async () => (await pool.query('SELECT 1 FROM vault_entries WHERE doc = $1', [id])).rowCount!;
  assert.ok(await count() > 40);
  assert.equal(await read(vault, id), 'Step 44');
  for (let wait = 0; wait < 20 && await count() > 1; wait++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await count(), 1);
  assert.equal(await read(vault, id), 'Step 44');

  // More than one answer can hold.
  const docs = [1, 2, 3].map((number) => `00000000-0000-4000-8000-00000000009${number}`);
  const sync = new Sync(callAs(bo), opened.key, boId);
  const big = (number: number) => new Uint8Array(7 * 1024 * 1024).fill(number);
  for (const [index, doc] of docs.entries()) sync.write(doc, big(index + 1));
  await sync.flush();
  const back = await sync.readAll(docs);
  assert.deepEqual(docs.map((doc) => [back.get(doc)?.length, back.get(doc)?.[0]]), [1, 2, 3].map((number) => [7 * 1024 * 1024, number]));
  sync.remove(docs);
  await sync.flush();
  sync.end();
});

test('taking over My work leaves Personal closed, and starting over empties it', async () => {
  assert.equal((await call('POST', `/api/vaults/${boId}/delete`, bo, { name: 'Personal', password: 'wrong' })).status, 403);
  assert.equal((await call('POST', `/api/vaults/${boId}/delete`, bo, { name: 'Something', password: 'taken over by admin' })).status, 400);
  assert.equal((await call('POST', `/api/vaults/${boId}/delete`, ada, { name: 'Personal', password: PASSWORD })).status, 404);
  await ok('POST', `/api/vaults/${boId}/delete`, bo, { name: 'personal', password: 'taken over by admin' });
  assert.equal((await pool.query('SELECT 1 FROM vault_entries')).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM files WHERE sealed')).rowCount, 0);
  const again = await makeKeys('another passphrase', makeWords());
  await ok('POST', '/api/vaults', bo, { first: true, keys: again.keys, proof: again.opened.proof });
  vault.sync.end();
  vault = await device(bo, boId, again.opened);
  assert.deepEqual(vault.tree(), []);
  await ask(vault, bo, 'POST', '/api/pages', { title: 'Newsecret again', space: 'personal' });
  await vault.settle();
  await ok('PATCH', `/api/members/${boId}`, ada, { disabled: true });
  await ok('POST', `/api/members/${boId}/take-work`, ada);
  assert.doesNotMatch(JSON.stringify((await ok('GET', '/api/pages', ada)).pages), /Newsecret/);
  assert.ok((await pool.query('SELECT 1 FROM vault_entries WHERE vault_id = $1', [boId])).rowCount! > 0);
});

test('several spaces stay apart, each with a key of its own', async () => {
  const [cy, cyId] = await (async () => {
    const { path: link } = await ok('POST', '/api/invites', ada, { role: 'member', note: 'Cy' });
    const { cookie } = await call('POST', `/api/links/${link.split('/').pop()}`, '', { name: 'Cy', email: 'cy@example.com', password: PASSWORD });
    return [cookie, (await ok('GET', '/api/me', cookie)).user.id as string];
  })();
  const make = async (passphrase: string, body: object) => {
    const { keys, opened } = await makeKeys(passphrase, makeWords());
    const reply = await call('POST', '/api/vaults', cy, { keys, proof: opened.proof, ...body });
    return { ...reply, opened, id: reply.body.id as string };
  };
  // Not encrypted yet, and it counts as one.
  await ok('POST', '/api/pages', cy, { title: 'Plain', space: 'personal' });
  assert.equal((await make('the second passphrase', { name: 'Health' })).status, 403);
  for (const wrong of [0, 6, 1.5]) assert.equal((await call('PATCH', '/api/settings', ada, { personalSpaces: wrong })).status, 400);
  assert.equal((await call('PATCH', '/api/settings', cy, { personalSpaces: 5 })).status, 403);
  await ok('PATCH', '/api/settings', ada, { personalSpaces: 3 });
  assert.equal((await make('the second passphrase', { name: 'personal' })).status, 409);
  const health = await make('the second passphrase', { name: 'Health' });
  assert.equal(health.status, 200);
  assert.equal((await make('the third passphrase', { name: 'HEALTH' })).status, 409);
  const first = await make('the first passphrase', { first: true });
  assert.equal(first.id, cyId);
  const third = await make('the third passphrase', { name: 'Money' });
  assert.equal(third.status, 200);
  assert.equal((await make('the fourth passphrase', { name: 'Four' })).status, 403);
  // Fewer from now on, but nobody loses any.
  await ok('PATCH', '/api/settings', ada, { personalSpaces: null });
  assert.deepEqual((await ok('GET', '/api/vaults', cy)).vaults.map((one: { name: string }) => one.name), ['Personal', 'Health', 'Money']);

  const [one, two] = [{ id: cyId, opened: first.opened, isFirst: true }, { id: health.id, opened: health.opened, isFirst: false }].map(({ id, opened: key, isFirst }) => new Personal(new Sync(callAs(cy), key.key, id), callAs(cy), people, isFirst));
  await Promise.all([one.ready, two.ready]);
  // The key of one space does not open another.
  const page = (await ask(two, cy, 'POST', '/api/pages', { title: 'Thirdsecret', space: 'personal', vault: health.id })).page;
  assert.equal(page.vault, health.id);
  assert.equal(await one.handle('POST', '/api/pages', { title: 'x', space: 'personal', vault: health.id }), null);
  await two.settle();
  await assert.rejects(new Personal(new Sync(callAs(cy), first.opened.key, health.id), callAs(cy), people, false).ready);
  // Nor does another person reach any of it.
  for (const [method, at, body] of [['GET', 'entries?docs=', undefined], ['POST', 'entries', { entries: [] }], ['PUT', 'keys', { keys: {}, proof: 'AAAA' }], ['POST', 'delete', { name: 'Health', password: PASSWORD }]] as const) assert.equal((await call(method, `/api/vaults/${health.id}/${at}`, ada, body)).status, 404, at);
  assert.equal((await call('PATCH', `/api/vaults/${health.id}`, ada, { name: 'Mine' })).status, 404);

  // A page with a database, a file and history moves from one to the other, and is encrypted with the other key then.
  await type(two, page.id, [paragraph('Thirdsecret before')]);
  await ask(two, cy, 'PATCH', `/api/pages/${page.id}`, { title: 'Thirdsecret plan', wide: true });
  (two as any).keepVersion(page.id, [paragraph('Thirdsecret version')], { seal: true });
  const file = await ask(two, cy, 'POST', `/api/files?page=${page.id}&name=note.txt`, new Blob(['Thirdsecret file']));
  await type(two, page.id, [paragraph('Thirdsecret now'), { type: 'file', props: { url: file.url, name: file.name }, children: [] }]);
  const table = (await ask(two, cy, 'POST', '/api/pages', { title: 'Table', kind: 'database', parentId: page.id })).page.id;
  const { columns } = await ask(two, cy, 'GET', `/api/databases/${table}`);
  const { id: self } = await ask(two, cy, 'POST', `/api/databases/${table}/columns`, { name: 'Next', type: 'reference', targetId: table });
  const { row } = await ask(two, cy, 'POST', `/api/databases/${table}/rows`, { title: 'Row', values: { [columns[0].id]: columns[0].options[2].id } });
  const { row: later } = await ask(two, cy, 'POST', `/api/databases/${table}/rows`, { title: 'Later', values: { [self]: [row.id] } });
  await one.bring(two, page.id, null, null);
  assert.equal(two.has(page.id) || two.has(row.id), false);
  await Promise.all([one.settle(), two.settle()]);
  assert.match(await read(one, page.id), /Thirdsecret now/);
  assert.equal(one.tree().find((item) => item.id === page.id)!.wide, true);
  const { versions } = await ask(one, cy, 'GET', `/api/pages/${page.id}/versions`);
  assert.ok((await Promise.all(versions.map(async ({ id }: { id: string }) => blocksToText((await ask(one, cy, 'GET', `/api/pages/${page.id}/versions/${id}`)).content)))).includes('Thirdsecret version'));
  const data = await ask(one, cy, 'GET', `/api/databases/${table}`);
  assert.equal(data.rows.find((item: { id: string }) => item.id === row.id).values[columns[0].id], columns[0].options[2].id);
  assert.deepEqual(data.rows.find((item: { id: string }) => item.id === later.id).values[self], [row.id]);
  const text = one.openText(page.id);
  await text.ready;
  const address = /\/files\/([^/"]+)/.exec(JSON.stringify(docToBlocks(text.doc)))![1];
  text.close();
  assert.notEqual(address, file.url.split('/')[2]);
  assert.equal(Buffer.from((await one.openFile(address))!.bytes).toString(), 'Thirdsecret file');
  assert.equal((await fetch(base + file.url, { headers: { cookie: cy } })).status, 404);
  assert.doesNotMatch(await everything(), /Thirdsecret/);

  // Copies and templates work the same in there. Nothing of it reaches the server in a readable form.
  await type(one, page.id, [paragraph('Thirdsecret now'), { type: 'database', props: { databaseId: table } }]);
  const { id: twin } = await ask(one, cy, 'POST', `/api/pages/${page.id}/copy`, {});
  const inside = (id: string) => one.tree().filter((item) => item.parentId === id);
  assert.equal(one.tree().find((item) => item.id === twin)!.title, 'Thirdsecret plan (copy)');
  const [newTable] = inside(twin);
  assert.notEqual(newTable.id, table);
  const twinText = await (one as any).contentOf(twin);
  assert.ok(JSON.stringify(twinText).includes(newTable.id) && !JSON.stringify(twinText).includes(table));
  const newData = await ask(one, cy, 'GET', `/api/databases/${newTable.id}`);
  const [newStatus, newSelf] = ['Status', 'Next'].map((name) => newData.columns.find((column: { name: string }) => column.name === name).id);
  const [newRow, newLater] = ['Row', 'Later'].map((title) => newData.rows.find((item: { title: string }) => item.title === title));
  assert.equal(newRow.values[newStatus], columns[0].options[2].id);
  assert.deepEqual(newLater.values[newSelf], [newRow.id]);
  await ask(one, cy, 'PATCH', `/api/pages/${page.id}`, { template: true });
  const blank = (await ask(one, cy, 'POST', '/api/pages', { title: '', space: 'personal' })).page.id;
  assert.deepEqual((await ask(one, cy, 'GET', `/api/templates?for=${blank}`)).templates.map((item: { id: string }) => item.id), [page.id]);
  await ask(one, cy, 'POST', `/api/pages/${blank}/fill`, { template: page.id });
  assert.match(await read(one, blank), /Thirdsecret now/);
  assert.deepEqual([one.tree().find((item) => item.id === blank)!.title, one.tree().find((item) => item.id === blank)!.template, inside(blank).length], ['Thirdsecret plan', false, 1]);
  await assert.rejects(ask(one, cy, 'POST', `/api/pages/${blank}/fill`, { template: page.id }), /no longer empty/);
  // A row from a template of its database.
  await ask(one, cy, 'PATCH', `/api/pages/${later.id}`, { template: true });
  assert.equal((await ask(one, cy, 'GET', `/api/databases/${table}`)).rows.find((item: { id: string }) => item.id === later.id).template, true);
  assert.deepEqual((await ask(one, cy, 'GET', `/api/templates?for=${table}`)).templates.map((item: { id: string }) => item.id), [later.id]);
  const { id: fromTemplate } = await ask(one, cy, 'POST', `/api/pages/${later.id}/copy`, { use: true });
  const added = (await ask(one, cy, 'GET', `/api/databases/${table}/rows?ids=${fromTemplate}`)).rows[0];
  assert.deepEqual([added.title, added.template, added.values[self]], ['Later', undefined, [row.id]]);
  // What leads to a page is worked out in here, also for a page elsewhere.
  assert.deepEqual((await ask(one, cy, 'GET', `/api/pages/${newTable.id}/backlinks`)).pages.map((item: { id: string }) => item.id), [twin]);
  const shared = (await ok('POST', '/api/pages', cy, { title: 'Shared' })).page.id;
  await type(one, blank, [{ type: 'pageLink', props: { pageId: shared } }]);
  assert.deepEqual((await ask(one, cy, 'GET', `/api/pages/${shared}/backlinks`)).pages.map((item: { id: string }) => item.id), [blank]);
  assert.deepEqual((await ok('GET', `/api/pages/${shared}/backlinks`, cy)).pages, []);
  // Pages elsewhere cannot start from it, nor it from them.
  const work = await ok('POST', '/api/pages', cy, { title: '', space: 'work' });
  assert.equal((await call('POST', `/api/pages/${work.page.id}/fill`, cy, { template: page.id })).status, 404);
  await ok('DELETE', `/api/pages/${work.page.id}`, cy);
  await ok('DELETE', `/api/trash/${work.page.id}`, cy);
  await one.settle();
  assert.doesNotMatch(await everything(), /Thirdsecret/);

  // Deleting one leaves the others, and the first does not come back as long as there is another.
  const kept = (await ask(two, cy, 'POST', '/api/pages', { title: 'Kept', space: 'personal', vault: health.id })).page.id;
  const inTwo = await ask(two, cy, 'POST', `/api/files?page=${kept}&name=kept.txt`, new Blob(['kept']));
  await two.settle();
  one.sync.end();
  await ok('POST', `/api/vaults/${cyId}/delete`, cy, { name: 'Personal', password: PASSWORD });
  const left = await ok('GET', '/api/vaults', cy);
  assert.deepEqual([left.first, left.plain, left.vaults.map((item: { name: string }) => item.name)], [false, 0, ['Health', 'Money']]);
  assert.equal((await pool.query('SELECT 1 FROM pages WHERE owner_id = $1', [cyId])).rowCount, 0);
  assert.equal((await call('POST', '/api/pages', cy, { title: 'x', space: 'personal' })).status, 409);
  assert.equal((await make('the first passphrase', { first: true })).status, 409);
  assert.equal(Buffer.from((await two.openFile(inTwo.url.split('/')[2]))!.bytes).toString(), 'kept');
  two.sync.end();
  await ok('PATCH', `/api/vaults/${third.id}`, cy, { name: 'Savings' });
  await ok('POST', `/api/vaults/${third.id}/delete`, cy, { name: 'Savings', password: PASSWORD });
  await ok('POST', `/api/vaults/${health.id}/delete`, cy, { name: 'Health', password: PASSWORD });
  // Without any, there is a new one to start with.
  const anew = await ok('GET', '/api/vaults', cy);
  assert.deepEqual([anew.first, anew.vaults], [true, []]);
  await ok('POST', '/api/pages', cy, { title: 'Again', space: 'personal' });
  await ok('POST', `/api/vaults/${cyId}/delete`, cy, { name: 'Personal', password: PASSWORD });
  assert.equal((await ok('GET', '/api/vaults', cy)).plain, 0);
});

test('a full space takes no new pages and files, and loses nothing', async () => {
  const KB = 1024;
  const { path: link } = await ok('POST', '/api/invites', ada, { role: 'member', note: 'Di' });
  const { cookie: di } = await call('POST', `/api/links/${link.split('/').pop()}`, '', { name: 'Di', email: 'di@example.com', password: PASSWORD });
  const id = (await ok('GET', '/api/me', di)).user.id as string;
  const send = (page: string, size: number) => call('POST', `/api/files?page=${page}&name=a.bin`, di, new Blob([new Uint8Array(size)]));
  for (const wrong of [0, 9, 10.5, 100_001]) assert.equal((await call('PATCH', '/api/settings', ada, { personalMb: wrong })).status, 400);
  const { personalMb, personalSpaces } = settings;
  // Less than anyone can choose, so that this stays quick.
  settings.personalMb = 0.25;
  settings.personalSpaces = 2;
  try {
    // Without encryption first.
    const page = (await ok('POST', '/api/pages', di, { title: 'Plain', space: 'personal' })).page.id;
    assert.equal((await send(page, 300 * KB)).status, 413);
    const large = await send(page, 200 * KB);
    assert.equal(large.status, 200);
    assert.equal((await send(page, 100 * KB)).status, 413);
    // Two at the same time do not get in where only one fits.
    const both = await Promise.all([send(page, 30 * KB), send(page, 30 * KB)]);
    assert.deepEqual(both.map((reply) => reply.status).sort(), [200, 413]);
    const files = [large, ...both].filter((reply) => reply.status === 200).map(({ body }) => ({ type: 'file', props: { url: body.url, name: 'a.bin' }, children: [] }));
    // Another space of the workspace has nothing to do with it.
    const work = (await ok('POST', '/api/pages', di, { title: 'Job', space: 'work' })).page.id;
    assert.equal((await send(work, 300 * KB)).status, 200);
    await pool.query(`UPDATE pages SET content = $2 WHERE id = $1`, [page, JSON.stringify([paragraph('y'.repeat(60 * KB)), ...files])]);
    for (const [method, at, body] of [['POST', '/api/pages', { title: 'More', space: 'personal' }], ['POST', `/api/pages/${page}/copy`, {}]] as const) {
      const reply = await call(method, at, di, body);
      assert.equal(reply.status, 413, at);
      assert.match(reply.body.error, /is full/);
    }
    assert.equal((await call('PATCH', `/api/pages/${page}`, di, { title: 'Still mine' })).status, 200);
    const plain = await ok('GET', '/api/vaults', di);
    assert.ok(plain.plainUsed > 290 * KB && plain.maxBytes === 256 * KB);

    // What was there can be encrypted, also when it is more than there may be.
    const { keys, opened } = await makeKeys('the first passphrase', makeWords());
    await ok('POST', '/api/vaults', di, { keys, proof: opened.proof, first: true });
    const own = await device(di, id, opened);
    await own.adopt(() => {});
    await own.settle();
    assert.equal((await ok('GET', '/api/vaults', di)).plain, 0);
    assert.match(await read(own, page), /yyy/);
    assert.ok(own.sync.full && own.sync.used > 230 * KB);

    // Full: nothing new, but writing and deleting go on.
    for (const [method, at, body] of [['POST', '/api/pages', { title: 'More', space: 'personal' }], ['POST', `/api/pages/${page}/copy`, {}], ['POST', `/api/files?page=${page}&name=b.txt`, new Blob(['b'])]] as const) await assert.rejects(ask(own, di, method, at, body), /is full/, at);
    await type(own, page, [paragraph('Written in a full space')]);
    assert.match(await read(own, page), /Written in a full space/);
    assert.equal(own.sync.saved, true);
    // The browser is not what keeps files out.
    const put = (vault: string, size: number) => call('PUT', `/api/vaults/${vault}/files/${crypto.randomUUID()}`, di, new Blob([new Uint8Array(size)]));
    assert.equal((await put(id, KB)).status, 413);
    // Nor what keeps text from being used as a store without end.
    const text = (size: number) => call('POST', `/api/vaults/${id}/entries`, di, { entries: [{ doc: crypto.randomUUID(), data: Buffer.alloc(size).toString('base64') }] });
    const many = Math.ceil(11 * KB * KB / (3 * KB * KB));
    const replies = [];
    for (let i = 0; i < many; i++) replies.push((await text(3 * KB * KB)).status);
    assert.deepEqual([replies[0], replies.at(-1)], [200, 413]);
    assert.equal((await text(KB)).status, 200);
    assert.equal((await call('PUT', `/api/vault/opened-files/${crypto.randomUUID()}?name=a&type=text/plain`, di, new Blob([new Uint8Array(900 * KB)]))).status, 413);

    // A page that does not fit into another space stays where it is, and leaves nothing behind there.
    const second = await makeKeys('the second passphrase', makeWords());
    const { id: otherId } = await ok('POST', '/api/vaults', di, { keys: second.keys, proof: second.opened.proof, name: 'Other' });
    const other = new Personal(new Sync(callAs(di), second.opened.key, otherId), callAs(di), people, false);
    await other.ready;
    await other.settle();
    settings.personalMb = 100;
    own.sync.max = Infinity;
    const top = await ask(own, di, 'POST', '/api/pages', { title: 'Heavy', space: 'personal' });
    const stored = await ask(own, di, 'POST', `/api/files?page=${top.page.id}&name=c.bin`, new Blob([new Uint8Array(150 * KB)]));
    await type(own, top.page.id, [paragraph('Heavy text'), { type: 'file', props: { url: stored.url, name: 'c.bin' }, children: [] }]);
    settings.personalMb = 0.1;
    await assert.rejects(other.bring(own, top.page.id, null, null), /is full/);
    assert.equal(own.has(top.page.id), true);
    assert.equal(other.has(top.page.id), false);
    await other.settle();
    assert.equal((await pool.query('SELECT 1 FROM files WHERE vault_id = $1', [otherId])).rowCount, 0);
    assert.equal((await pool.query('SELECT 1 FROM vault_entries WHERE vault_id = $1 AND doc = $2', [otherId, top.page.id])).rowCount, 0);

    // There is room again after something is deleted for good.
    settings.personalMb = 0.25;
    await pool.query(`DELETE FROM vault_entries WHERE vault_id = $1 AND length(data) > 1000000`, [id]);
    for (const gone of [page, top.page.id]) {
      await ask(own, di, 'DELETE', `/api/pages/${gone}`);
      await ask(own, di, 'DELETE', `/api/trash/${gone}`);
    }
    await own.settle();
    assert.equal(own.sync.full, false);
    assert.equal((await put(id, KB)).status, 200);
    for (const one of [own, other]) (one as any).sync.close?.();
  } finally { Object.assign(settings, { personalMb, personalSpaces }); }
});
