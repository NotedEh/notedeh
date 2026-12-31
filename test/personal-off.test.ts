// Turning Personal off: the notice, what happens when it is over, and what people can still do with a closed space.
// Runs the browser's own code here against a real server and a throwaway database.
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_off_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-off-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { blocksToText } = await import('../shared/text.ts');
const { replaceContent, docToBlocks } = await import('../shared/content.ts');
const { storedPath } = await import('../server/files.ts');
const { closePersonal, stage } = await import('../server/personal.ts');
const { loadSettings } = await import('../server/settings.ts');
const { ApiError } = await import('../web/src/api.ts');
const { makeKeys, makeWords } = await import('../web/src/vault/crypto.ts');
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
  if (reply.status !== 200) throw new ApiError(reply.status, reply.body.error, reply.body);
  return reply.body as T;
};
const people = () => new Map([[adaId, 'Ada'], [boId, 'Bo']]);
/** Another tab or device of someone. */
const device = async (cookie: string, id: string, opened: Opened, use: ConstructorParameters<typeof Sync>[3] = {}) => { const vault = new Personal(new Sync(callAs(cookie), opened.key, id, use), callAs(cookie), people); await vault.ready; return vault; };
/** What api() does in the browser: Personal answers first, then the server. */
const ask = async (vault: Vault, cookie: string, method: string, path: string, body?: unknown): Promise<any> => { const own = await vault.handle(method, path, body); return own ? own.value : callAs(cookie)(method, path, body); };
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] });
const type = async (vault: Vault, id: string, blocks: unknown[]) => { const text = vault.openText(id); await text.ready; text.doc.transact(() => replaceContent(text.doc, blocks)); text.close(); await vault.sync.flush(); };
const read = async (vault: Vault, id: string) => { const text = vault.openText(id); await text.ready; const found = blocksToText(docToBlocks(text.doc)); text.close(); return found; };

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
  app?.server.close();
  await app?.realtime.close();
  app?.server.closeAllConnections();
  await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});


/** Days pass, and then the server looks again. */
async function timeIsUp(): Promise<void> {
  await pool.query(`UPDATE settings SET value = jsonb_set(value, '{until}', to_jsonb($1::text)) WHERE key = 'personalOff'`, [new Date(Date.now() - 1000).toISOString()]);
  await loadSettings(pool);
  await closePersonal(pool, app.realtime);
}
const make = async (cookie: string, title: string, more: object = {}) => (await ok('POST', '/api/pages', cookie, { title, space: 'personal', ...more })).page.id as string;
const invited = async (person: string): Promise<[string, string]> => {
  const { path: link } = await ok('POST', '/api/invites', ada, { role: 'member', note: person });
  const { cookie } = await call('POST', `/api/links/${link.split('/').pop()}`, '', { name: person, email: `${person.toLowerCase()}@example.com`, password: PASSWORD });
  return [cookie, (await ok('GET', '/api/me', cookie)).user.id];
};
const refused = (work: Promise<unknown>, status = 403) => assert.rejects(work, (error) => error instanceof ApiError && error.status === status);
const inWork = async (cookie: string) => ((await ok('GET', '/api/pages', cookie)).pages as { id: string; title: string; parentId: string | null; space: string; kind: string }[]).filter((page) => page.space === 'work');

let boKey: Opened;
let closed = '';
const secret: Record<string, string> = {};

