// The account that the app uses in the database, for new and for existing installations.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://noteit:noteit@localhost:5432/noteit';
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');

// Accounts belong to all of Postgres, so this one has an owner of its own.
const mark = `noteit_test_${process.pid}`;
const at = (user: string, password: string) => { const to = new URL(url); Object.assign(to, { username: user, password, pathname: `/${mark}` }); return to.href; };
const root = new pg.Client({ connectionString: url });
let owner: pg.Pool;
let pool: pg.Pool;
/** What the server says while it starts. */
const said = async (run: () => Promise<pg.Pool>): Promise<{ pool: pg.Pool; words: string }> => {
  const [log, error] = [console.log, console.error];
  let words = '';
  console.log = console.error = (line: string) => { words += `${line}\n`; };
  try { return { pool: await run(), words }; } finally { [console.log, console.error] = [log, error]; }
};
const userOf = async (db: pg.Pool) => (await db.query<{ name: string }>('SELECT current_user::text AS name')).rows[0].name;

before(async () => {
  await root.connect();
  await root.query(`CREATE ROLE ${mark} LOGIN SUPERUSER PASSWORD 'first'`);
  await root.query(`CREATE DATABASE ${mark} OWNER ${mark}`);
  owner = createPool(at(mark, 'first'));
  await migrate(owner);
  pool = await dailyPool(owner);
});
after(async () => {
  await pool?.end();
  await owner?.end();
  await root.query(`DROP DATABASE IF EXISTS ${mark} WITH (FORCE)`);
  for (const name of [`${mark}_app`, `${mark}_plain`, mark]) await root.query(`DROP ROLE IF EXISTS ${name}`);
  await root.end();
});

test('the app can use every table, and nothing beyond them', async () => {
  assert.equal(await userOf(pool), `${mark}_app`);
  const tables = async (db: pg.Pool) => (await db.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`)).rows;
  // A backup only has the tables that its account can see.
  assert.deepEqual(await tables(pool), await tables(owner));
  await pool.query(`INSERT INTO users (name, email, role) VALUES ('Ada', 'ada@example.com', 'super')`);
  await pool.query(`INSERT INTO activity (kind) VALUES ('joined')`);
  await pool.query(`DELETE FROM users`);

  for (const attack of [
    'CREATE TABLE extra (a int)', 'DROP TABLE users', 'ALTER TABLE users ADD COLUMN extra text', 'TRUNCATE users', 'DROP SCHEMA public CASCADE',
    'CREATE FUNCTION public.extra() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', "CREATE OR REPLACE FUNCTION keep_code() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$",
    "COPY users TO PROGRAM 'cat'", "COPY users FROM PROGRAM 'id'", "COPY users TO '/tmp/users'", "SELECT pg_read_file('/etc/passwd')", 'CREATE EXTENSION dblink', 'ALTER SYSTEM SET log_statement = \'none\'',
    'CREATE ROLE other', `ALTER ROLE ${mark}_app SUPERUSER`, `ALTER ROLE ${mark} PASSWORD 'x'`, `SET ROLE ${mark}`, `SET SESSION AUTHORIZATION ${mark}`, `GRANT ${mark} TO ${mark}_app`, 'SELECT rolpassword FROM pg_authid',
    'DELETE FROM migrations', "INSERT INTO migrations (name) VALUES ('999_none.sql')", 'CREATE DATABASE other', 'SET session_replication_role = replica',
  ]) await assert.rejects(pool.query(attack), (error: { code?: string }) => { assert.equal(error.code, '42501', `${attack}: ${error.code} ${(error as Error).message}`); return true; });
});

test('starting again changes nothing, and tables from an update are open to it', async () => {
  await owner.query('CREATE TABLE later (a int GENERATED ALWAYS AS IDENTITY, b int)');
  await assert.rejects(pool.query('SELECT * FROM later'), { code: '42501' });
  const [one, two] = await Promise.all([dailyPool(owner), dailyPool(owner)]);
  // The first one still runs, for example while a new container starts.
  for (const db of [one, two, pool]) await db.query('INSERT INTO later (b) VALUES (1)');
  await one.end();
  await two.end();
  await owner.query('DROP TABLE later');
});

test('another password for the first account needs no other step', async () => {
  await root.query(`ALTER ROLE ${mark} PASSWORD 'second'`);
  const other = createPool(at(mark, 'second'));
  const next = await dailyPool(other);
  assert.equal(await userOf(next), `${mark}_app`);
  await next.end();
  await other.end();
});

test('when it does not work, NotedEh goes on with the account it has, and says so', async () => {
  await root.query(`ALTER ROLE ${mark}_app CREATEDB`);
  const strong = await said(() => dailyPool(owner));
  assert.equal(strong.pool, owner);
  assert.match(strong.words, /could not switch.*can do more/);
  await root.query(`ALTER ROLE ${mark}_app NOCREATEDB`);

  await root.query(`CREATE ROLE ${mark}_plain LOGIN PASSWORD 'plain'`);
  const plain = createPool(at(`${mark}_plain`, 'plain'));
  const kept = await said(() => dailyPool(plain));
  assert.equal(kept.pool, plain);
  assert.match(kept.words, /cannot make other accounts/);
  await plain.end();
});
