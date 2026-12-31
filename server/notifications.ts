import type pg from 'pg';
import { isPageNews, PAGE_NEWS, type Notice, type NoticeDetail, type PageNews } from '../shared/news.ts';
import { allLevels, pageLevel } from './access.ts';
import { chatsOf } from './chat/connect.ts';
import type { Queryable } from './db.ts';
import { HttpError, readJson, uuid, type Router, type User } from './http.ts';
import type { Realtime } from './realtime.ts';
import { settings } from './settings.ts';

const KEEP_DAYS = 90;
const SHOWN = 100;

export type News = { userId: string; kind: PageNews; pageId: string; commentId?: string; excerpt: string; detail?: NoticeDetail };

/**
 * Tells people about something, except those who did it themselves or cannot open the page.
 * Returns the ones who cannot, so that whoever mentioned them can be told.
 */
export async function sendNews(pool: Queryable, realtime: Realtime, actor: string | null, news: News[]): Promise<string[]> {
  const list = news.filter((item) => item.userId !== actor);
  if (list.length === 0) return [];
  const { rows: users } = await pool.query<User>('SELECT id, email, name, role FROM users WHERE id = ANY ($1::uuid[]) AND disabled_at IS NULL', [list.map((item) => item.userId)]);
  const told = new Set<string>();
  const without = new Set<string>();
  for (const item of list) {
    const user = users.find((candidate) => candidate.id === item.userId);
    if (!user) continue;
    const access = await pageLevel(pool, user, item.pageId);
    if (!access?.level) { without.add(user.id); continue; }
    await pool.query(
      'INSERT INTO notifications (user_id, kind, page_id, comment_id, actor, excerpt, detail) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [user.id, item.kind, item.pageId, item.commentId ?? null, actor, item.excerpt.slice(0, 300), JSON.stringify(item.detail ?? {})],
    );
    told.add(user.id);
  }
  realtime.tellPeople([...told]);
  return [...without];
}

/** Called every few hours, or someone who hears nothing new would keep all of it. */
export async function forgetOldNews(db: Queryable): Promise<void> {
  await db.query('DELETE FROM notifications WHERE created_at < now() - make_interval(days => $1)', [KEEP_DAYS]);
}

/** Tells people about something that is not on a page. */
export async function sendNotices(db: Queryable, realtime: Realtime, notices: { userId: string; kind: Notice; actor?: string | null; detail?: NoticeDetail }[]): Promise<void> {
  for (const { userId, kind, actor, detail } of notices) {
    await db.query('INSERT INTO notifications (user_id, kind, actor, detail) SELECT id, $2, $3, $4 FROM users WHERE id = $1 AND disabled_at IS NULL', [userId, kind, actor ?? null, JSON.stringify(detail ?? {})]);
  }
  realtime.tellPeople(notices.map((notice) => notice.userId));
}

type Block = { content?: unknown; children?: unknown };
type Inline = { type?: string; text?: string; content?: unknown; props?: Record<string, unknown> };

/** Who is mentioned on a page: how often, and the last line that does. */
export function mentionsIn(blocks: unknown): Map<string, { count: number; line: string }> {
  const found = new Map<string, { count: number; line: string }>();
  const line = (content: unknown): { text: string; people: string[] } => {
    const people: string[] = [];
    const words = (items: unknown): string => (typeof items === 'string' ? items : Array.isArray(items) ? (items as Inline[]).map((item) => {
      if (item.type !== 'person') return item.text ?? words(item.content);
      if (typeof item.props?.userId === 'string') people.push(item.props.userId);
      return `@${item.props?.name ?? ''}`;
    }).join('') : '');
    return { text: words(content), people };
  };
  const add = (content: unknown) => { const { text, people } = line(content); for (const id of people) found.set(id, { count: (found.get(id)?.count ?? 0) + 1, line: text.trim() }); };
  const walk = (list: unknown) => {
    for (const block of (Array.isArray(list) ? list : []) as Block[]) {
      const rows = (block.content as { rows?: { cells: unknown[] }[] } | undefined)?.rows;
      if (rows) for (const row of rows) for (const cell of row.cells) add(Array.isArray(cell) ? cell : (cell as Inline)?.content);
      else add(block.content);
      walk(block.children);
    }
  };
  walk(blocks);
  return found;
}