test('during the notice nothing new goes into Personal, and what is there still works', async () => {
  const plain = await make(ada, 'Plain page');
  const made = await makeKeys('the passphrase of bo', makeWords());
  boKey = made.opened;
  await ok('POST', '/api/vaults', bo, { first: true, keys: made.keys, proof: boKey.proof });
  const vault = await device(bo, boId, boKey);
  secret.page = (await ask(vault, bo, 'POST', '/api/pages', { title: 'Diary', space: 'personal' })).page.id;
  await vault.settle();

  for (const days of [0, 366, 1.5, '3', null]) if (days !== null) assert.equal((await call('POST', '/api/personal/end', ada, { days })).status, 400, String(days));
  assert.equal((await call('POST', '/api/personal/end', bo, {})).status, 403);
  assert.equal((await call('POST', '/api/personal/keep', ada, {})).status, 409);
  await ok('POST', '/api/personal/end', ada, {});
  const { ends, first } = await ok('GET', '/api/vaults', ada);
  assert.deepEqual([ends.off, first, Math.round((Date.parse(ends.until) - Date.now()) / 86_400_000)], [false, true, 21]);
  assert.equal((await call('POST', '/api/personal/end', ada, { days: 5 })).status, 409, 'the notice cannot be made shorter');

  for (const [path, body] of [['/api/pages', { title: 'New', space: 'personal' }], ['/api/pages', { title: 'New', parentId: plain }], [`/api/pages/${plain}/copy`, {}], ['/api/vaults', { first: true, keys: made.keys, proof: boKey.proof }]] as const) assert.equal((await call('POST', path, ada, body)).status, 403, path);
  await ok('PATCH', `/api/pages/${plain}`, ada, { title: 'Plain page, changed' });
  await ok('POST', '/api/pages', ada, { title: 'Elsewhere', space: 'work' });
  // The browser is told, because the server cannot see what is added to an encrypted space.
  vault.ending = true;
  await refused(ask(vault, bo, 'POST', '/api/pages', { title: 'New', space: 'personal' }));
  await refused(ask(vault, bo, 'POST', `/api/pages/${secret.page}/copy`, {}));
  await ask(vault, bo, 'PATCH', `/api/pages/${secret.page}`, { title: 'Diary of Bo' });
  await type(vault, secret.page, [paragraph('Written during the notice')]);
  vault.sync.end();

  // Who has something, but not what.
  const seen = await ok('GET', '/api/personal', ada);
  assert.deepEqual(seen.people.map(({ name, pages, spaces }: Record<string, unknown>) => [name, pages, spaces]), [['Ada', 1, 0], ['Bo', 0, 1]]);
  assert.doesNotMatch(JSON.stringify(seen), /Plain|Diary|"Personal"/);

  // Before the time is up nothing happens, and it can be called off.
  await closePersonal(pool, app.realtime);
  assert.equal((await inWork(ada)).length, 1);
  await ok('POST', '/api/personal/keep', ada, {});
  assert.equal(stage(), 'on');
  await make(ada, 'Another one');
});

