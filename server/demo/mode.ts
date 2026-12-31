// NotedEh as a demo: a copy of the sample workspace that strangers get to try. Here is what such a copy may not do. It holds for
// everyone in it, also for its Super Admin, because the visitor is one.
import type pg from 'pg';
import { startSession } from '../accounts.ts';
import { config } from '../config.ts';
import { OFF } from './inside.ts';
import { HttpError, readJson, uuid, type Context, type Router } from '../http.ts';

/** Goes with every request that the door hands on, so that nobody gets in past it. Never sent to a browser. */
export const KEY_HEADER = 'x-notedeh-demo';
const MB = 1024 * 1024;
/** For everything together that a visitor adds. */
const FILES_MB = 20;

/**
 * What sends something out, makes the server fetch an address that someone typed, puts a page on this address that others could open, or
 * asks for a password. People tend to have one for everything, and it should not end up here.
 */
const ROUTES_OFF = new Set([
  'POST /api/invites', 'POST /api/members/:id/reset', 'POST /api/setup', 'POST /api/login', 'POST /api/links/:token', 'POST /api/me/password',
  'POST /api/sso/:provider/start', 'GET /api/sso/:provider/callback', 'POST /api/me/chats/:service', 'POST /api/me/chats/:service/code',
  'PUT /api/pages/:id/link', 'POST /api/link-preview', 'POST /api/picture',
]);
const SETTINGS_OFF = ['address', 'google', 'mail', 'slack', 'discord', 'backupHours', 'backupKeep', 'linkPreviews', 'externalLinks', 'uploadMb', 'importMb'];
const ADDS_FILES = new Set(['POST /api/files', 'PUT /api/vaults/:id/files/:file', 'POST /api/import', 'PUT /api/look/logo/:kind']);

export function refuseSettings(keys: string[]): void {
  if (config.demo && keys.some((key) => SETTINGS_OFF.includes(key))) throw new HttpError(403, OFF);
}

/** Looks at every request before anything else does. */
export async function guardDemo(pool: pg.Pool, route: { method: string; path: string }, ctx: Context): Promise<void> {
  if (!config.demo) return;
  if (ctx.req.headers[KEY_HEADER] !== config.demo.key) throw new HttpError(403, 'Open the demo from its own page.');
  const name = `${route.method} ${route.path}`;
  if (ROUTES_OFF.has(name)) throw new HttpError(403, OFF);
  if (!ADDS_FILES.has(name)) return;
  const { rows: [{ bytes }] } = await pool.query<{ bytes: number }>('SELECT coalesce(sum(size), 0)::float8 AS bytes FROM files');
  if (bytes + Number(ctx.req.headers['content-length'] ?? 0) > FILES_MB * MB) throw new HttpError(413, 'There is room for {mb} MB of files in the demo. Delete something first.', { values: { mb: FILES_MB } });
}

type Someone = { id: string; name: string; role: string };
export type Demo = { id: string; until: string | null; link: string | null; people: Someone[] };
/** What the web app shows at the top. */
export async function aboutDemo(pool: pg.Pool): Promise<Demo | undefined> {
  if (!config.demo) return undefined;
  const { id, until, link } = config.demo;
  const { rows: people } = await pool.query<Someone>(
    `SELECT id, name, role FROM users WHERE disabled_at IS NULL AND (ends_at IS NULL OR ends_at > now()) ORDER BY array_position(ARRAY['super', 'admin', 'member', 'external'], role), created_at, name`);
  return { id, until, link, people };
}

export function addDemoRoutes(router: Router, pool: pg.Pool): void {
  if (!config.demo) return;
  /** Goes on as someone else of the sample workspace. Nobody in it has a password. */
  router.add('POST', '/api/demo/person', 'public', async (ctx) => {
    const { id, role } = await readJson(ctx);
    const people = (await aboutDemo(pool))!.people;
    const person = role === undefined ? people.find((one) => one.id === uuid(id, 'person')) : people.find((one) => one.role === role) ?? people[0];
    if (!person) throw new HttpError(404, 'That account does not exist.');
    await startSession(pool, ctx.res, person.id);
  });
}
