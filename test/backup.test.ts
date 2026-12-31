// Encrypted backups, against throwaway databases and folders.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_backup_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-backup-'));
const backups = path.join(dataDir, 'backups');
const databaseUrl = url.replace(/\/[^/]*$/, `/${name}`);
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: backups, BACKUP_KEEP: '3' });
const { config } = await import('../server/config.ts');
const { createPool, migrate } = await import('../server/db.ts');
const { backup, backupBeforeUpdate, checkBackup, listBackups, restore } = await import('../server/backup.ts');
const { decrypt, encrypt, makeBackupKeys, sealedSize, readBackupKey, readRestoreKey } = await import('../server/backup-key.ts');
const { storedPath } = await import('../server/files.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
const made = makeBackupKeys();
const key = readRestoreKey(made.restoreKey);
const other = readRestoreKey(makeBackupKeys().restoreKey);
const FILE = '11111111-1111-4111-8111-111111111111';
const text = 'Newsecret in a file. '.repeat(20_000);

const collect = async (source: AsyncIterable<Buffer>) => { const parts: Buffer[] = []; for await (const part of source) parts.push(part); return Buffer.concat(parts); };
/** Everything in the backup folder, unpacked where it can be. */
async function everything(): Promise<string> {
  let all = '';
  for (const entry of await readdir(backups, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(path.join(entry.parentPath, entry.name));
    all += entry.name + (entry.name.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('latin1');
  }
  return all;
}
const run = (args: string[], input = '', env: object = {}) => new Promise<{ code: number | null; out: string }>((resolve) => {
  const child = spawn(process.execPath, args, { env: { ...process.env, DATABASE_URL: databaseUrl, ...env } });
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  child.stderr.on('data', (data) => { out += data; });
  child.on('close', (code) => resolve({ code, out }));
  child.stdin.end(input);
});

before(async () => {
  await root.connect();
  await root.query(`CREATE DATABASE ${name}`);
  pool = createPool(databaseUrl);
  await migrate(pool);
  await pool.query(`INSERT INTO users (name, email, role) VALUES ('Ada', 'ada@example.com', 'admin')`);
  await pool.query(`INSERT INTO pages (title, position) SELECT 'Newsecret ' || n, n FROM generate_series(1, 3000) n`);
  await pool.query(`INSERT INTO files (id, name, type, size) VALUES ($1, 'a.txt', 'text/plain', $2)`, [FILE, text.length]);
  await mkdir(path.dirname(storedPath(FILE)), { recursive: true });
  await writeFile(storedPath(FILE), text);
});
after(async () => {
  await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

test('keys are checked, and never mixed up', () => {
  assert.equal(readBackupKey(''), null);
  assert.equal(readBackupKey(` ${made.backupKey}\n`)!.id, key.id);
  // Keys from before 1.38.0 begin with the older name.
  assert.equal(readBackupKey(made.backupKey.replace(/^notedeh-/, 'noteit-'))!.id, key.id);
  assert.equal(readRestoreKey(made.restoreKey.replace(/^notedeh-/, 'noteit-')).id, key.id);
  assert.throws(() => readBackupKey(made.restoreKey.replace(/^notedeh-/, 'noteit-')), /must not be on the server/);
  assert.throws(() => readBackupKey(made.restoreKey), /must not be on the server/);
  assert.throws(() => readBackupKey(made.backupKey.slice(0, -1)), /not complete/);
  const at = 20;
  assert.throws(() => readRestoreKey(made.restoreKey.slice(0, at) + (made.restoreKey[at] === 'A' ? 'B' : 'A') + made.restoreKey.slice(at + 1)), /not a complete/);
  assert.throws(() => readRestoreKey(made.backupKey), /key that makes backups/);
});

test('files of every size come back, and changed ones do not open', async () => {
  const seal = (bytes: Buffer, what = 'x') => collect(encrypt(key, what)(Readable.from(bytes.length ? [bytes] : [])));
  const open = (bytes: Buffer, what = 'x', by = key, step = 50_000) => collect(decrypt(by, what)((async function* () { for (let at = 0; at < bytes.length; at += step) yield bytes.subarray(at, at + step); })()));
  const block = 65_536;
  for (const size of [0, 1, block - 1, block, block + 1, 2 * block, 300_000]) {
    const bytes = randomBytes(size);
    const sealed = await seal(bytes);
    assert.ok((await open(sealed)).equals(bytes), String(size));
    assert.equal(sealed.length, sealedSize(size));
  }
  const bytes = randomBytes(3 * block);
  const sealed = await seal(bytes);
  assert.ok((await open(sealed, 'x', key, 7)).equals(bytes));
  await assert.rejects(open(sealed, 'y'), /damaged/);
  await assert.rejects(open(sealed, 'x', other), /damaged/);
  const piece = block + 16;
  const parts = [0, 1, 2].map((n) => sealed.subarray(36 + n * piece, 36 + (n + 1) * piece));
  const head = sealed.subarray(0, 36);
  for (const broken of [
    Buffer.concat([head, parts[0], parts[1]]), Buffer.concat([head, parts[1], parts[0], parts[2]]), Buffer.concat([sealed, parts[2]]),
    sealed.subarray(0, -1), head, sealed.subarray(0, 10), Buffer.alloc(0),
  ]) await assert.rejects(open(broken), /damaged/);
  for (const at of [0, 10, 36, 40_000, sealed.length - 1]) { const changed = Buffer.from(sealed); changed[at] ^= 1; await assert.rejects(open(changed)); }
});

test('turning it on encrypts the backups that are there as well', async () => {
  await backup(pool, 'first');
  await backup(pool, 'second');
  assert.match(await everything(), /Newsecret/);
  config.backupKey = readBackupKey(made.backupKey);
  await backup(pool, 'third');
  const list = await listBackups();
  assert.deepEqual(list.map((info) => [info.encrypted, info.files]), [[true, 1], [true, 1], [true, 1]]);
  assert.doesNotMatch(await everything(), /Newsecret|ada@example/);
  for (const { name: one } of list) await checkBackup(one, key);
  await assert.rejects(checkBackup(list[0].name), /needs the restore key/);
  await assert.rejects(checkBackup(list[0].name, other), /another key/);
});

test('an encrypted backup comes back with its key only, and damage changes nothing', async () => {
  const [{ name: last }] = await listBackups();
  await pool.query('DELETE FROM pages');
  await rm(storedPath(FILE));
  await assert.rejects(restore(pool, last, { replace: true }), /needs the restore key/);
  const table = path.join(backups, last, 'tables', 'pages.jsonl.gz.enc');
  const whole = await readFile(table);
  await writeFile(table, whole.subarray(0, -20));
  await assert.rejects(restore(pool, last, { replace: true, key }), /damaged/);
  await assert.rejects(checkBackup(last, key), /damaged/);
  assert.equal((await pool.query('SELECT 1 FROM pages')).rowCount, 0);
  await writeFile(table, whole);
  await restore(pool, last, { replace: true, key });
  assert.equal((await pool.query(`SELECT 1 FROM pages WHERE title LIKE 'Newsecret%'`)).rowCount, 3000);
  assert.equal(await readFile(storedPath(FILE), 'utf8'), text);
});

test('the commands ask for the key, also for one of several', async () => {
  const [{ name: last }] = await listBackups();
  const script = 'server/restore.ts';
  assert.match((await run([script])).out, /, encrypted/);
  const good = await run([script, last, '--check'], `${made.restoreKey}\n`);
  assert.match(good.out, /whole, and this key opens it/);
  assert.equal(good.code, 0);
  const before = (await listBackups()).length;
  for (const input of ['', 'wrong\n', `${made.backupKey}\n`]) assert.equal((await run([script, last, '--replace'], input)).code, 1);
  const bad = await run([script, last, '--check'], `${makeBackupKeys().restoreKey}\n`);
  assert.match(bad.out, /another key/);
  assert.equal((await listBackups()).length, before);
  await pool.query('DELETE FROM pages');
  // On a new machine nothing is set yet; the restore key is enough.
  const back = await run([script, last, '--replace'], made.restoreKey);
  assert.equal(back.code, 0, back.out);
  assert.equal((await pool.query('SELECT 1 FROM pages')).rowCount, 3000);
  const keys = (await run(['server/make-backup-key.ts'])).out;
  assert.ok(readBackupKey(/BACKUP_KEY=(\S+)/.exec(keys)![1]));
  assert.match((await run(['server/make-backup.ts'], '', { BACKUP_KEY: made.restoreKey })).out, /must not be on the server/);
});

test('a new key, or none, leaves older backups as they are, and files go with the last that needs them', async () => {
  config.backupKey = readBackupKey(makeBackupKeys().backupKey);
  await backup(pool, 'rekeyed');
  const stored = async () => (await readdir(path.join(backups, 'encrypted'), { recursive: true })).filter((entry) => entry.endsWith(FILE)).length;
  assert.equal(await stored(), 2);
  config.backupKey = null;
  for (let n = 0; n < 3; n++) await backup(pool, `plain-${n}`);
  assert.equal(await stored(), 0);
  assert.ok(await stat(path.join(backups, 'files', FILE.slice(0, 2), FILE)));
  for (const { name: one } of await listBackups()) await checkBackup(one);
});

const pooled = (id: string, keyId?: string) => path.join(backups, ...(keyId ? ['encrypted', keyId] : ['files']), id.slice(0, 2), id);

test('a damaged file here is repaired from the backup, and a damaged one in the backup replaces nothing', async () => {
  for (const using of [null, readBackupKey(made.backupKey)]) {
    config.backupKey = using;
    await writeFile(storedPath(FILE), text);
    const { name: one } = await backup(pool, 'files');
    const open = { replace: true, key: using && key };
    for (const damaged of ['short', text.replace('N', 'M')]) {
      await writeFile(storedPath(FILE), damaged);
      const { repaired, lost } = await restore(pool, one, open);
      assert.deepEqual([repaired, lost], [1, []]);
      assert.equal(await readFile(storedPath(FILE), 'utf8'), text);
    }
    assert.equal((await restore(pool, one, open)).repaired, 0);

    const copy = pooled(FILE, using?.id);
    const whole = await readFile(copy);
    await writeFile(copy, whole.subarray(0, 1000));
    assert.deepEqual((await checkBackup(one, open.key)).lost, [{ id: FILE, name: 'a.txt' }]);
    const kept = await restore(pool, one, open);
    assert.deepEqual([kept.repaired, kept.lost, await readFile(storedPath(FILE), 'utf8')], [0, [], text]);
    // The next backup notices, and puts a whole one in its place.
    await backup(pool, 'again');
    assert.deepEqual((await checkBackup(one, open.key)).lost, []);

    // Gone from both: the rest comes back all the same.
    await Promise.all([rm(copy), rm(storedPath(FILE))]);
    assert.deepEqual((await restore(pool, one, open)).lost, [{ id: FILE, name: 'a.txt' }]);
    await writeFile(storedPath(FILE), text);
  }
});

test('a check says what is not whole', async () => {
  config.backupKey = null;
  await writeFile(storedPath(FILE), text);
  const { name: one } = await backup(pool, 'whole');
  await writeFile(pooled(FILE), 'cut off');
  const cut = await run(['server/restore.ts', one, '--check']);
  assert.match(cut.out, /is not whole[^]*1 uploaded file[^]*a\.txt/);
  assert.equal(cut.code, 1);
  await rm(pooled(FILE));
  await rm(storedPath(FILE));
  const { name: without, missingFiles } = await backup(pool, 'without');
  assert.equal(missingFiles, 1);
  assert.equal((await run(['server/restore.ts', without, '--check'])).code, 1);
  await writeFile(storedPath(FILE), text);
});

test('right after a key was set, a file that is gone comes from the copies from before', async () => {
  await backup(pool, 'plain');
  await rm(storedPath(FILE));
  config.backupKey = readBackupKey(made.backupKey);
  const { name: one, missingFiles } = await backup(pool, 'sealed');
  assert.equal(missingFiles, 0);
  assert.deepEqual((await checkBackup(one, key)).lost, []);
  await writeFile(storedPath(FILE), text);
});

test('an update does not begin when the backup before it fails, unless backups are off', async () => {
  config.backupKey = null;
  const { rows: [last] } = await pool.query<{ name: string }>('DELETE FROM migrations WHERE name = (SELECT max(name) FROM migrations) RETURNING name');
  const folder = config.backupDir;
  // A file where the folder should be, because the one who runs the tests may be allowed to write everywhere.
  config.backupDir = path.join(dataDir, 'taken');
  await writeFile(config.backupDir, '');
  await assert.rejects(backupBeforeUpdate(pool), /was not updated[^]*Nothing in the database has changed[^]*BACKUP_HOURS=0/);
  const start = await run(['server/main.ts'], '', { BACKUP_DIR: config.backupDir, PORT: '0' });
  assert.equal(start.code, 1);
  assert.match(start.out, /was not updated/);
  assert.equal((await pool.query('SELECT 1 FROM migrations WHERE name = $1', [last.name])).rowCount, 0);
  const hours = config.backupHours;
  config.backupHours = 0;
  await backupBeforeUpdate(pool);
  Object.assign(config, { backupHours: hours, backupDir: folder });
  const count = (await listBackups()).filter((info) => info.name.includes('before-update')).length;
  await backupBeforeUpdate(pool);
  assert.equal((await listBackups()).filter((info) => info.name.includes('before-update')).length, count + 1);
  await pool.query('INSERT INTO migrations (name) VALUES ($1)', [last.name]);
});
