import type pg from 'pg';
import { scheduleForgetting } from './activity.ts';
import { address } from './address.ts';
import { createApp } from './app.ts';
import { backupBeforeUpdate, markRunning, scheduleBackups } from './backup.ts';
import { config } from './config.ts';
import { dailyPool } from './db-account.ts';
import { createPool, migrate, waitForDatabase } from './db.ts';
import { scheduleEnds } from './guests.ts';
import { schedulePersonal } from './personal.ts';
import { scheduleOutside } from './outside.ts';
import { loadSettings } from './settings.ts';

let stopped = () => {};
/** Brings the database up to date, and gives back the account for everything after that. */
async function openDatabase(): Promise<pg.Pool> {
  const owner = createPool(config.databaseUrl);
  // The door of the demo did all of this already, and the account of a copy may not do it.
  if (config.demo) return owner;
  await waitForDatabase(owner);
  stopped = await markRunning(owner);
  await loadSettings(owner);
  try { await backupBeforeUpdate(owner); } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  await migrate(owner);
  const pool = await dailyPool(owner);
  if (pool !== owner) {
    // First the new mark and then the old one goes, so that nobody can start a restore in between.
    const before = stopped;
    stopped = await markRunning(pool);
    before();
    await owner.end();
  }
  return pool;
}
const pool = await openDatabase();
const { server, realtime } = await createApp(pool);
server.listen(config.demo?.socket || config.port, () => console.log(`NotedEh is running at ${address.url}`));
if (!config.demo) scheduleBackups(pool);
scheduleForgetting(pool);
schedulePersonal(pool, realtime);
scheduleEnds(pool, realtime);
scheduleOutside(pool);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close();
    server.closeIdleConnections();
    realtime.close().then(() => { stopped(); return pool.end(); }).catch((error) => console.error('Could not save everything:', error)).finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
