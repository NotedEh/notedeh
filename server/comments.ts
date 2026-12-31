import type pg from 'pg';
import { requireLevel, type Space } from './access.ts';
import { transaction, type Queryable } from './db.ts';
import { HttpError, readJson, text, uuid, type Router, type User } from './http.ts';
import { requirePermission } from './permissions.ts';
import { sendNews, type News } from './notifications.ts';
import type { Realtime } from './realtime.ts';

const MAX_BODY = 10_000;
const MENTION = /@\[([0-9a-f-]{36})\]/g;
const mentioned = (body: string) => new Set([...body.matchAll(MENTION)].map((match) => match[1]));
const readBody = (value: unknown) => text(value, 'Comment', { min: 1, max: MAX_BODY });

/** Two positions in the live document. They mean nothing to the server, which only makes sure that they stay small. */
function readAnchor(value: unknown): string | null {
  if (value == null) return null;
  const anchor = JSON.stringify(value);
  if (typeof value !== 'object' || Array.isArray(value) || anchor.length > 2000 || !('start' in value) || !('end' in value)) throw new HttpError(400, 'The place of the comment is not valid.');
  return anchor;
}

const GONE = 'That comment no longer exists.';
type Thread = { id: string; pageId: string; createdBy: string | null };

export function addCommentRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  const threadOf = async (db: Queryable, id: string, lock = false): Promise<Thread> => {
    const { rows } = await db.query<Thread>(`SELECT id, page_id AS "pageId", created_by AS "createdBy" FROM comment_threads WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!rows[0]) throw new HttpError(404, GONE);
    return rows[0];
  };
  const add = async (db: Queryable, threadId: string, author: string, body: string, id: string | null) => (
    await db.query<{ id: string }>('INSERT INTO comments (id, thread_id, author, body) VALUES (coalesce($4::uuid, gen_random_uuid()), $1, $2, $3) RETURNING id', [threadId, author, body, id])
  ).rows[0].id;

  /** The id that the browser of someone who was offline gave to a comment. True for the second value when it is here already, because it was sent twice. */
  const ownId = async (input: Record<string, unknown>, user: User): Promise<[string | null, boolean]> => {
    if (input.id === undefined) return [null, false];
    const id = uuid(input.id, 'comment');
    const { rows: [known] } = await pool.query<{ author: string | null }>('SELECT author FROM comments WHERE id = $1', [id]);
    if (known && known.author !== user.id) throw new HttpError(409, 'This comment cannot be added again.');
    return [id, known !== undefined];
  };

  /** Everyone hears about a comment once, for the reason that concerns them most. The answer names those who were mentioned but cannot open the page. */
  const tell = async (actor: string, pageId: string, commentId: string, body: string, others: Map<string, News['kind']>) => {
    const named = mentioned(body);
    const kinds = new Map([...others, ...[...named].map((id): [string, News['kind']] => [id, 'mention'])]);
    const without = await sendNews(pool, realtime, actor, [...kinds].map(([userId, kind]) => ({ userId, kind, pageId, commentId, excerpt: '' })));
    realtime.tellPage(pageId, 'comments');
    return { unreached: without.filter((id) => named.has(id)) };
  };

  // Whoever can read a page can also comment on it.
  router.add('GET', '/api/pages/:id/comments', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const { canManage } = await requireLevel(pool, ctx.user!, id, 'view');
    const { rows } = await pool.query(
      `SELECT t.id, t.anchor, t.quote, t.resolved_at AS "resolvedAt", r.name AS "resolvedBy",
              json_agg(json_build_object('id', c.id, 'authorId', c.author, 'author', u.name, 'body', c.body, 'createdAt', c.created_at, 'editedAt', c.edited_at) ORDER BY c.created_at, c.id) AS comments
       FROM comment_threads t JOIN comments c ON c.thread_id = t.id LEFT JOIN users u ON u.id = c.author LEFT JOIN users r ON r.id = t.resolved_by
       WHERE t.page_id = $1 GROUP BY t.id, r.name ORDER BY t.created_at, t.id`,
      [id],
    );
    return { threads: rows, canManage };
  });

  const requireVoice = async (user: User, space: Space) => { if (space === 'workspace') await requirePermission(pool, user, 'comments', 'You do not have permission to write comments.'); };

  router.add('POST', '/api/pages/:id/comments', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const input = await readJson(ctx);
    const body = readBody(input.body);
    const anchor = readAnchor(input.anchor);
    const quote = anchor ? text(input.quote ?? '', 'Text', { max: 2000 }) : '';
    const user = ctx.user!;
    await requireVoice(user, (await requireLevel(pool, user, id, 'view')).space);
    const [ownComment, known] = await ownId(input, user);
    if (known) return { unreached: [] };
    const ownThread = input.threadId === undefined ? null : uuid(input.threadId, 'comment');
    const { threadId, commentId } = await transaction(pool, async (db) => {
      const { rows } = await db.query<{ id: string }>('INSERT INTO comment_threads (id, page_id, anchor, quote, created_by) VALUES (coalesce($5::uuid, gen_random_uuid()), $1, $2, $3, $4) ON CONFLICT (id) DO NOTHING RETURNING id', [id, anchor, quote, user.id, ownThread]);
      if (!rows[0]) throw new HttpError(409, 'This comment cannot be added again.');
      return { threadId: rows[0].id, commentId: await add(db, rows[0].id, user.id, body, ownComment) };
    });
    const { rows: [page] } = await pool.query<{ owner: string | null }>('SELECT created_by AS owner FROM pages WHERE id = $1', [id]);
    return { id: threadId, ...(await tell(user.id, id, commentId, body, new Map(page?.owner ? [[page.owner, 'comment']] : []))) };
  });

  router.add('POST', '/api/threads/:id/comments', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const input = await readJson(ctx);
    const body = readBody(input.body);
    const user = ctx.user!;
    const { pageId, createdBy } = await threadOf(pool, id);
    await requireVoice(user, (await requireLevel(pool, user, pageId, 'view')).space);
    const [ownComment, known] = await ownId(input, user);
    if (known) return { unreached: [] };
    const { rows: earlier } = await pool.query<{ author: string | null; body: string }>('SELECT author, body FROM comments WHERE thread_id = $1', [id]);
    const commentId = await transaction(pool, async (db) => {
      await threadOf(db, id, true);
      // An answer to something that was settled opens it again.
      await db.query('UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL WHERE id = $1', [id]);
      return add(db, id, user.id, body, ownComment);
    });
    const others = new Set([createdBy, ...earlier.flatMap((comment) => [comment.author, ...mentioned(comment.body)])]);
    return tell(user.id, pageId, commentId, body, new Map([...others].filter((one) => one !== null).map((one) => [one, 'reply'])));
  });

  router.add('PATCH', '/api/threads/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const { resolved } = await readJson(ctx);
    if (typeof resolved !== 'boolean') throw new HttpError(400, 'Say whether the comment is resolved.');
    const { pageId } = await threadOf(pool, id);
    await requireVoice(ctx.user!, (await requireLevel(pool, ctx.user!, pageId, 'view')).space);
    await pool.query('UPDATE comment_threads SET resolved_at = CASE WHEN $2 THEN now() END, resolved_by = CASE WHEN $2 THEN $3::uuid END WHERE id = $1 AND (resolved_at IS NOT NULL) <> $2', [id, resolved, ctx.user!.id]);
    realtime.tellPage(pageId, 'comments');
  });

  const commentOf = async (id: string) => {
    const { rows } = await pool.query<{ author: string | null; body: string; threadId: string; pageId: string }>(
      'SELECT c.author, c.body, c.thread_id AS "threadId", t.page_id AS "pageId" FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE c.id = $1', [id],
    );
    if (!rows[0]) throw new HttpError(404, GONE);
    return rows[0];
  };

  router.add('PATCH', '/api/comments/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = readBody((await readJson(ctx)).body);
    const comment = await commentOf(id);
    const { space } = await requireLevel(pool, ctx.user!, comment.pageId, 'view');
    if (comment.author !== ctx.user!.id) throw new HttpError(403, 'Only the person who wrote a comment can change it.');
    await requireVoice(ctx.user!, space);
    await pool.query('UPDATE comments SET body = $2, edited_at = now() WHERE id = $1 AND body <> $2', [id, body]);
    // Those who heard about it already do not hear again. Someone who could not open the page before does now.
    const { rows: told } = await pool.query<{ id: string }>('SELECT DISTINCT user_id AS id FROM notifications WHERE comment_id = $1', [id]);
    const added = [...mentioned(body)].filter((one) => !told.some((person) => person.id === one));
    const unreached = await sendNews(pool, realtime, ctx.user!.id, added.map((userId) => ({ userId, kind: 'mention', pageId: comment.pageId, commentId: id, excerpt: '' })));
    realtime.tellPage(comment.pageId, 'comments');
    return { unreached };
  });

  router.add('DELETE', '/api/comments/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const comment = await commentOf(id);
    const { canManage } = await requireLevel(pool, ctx.user!, comment.pageId, 'view');
    if (comment.author !== ctx.user!.id && !canManage) throw new HttpError(403, 'Only the person who wrote a comment, the person who made the page or an admin can delete it.');
    const { rows: told } = await pool.query<{ id: string }>('SELECT DISTINCT user_id AS id FROM notifications WHERE comment_id = $1', [id]);
    await transaction(pool, async (db) => {
      await db.query('SELECT 1 FROM comment_threads WHERE id = $1 FOR UPDATE', [comment.threadId]);
      await db.query('DELETE FROM comments WHERE id = $1', [id]);
      await db.query('DELETE FROM comment_threads t WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM comments WHERE thread_id = t.id)', [comment.threadId]);
    });
    realtime.tellPage(comment.pageId, 'comments');
    realtime.tellPeople(told.map((person) => person.id));
  });
}
