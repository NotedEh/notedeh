// Copies of pages on a device, for reading and writing without a connection. What was written comes back over the normal
// routes and the live connection, so what someone may do is checked again there. This is what is needed around that.
import type pg from 'pg';
import { allLevels, pageLevel, requireLevel, type Level } from './access.ts';
import { recordCopies } from './activity.ts';
import { readDatabase } from './databases.ts';
import { HttpError, readJson, text, uuid, type Router, type User } from './http.ts';
import { sendNews } from './notifications.ts';
import { pageDetails } from './pages.ts';
import { requirePermission } from './permissions.ts';
import { jsonOf, type Queryable } from './db.ts';
import type { Realtime } from './realtime.ts';

const MAX_PAGES = 5000;
const MAX_REVIEWS = 2000;
/** The whole text of a page, when that was closed or deleted meanwhile. */
const MAX_REVIEW_BYTES = 16 * 1024 * 1024;
/** Nobody else sees these, so nobody would notice that they fill the disk. */
const MAX_REVIEWS_BYTES = 50 * 1024 * 1024;
const REVIEWS = ['text', 'cell', 'title', 'move', 'trash', 'refused', 'merged'];

const idsIn = (value: unknown, what: string, most: number): string[] => {
  if (!Array.isArray(value) || value.length > most) throw new HttpError(400, 'The list of {what} is not valid.', { values: { what } });
  return [...new Set(value.map((id) => uuid(id, what)))];
};
const requireOffline = (db: Queryable, user: User) => requirePermission(db, user, 'offline', 'You do not have permission to keep copies of pages on a device.');

