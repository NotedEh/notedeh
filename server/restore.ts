// Lists the backups, or puts one back. NotedEh must not be running:
//   docker compose stop app
//   docker compose run --rm app node server/restore.ts                              lists them
//   docker compose run --rm app node server/restore.ts 2026-12-26-0412 --replace    puts one back
//   docker compose start app
// An encrypted one asks for the restore key. To only see whether a backup opens, also while NotedEh runs:
//   docker compose exec app node server/restore.ts 2026-12-26-0412 --check
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { readRestoreKey, type RestoreKey } from './backup-key.ts';
import { backup, checkBackup, listBackups, manifestOf, requireStopped, restore, type LostFile } from './backup.ts';
import { config } from './config.ts';
import { appliedMigrations, createPool, waitForDatabase } from './db.ts';
import { loadSettings } from './settings.ts';

const name = process.argv[2];
const replace = process.argv.includes('--replace');
if (!name) {
  const list = await listBackups();
  console.log(list.length === 0 ? `There are no backups in ${config.backupDir}.` : `Backups in ${config.backupDir}:\n`);
  for (const info of list) console.log(`  ${info.name.padEnd(34)} ${(info.bytes / 1024 / 1024).toFixed(1).padStart(9)} MB, ${info.files} uploaded file${info.files === 1 ? '' : 's'}${info.encrypted ? ', encrypted' : ''}`);
  process.exit(0);
}

/** Asked for rather than given in the command, which the shell would keep in its history. */
async function askKey(): Promise<RestoreKey> {
  process.stdout.write('Restore key: ');
  const quiet = new Writable({ write: (_chunk, _encoding, done) => done() });
  const input = createInterface({ input: process.stdin, output: quiet, terminal: process.stdin.isTTY });
  input.on('SIGINT', () => process.exit(130));
  const text = await new Promise<string>((resolve) => { input.once('line', resolve); input.once('close', () => resolve('')); });
  input.close();
  process.stdout.write('\n');
  return readRestoreKey(text);
}

const say = (lost: LostFile[]) => [
  lost.length === 1 ? '1 uploaded file is missing or damaged in it:' : `${lost.length} uploaded files are missing or damaged in it:`,
  ...lost.slice(0, 20).map((file) => `  ${file.name}`), ...(lost.length > 20 ? [`  and ${lost.length - 20} more`] : []),
].join('\n');

let key: RestoreKey | null = null;
try {
  if ((await manifestOf(name)).key) key = await askKey();
  if (process.argv.includes('--check')) {
    const { files, lost } = await checkBackup(name, key);
    if (lost.length === 0) console.log(`The backup ${name} is whole${key ? ', and this key opens it' : ''}. It has ${files} uploaded file${files === 1 ? '' : 's'}.`);
    else console.error(`The backup ${name} is not whole. Its database is fine${key ? ', and this key opens it' : ''}, but ${say(lost)}`);
    process.exit(lost.length === 0 ? 0 : 1);
  }
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
const pool = createPool(config.databaseUrl);
await waitForDatabase(pool);
try {
  await requireStopped(pool);
  await loadSettings(pool);
  // A restore can be a mistake too.
  if (replace && (await appliedMigrations(pool)).length > 0) console.log(`Saved what was there as ${(await backup(pool, 'before-restore', name)).name}`);
  const { createdAt, repaired, lost } = await restore(pool, name, { replace, key });
  console.log(`Restored the backup from ${createdAt}. Everyone has to sign in again.`);
  if (repaired > 0) console.log(`${repaired} uploaded file${repaired === 1 ? ' was' : 's were'} damaged here, and ${repaired === 1 ? 'is' : 'are'} whole again.`);
  if (lost.length > 0) console.error(`The pages are back, but not every file. This backup is not whole, and NotedEh does not have them either: ${say(lost)}`);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
await pool.end();