test('when the notice is over, readable pages move to My work and encrypted spaces are closed', async () => {
  const folder = await make(ada, 'Folder');
  const inside = await make(ada, 'Inside', { parentId: folder });
  const waste = await make(ada, 'Waste');
  await ok('DELETE', `/api/pages/${waste}`, ada);
  const [cy, cyId] = await invited('Cy');
  await make(cy, 'Page of Cy');
  await ok('PATCH', `/api/members/${cyId}`, ada, { disabled: true });
  const vault = await device(bo, boId, boKey);
  const database = (await ask(vault, bo, 'POST', '/api/pages', { title: 'Money', space: 'personal', kind: 'database' })).page.id;
  const { row } = await ask(vault, bo, 'POST', `/api/databases/${database}/rows`, { title: 'Rent' });
  const target = (await ask(vault, bo, 'POST', '/api/pages', { title: 'Accounts', space: 'personal', kind: 'database' })).page.id;
  const { row: account } = await ask(vault, bo, 'POST', `/api/databases/${target}/rows`, { title: 'Savings' });
  const { id: reference } = await ask(vault, bo, 'POST', `/api/databases/${database}/columns`, { name: 'From', type: 'reference', targetId: target });
  await ask(vault, bo, 'PATCH', `/api/rows/${row.id}`, { values: { [reference]: [account.id] } });
  const file = await ask(vault, bo, 'POST', `/api/files?page=${secret.page}&name=note.txt`, new Blob(['In a file']));
  Object.assign(secret, { database, target, row: row.id, account: account.id, reference, file: file.url.split('/')[2] });
  await type(vault, secret.page, [paragraph('Dear diary'), { type: 'file', props: { url: file.url, name: 'note.txt' }, children: [] }]);
  const thrown = (await ask(vault, bo, 'POST', '/api/pages', { title: 'Thrown away', space: 'personal' })).page.id;
  await ask(vault, bo, 'DELETE', `/api/pages/${thrown}`);
  await vault.settle();
  vault.sync.end();

  await ok('POST', '/api/personal/end', ada, { days: 3 });
  await timeIsUp();
  assert.equal(stage(), 'off');
  const work = await inWork(ada);
  const holder = work.find((page) => page.title === 'From Personal')!;
  assert.deepEqual(work.filter((page) => page.parentId === holder.id).map((page) => page.title), ['Plain page, changed', 'Another one', 'Folder']);
  assert.equal(work.find((page) => page.id === inside)!.parentId, folder);
  await ok('POST', `/api/trash/${waste}/restore`, ada, {});
  assert.equal((await inWork(ada)).find((page) => page.id === waste)?.title, 'Waste');
  // Someone whose account is off has them in My work as well, and only there can an admin take them over.
  assert.doesNotMatch(JSON.stringify(await ok('GET', '/api/pages', ada)), /Page of Cy/);
  await ok('POST', `/api/members/${cyId}/take-work`, ada);
  assert.match(JSON.stringify(await ok('GET', '/api/pages', ada)), /Page of Cy/);

  const mine = await ok('GET', '/api/vaults', bo);
  assert.deepEqual([mine.first, mine.ends.off, mine.vaults.length, mine.vaults[0].closed, mine.vaults[0].sealedAs], [false, true, 1, true, boId]);
  closed = mine.vaults[0].id;
  assert.notEqual(closed, boId);
  const entries = `/api/vaults/${closed}/entries`;
  for (const reply of [await call('GET', `${entries}?docs=`, bo), await call('POST', entries, bo, { entries: [] }), await call('PUT', `/api/vaults/${closed}/files/${crypto.randomUUID()}`, bo, new Blob(['x'])), await call('GET', `/files/${secret.file}/file`, bo)]) assert.equal(reply.status, 403);
  assert.equal((await call('POST', '/api/pages', bo, { title: 'New', space: 'personal' })).status, 403);
  // Nobody else gets anywhere near it, admins included.
  for (const path of [`${entries}?for=move&docs=`, `/files/${secret.file}/file?for=move`]) assert.equal((await call('GET', path, ada)).status, 404);
  for (const path of ['ask', 'moved', 'delete']) assert.equal((await call('POST', `/api/vaults/${closed}/${path}`, ada, { proof: 'AAAA', name: 'Personal' })).status, 404, path);
  // Looking again changes nothing.
  await closePersonal(pool, app.realtime);
  assert.equal((await ok('GET', '/api/vaults', bo)).vaults[0].id, closed);
});