export function addOfflineRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  /**
   * What belongs on a device: pages that were opened lately, and those that someone wants to keep with everything inside them. The
   * text of synced blocks and the databases that these pages show come along. Tells when each of them last changed.
   */
  router.add('POST', '/api/offline/plan', 'member', async (ctx) => {
    const user = ctx.user!;
    await requireOffline(pool, user);
    const body = await readJson(ctx, 1024 * 1024);
    const [kept, recent] = [idsIn(body.kept, 'pages', 500), idsIn(body.recent, 'pages', 500)];
    const levels = await allLevels(pool, user);
    const { rows } = await pool.query<{ id: string; kind: string; at: Date; kept: boolean }>(
      `WITH RECURSIVE down AS (
         SELECT id FROM pages WHERE id = ANY ($1::uuid[]) AND trash_root IS NULL
         UNION SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trash_root IS NULL
       ), own AS (SELECT id FROM (SELECT id FROM down UNION SELECT unnest($2::uuid[])) asked WHERE id = ANY ($3::uuid[])),
       shown AS (
         SELECT (block ->> 'pageId')::uuid AS id FROM pages p JOIN own USING (id), jsonb_path_query(p.content, 'strict $.** ? (@.type == "synced").props') block WHERE block ->> 'pageId' ~ '^[0-9a-f-]{36}$'
         UNION SELECT (block ->> 'databaseId')::uuid FROM pages p JOIN own USING (id), jsonb_path_query(p.content, 'strict $.** ? (@.type == "database").props') block WHERE block ->> 'databaseId' ~ '^[0-9a-f-]{36}$'
       )
       SELECT p.id, p.kind, p.updated_at AS at, EXISTS (SELECT 1 FROM down WHERE down.id = p.id) AS kept
       FROM pages p WHERE p.id IN (SELECT id FROM own UNION SELECT id FROM shown) AND p.trash_root IS NULL ORDER BY kept, p.updated_at DESC`,
      // What a closed page shows is as closed as the page.
      [kept, recent, [...levels.keys()].filter((id) => levels.get(id))],
    );
    const pages = rows.filter((page) => levels.get(page.id));
    return { pages: pages.slice(0, MAX_PAGES), more: pages.length > MAX_PAGES };
  });

  /** The text of pages in the form that the live editor uses, so that what is written without a connection can be compared with it. */
  router.add('GET', '/api/offline/pages', 'member', async (ctx) => {
    await requireOffline(pool, ctx.user!);
    const ids = (ctx.url.searchParams.get('ids') ?? '').split(',').filter(Boolean).slice(0, 50).map((id) => uuid(id, 'page'));
    const levels = await allLevels(pool, ctx.user!);
    const { rows } = await pool.query<{ id: string; ydoc: Buffer | null; content: unknown[]; at: Date }>(
      `SELECT id, ydoc, CASE WHEN ydoc IS NULL THEN content END AS content, updated_at AS at FROM pages WHERE id = ANY ($1::uuid[]) AND trash_root IS NULL AND kind <> 'database'`, [ids.filter((id) => levels.get(id))],
    );
    await recordCopies(pool, ctx.user!, rows.map((page) => page.id));
    const details = new Map((await pageDetails(pool, rows.map((page) => page.id))).map((page) => [page.id, page]));
    return { pages: rows.map(({ ydoc, ...page }) => ({ ...page, state: ydoc && ydoc.toString('base64'), page: { ...details.get(page.id), canManage: false } })) };
  });

  router.add('GET', '/api/offline/databases/:id', 'member', async (ctx) => {
    await requireOffline(pool, ctx.user!);
    const id = uuid(ctx.params.id);
    const database = await readDatabase(pool, ctx.user!, id);
    await recordCopies(pool, ctx.user!, [id]);
    return { database, page: { ...(await pageDetails(pool, [id]))[0], canManage: false } };
  });

  /** Keeps what someone wrote without a connection as an entry in the history, next to what the page said when it came in. */
  router.add('POST', '/api/pages/:id/offline-version', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx, 16 * 1024 * 1024);
    await requireLevel(pool, ctx.user!, id, 'edit');
    if (!Array.isArray(body.content)) throw new HttpError(400, 'The text is missing.');
    return realtime.keepOffline(id, ctx.user!, body.content);
  });

  // --- What waits for an answer ---

  router.add('GET', '/api/reviews', 'member', async (ctx) => {
    const { rows } = await pool.query<{ pageId: string; level: Level | null }>(
      `SELECT r.id, r.kind, r.page_id AS "pageId", r.data, r.since, r.created_at AS "createdAt", p.title, p.icon, p.id IS NOT NULL AND p.trash_root IS NOT NULL AS trashed,
         ARRAY(SELECT name FROM users WHERE id <> $1 AND id IN (SELECT unnest(authors) FROM page_versions v WHERE v.page_id = r.page_id AND v.saved_at > r.since AND NOT v.offline) ORDER BY name) AS others
       FROM reviews r LEFT JOIN pages p ON p.id = r.page_id WHERE r.user_id = $1 ORDER BY r.created_at, r.id`, [ctx.user!.id],
    );
    // What they wrote themselves stays theirs, also when the page is gone. Of one that was closed to them they do not hear any more.
    const levels = rows.length > 0 ? await allLevels(pool, ctx.user!) : new Map<string, Level>();
    return { reviews: rows.map((review) => { const level = levels.get(review.pageId) ?? null; return { ...review, level, ...(!level && { title: null, icon: '', trashed: false, others: [] }) }; }) };
  });

  /** The browser makes the id, so that sending it again after a broken connection does not make another one. */
  router.add('PUT', '/api/reviews/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx, MAX_REVIEW_BYTES);
    const pageId = uuid(body.pageId, 'page');
    const since = new Date(text(body.since, 'Time', { max: 40 }));
    if (typeof body.kind !== 'string' || !REVIEWS.includes(body.kind) || typeof body.data !== 'object' || body.data === null || Number.isNaN(since.getTime())) throw new HttpError(400, 'That is not something to look at.');
    const { rows: [waiting] } = await pool.query<{ count: number; size: number }>('SELECT count(*)::int AS count, coalesce(sum(size), 0)::float8 AS size FROM reviews WHERE user_id = $1', [ctx.user!.id]);
    if (waiting.count >= MAX_REVIEWS || waiting.size >= MAX_REVIEWS_BYTES) throw new HttpError(409, 'Too many changes wait for an answer. Answer some of them first.');
    await pool.query('INSERT INTO reviews (id, user_id, page_id, kind, data, since) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING', [id, ctx.user!.id, pageId, body.kind, jsonOf(body.data), since]);
    realtime.tellPeople([ctx.user!.id], 'reviews');
    return {};
  });

  /** The answer itself is a normal change to the page. With `changed`, whoever wrote what was there hears that it says something else now. */
  router.add('POST', '/api/reviews/:id/done', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const { changed } = await readJson(ctx);
    const { rows: [review] } = await pool.query<{ page_id: string; since: Date }>('DELETE FROM reviews WHERE id = $1 AND user_id = $2 RETURNING page_id, since', [id, ctx.user!.id]);
    if (!review) return;
    realtime.tellPeople([ctx.user!.id], 'reviews');
    // Only someone who can change the page can have changed it. Without that, anyone could make up news about pages they never saw.
    if (changed !== true || (await pageLevel(pool, ctx.user!, review.page_id))?.level !== 'edit') return;
    const { rows: authors } = await pool.query<{ id: string }>('SELECT DISTINCT unnest(authors) AS id FROM page_versions WHERE page_id = $1 AND saved_at > $2 AND NOT offline', [review.page_id, review.since]);
    // Several answers on one page are one piece of news.
    const { rows: told } = await pool.query<{ id: string }>(`SELECT DISTINCT user_id AS id FROM notifications WHERE page_id = $1 AND actor = $2 AND kind = 'merged' AND created_at > now() - interval '1 hour'`, [review.page_id, ctx.user!.id]);
    await sendNews(pool, realtime, ctx.user!.id, authors.filter((author) => !told.some((one) => one.id === author.id)).map((author) => ({ userId: author.id, kind: 'merged', pageId: review.page_id, excerpt: '' })));
  });
}

