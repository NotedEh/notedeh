// Backups. Each one is a folder with every table; uploaded files never change, so all backups share one copy of each.
//
//   <BACKUP_DIR>/2026-12-26-0412/manifest.json, tables/*.jsonl.gz
//   <BACKUP_DIR>/files/<first two characters of id>/<id>
//   <BACKUP_DIR>/encrypted/<id of the key>/<first two characters of id>/<id>
//
// With BACKUP_KEY, tables and uploaded files are encrypted. The manifest stays readable, for listing and cleaning up:
// it only holds dates, sizes, the names of the tables and the ids of the files.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { constants, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type pg from 'pg';
import { decrypt, encrypt, sealedSize, type BackupKey, type RestoreKey } from './backup-key.ts';
import { config } from './config.ts';
import { appliedMigrations, applyMigrations, LOCK_BACKUP, LOCK_RUNNING, migrationFiles, transaction, type Queryable } from './db.ts';
import { storedPath } from './files.ts';
import { settings } from './settings.ts';

/** `migrations` belongs to the program, and nobody should come back signed in on an old device. */
const LEFT_OUT = ['migrations', 'sessions'];
const FORMAT = 1;
const ENCRYPTED_FORMAT = 2;
const NAME = /^\d{4}-\d{2}-\d{2}-\d{4}(-[a-z0-9-]+)?$/;

type Manifest = { format: number; createdAt: string; migrations: string[]; tables: Record<string, number>; files: string[]; missingFiles: string[]; bytes: number; /** Which key it was encrypted with. */ key?: string };
export type BackupInfo = { name: string; createdAt: string; bytes: number; files: number; missingFiles: number; encrypted: boolean };
/** An uploaded file that a backup does not have, or not all of. */
export type LostFile = { id: string; name: string };

const inPool = (id: string, key?: string) => path.join(config.backupDir, ...(key ? ['encrypted', key] : ['files']), id.slice(0, 2), id);
const tableFile = (folder: string, table: string, key?: string) => path.join(folder, 'tables', `${table}.jsonl.gz${key ? '.enc' : ''}`);
/** What an encrypted file is, which has to be the same when it is opened. */
const nameOfTable = (backup: string, table: string) => `table ${table} of ${backup}`;
const nameOfFile = (id: string) => `uploaded file ${id}`;
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

async function tablesOf(db: Queryable): Promise<Map<string, string[]>> {
  const { rows } = await db.query<{ table: string; columns: string[] }>(
    `SELECT t.table_name AS table, array_agg(c.column_name::text ORDER BY c.ordinal_position) FILTER (WHERE c.is_generated = 'NEVER') AS columns
     FROM information_schema.tables t JOIN information_schema.columns c USING (table_schema, table_name)
     WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' GROUP BY t.table_name ORDER BY t.table_name`,
  );
  return new Map(rows.filter((row) => !LEFT_OUT.includes(row.table)).map((row) => [row.table, row.columns]));
}

/** Copies a file so that a crash never leaves half of one under its real name. */
async function copyWhole(from: string, to: string, change?: ReturnType<typeof encrypt>): Promise<void> {
  await mkdir(path.dirname(to), { recursive: true });
  try {
    if (change) await pipeline(createReadStream(from), change, createWriteStream(`${to}.partial`));
    else await copyFile(from, `${to}.partial`, constants.COPYFILE_FICLONE);
    await rename(`${to}.partial`, to);
  } catch (error) {
    await rm(`${to}.partial`, { force: true }).catch(() => {});
    throw error;
  }
}

let running: Promise<BackupInfo> | null = null;
/** Makes a backup now. Asking again while one is being made waits for that one. */
export function backup(pool: pg.Pool, reason = '', keep?: string): Promise<BackupInfo> {
  running ??= makeBackup(pool, reason, keep).finally(() => { running = null; });
  return running;
}

async function makeBackup(pool: pg.Pool, reason: string, keep?: string): Promise<BackupInfo> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    // One at a time, also when someone starts one by hand: cleaning up would remove files the other one just copied.
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_BACKUP]);
    const info = await write(client, reason);
    await prune(keep);
    // Not while restoring: the backup that was asked for has to keep its name.
    if (config.backupKey && !keep && await encryptOld(config.backupKey)) await prune();
    return info;
  } catch (error) {
    broken = error as Error;
    throw error;
  } finally {
    // Closing the connection also lets go of the lock.
    if (!broken) await client.query('SELECT pg_advisory_unlock($1)', [LOCK_BACKUP]).catch((error) => { broken = error; });
    client.release(broken);
  }
}