test('an admin can let someone read a closed space for a while, and does not see it', async () => {
  const allow = (days: number | null, cookie = ada) => call('POST', `/api/personal/access/${closed}`, cookie, { days });
  assert.equal((await allow(7)).status, 409, 'nobody asked');
  await ok('POST', `/api/vaults/${closed}/ask`, bo, { reason: 'I need one number' });
  assert.equal((await ok('GET', '/api/me', ada)).asking, 1);
  assert.equal((await ok('GET', '/api/me', bo)).asking, undefined);
  const { asked } = await ok('GET', '/api/personal', ada);
  assert.deepEqual(asked.map(({ person, reason }: Record<string, string>) => [person, reason]), [['Bo', 'I need one number']]);
  for (const days of [0, 31, 'x']) assert.equal((await allow(days as number)).status, 400);
  assert.equal((await allow(7, bo)).status, 403);
  await ok('POST', `/api/personal/access/${closed}`, ada, { days: null });
  assert.equal((await ok('GET', '/api/vaults', bo)).vaults[0].openUntil, null);

  await ok('POST', `/api/vaults/${closed}/ask`, bo, {});
  assert.equal((await allow(7)).status, 200);
  assert.equal((await call('GET', `/api/vaults/${closed}/entries?docs=`, ada)).status, 404);
  const vault = await device(bo, closed, boKey, { sealedAs: boId, mode: 'read' });
  assert.deepEqual(vault.tree().map((page) => [page.title, page.level]), [['Diary of Bo', 'view'], ['Money', 'view'], ['Accounts', 'view']]);
  assert.match(await read(vault, secret.page), /Dear diary/);
  assert.equal(new TextDecoder().decode((await vault.openFile(secret.file))!.bytes), 'In a file');
  const { rows } = await ask(vault, bo, 'GET', `/api/databases/${secret.database}`);
  assert.deepEqual([rows[0].title, rows[0].level], ['Rent', 'view']);
  for (const [method, path, body] of [
    ['POST', '/api/pages', { title: 'New', space: 'personal' }], ['PATCH', `/api/pages/${secret.page}`, { title: 'x' }], ['DELETE', `/api/pages/${secret.page}`, undefined], ['POST', `/api/pages/${secret.page}/move`, { parentId: null, space: 'work' }],
    ['POST', `/api/pages/${secret.page}/copy`, {}], ['PATCH', `/api/rows/${secret.row}`, { title: 'x' }], ['POST', `/api/databases/${secret.database}/rows`, { title: 'x' }], ['POST', `/api/files?page=${secret.page}&name=a.txt`, new Blob(['x'])],
  ] as const) await assert.rejects(ask(vault, bo, method, path, body), /closed|turning Personal off/, `${method} ${path}`);
  assert.throws(() => vault.exportSource(null), /closed/);
  for (const root of [secret.page, secret.database]) assert.throws(() => vault.exportSource(root), /closed/);
  // Not by way of another Personal space either, or as the start of a new page.
  const spare = await makeKeys('a spare passphrase', makeWords());
  const nothing = async <T>() => ({ entries: [], more: false }) as T;
  const other = new Personal(new Sync(nothing, spare.opened.key, crypto.randomUUID()), nothing, people, false);
  await other.ready;
  await assert.rejects(other.bring(vault, secret.page, null, null), /closed/);
  other.sync.end();
  await assert.rejects(ask(vault, bo, 'POST', `/api/pages/${secret.page}/copy`, { use: true }), /closed/);
  await assert.rejects(ask(vault, bo, 'POST', `/api/pages/${secret.page}/fill`, { template: secret.page }));
  // The server has nothing readable to export.
  for (const query of [`page=${secret.page}`, 'space=personal']) {
    const reply = await fetch(`${base}/api/export?${query}`, { headers: { cookie: bo } });
    assert.ok(reply.status !== 200 || !Buffer.from(await reply.arrayBuffer()).toString('latin1').includes('Diary'), query);
  }
  const { rows: [{ seq }] } = await pool.query('SELECT seq FROM vaults WHERE id = $1', [closed]);
  await vault.settle();
  assert.equal((await pool.query('SELECT seq FROM vaults WHERE id = $1', [closed])).rows[0].seq, seq);
  assert.equal((await call('POST', `/api/vaults/${closed}/entries`, bo, { entries: [] })).status, 403);

  // The time is over.
  await pool.query(`UPDATE vaults SET open_until = now() - interval '1 second' WHERE id = $1`, [closed]);
  await refused(vault.sync.pull());
  vault.sync.end();
  assert.equal((await call('GET', `/files/${secret.file}/file`, bo)).status, 403);
  const log = JSON.stringify(await ok('GET', '/api/activity?group=settings', ada));
  for (const step of ['planned', 'kept', 'closed', 'asked', 'refused', 'allowed']) assert.match(log, new RegExp(`"step":"${step}"`));
  assert.doesNotMatch(log, /one number|Diary/);
});

test('everything in a closed space goes to My work, once, also when it is interrupted', async () => {
  const folder = { id: crypto.randomUUID(), title: 'From Personal' };
  // A page that was brought out before, while the space could not be told.
  const target = await device(bo, closed, boKey, { sealedAs: boId, mode: 'move' });
  await ok('POST', '/api/vault/move-out', bo, { space: 'work', pages: [{ id: secret.page, title: 'Diary of Bo', content: [paragraph('Dear diary')] }] });
  await target.leave(folder);
  await target.leave(folder);
  target.sync.end();
  const work = await inWork(bo);
  assert.deepEqual(work.filter((page) => page.parentId === folder.id).map((page) => page.title), ['Money', 'Accounts']);
  assert.equal(work.filter((page) => page.title === 'Diary of Bo').length, 1);
  assert.ok(!work.some((page) => page.title === 'Thrown away'));
  const { rows } = await ok('GET', `/api/databases/${secret.database}`, bo);
  assert.deepEqual(rows.map((row: { title: string; values: object }) => [row.title, row.values]).map(([title, values]: [string, Record<string, unknown>]) => [title, values[secret.reference]]), [['Rent', [secret.account]]]);

  assert.equal((await call('POST', `/api/vaults/${closed}/moved`, bo, { proof: 'AAAA' })).status, 403);
  await ok('POST', `/api/vaults/${closed}/moved`, bo, { proof: boKey.proof });
  assert.deepEqual((await ok('GET', '/api/vaults', bo)).vaults, []);
  await assert.rejects(stat(storedPath(secret.file)));
  assert.equal((await pool.query('SELECT 1 FROM files WHERE vault_owner = $1', [boId])).rowCount, 0);
});