/** Mentions that a save of a page added. */
export async function newMentions(db: Queryable, pageId: string, before: unknown, after: unknown): Promise<News[]> {
  const old = mentionsIn(before);
  const added = [...mentionsIn(after)].filter(([id, { count }]) => /^[0-9a-f-]{36}$/.test(id) && count > (old.get(id)?.count ?? 0));
  if (added.length === 0) return [];
  // Cutting a line and pasting it elsewhere is not a new mention.
  const { rows } = await db.query<{ user_id: string }>(
    `SELECT user_id FROM notifications WHERE page_id = $1 AND kind = 'mention' AND comment_id IS NULL AND user_id = ANY ($2::uuid[]) AND created_at > now() - interval '10 minutes'`,
    [pageId, added.map(([id]) => id)],
  );
  return added.filter(([id]) => !rows.some((row) => row.user_id === id)).map(([userId, { line }]) => ({ userId, kind: 'mention', pageId, excerpt: line }));
}

export function addNotificationRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  router.add('GET', '/api/notifications', 'member', async (ctx) => {
    const user = ctx.user!;
    const { rows } = await pool.query<{ pageId: string | null; read: boolean }>(
      // The text of a synced block is shown on the page it was made on.
      `SELECT n.id, n.kind, CASE WHEN p.kind = 'synced' THEN p.parent_id ELSE p.id END AS "pageId", coalesce(h.title, p.title) AS "pageTitle", coalesce(h.icon, p.icon) AS "pageIcon",
              c.thread_id AS "threadId", u.id AS "actorId", u.name AS actor, coalesce(left(c.body, 400), n.excerpt) AS excerpt, n.detail, n.created_at AS "createdAt", n.read_at IS NOT NULL AS read
       FROM notifications n LEFT JOIN pages p ON p.id = n.page_id LEFT JOIN pages h ON p.kind = 'synced' AND h.id = p.parent_id
       LEFT JOIN users u ON u.id = n.actor LEFT JOIN comments c ON c.id = n.comment_id
       WHERE n.user_id = $1 AND p.trash_root IS NULL ORDER BY n.created_at DESC LIMIT 500`,
      [user.id],
    );
    // Someone can lose access to a page after hearing about it.
    const levels = rows.length > 0 ? await allLevels(pool, user) : new Map();
    const open = rows.filter((row) => row.pageId === null || levels.get(row.pageId));
    return { unread: open.filter((row) => !row.read).length, notifications: open.slice(0, SHOWN) };
  });

  /** What someone gets outside the app, and where. Only what an admin set up. */
  router.add('GET', '/api/me/news', 'member', async (ctx) => {
    const { rows: [{ quiet }] } = await pool.query<{ quiet: string[] }>('SELECT quiet FROM users WHERE id = $1', [ctx.user!.id]);
    return { email: settings.mail ? ctx.user!.email : null, quiet, chats: await chatsOf(pool, ctx.user!.id) };
  });
  router.add('PUT', '/api/me/news', 'member', async (ctx) => {
    const { quiet } = await readJson(ctx);
    if (!Array.isArray(quiet) || !quiet.every((one) => typeof one === 'string' && (one === 'email' || isPageNews(one)))) throw new HttpError(400, 'Choose from {list}.', { values: { list: ['email', ...Object.keys(PAGE_NEWS)].join(', ') } });
    await pool.query('UPDATE users SET quiet = $2 WHERE id = $1', [ctx.user!.id, [...new Set(quiet)]]);
  });

  /** Marks some as read, or all of them. */
  router.add('POST', '/api/notifications/read', 'member', async (ctx) => {
    const body = await readJson(ctx);
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 500).map((id) => uuid(id, 'notification')) : null;
    const { rowCount } = await pool.query(
      'UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND ($2::uuid[] IS NULL OR id = ANY ($2))', [ctx.user!.id, ids],
    );
    // Their other tabs and devices show the same number.
    if (rowCount) realtime.tellPeople([ctx.user!.id]);
  });
}