const sizeAt = (file: string) => stat(file).then((found) => found.size, () => null);

/** Adds uploaded files to those that all backups share, and to the manifest. `size` is what the database says, where that is known. */
async function addFiles(manifest: Manifest, files: { id: string; size?: number }[], from: (id: string) => string, key: BackupKey | null): Promise<void> {
  for (const { id, size } of files) {
    const target = inPool(id, key?.id);
    const isWhole = (found: number | null, expected = size) => found !== null && (expected === undefined || found === expected);
    const there = await sizeAt(target);
    if (!isWhole(there, size === undefined || !key ? size : sealedSize(size))) {
      let source = from(id);
      const found = await sizeAt(source);
      // Right after a key was set, the copies from before can still have what is gone by now.
      if (!isWhole(found) && key && isWhole(await sizeAt(inPool(id)))) source = inPool(id);
      // One that is not whole itself does not take the place of another.
      else if (there !== null && !isWhole(found)) source = '';
      try { if (source) await copyWhole(source, target, key ? encrypt(key, nameOfFile(id)) : undefined); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        // Deleted while the backup was running, or lost before.
        manifest.missingFiles.push(id);
        continue;
      }
    }
    manifest.files.push(id);
    manifest.bytes += (await stat(target)).size;
  }
}

/** Encrypts the backups from before there was a key. Each gets a new name, and the readable one goes once that is complete. */
async function encryptOld(key: BackupKey): Promise<boolean> {
  let any = false;
  for (const { name, encrypted } of await listBackups()) {
    if (encrypted) continue;
    any = true;
    const old = path.join(config.backupDir, name);
    const next = `${name}-encrypted`;
    if (!(await stat(path.join(config.backupDir, next)).catch(() => null))) {
      const partial = path.join(config.backupDir, `.partial-${next}`);
      await rm(partial, { recursive: true, force: true });
      await mkdir(path.join(partial, 'tables'), { recursive: true, mode: 0o700 });
      const before = await readManifest(name);
      const manifest: Manifest = { ...before, format: ENCRYPTED_FORMAT, key: key.id, files: [], missingFiles: [...before.missingFiles], bytes: 0 };
      for (const table of Object.keys(before.tables)) {
        const target = tableFile(partial, table, key.id);
        await pipeline(createReadStream(tableFile(old, table)), encrypt(key, nameOfTable(next, table)), createWriteStream(target));
        manifest.bytes += (await stat(target)).size;
      }
      await addFiles(manifest, before.files.map((id) => ({ id })), (id) => inPool(id), key);
      await writeFile(path.join(partial, 'manifest.json'), JSON.stringify(manifest, null, 1));
      await rename(partial, path.join(config.backupDir, next));
    }
    await rm(old, { recursive: true, force: true });
    console.log(`Encrypted the backup ${name}`);
  }
  return any;
}

