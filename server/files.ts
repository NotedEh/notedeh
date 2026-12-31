import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type pg from 'pg';
import { allLevels, pageLevel, requireLevel, type Level } from './access.ts';
import { config } from './config.ts';
import { transaction, type Queryable } from './db.ts';
import { settings } from './settings.ts';
import { mayRead, refuseClosed } from './personal.ts';
import { requireRoom } from './space-size.ts';
import { HANDLED, HttpError, text, uuid, type Context, type Router, type User } from './http.ts';

// Types the browser may show in place. Anything else is sent as a plain download, whatever the uploader claimed.
export const INLINE: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
};

export const storedPath = (id: string) => path.join(config.dataDir, 'files', id.slice(0, 2), id);

export async function removeStoredFile(id: string): Promise<void> {
  await rm(storedPath(id), { force: true }).catch((error) => console.error(`Could not delete stored file ${id}:`, error));
}

/**
 * Stores the request body as a file. `register` writes it down, and then calls `keep` before that counts. When the same file comes in twice
 * at once, only one of them can be written down, so the other never touches it.
 */
export async function receiveFile(ctx: Context, id: string, register: (size: number, keep: () => Promise<void>) => Promise<unknown>): Promise<number> {
  const tooLarge = () => new HttpError(413, 'Files can be at most {mb} MB.', { values: { mb: Math.round(settings.maxUploadBytes / 1024 / 1024) } });
  if (Number(ctx.req.headers['content-length'] ?? 0) > settings.maxUploadBytes) throw tooLarge();
  const target = storedPath(id);
  const partial = `${target}.${randomUUID()}.partial`;
  await mkdir(path.dirname(target), { recursive: true });
  let size = 0;
  let kept = false;
  const meter = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      if (size > settings.maxUploadBytes) done(tooLarge());
      else done(null, chunk);
    },
  });
  try {
    await pipeline(ctx.req, meter, createWriteStream(partial, { flags: 'wx' }));
    await register(size, async () => { await rename(partial, target); kept = true; });
  } catch (error) {
    await rm(kept ? target : partial, { force: true });
    if ((error as { constraint?: string }).constraint === 'files_pkey') throw new HttpError(409, 'That file exists already.');
    throw error;
  }
  return size;
}

export const cleanFileName = (value: string | null) => path.basename(text(value ?? '', 'File name', { min: 1, max: 255 }).replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '');

/**
 * Which of these files a person may open: those on a page that they can see, and what they brought out of their own Personal.
 * That a page holds the address of a file says nothing, because anyone can type one. `shareFiles` keeps track of the real ones.
 */
export async function openFiles(db: Queryable, user: User, ids: string[], known?: Map<string, Level | null>): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await db.query<{ id: string; own: boolean; pages: string[] }>(
    `SELECT f.id, f.vault_owner IS NOT DISTINCT FROM $2::uuid AS own, array_remove(ARRAY(SELECT page_id FROM file_pages WHERE file_id = f.id) || f.page_id, NULL) AS pages
     FROM files f WHERE f.id = ANY ($1::uuid[]) AND NOT f.sealed`,
    [ids, user.id],
  );
  const pages = new Set(rows.filter((file) => !file.own).flatMap((file) => file.pages));
  let levels = known;
  // Most files are on one page, and looking at every page for each picture would be a waste.
  if (!levels && pages.size === 1) { const [id] = pages; levels = new Map([[id, (await pageLevel(db, user, id))?.level ?? null]]); }
  levels ??= await allLevels(db, user);
  return new Set(rows.filter((file) => file.own || file.pages.some((page) => levels.get(page))).map((file) => file.id));
}

/**
 * Deletes those of these files that no page needs anymore, and says which. A block that was copied to another page, an
 * older version of one or an earlier value in a row still points at the same file. All of that text is read once, for all
 * of the files together.
 */
export async function deleteUnused(db: Queryable, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<{ id: string }>(
    `WITH used AS MATERIALIZED (
       SELECT DISTINCT m[1]::uuid AS id FROM (
         SELECT content::text AS said FROM pages UNION ALL SELECT cells::text FROM pages UNION ALL SELECT content::text FROM page_versions
         UNION ALL SELECT before::text FROM row_changes WHERE type = 'file' UNION ALL SELECT after::text FROM row_changes WHERE type = 'file'
       ) texts, regexp_matches(said, '/files/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', 'g') AS m
     ) DELETE FROM files f WHERE f.id = ANY ($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM used WHERE used.id = f.id) RETURNING f.id`,
    [ids],
  );
  return rows.map((row) => row.id);
}

/** The same with what is on the disk. Takes a moment, so nobody should have to wait for it. */
export async function cleanFiles(pool: pg.Pool, ids: string[]): Promise<void> {
  for (const id of await deleteUnused(pool, ids)) await removeStoredFile(id);
}

