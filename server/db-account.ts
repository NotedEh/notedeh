// The account that the app uses from day to day. It can read and change what is in the tables, and nothing else: not the tables
// themselves, not other accounts, and no files or programs on the machine of the database. The one in DATABASE_URL can do all
// of that. It is only used to bring the database up to date when NotedEh starts, and by restore.ts, which replaces everything.
import { createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { createPool, LOCK_MIGRATE, transaction, type Queryable } from './db.ts';

type Role = { limited: boolean; attributes: boolean };
/** Something else changed the same account at the same moment, such as a second NotedEh in the same Postgres. */
const BUSY = new Set(['XX000', '23505', '42710']);
const codeOf = (error: unknown) => (error as { code?: string }).code ?? '';

const roleOf = async (db: Queryable, name: string): Promise<Role | undefined> => (await db.query<Role>(
  `SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AS attributes,
     NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid) AS limited
   FROM pg_roles r WHERE rolname = $1`, [name])).rows[0];

/** Runs a statement that takes no parameters, with names (%I) and texts (%L) filled in by Postgres. */
async function run(db: Queryable, statement: string, ...values: string[]): Promise<void> {
  const { rows: [{ text }] } = await db.query<{ text: string }>(`SELECT format($1, VARIADIC $2::text[]) AS text`, [statement, values]);
  await db.query(text);
}

async function allow(owner: pg.Pool, name: string): Promise<void> {
  await transaction(owner, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [LOCK_MIGRATE]);
    const { rows: [{ database }] } = await db.query<{ database: string }>('SELECT current_database() AS database');
    await run(db, 'GRANT CONNECT ON DATABASE %I TO %I', database, name);
    // Databases from before Postgres 15 let every account make tables.
    await db.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await run(db, 'GRANT USAGE ON SCHEMA public TO %I', name);
    await run(db, 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', name);
    await run(db, 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', name);
    // With these, an update could be made to run again or not at all.
    await run(db, 'REVOKE INSERT, UPDATE, DELETE ON migrations FROM %I', name);
  });
}

/**
 * Connects with an account that can do no more than the app needs, and makes it when it is not there yet. The tables have
 * to be up to date. Gives back `owner` when that is not possible, because an app without this extra layer is better than none.
 */
export async function dailyPool(owner: pg.Pool): Promise<pg.Pool> {
  let pool: pg.Pool | undefined;
  try {
    const { rows: [me] } = await owner.query<{ name: string; may: boolean }>('SELECT rolname AS name, rolsuper OR rolcreaterole AS may FROM pg_roles WHERE rolname = current_user');
    if (!me.may) {
      console.log(`The database account ${me.name} cannot make other accounts, so NotedEh uses it for everything.`);
      return owner;
    }
    const name = `${me.name.slice(0, 59)}_app`;
    const client = await owner.connect();
    const { host, port, database, ssl, password: own } = client as pg.Client & { password?: unknown };
    client.release();
    // Made from the password in DATABASE_URL, so there is nothing more to store, and a second NotedEh arrives at the same one.
    const password = typeof own === 'string' && own ? createHmac('sha256', own).update(`NotedEh, database account ${name}`).digest('hex') : randomBytes(32).toString('hex');
    for (let attempt = 1; ; attempt++) {
      try {
        const role = await roleOf(owner, name);
        if (role && !(role.limited && role.attributes)) throw new Error(`there is an account ${name} that can do more than NotedEh needs`);
        if (!role) await run(owner, 'CREATE ROLE %I LOGIN NOINHERIT PASSWORD %L', name, password);
        await allow(owner, name);
        pool ??= createPool({ host, port, database, ssl, user: name, password });
        await pool.query('SELECT 1');
        return pool;
      } catch (error) {
        if (attempt >= 10) throw error;
        // The password in DATABASE_URL is another one now.
        if (codeOf(error) === '28P01') await run(owner, 'ALTER ROLE %I LOGIN PASSWORD %L', name, password).catch((problem) => { if (!BUSY.has(codeOf(problem))) throw problem; });
        else if (!BUSY.has(codeOf(error))) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
      }
    }
  } catch (error) {
    console.error(`NotedEh could not switch to a database account with fewer rights, and goes on with the one in DATABASE_URL: ${(error as Error).message}`);
    await pool?.end().catch(() => {});
    return owner;
  }
}