async function write(client: pg.PoolClient, reason: string): Promise<BackupInfo> {
  const now = new Date();
  const base = `${now.toISOString().slice(0, 16).replace(/T(\d\d):(\d\d)/, '-$1$2')}${reason && `-${reason}`}`;
  // Everyone's personal pages and the hashes of all passwords are in here, so only NotedEh's own user gets in.
  await mkdir(path.join(config.backupDir, 'files'), { recursive: true, mode: 0o700 });
  const existing = new Set(await readdir(config.backupDir));
  for (const left of existing) if (left.startsWith('.partial-')) await rm(path.join(config.backupDir, left), { recursive: true, force: true });
  let name = base;
  for (let n = 2; existing.has(name); n++) name = `${base}-${n}`;
  // It only gets its real name once it is complete.
  const partial = path.join(config.backupDir, `.partial-${name}`);
  await mkdir(path.join(partial, 'tables'), { recursive: true, mode: 0o700 });
  const manifest: Manifest = { format: FORMAT, createdAt: now.toISOString(), migrations: [], tables: {}, files: [], missingFiles: [], bytes: 0 };
  const key = config.backupKey;
  if (key) Object.assign(manifest, { format: ENCRYPTED_FORMAT, key: key.id });
  try {
    // One view of the database for all tables, while people keep working.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    manifest.migrations = await appliedMigrations(client);
    for (const [table, columns] of await tablesOf(client)) {
      let count = 0;
      const lines = async function* () {
        await client.query(`DECLARE rows NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS line FROM (SELECT ${columns.map(quote).join(', ')} FROM ${quote(table)}) t`);
        for (;;) {
          const { rows } = await client.query<{ line: string }>('FETCH 50 FROM rows');
          if (rows.length === 0) break;
          count += rows.length;
          for (const { line } of rows) yield `${line}\n`;
        }
        await client.query('CLOSE rows');
      };
      const target = tableFile(partial, table, key?.id);
      if (key) await pipeline(Readable.from(lines()), createGzip(), encrypt(key, nameOfTable(name, table)), createWriteStream(target));
      else await pipeline(Readable.from(lines()), createGzip(), createWriteStream(target));
      manifest.tables[table] = count;
      manifest.bytes += (await stat(target)).size;
    }
    const { rows: files } = await client.query<{ id: string; size: string }>('SELECT id, size FROM files ORDER BY id');
    await client.query('COMMIT');
    await addFiles(manifest, files.map(({ id, size }) => ({ id, size: Number(size) })), storedPath, key);
    await writeFile(path.join(partial, 'manifest.json'), JSON.stringify(manifest, null, 1));
    await rename(partial, path.join(config.backupDir, name));
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return describe(name, manifest);
}

const readManifest = async (name: string) => JSON.parse(await readFile(path.join(config.backupDir, name, 'manifest.json'), 'utf8')) as Manifest;
const describe = (name: string, manifest: Manifest): BackupInfo => ({ name, createdAt: manifest.createdAt, bytes: manifest.bytes, files: manifest.files.length, missingFiles: manifest.missingFiles.length, encrypted: Boolean(manifest.key) });

/** The newest first. */
export async function listBackups(): Promise<BackupInfo[]> {
  const names = (await readdir(config.backupDir).catch(() => [])).filter((name) => NAME.test(name));
  const list = await Promise.all(names.map((name) => readManifest(name).then((manifest) => describe(name, manifest), () => {
    console.error(`The backup ${name} cannot be read.`);
    return null;
  })));
  return list.filter((info) => info !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
}

/** Removes the oldest backups, and the files that only they had. */
async function prune(keep?: string): Promise<void> {
  const list = await listBackups();
  const isKept = (info: BackupInfo, index: number) => index < settings.backupKeep || info.name === keep;
  for (const old of list.filter((info, index) => !isKept(info, index))) await rm(path.join(config.backupDir, old.name), { recursive: true, force: true });
  // The files of a backup that cannot be read are unknown, so then nothing is cleaned up.
  if ((await readdir(config.backupDir)).filter((name) => NAME.test(name)).length > list.filter(isKept).length) return;
  const needed = new Set<string>();
  for (const kept of list.filter(isKept)) {
    const { files, key } = await readManifest(kept.name);
    for (const id of files) needed.add(inPool(id, key));
  }
  for (const folder of ['files', 'encrypted']) {
    for (const entry of await readdir(path.join(config.backupDir, folder), { recursive: true, withFileTypes: true }).catch(() => [])) {
      const file = path.join(entry.parentPath, entry.name);
      if (entry.isFile() && !needed.has(file)) await rm(file, { force: true });
    }
  }
}

/** Fails while NotedEh runs. The lock lasts until the transaction ends, so it cannot start halfway a restore either. */
export async function requireStopped(db: Queryable): Promise<void> {
  const { rows: [{ alone }] } = await db.query<{ alone: boolean }>('SELECT pg_try_advisory_xact_lock($1) AS alone', [LOCK_RUNNING]);
  if (!alone) throw new Error('NotedEh is running. Stop it first: docker compose stop app');
}

/** The manifest of a backup that this version can read, and the key when it needs one. */
async function openBackup(name: string, key: RestoreKey | null): Promise<Manifest> {
  const manifest = await manifestOf(name);
  if (manifest.key && !key) throw new Error('This backup is encrypted. It needs the restore key.');
  if (manifest.key && manifest.key !== key!.id) throw new Error('This backup was encrypted with another key, so this restore key does not open it.');
  return manifest;
}
export async function manifestOf(name: string): Promise<Manifest> {
  if (!NAME.test(name)) throw new Error(`There is no backup called ${name}.`);
  const manifest = await readManifest(name).catch(() => { throw new Error(`There is no complete backup called ${name} in ${config.backupDir}.`); });
  const known = new Set(await migrationFiles());
  if (![FORMAT, ENCRYPTED_FORMAT].includes(manifest.format) || manifest.migrations.some((file) => !known.has(file))) throw new Error('This backup is from a newer version of NotedEh. Update NotedEh first.');
  // These become part of paths.
  const odd = manifest.files.some((id) => !/^[0-9a-f-]{36}$/.test(id)) || (manifest.key !== undefined && !/^[0-9a-f]{16}$/.test(manifest.key));
  if (odd || (manifest.format === ENCRYPTED_FORMAT) !== Boolean(manifest.key)) throw new Error(`The backup ${name} is damaged.`);
  return manifest;
}

/** The rows of a table in a backup, as lines of JSON. */
async function* linesOf(name: string, table: string, manifest: Manifest, key: RestoreKey | null): AsyncGenerator<string> {
  const from = createReadStream(tableFile(path.join(config.backupDir, name), table, manifest.key));
  const unpacked = createGunzip();
  // Whatever goes wrong on the way is thrown at the end, also when the lines so far looked fine.
  const done = (manifest.key ? pipeline(from, decrypt(key!, nameOfTable(name, table)), unpacked) : pipeline(from, unpacked)).then(() => null, (error: Error) => error);
  let failed: unknown;
  try { yield* createInterface({ input: unpacked, crlfDelay: Infinity }); } catch (error) { failed = error; } finally { unpacked.destroy(); }
  const problem = (await done) ?? failed;
  if (problem) throw problem;
}

type Uploads = Map<string, { name: string; size: number }>;
/** What the database in a backup says about the uploaded files. */
async function uploadsIn(name: string, manifest: Manifest, key: RestoreKey | null): Promise<Uploads> {
  const uploads: Uploads = new Map();
  if ('files' in manifest.tables) for await (const line of linesOf(name, 'files', manifest, key)) { const file = JSON.parse(line) as { id: string; name: string; size: number }; uploads.set(file.id, { name: file.name, size: Number(file.size) }); }
  return uploads;
}
const lostFile = (id: string, uploads: Uploads): LostFile => ({ id, name: uploads.get(id)?.name ?? id });

/** Whether a file is gone or damaged. Anything else that goes wrong, such as a full disk, says nothing about the file. */
const isDamage = (error: unknown) => { const { code, syscall } = error as NodeJS.ErrnoException; return code === 'ENOENT' || code === 'EIO' || syscall === undefined; };
/** Reads all of a file. Null when that is not possible, because it is gone or damaged. */
async function readThrough(file: string, change?: ReturnType<typeof decrypt>): Promise<{ size: number; hash: string } | null> {
  const hash = createHash('sha256');
  let size = 0;
  const sink = async (source: AsyncIterable<Buffer>) => { for await (const chunk of source) { hash.update(chunk); size += chunk.length; } };
  try { if (change) await pipeline(createReadStream(file), change, sink); else await pipeline(createReadStream(file), sink); } catch (error) {
    if (isDamage(error)) return null;
    throw error;
  }
  return { size, hash: hash.digest('hex') };
}
const opened = (id: string, manifest: Manifest, key: RestoreKey | null) => (manifest.key ? decrypt(key!, nameOfFile(id)) : undefined);

/** Opens everything in a backup without changing anything, to know that the key fits and what is not whole. */
export async function checkBackup(name: string, key: RestoreKey | null = null): Promise<BackupInfo & { lost: LostFile[] }> {
  const manifest = await openBackup(name, key);
  for (const [table, expected] of Object.entries(manifest.tables)) {
    let count = 0;
    for await (const line of linesOf(name, table, manifest, key)) { JSON.parse(line); count++; }
    if (count !== expected) throw new Error(`The table ${table} is damaged in this backup: ${count} of ${expected} rows.`);
  }
  const uploads = await uploadsIn(name, manifest, key);
  const lost = manifest.missingFiles.map((id) => lostFile(id, uploads));
  for (const id of manifest.files) {
    const found = await readThrough(inPool(id, manifest.key), opened(id, manifest, key));
    if (!found || found.size !== (uploads.get(id)?.size ?? found.size)) lost.push(lostFile(id, uploads));
  }
  return { ...describe(name, manifest), lost };
}

/** Puts the uploaded files of a backup where they belong. They never change, so one that differs from its backup is damaged. */
async function restoreFiles(name: string, manifest: Manifest, key: RestoreKey | null): Promise<{ repaired: number; lost: LostFile[] }> {
  const uploads = await uploadsIn(name, manifest, key);
  const lost: LostFile[] = [];
  let repaired = 0;
  for (const id of manifest.files) {
    const [from, to] = [inPool(id, manifest.key), storedPath(id)];
    const size = uploads.get(id)?.size;
    const isWhole = (found: { size: number } | null) => found !== null && (size === undefined || found.size === size);
    if (await sizeAt(to) !== null) {
      const [here, there] = [await readThrough(to), await readThrough(from, opened(id, manifest, key))];
      if (here && here.hash === there?.hash) { if (!isWhole(here)) lost.push(lostFile(id, uploads)); continue; }
      if (!isWhole(there)) {
        // The one that is here is the better one, even if it is not whole either.
        if (!isWhole(here)) lost.push(lostFile(id, uploads));
        continue;
      }
      repaired++;
    }
    try { await copyWhole(from, to, opened(id, manifest, key)); } catch (error) {
      if (!isDamage(error)) throw error;
      lost.push(lostFile(id, uploads));
      continue;
    }
    if (!isWhole({ size: await sizeAt(to) ?? 0 })) lost.push(lostFile(id, uploads));
  }
  for (const id of manifest.missingFiles) if (await sizeAt(storedPath(id)) === null) lost.push(lostFile(id, uploads));
  return { repaired, lost };
}

/** Puts a backup in place of what is in the database now. Either all of the database arrives or nothing changes. */
export async function restore(pool: pg.Pool, name: string, { replace = false, key = null }: { replace?: boolean; key?: RestoreKey | null } = {}): Promise<Manifest & { repaired: number; lost: LostFile[] }> {
  const manifest = await openBackup(name, key);
  const applied = await appliedMigrations(pool);
  const used = applied.length > 0 && (await pool.query('SELECT 1 FROM users LIMIT 1')).rowCount;
  if (used && !replace) throw new Error('This NotedEh is in use. Add --replace to put the backup in place of everything in it.');
  // First the files. Nothing whole is replaced, so nothing is lost if what follows fails.
  const files = await restoreFiles(name, manifest, key);
  await transaction(pool, async (client) => {
    await requireStopped(client);
    await client.query('DROP SCHEMA public CASCADE');
    await client.query('CREATE SCHEMA public');
    // The tables as they were when the backup was made, then the updates since.
    await applyMigrations(client, manifest.migrations);
    const { rows: links } = await client.query<{ table: string; name: string }>(`SELECT conrelid::regclass::text AS table, conname AS name FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`);
    for (const link of links) await client.query(`ALTER TABLE ${link.table} ALTER CONSTRAINT ${quote(link.name)} DEFERRABLE INITIALLY DEFERRED`);
    const tables = await tablesOf(client);
    for (const [table, expected] of Object.entries(manifest.tables)) {
      const columns = tables.get(table);
      if (!columns) throw new Error(`The backup holds a table that NotedEh does not know: ${table}`);
      const list = columns.map(quote).join(', ');
      let batch: string[] = [];
      let size = 0;
      let count = 0;
      const save = async () => {
        if (batch.length === 0) return;
        const { rowCount } = await client.query(`INSERT INTO ${quote(table)} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${quote(table)}, $1::jsonb)`, [`[${batch.join(',')}]`]);
        count += rowCount ?? 0;
        batch = [];
        size = 0;
      };
      for await (const line of linesOf(name, table, manifest, key)) {
        batch.push(line);
        size += line.length;
        if (size > 4_000_000 || batch.length >= 500) await save();
      }
      await save();
      if (count !== expected) throw new Error(`The table ${table} is damaged in this backup: ${count} of ${expected} rows.`);
    }
    // Columns that count by themselves go on after the highest number that came back.
    const { rows: counters } = await client.query<{ table: string; column: string }>(`SELECT table_name AS table, column_name AS column FROM information_schema.columns WHERE table_schema = 'public' AND is_identity = 'YES'`);
    for (const { table, column } of counters) await client.query(`SELECT setval(pg_get_serial_sequence($1, $2), coalesce(max(${quote(column)}), 0) + 1, false) FROM ${quote(table)}`, [quote(table), column]);
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    for (const link of links) await client.query(`ALTER TABLE ${link.table} ALTER CONSTRAINT ${quote(link.name)} NOT DEFERRABLE`);
    await applyMigrations(client);
  });
  return { ...manifest, ...files };
}

export type BackupStatus = { encrypting: boolean; hours: number; keep: number; folder: string; last: BackupInfo | null; error: string | null };
let failure: string | null = null;
export const backupStatus = async (): Promise<BackupStatus> => ({ encrypting: config.backupKey !== null, hours: settings.backupHours, keep: settings.backupKeep, folder: config.backupDir, last: (await listBackups().catch(() => []))[0] ?? null, error: failure });

export async function tryBackup(pool: pg.Pool, reason = ''): Promise<void> {
  try {
    const { name } = await backup(pool, reason);
    failure = null;
    console.log(`Made the backup ${name}`);
  } catch (error) {
    failure = (error as Error).message;
    console.error('The backup failed:', error);
  }
}

/** Makes a backup whenever the last one is old enough. Checked often, so that a restart does not skip one. */
export function scheduleBackups(pool: pg.Pool): void {
  const check = async () => {
    // Asked each time, because an admin can change it.
    if (settings.backupHours === 0) return;
    const [last] = await listBackups();
    if (!last || Date.now() - Date.parse(last.createdAt) >= settings.backupHours * 3_600_000) await tryBackup(pool);
  };
  const run = () => { check().catch((error) => { failure = (error as Error).message; console.error('Could not check the backups:', error); }); };
  setTimeout(run, 60_000).unref();
  setInterval(run, 15 * 60_000).unref();
}

/**
 * Before an update changes the tables of an app that is in use. Without that backup there would be no way back, so then it
 * does not start. BACKUP_HOURS=0 is the way around, also when an admin set another time in the app.
 */
export async function backupBeforeUpdate(pool: pg.Pool): Promise<void> {
  if (settings.backupHours === 0 || config.backupHours === 0) return;
  const applied = new Set(await appliedMigrations(pool));
  if (applied.size === 0 || (await migrationFiles()).every((name) => applied.has(name))) return;
  const before = new Set((await listBackups()).map((info) => info.name));
  await tryBackup(pool, 'before-update');
  // Cleaning up older ones can fail as well, and that is no reason to stop.
  if (failure === null || (await listBackups()).some((info) => !before.has(info.name))) return;
  throw new Error(`NotedEh was not updated, because the backup before it failed: ${failure}
Nothing in the database has changed. Make sure that NotedEh can write to the backup folder (${config.backupDir}) and that its disk is not full, and start it again.
To update without a backup, set BACKUP_HOURS=0 in .env, start it, and take that out again afterwards.`);
}

/** Tells a restore that NotedEh is running. Waits while one is going on. Returns what ends it. */
export async function markRunning(pool: pg.Pool): Promise<() => void> {
  let client: pg.PoolClient | null = null;
  let over = false;
  const hold = async () => {
    const next = await pool.connect();
    next.once('error', () => {
      // The database went away, and the mark with it.
      client = null;
      next.release(true);
      const again = () => { if (!over) hold().catch(() => { setTimeout(again, 5000).unref(); }); };
      setTimeout(again, 1000).unref();
    });
    try {
      await next.query('SELECT pg_advisory_lock_shared($1)', [LOCK_RUNNING]);
    } catch (error) {
      next.release(true);
      throw error;
    }
    client = next;
  };
  await hold();
  return () => { over = true; client?.release(true); client = null; };
}
