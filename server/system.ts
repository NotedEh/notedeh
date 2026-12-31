// What an admin wants to know when something is wrong, or before an update.
import { readFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import type pg from 'pg';
import { config } from './config.ts';
import type { Router } from './http.ts';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const startedAt = new Date().toISOString();

export function addSystemRoutes(router: Router, pool: pg.Pool): void {
  /** Everyone sees the version, which is part of the page. This is only for admins. */
  router.add('GET', '/api/system', 'system', async () => {
    const { rows: [database] } = await pool.query<{ postgres: string; databaseBytes: number; files: number; fileBytes: number; people: number; limited: boolean }>(
      `SELECT current_setting('server_version') AS postgres, pg_database_size(current_database())::float8 AS "databaseBytes",
              (SELECT count(*)::int FROM files) AS files, (SELECT coalesce(sum(size), 0)::float8 FROM files) AS "fileBytes",
              (SELECT count(*)::int FROM users WHERE disabled_at IS NULL) AS people,
              -- Whether db-account.ts got its way.
              (SELECT NOT rolsuper FROM pg_roles WHERE rolname = current_user) AS limited`,
    );
    // Not every kind of network drive can say it.
    const disk = await statfs(config.dataDir).catch(() => null);
    return { version, startedAt, node: process.versions.node, platform: `${process.platform} ${process.arch}`, memoryBytes: process.memoryUsage.rss(), freeBytes: disk && disk.bavail * disk.bsize, ...database };
  });
}
