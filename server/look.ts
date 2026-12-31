// How the workspace looks: a color and a logo, chosen by admins for everyone. The sign-in page shows them too, so they are public.
import { buffer } from 'node:stream/consumers';
import type pg from 'pg';
import { isColor, type Look } from '../shared/look.ts';
import { record } from './activity.ts';
import { HANDLED, HttpError, readJson, type Router } from './http.ts';
import type { Realtime } from './realtime.ts';

const LOGOS = { light: 'logo', dark: 'logo_dark' } as const;
const columnOf = (kind: string) => (Object.hasOwn(LOGOS, kind) ? LOGOS[kind as keyof typeof LOGOS] : null);
const MAX_LOGO_BYTES = 512 * 1024;
const MAX_LOGO_SIZE = 1024;

export async function workspaceLook(pool: pg.Pool): Promise<{ name: string | null; look: Look }> {
  const { rows: [row] } = await pool.query<{ name: string; color: string | null; color_sidebar: boolean; logo: string | null; logo_dark: string | null }>('SELECT name, color, color_sidebar, md5(logo) AS logo, md5(logo_dark) AS logo_dark FROM workspace');
  // The address changes with the picture, so that browsers can keep it.
  const at = (kind: string, version: string | null | undefined) => (version ? `/api/logo/${kind}?v=${version.slice(0, 12)}` : null);
  return { name: row?.name ?? null, look: { color: row?.color ?? null, sidebar: row?.color_sidebar ?? false, logo: at('light', row?.logo), logoDark: at('dark', row?.logo_dark) } };
}

/** The browser turns every picture into a small PNG first. That leaves out what else a file can hold, such as scripts in an SVG or the place where a photo was taken. */
function assertLogo(bytes: Buffer): void {
  const isPng = bytes.length > 33 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.toString('latin1', 12, 16) === 'IHDR';
  if (!isPng) throw new HttpError(400, 'The logo has to be a PNG picture.');
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  if (!width || !height || width > MAX_LOGO_SIZE || height > MAX_LOGO_SIZE) throw new HttpError(400, 'The logo can be at most {max} pixels wide and high.', { values: { max: MAX_LOGO_SIZE } });
}

export function addLookRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  const changed = async (actor: string, changes: Record<string, unknown>) => {
    await record(pool, 'settings-changed', { actor, detail: { changes } });
    realtime.announce('name');
  };

  router.add('PUT', '/api/look', 'look', async (ctx) => {
    const { color, sidebar } = await readJson(ctx);
    if (color !== null && !isColor(color)) throw new HttpError(400, 'That is not a color. Write it like #1f5c56.');
    if (typeof sidebar !== 'boolean') throw new HttpError(400, 'Say whether the sidebar gets the color.');
    await pool.query('UPDATE workspace SET color = $1, color_sidebar = $2', [color, color !== null && sidebar]);
    await changed(ctx.user!.id, { color, ...(color !== null && { sidebar }) });
  });

  router.add('PUT', '/api/look/logo/:kind', 'look', async (ctx) => {
    const column = columnOf(ctx.params.kind);
    if (!column) throw new HttpError(404, 'Not found.');
    if (!(Number(ctx.req.headers['content-length']) <= MAX_LOGO_BYTES)) throw new HttpError(413, 'The logo can be at most 512 KB.');
    const bytes = await buffer(ctx.req);
    assertLogo(bytes);
    await pool.query(`UPDATE workspace SET ${column} = $1`, [bytes]);
    await changed(ctx.user!.id, { [column]: true });
  });

  router.add('DELETE', '/api/look/logo/:kind', 'look', async (ctx) => {
    const column = columnOf(ctx.params.kind);
    if (!column) throw new HttpError(404, 'Not found.');
    await pool.query(`UPDATE workspace SET ${column} = NULL`);
    await changed(ctx.user!.id, { [column]: null });
  });

  router.add('GET', '/api/logo/:kind', 'public', async (ctx) => {
    const column = columnOf(ctx.params.kind);
    const { rows: [row] } = column ? await pool.query<{ logo: Buffer | null; version: string }>(`SELECT ${column} AS logo, left(md5(${column}), 12) AS version FROM workspace`) : { rows: [] };
    if (!row?.logo) throw new HttpError(404, 'There is no logo.');
    ctx.res.writeHead(200, {
      'content-type': 'image/png', 'content-length': row.logo.length, 'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': ctx.url.searchParams.get('v') === row.version ? 'public, max-age=31536000, immutable' : 'no-cache',
    }).end(row.logo);
    return HANDLED;
  });
}