/** Files that no page holds, so that nobody can open them. They are left when the server stops right after a page was deleted. */
export async function cleanLeftFiles(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM files f WHERE page_id IS NULL AND vault_owner IS NULL AND NOT sealed AND created_at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM file_pages WHERE file_id = f.id)`,
  );
  await cleanFiles(pool, rows.map((row) => row.id));
}

/** The files that a text with addresses in it points at. */
export const filesIn = (text: string): string[] => [...new Set([...text.matchAll(/\/files\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\//g)].map((match) => match[1]))];

/** Someone put these files on a page. Whoever can open the page can open them from now on, as long as that person could. */
export async function shareFiles(db: Queryable, user: User, pageId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const { rows } = await db.query<{ id: string }>(
    'SELECT id FROM files f WHERE id = ANY ($1::uuid[]) AND page_id IS DISTINCT FROM $2 AND NOT EXISTS (SELECT 1 FROM file_pages WHERE file_id = f.id AND page_id = $2)', [ids, pageId],
  );
  const allowed = await openFiles(db, user, rows.map((file) => file.id));
  if (allowed.size > 0) await db.query('INSERT INTO file_pages (file_id, page_id) SELECT f.id, p.id FROM files f, pages p WHERE f.id = ANY ($1::uuid[]) AND p.id = $2 ON CONFLICT DO NOTHING', [[...allowed], pageId]);
}

/** Sends a stored file. Whether this person may have it is decided before. */
export async function sendFile(ctx: Context, id: string, { name, type, sealed = false, size }: { name: string; type: string; sealed?: boolean; size: number }): Promise<typeof HANDLED> {
  const show = type !== 'application/octet-stream' && !ctx.url.searchParams.has('download');
  // Files never change once stored. A browser may keep them, but has to ask each time whether this person may still see
  // them: someone else can sign in on the same computer, and pages can be closed.
  const caching = { 'cache-control': 'private, no-cache', etag: `"${id}"` };
  if (ctx.req.headers['if-none-match'] === caching.etag) {
    ctx.res.writeHead(304, caching).end();
    return HANDLED;
  }
  ctx.res.writeHead(200, {
    'content-type': type,
    'content-length': size,
    // Encrypted in the browser, and of no use without the key that only the browser has.
    ...(sealed && { 'x-noteit-sealed': '1' }),
    'content-disposition': `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    ...caching,
    'content-security-policy': type === 'application/pdf' ? "frame-ancestors 'self'" : "default-src 'none'; sandbox",
  });
  await pipeline(createReadStream(storedPath(id)), ctx.res).catch((error) => {
    if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
  });
  return HANDLED;
}

export function addFileRoutes(router: Router, pool: pg.Pool): void {
  // The file is the request body itself, which keeps large uploads off the heap and needs no multipart parser.
  router.add('POST', '/api/files', 'member', async (ctx) => {
    const name = cleanFileName(ctx.url.searchParams.get('name'));
    const pageId = uuid(ctx.url.searchParams.get('page'), 'page');
    if (!name) throw new HttpError(400, 'File name is missing.');
    const { space } = await requireLevel(pool, ctx.user!, pageId, 'edit');
    if (space === 'personal') await requireRoom(pool, ctx.user!.id, null, Number(ctx.req.headers['content-length'] ?? 0));

    // Chosen by the browser of someone who added the file offline. Sent twice, it is still one file.
    const wanted = ctx.url.searchParams.get('id');
    const id = wanted === null ? randomUUID() : uuid(wanted, 'file');
    if (wanted !== null) {
      const { rows: [known] } = await pool.query<{ size: number; mine: boolean }>('SELECT size::float8 AS size, created_by = $2 AND page_id = $3 AS mine FROM files WHERE id = $1', [id, ctx.user!.id, pageId]);
      if (known && !known.mine) throw new HttpError(409, 'This file cannot be added again.');
      if (known) { ctx.req.resume(); return { url: `/files/${id}/${encodeURIComponent(name)}`, name, size: known.size }; }
    }
    const type = INLINE[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
    const size = await receiveFile(ctx, id, (bytes, keep) => transaction(pool, async (db) => {
      if (space === 'personal') {
        await db.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [ctx.user!.id]);
        await requireRoom(db, ctx.user!.id, null, bytes);
      }
      await db.query('INSERT INTO files (id, page_id, name, type, size, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [id, pageId, name, type, bytes, ctx.user!.id]);
      await keep();
    }));
    return { url: `/files/${id}/${encodeURIComponent(name)}`, name, size };
  });

  router.add('GET', '/files/:id/:name', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const { rows } = await pool.query<{ name: string; type: string; vault_owner: string | null; sealed: boolean; closed: boolean; openUntil: Date | null }>('SELECT f.name, f.type, f.vault_owner, f.sealed, v.closed_at IS NOT NULL AS closed, v.open_until AS "openUntil" FROM files f LEFT JOIN vaults v ON v.id = f.vault_id WHERE f.id = $1', [id]);
    const info = rows[0] && (rows[0].vault_owner === ctx.user!.id || (await openFiles(pool, ctx.user!, [id])).has(id)) && (await stat(storedPath(id)).catch(() => null));
    if (!info) throw new HttpError(404, 'That file does not exist, or you do not have access to it.');
    const { name, type, sealed } = rows[0];
    if (sealed && !mayRead(rows[0], ctx.url.searchParams.get('for') === 'move')) refuseClosed();
    return sendFile(ctx, id, { name, type, sealed, size: info.size });
  });
}
