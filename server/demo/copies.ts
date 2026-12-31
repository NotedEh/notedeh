// The copies of the sample workspace that visitors get. Each one is a NotedEh of its own: its own database, database account, folder and
// process, so that nothing one visitor does can reach another. When a copy ends, all of it is deleted.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type pg from 'pg';
import { newToken } from '../passwords.ts';
import { KEY_HEADER } from './mode.ts';

export type Limits = {
  /** How many copies there can be at once, together and for one internet address. */
  copies: number; perAddress: number;
  /** Minutes without use, and hours in any case, after which a copy ends. 0 means never. */
  idleMinutes: number; hours: number;
  /** What a copy may take up, in the database and as files. */
  copyMb: number;
};
export type Copy = {
  id: string;
  /** Tells apart the browser of the visitor, and who got the link from them. */
  secret: string; invite: string;
  key: string; socket: string; agent: http.Agent; from: string; until: number | null; usedAt: number; /** Someone really came in. Programs that only press the button do not. */ entered: boolean; madeAt: number; open: Set<Duplex>; process: ChildProcess; ended: boolean;
};

const APP = path.join(import.meta.dirname, '..', '..');
const HEAP_MB = 192;
/** For a file or an import. */
export const MOST_MB = 2;
const START_MS = 20_000;
const SWEEP_MS = 30_000;
const HANGS_MS = 20_000;
const EMPTY_MS = 3 * 60_000;
const MB = 1024 * 1024;
const today = () => new Date().toDateString();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Copies {
  readonly limits: Limits;
  private readonly db: pg.Pool;
  private readonly databaseUrl: string;
  private readonly folder: string;
  private readonly publicUrl: string;
  private readonly webDir: string;
  private readonly live = new Map<string, Copy>();
  /** Being made right now. They count, or many visitors at once would get past the limit. */
  private starting: string[] = [];
  private prefix = '';
  private filledOn = '';
  private filling: Promise<void> | null = null;
  private line: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;

  constructor(db: pg.Pool, { databaseUrl, folder, publicUrl, webDir, limits }: { databaseUrl: string; folder: string; publicUrl: string; webDir: string; limits: Limits }) {
    [this.db, this.databaseUrl, this.folder, this.publicUrl, this.webDir, this.limits] = [db, databaseUrl, folder, publicUrl, webDir, limits];
  }

  get count(): number { return this.live.size + this.starting.length; }
  countFrom(address: string): number { return [...this.live.values()].filter((copy) => copy.from === address).length + this.starting.filter((from) => from === address).length; }
  get(id: string): Copy | undefined { return this.live.get(id); }

  /** Clears away what an earlier run left. Also when the demo is closed: what visitors wrote does not stay longer than they were told. */
  async clear(): Promise<void> {
    const { rows: [{ name }] } = await this.db.query<{ name: string }>('SELECT current_database() AS name');
    // Only names that start with the database of the door itself. There may be other databases next to it.
    this.prefix = `${name.replace(/[^a-z0-9_]/gi, '_').slice(0, 30)}_demo_`;
    const like = `${this.prefix.replaceAll('_', '\\_')}%`;
    const { rows: databases } = await this.db.query<{ name: string }>('SELECT datname AS name FROM pg_database WHERE datname LIKE $1', [like]);
    for (const { name: left } of databases) await this.db.query(`DROP DATABASE IF EXISTS "${left}" WITH (FORCE)`);
    const { rows: roles } = await this.db.query<{ name: string }>('SELECT rolname AS name FROM pg_roles WHERE rolname LIKE $1', [like]);
    for (const { name: left } of roles) await this.db.query(`DROP ROLE IF EXISTS "${left}"`);
    await rm(this.folder, { recursive: true, force: true });
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    await this.db.query(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`);
  }

  /** Makes the workspace that the copies are made from. */
  async prepare(): Promise<void> {
    await this.db.query(`CREATE ROLE "${this.prefix}copy" NOLOGIN`);
    await this.fill();
    this.timer = setInterval(() => { void this.sweep(); }, SWEEP_MS);
  }

  /** The dates in the sample count from today, so it is made again every day. */
  private async fill(): Promise<void> {
    const day = today();
    const [next, current] = [`${this.prefix}next`, `${this.prefix}sample`];
    await this.db.query(`DROP DATABASE IF EXISTS "${next}" WITH (FORCE)`);
    await rm(path.join(this.folder, 'next'), { recursive: true, force: true });
    await this.db.query(`CREATE DATABASE "${next}"`);
    // Otherwise a copy could change what everyone after it gets.
    await this.db.query(`REVOKE ALL ON DATABASE "${next}" FROM PUBLIC`);
    const address = new URL(this.databaseUrl);
    address.pathname = `/${next}`;
    const child = spawn(process.execPath, [path.join(APP, 'server/demo/fill.ts')], {
      cwd: APP, stdio: ['ignore', 'ignore', 'inherit'],
      env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV, DEMO_FILL: '1', DATABASE_URL: address.href, DATA_DIR: path.join(this.folder, 'next'), WEB_DIR: this.webDir, PUBLIC_URL: this.publicUrl, LINK_PREVIEWS: 'off' },
    });
    const code = await new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); });
    if (code !== 0) throw new Error('The sample workspace could not be made.');
    await this.inside(next, async (run) => {
      await run('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
      await run(`GRANT USAGE ON SCHEMA public TO "${this.prefix}copy"`);
      await run(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${this.prefix}copy"`);
      await run(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${this.prefix}copy"`);
      await run(`REVOKE INSERT, UPDATE, DELETE ON migrations FROM "${this.prefix}copy"`);
    });
    // Nobody may be making a copy while the old one is replaced.
    await this.inLine(async () => {
      await this.db.query(`DROP DATABASE IF EXISTS "${current}" WITH (FORCE)`);
      await this.db.query(`ALTER DATABASE "${next}" RENAME TO "${current}"`);
      await rm(path.join(this.folder, 'sample'), { recursive: true, force: true });
      await rename(path.join(this.folder, 'next'), path.join(this.folder, 'sample'));
      this.filledOn = day;
    });
  }

  private async inside(database: string, work: (run: (sql: string) => Promise<unknown>) => Promise<void>): Promise<void> {
    const { default: { Client } } = await import('pg');
    const address = new URL(this.databaseUrl);
    address.pathname = `/${database}`;
    const client = new Client({ connectionString: address.href });
    await client.connect();
    try { await work((sql) => client.query(sql)); } finally { await client.end(); }
  }

  private inLine<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.line.then(work);
    this.line = turn.catch(() => {});
    return turn;
  }

  /** Makes a copy for someone. Whoever calls this looked at the limits first. */
  async start(from: string): Promise<Copy> {
    if (this.filledOn !== today()) this.filling ??= this.fill().catch((error) => console.error('Yesterday’s sample workspace stays in use:', error)).finally(() => { this.filling = null; });
    this.starting.push(from);
    const id = randomBytes(8).toString('hex');
    const name = this.prefix + id;
    const folder = path.join(this.folder, id);
    let child: ChildProcess | undefined;
    try {
      const password = newToken();
      await this.inLine(async () => {
        // It can change what is in its own tables, and nothing else. No statement of it runs for long, and none can fill the disk.
        await this.db.query(`CREATE ROLE "${name}" LOGIN PASSWORD '${password}' CONNECTION LIMIT 8 IN ROLE "${this.prefix}copy"`);
        await this.db.query(`ALTER ROLE "${name}" SET statement_timeout = '15s'`);
        await this.db.query(`ALTER ROLE "${name}" SET temp_file_limit = '100MB'`).catch(() => { /* only a superuser may set this one */ });
        await this.db.query(`CREATE DATABASE "${name}" TEMPLATE "${this.prefix}sample"`);
        await this.db.query(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`);
        await this.db.query(`GRANT CONNECT ON DATABASE "${name}" TO "${name}"`);
        await cp(path.join(this.folder, 'sample'), folder, { recursive: true });
      });
      const [secret, invite, key] = [newToken(), newToken(), newToken()];
      const socket = path.join(folder, 's');
      const until = this.limits.hours > 0 ? Date.now() + this.limits.hours * 3600_000 : null;
      const address = new URL(this.databaseUrl);
      [address.username, address.password, address.pathname] = [name, password, `/${name}`];
      // Not the environment of the door: the password of the whole database is in there. And only its own folder, no other programs.
      child = spawn(process.execPath, [
        '--permission', `--allow-fs-read=${APP}/*`, `--allow-fs-read=${this.webDir}/*`, `--allow-fs-read=${folder}/*`, `--allow-fs-write=${folder}/*`,
        ...(process.allowedNodeEnvironmentFlags.has('--allow-net') ? ['--allow-net'] : []), `--max-old-space-size=${HEAP_MB}`, path.join(APP, 'server/main.ts'),
      ], {
        cwd: APP, stdio: ['ignore', 'ignore', 'inherit'],
        env: {
          PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV, DATABASE_URL: address.href, DATA_DIR: folder, WEB_DIR: this.webDir, PUBLIC_URL: this.publicUrl, LINK_PREVIEWS: 'off', BACKUP_HOURS: '0', MAX_UPLOAD_MB: String(MOST_MB), MAX_IMPORT_MB: String(MOST_MB),
          SESSION_NAME: 'notedeh-demo-person', DEMO_KEY: key, DEMO_ID: id, DEMO_SOCKET: socket, DEMO_UNTIL: until ? new Date(until).toISOString() : '', DEMO_LINK: `${this.publicUrl}/demo/join/${id}.${invite}`,
        },
      });
      const copy: Copy = { id, secret, invite, key, socket, from, until, agent: new http.Agent({ keepAlive: true, maxSockets: 40 }), usedAt: Date.now(), entered: false, madeAt: Date.now(), open: new Set(), process: child, ended: false };
      // The door and the database come first, whatever goes on in a copy.
      try { if (child.pid) os.setPriority(child.pid, 10); } catch { /* then all are equal */ }
      child.once('exit', () => { if (!copy.ended) { console.error(`A copy stopped by itself, so it ends: ${id}`); void this.end(copy); } });
      await this.answers(copy);
      this.live.set(id, copy);
      return copy;
    } catch (error) {
      child?.kill('SIGKILL');
      await this.remove(id);
      throw error;
    } finally { this.starting.splice(this.starting.indexOf(from), 1); }
  }

  private isWell(copy: Copy, patience: number): Promise<boolean> {
    return new Promise((resolve) => {
      const asked = http.get({ socketPath: copy.socket, path: '/api/health', headers: { [KEY_HEADER]: copy.key }, agent: false, timeout: patience }, (answer) => { answer.resume(); resolve(answer.statusCode === 200); });
      asked.on('timeout', () => asked.destroy()).on('error', () => resolve(false));
    });
  }

  /** Waits until NotedEh answers. */
  private async answers(copy: Copy): Promise<void> {
    const until = Date.now() + START_MS;
    for (;;) {
      if (copy.process.exitCode !== null || copy.process.signalCode !== null) throw new Error('A copy could not start.');
      if (await this.isWell(copy, 2000)) return;
      if (Date.now() > until) throw new Error('A copy took too long to start.');
      await pause(25);
    }
  }

  async end(copy: Copy): Promise<void> {
    if (copy.ended) return;
    copy.ended = true;
    this.live.delete(copy.id);
    for (const socket of copy.open) socket.destroy();
    copy.agent.destroy();
    // There is nothing worth saving, so it does not get the time to do that.
    copy.process.kill('SIGKILL');
    await this.remove(copy.id).catch((error) => console.error(`Could not delete everything of a copy that ended: ${copy.id}`, error));
  }

  private async remove(id: string): Promise<void> {
    await this.db.query(`DROP DATABASE IF EXISTS "${this.prefix}${id}" WITH (FORCE)`);
    await this.db.query(`DROP ROLE IF EXISTS "${this.prefix}${id}"`);
    await rm(path.join(this.folder, id), { recursive: true, force: true });
  }

  /** Ends the copies whose time is over, that grew too large, or that hang. */
  async sweep(now = Date.now()): Promise<void> {
    await Promise.all([...this.live.values()].map(async (copy) => {
      const idle = this.limits.idleMinutes > 0 && copy.open.size === 0 && now - copy.usedAt > this.limits.idleMinutes * 60_000;
      const empty = !copy.entered && now - copy.madeAt > EMPTY_MS;
      if ((copy.until !== null && now > copy.until) || idle || empty || await this.size(copy).catch(() => 0) > this.limits.copyMb * MB || !await this.isWell(copy, HANGS_MS)) await this.end(copy);
    }));
  }

  private async size(copy: Copy): Promise<number> {
    const { rows: [{ bytes }] } = await this.db.query<{ bytes: number }>('SELECT pg_database_size($1)::float8 AS bytes', [this.prefix + copy.id]);
    let files = 0;
    const folder = path.join(this.folder, copy.id);
    for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) if (entry.isFile()) files += (await stat(path.join(entry.parentPath, entry.name)).catch(() => ({ size: 0 }))).size;
    return bytes + files;
  }

  /** Stops at once. What is left of the copies is cleared away at the next start, or here when there is time. */
  async close({ clean = false } = {}): Promise<void> {
    clearInterval(this.timer);
    await this.filling;
    const all = [...this.live.values()];
    if (clean) {
      await Promise.all(all.map((copy) => this.end(copy)));
      for (const name of ['sample', 'next']) await this.db.query(`DROP DATABASE IF EXISTS "${this.prefix}${name}" WITH (FORCE)`);
      await this.db.query(`DROP ROLE IF EXISTS "${this.prefix}copy"`);
      await rm(this.folder, { recursive: true, force: true });
    } else for (const copy of all) { copy.ended = true; copy.process.kill('SIGKILL'); }
  }
}
