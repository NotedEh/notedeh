// What admins change in the app. Runs against a throwaway database, with a stand-in for Google.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_settings_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-settings-'));
const backups = path.join(dataDir, 'backups');
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: backups, BACKUP_KEEP: '2', MAX_UPLOAD_MB: '2', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', LINK_PREVIEWS: 'on' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { backup } = await import('../server/backup.ts');
const { loadSettings, settings } = await import('../server/settings.ts');
const { google, providers } = await import('../server/sso.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
/** What brings the database up to date. */
let owner: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '';
const PASSWORD = 'correct horse battery';
const SECRET = 'GOCSPX-very-secret';

const stand = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const asked = new URLSearchParams(body);
  res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: asked.get('client_secret') === SECRET ? 'invalid_grant' : 'invalid_client' }));
});

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const raw = json instanceof Blob;
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': raw ? 'application/octet-stream' : 'application/json' }) }, body: json === undefined ? undefined : raw ? json : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };
const change = (json: unknown, cookie = ada) => call('PATCH', '/api/settings', cookie, json);
const offered = async () => (await ok('GET', '/api/me', '')).providers;

before(async () => {
  await root.connect();
  await root.query(`CREATE DATABASE ${name}`);
  owner = createPool(url.replace(/\/[^/]*$/, `/${name}`));
  // Before the update that brings the table.
  await loadSettings(owner);
  await migrate(owner);
  pool = await dailyPool(owner);
  await new Promise<void>((resolve) => { stand.listen(0, '127.0.0.1', resolve); });
  google.tokenUrl = `http://127.0.0.1:${(stand.address() as AddressInfo).port}/token`;
  let code = '';
  const log = console.log;
  console.log = (...args: unknown[]) => { code = /setup\/([\w-]+)/.exec(args.join(' '))?.[1] ?? code; };
  app = await createApp(pool);
  console.log = log;
  console.error = () => {};
  await new Promise<void>((resolve) => { app.server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  ada = (await call('POST', '/api/setup', '', { code, workspace: 'Test', name: 'Ada', email: 'ada@example.com', password: PASSWORD })).cookie;
  const invite = (await ok('POST', '/api/invites', ada, { role: 'member' })).path;
  bo = (await call('POST', `/api/links/${invite.split('/').pop()}`, '', { name: 'Bo', email: 'bo@example.com', password: PASSWORD })).cookie;
});
after(async () => {
  app?.server.close();
  await app?.realtime.close();
  app?.server.closeAllConnections();
  stand.close();
  stand.closeAllConnections();
  await pool?.end();
  await owner?.end();
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

test('a limit counts right away, and goes back to the one from the environment', async () => {
  const page = (await ok('POST', '/api/pages', bo, { title: 'x' })).page.id;
  const upload = async (mb: number) => (await call('POST', `/api/files?page=${page}&name=a.bin`, bo, new Blob([new Uint8Array(mb * 1024 * 1024)]))).status;
  assert.equal(await upload(1), 200);
  await change({ uploadMb: 3 });
  assert.equal(await upload(3), 200);
  await change({ uploadMb: 1, importMb: 7 });
  assert.equal(await upload(2), 413);
  assert.equal((await ok('GET', '/api/import', bo)).maxMb, 7);
  const { values, defaults, changed } = await ok('GET', '/api/settings', ada);
  assert.deepEqual(values, { uploadMb: 1, importMb: 7 });
  assert.equal(defaults.uploadMb, 2);
  assert.equal(changed.by, 'Ada');
  // After a restart they are still there.
  Object.assign(settings, { uploadMb: 99 });
  await loadSettings(pool);
  assert.equal(settings.uploadMb, 1);
  await change({ uploadMb: null, importMb: null });
  assert.equal(await upload(2), 200);
});

test('an admin can rename the workspace', async () => {
  assert.equal((await ok('GET', '/api/settings', ada)).workspace, 'Test');
  assert.equal((await change({ workspace: 'Mine' }, bo)).status, 403);
  for (const wrong of ['', '   ', 'x'.repeat(101), null, 7]) assert.equal((await change({ workspace: wrong })).status, 400, JSON.stringify(wrong));
  // Nothing is saved when another part of the same change is wrong.
  assert.equal((await change({ workspace: 'Half', uploadMb: 0 })).status, 400);
  assert.equal((await ok('GET', '/api/me', '')).workspace, 'Test');
  assert.equal((await change({ workspace: ' Northwind ' })).status, 200);
  assert.equal((await ok('GET', '/api/me', '')).workspace, 'Northwind');
  const { rows: [{ detail }] } = await pool.query("SELECT detail FROM activity WHERE kind = 'settings-changed' ORDER BY at DESC LIMIT 1");
  assert.deepEqual(detail, { changes: { workspace: 'Northwind' } });
});

/** The start of a PNG, which is all that is looked at. */
const png = (width: number, height: number, rest = 40) => {
  const bytes = Buffer.alloc(33 + rest);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).copy(bytes);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return new Blob([bytes]);
};

test('an admin chooses the color and the logo, and everyone sees them', async () => {
  const look = async () => (await ok('GET', '/api/me', '')).look;
  const standard = { color: null, sidebar: false, logo: null, logoDark: null };
  assert.deepEqual(await look(), standard);
  for (const wrong of ['red', '#FFF', '#12345g', '#1f5c56; } body { display: none', 7, undefined]) assert.equal((await call('PUT', '/api/look', ada, { color: wrong, sidebar: false })).status, 400, String(wrong));
  await ok('PUT', '/api/look', ada, { color: '#7b3fa0', sidebar: true });
  assert.deepEqual(await look(), { ...standard, color: '#7b3fa0', sidebar: true });

  assert.equal((await fetch(`${base}/api/logo/light`)).status, 404);
  for (const [wrong, status] of [[new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>  padding']), 400], [png(5000, 10), 400], [png(0, 10), 400], [png(10, 10, 600 * 1024), 413]] as const) assert.equal((await call('PUT', '/api/look/logo/light', ada, wrong)).status, status);
  assert.equal((await call('PUT', '/api/look/logo/name', ada, png(10, 10))).status, 404);
  await ok('PUT', '/api/look/logo/light', ada, png(10, 10));
  await ok('PUT', '/api/look/logo/dark', ada, png(20, 10));
  const { logo, logoDark } = await look();
  assert.notEqual(logo.split('?')[1], logoDark.split('?')[1]);
  const shown = await fetch(base + logo);
  assert.equal(shown.headers.get('content-type'), 'image/png');
  assert.match(shown.headers.get('content-security-policy')!, /sandbox/);
  assert.match(shown.headers.get('cache-control')!, /immutable/);
  assert.deepEqual(Buffer.from(await shown.arrayBuffer()), Buffer.from(await png(10, 10).arrayBuffer()));
  // An older address shows the logo of now, and is not kept.
  assert.equal((await fetch(`${base}/api/logo/light?v=old`)).headers.get('cache-control'), 'no-cache');

  for (const [method, path, body] of [['PUT', '/api/look', { color: null, sidebar: false }], ['PUT', '/api/look/logo/light', png(1, 1)], ['DELETE', '/api/look/logo/light', undefined]] as const) assert.equal((await call(method, path, bo, body)).status, 403);
  await ok('DELETE', '/api/look/logo/light', ada);
  await ok('DELETE', '/api/look/logo/dark', ada);
  await ok('PUT', '/api/look', ada, { color: null, sidebar: true });
  assert.deepEqual(await look(), standard);
});

test('only an admin can see or change settings, and only those that are meant for it', async () => {
  assert.equal((await call('GET', '/api/settings', bo)).status, 403);
  assert.equal((await change({ uploadMb: 5 }, bo)).status, 403);
  assert.equal((await change({ uploadMb: 5 }, '')).status, 401);
  for (const json of [
    { uploadMb: 0 }, { uploadMb: '5' }, { uploadMb: 1.5 }, { uploadMb: 1e9 }, { backupHours: 0 }, { backupHours: 1000 }, { backupKeep: 0 }, { backupKeep: 2 }, { linkPreviews: 'no' },
    { publicUrl: 'https://evil.example' }, { address: 'https://evil.example' }, { address: 5 }, { backupKey: null }, { backupDir: '/tmp' }, { trustedProxies: 5 }, { google: 'x' }, { google: { clientId: 'x y', clientSecret: SECRET } }, { constructor: 1 }, { toString: null },
  ]) assert.equal((await change(json)).status, 400, JSON.stringify(json));
  // One wrong value, and none of the others change.
  assert.equal((await change({ uploadMb: 9, backupKeep: 1 })).status, 400);
  assert.deepEqual((await ok('GET', '/api/settings', ada)).values, {});
});

test('Google can be turned on and off, and its secret never comes out again', async () => {
  assert.deepEqual(await offered(), []);
  assert.equal((await change({ google: { clientId: 'one.apps.googleusercontent.com' } })).status, 400);
  assert.match((await change({ google: { clientId: 'one.apps.googleusercontent.com', clientSecret: 'mistyped' } })).body.error, /Google does not accept/);
  assert.deepEqual(await offered(), []);
  assert.equal((await change({ google: { clientId: 'one.apps.googleusercontent.com', clientSecret: SECRET } })).status, 200);
  assert.deepEqual(await offered(), [{ id: 'google', name: 'Google' }]);
  const begun = await ok('POST', '/api/sso/google/start', '', {});
  assert.equal(new URL(begun.url).searchParams.get('client_id'), 'one.apps.googleusercontent.com');
  assert.equal(google.clientSecret, SECRET);

  // Saving again without the secret keeps it, but not for another client.
  assert.equal((await change({ google: { clientId: 'one.apps.googleusercontent.com', clientSecret: '' } })).status, 200);
  assert.equal(google.clientSecret, SECRET);
  assert.equal((await change({ google: { clientId: 'two.apps.googleusercontent.com' } })).status, 400);

  // Neither the answer, the database nor a backup holds it, and the key is not in the backup.
  const answer = await ok('GET', '/api/settings', ada);
  assert.equal(answer.google.clientId, 'one.apps.googleusercontent.com');
  assert.ok(!JSON.stringify(answer).includes('GOCSPX') && !JSON.stringify(answer).includes((await pool.query(`SELECT value->>'secret' AS s FROM settings WHERE key = 'google'`)).rows[0].s));
  const keyFile = path.join(dataDir, 'data', 'settings.key');
  const key = (await readFile(keyFile, 'utf8')).trim();
  assert.equal((await stat(keyFile)).mode & 0o777, 0o600);
  const made = await backup(pool);
  const files = (await readdir(path.join(backups, made.name), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  for (const file of files) {
    const bytes = await readFile(path.join(file.parentPath, file.name));
    const words = (file.name.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString();
    for (const secret of [SECRET, key]) assert.ok(!words.includes(secret), `${file.name} holds a secret`);
  }
  assert.ok(files.some((file) => file.name === 'settings.jsonl.gz'));

  // On another machine the key is missing: off, and the page asks for the secret again.
  await rename(keyFile, `${keyFile}.away`);
  await loadSettings(pool);
  assert.deepEqual(await offered(), []);
  assert.equal((await ok('GET', '/api/settings', ada)).google.unreadable, true);
  assert.equal((await change({ google: { clientId: 'one.apps.googleusercontent.com' } })).status, 400);
  assert.equal((await change({ google: { clientId: 'one.apps.googleusercontent.com', clientSecret: SECRET } })).status, 200);
  assert.equal((await ok('GET', '/api/settings', ada)).google.unreadable, false);
  assert.equal(providers.size, 1);

  assert.equal((await change({ google: null })).status, 200);
  assert.deepEqual(await offered(), []);
  assert.equal((await call('POST', '/api/sso/google/start', '', {})).status, 404);
});

test('Google that does not answer does not stand in the way', async () => {
  const before = google.tokenUrl;
  google.tokenUrl = 'http://127.0.0.1:1/token';
  assert.equal((await change({ google: { clientId: 'one.apps.googleusercontent.com', clientSecret: 'any' } })).status, 200);
  google.tokenUrl = before;
  await change({ google: null });
});

test('previews and backups follow the settings', async () => {
  await change({ linkPreviews: false });
  assert.equal(settings.linkPreviews, false);
  await change({ linkPreviews: null });
  assert.equal(settings.linkPreviews, true);
  await change({ backupKeep: 3, backupHours: 6 });
  const status = await ok('GET', '/api/backups', ada);
  assert.equal(status.hours, 6);
  for (let i = 0; i < 4; i++) await backup(pool);
  assert.equal((await readdir(backups)).filter((entry) => /^\d{4}-/.test(entry)).length, 3);
});

test('an admin can only choose the address that they are using', async () => {
  const { config } = await import('../server/config.ts');
  const { address } = await import('../server/address.ts');
  const from = async (origin: string | undefined, value: unknown, cookie = ada) => {
    const response = await fetch(`${base}/api/settings`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...(origin && { origin }) }, body: JSON.stringify({ address: value }) });
    return { status: response.status, cookie: response.headers.get('set-cookie') };
  };
  const site = 'https://notes.example.com';
  for (const [origin, value] of [[undefined, site], ['https://evil.example', site], [site, `${site}/path`], [site, 'https://notes.example.com:444'], ['null', 'null']]) assert.equal((await from(origin, value)).status, 400);
  assert.equal((await from(site, site, bo)).status, 403);

  const before = config.publicUrl;
  const { status, cookie } = await from(site, site);
  assert.equal(status, 200);
  // The person who did it stays signed in, with a cookie that is only sent encrypted. The old one is over.
  assert.match(cookie!, /^__Host-noteit=[^;]+;.*; Secure$/);
  const old = ada;
  ada = cookie!.split(';')[0];
  const read = await ok('GET', '/api/settings', ada);
  assert.deepEqual(read.address, { url: site, fromEnv: before });
  assert.equal(read.google.redirectUri, `${site}/api/sso/google/callback`);
  assert.equal(read.values.address, undefined);
  for (const gone of [old, old.replace('noteit=', '__Host-noteit='), bo]) assert.equal((await call('GET', '/api/settings', gone)).status, 401);

  // After a restart it is still there, until someone changes .env.
  address.url = 'x';
  await loadSettings(pool);
  assert.equal(address.url, site);
  config.publicUrl = 'http://10.0.0.5:3080';
  await loadSettings(pool);
  assert.equal(address.url, 'http://10.0.0.5:3080');
  config.publicUrl = before;
  await loadSettings(pool);
  assert.equal(address.url, site);
  const back = await from(site, null);
  assert.match(back.cookie!, /^noteit=[^;]+;/);
  ada = back.cookie!.split(';')[0];
  assert.deepEqual((await ok('GET', '/api/settings', ada)).address, { url: before, fromEnv: null });
});

test('a setting is only changed if the log says so', async () => {
  await owner.query(`ALTER TABLE activity ADD CONSTRAINT broken CHECK (kind <> 'settings-changed') NOT VALID`);
  const error = console.error;
  console.error = () => {};
  try { assert.equal((await change({ uploadMb: 77, workspace: 'Changed' })).status, 500); } finally {
    console.error = error;
    await owner.query('ALTER TABLE activity DROP CONSTRAINT broken');
  }
  assert.equal((await pool.query(`SELECT 1 FROM settings WHERE key = 'uploadMb' AND value = to_jsonb($1::int)`, [77])).rowCount, 0);
  assert.notEqual((await pool.query('SELECT name FROM workspace')).rows[0].name, 'Changed');
});
