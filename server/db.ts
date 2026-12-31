import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { config } from './config.ts';

export type Queryable = pg.Pool | pg.PoolClient;

// Keys for pg_advisory_xact_lock: one per thing that must happen one at a time.
export const LOCK_MIGRATE = 71001;
export const LOCK_PAGE_TREE = 71002;
export const LOCK_ACCOUNTS = 71003;
/** Shared by every running server. Restoring a backup needs it alone. */
export const LOCK_RUNNING = 71004;
export const LOCK_BACKUP = 71005;

export function createPool(to: string | pg.PoolConfig): pg.Pool {
  const pool = new pg.Pool({ ...(typeof to === 'string' ? { connectionString: to } : to), max: config.demo ? 6 : 10 });
  // An idle connection that drops must not take the whole process down.
  pool.on('error', (error) => console.error('Database connection lost:', error.message));
  return pool;
}

export async function transaction<T>(pool: pg.Pool, run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => { broken = true; });
    throw error;
  } finally {
    client.release(broken);
  }
}

export async function waitForDatabase(pool: pg.Pool, attempts = 30): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (error) {
      if (attempt >= attempts) throw error;
      console.log(`Waiting for the database (${(error as Error).message || 'no answer yet'})`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

const MIGRATIONS = path.join(import.meta.dirname, 'migrations');
export const migrationFiles = async () => (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql')).sort();

/** The updates a database had, oldest first. Empty for one that was never used. */
export async function appliedMigrations(db: Queryable): Promise<string[]> {
  const { rows: [{ known }] } = await db.query<{ known: boolean }>(`SELECT to_regclass('migrations') IS NOT NULL AS known`);
  return known ? (await db.query<{ name: string }>('SELECT name FROM migrations ORDER BY name')).rows.map((row) => row.name) : [];
}

export const migrate = (pool: pg.Pool) => transaction(pool, (client) => applyMigrations(client));

/** Brings the database up to date, or only as far as `files` say. */
export async function applyMigrations(client: pg.PoolClient, files?: string[]): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_MIGRATE]);
  await client.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set(await appliedMigrations(client));
  for (const name of files ?? await migrationFiles()) {
    if (done.has(name)) continue;
    await client.query(await readFile(path.join(MIGRATIONS, name), 'utf8'));
    await client.query('INSERT INTO migrations (name) VALUES ($1)', [name]);
    console.log(`Applied migration ${name}`);
  }
}

/** Postgres cannot hold NUL, which pasted text sometimes contains. */
export const jsonOf = (value: unknown): string => JSON.stringify(value, (_key, part) => (typeof part === 'string' ? part.replaceAll('\0', '') : part));