test('with files, and in parts when it is too much at once', async () => {
  await ok('POST', '/api/personal/keep', ada, {});
  const made = await makeKeys('another passphrase', makeWords());
  await ok('POST', '/api/vaults', bo, { first: true, keys: made.keys, proof: made.opened.proof });
  const vault = await device(bo, boId, made.opened);
  const add = async (title: string, more: object = {}) => (await ask(vault, bo, 'POST', '/api/pages', { title, space: 'personal', ...more })).page.id as string;
  const page = await add('With a file');
  const { url: address } = await ask(vault, bo, 'POST', `/api/files?page=${page}&name=note.txt`, new Blob(['Kept']));
  await type(vault, page, [{ type: 'file', props: { url: address, name: 'note.txt' }, children: [] }]);
  await add('Deeper', { parentId: page });
  await add('Next to it');
  await vault.settle();
  vault.sync.end();
  // The notice does not have to be over for this.
  await ok('POST', '/api/personal/end', ada, {});
  const leaving = await device(bo, boId, made.opened, { mode: 'move' });
  const folder = { id: crypto.randomUUID(), title: 'From Personal, again' };
  // The page around them is there already, as after a try that was cut short.
  await ok('POST', '/api/vault/move-out', bo, { space: 'work', pages: [{ id: folder.id, title: folder.title }] });
  await leaving.leave(folder);
  leaving.sync.end();
  const work = await inWork(bo);
  assert.deepEqual(work.filter((one) => one.parentId === folder.id).map((one) => one.title), ['With a file', 'Next to it']);
  assert.equal(work.find((one) => one.title === 'Deeper')?.parentId, page);
  const [, at] = /"url":"([^"]+)"/.exec(JSON.stringify((await pool.query('SELECT content FROM pages WHERE id = $1', [page])).rows[0].content))!;
  assert.notEqual(at, address);
  assert.equal(await (await fetch(base + at, { headers: { cookie: bo } })).text(), 'Kept');
  await ok('POST', `/api/vaults/${boId}/moved`, bo, { proof: made.opened.proof });
  await ok('POST', '/api/personal/keep', ada, {});
});

test('turned on again, Personal is empty, and what was closed stays closed next to it', async () => {
  const opened: Opened[] = [];
  for (const title of ['First round', 'Second round']) {
    const { first, vaults } = await ok('GET', '/api/vaults', bo);
    assert.deepEqual([first, vaults.filter((one: { closed: boolean }) => !one.closed)], [true, []]);
    const made = await makeKeys(`passphrase for ${title}`, makeWords());
    opened.push(made.opened);
    await ok('POST', '/api/vaults', bo, { first: true, keys: made.keys, proof: made.opened.proof });
    const vault = await device(bo, boId, made.opened);
    await ask(vault, bo, 'POST', '/api/pages', { title, space: 'personal' });
    await vault.settle();
    vault.sync.end();
    await ok('POST', '/api/personal/end', ada, { days: 1 });
    await timeIsUp();
    await ok('POST', '/api/personal/keep', ada, {});
  }
  const { vaults, first, ends } = await ok('GET', '/api/vaults', bo);
  assert.deepEqual([first, ends, vaults.map((one: { closed: boolean; name: string }) => [one.name, one.closed])], [true, null, [['Personal', true], ['Personal', true]]]);
  assert.deepEqual((await device(bo, vaults[0].id, opened[0], { sealedAs: vaults[0].sealedAs, mode: 'move' })).tree().map((page) => page.title), ['First round']);
  await make(bo, 'Fresh');
  // Deleting a closed one leaves the new one alone.
  for (const { id } of vaults) await ok('POST', `/api/vaults/${id}/delete`, bo, { name: 'Personal', password: PASSWORD });
  const after = await ok('GET', '/api/vaults', bo);
  assert.deepEqual([after.first, after.plain, after.vaults], [true, 1, []]);
});
