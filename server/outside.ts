// Sends news on to people who are not in the app. What someone reads in the app first is not sent.
import type pg from 'pg';
import type { Language, Speaker } from '../shared/i18n.ts';
import { isPageNews, type Chat, type Notice, type NoticeDetail, type PageNews, type Way } from '../shared/news.ts';
import { pageLevel } from './access.ts';
import { ChatError, services } from './chat/services.ts';
import type { User } from './http.ts';
import { speakerOf } from './language.ts';
import { newsLines, sendNewsMail, type Item } from './mail/letters.ts';
import { MailError } from './mail/smtp.ts';
import { settings, statusOf, workspaceName } from './settings.ts';

/** Time to see it in the app, and for a second comment to end up in the same message. */
const WAIT_MINUTES = 2;
/** Someone gets one message in this time at most each way, with everything in it. */
const GAP_MINUTES = 10;
/** News of a longer time ago is only in the inbox. What is about Personal has a date to it, so that waits for longer. */
const PAGE_HOURS = 24;
const NOTICE_HOURS = 7 * 24;
const RETRY_MS = 5 * 60_000;
const MAX_ITEMS = 20;

type Waiting = {
  id: string; kind: PageNews | Notice; pageId: string | null; shownId: string | null; pageTitle: string | null; trashed: boolean; actor: string | null; excerpt: string; detail: NoticeDetail;
  userId: string; name: string; email: string; role: string; language: Language | null; channel: string | null;
};

const retryAt = new Map<Way, number>();
const retryOf = new Map<string, number>();
let running = false;

type Person = { id: string; name: string; email: string; role: string; language: Language | null; /** The conversation, for Slack and Discord. */ channel: string | null };
/** One way out of the app. `words` says whether the text of comments may go along. */
type Out = { way: Way; words: boolean; /** Nothing from before this. */ since: string | null; send: (person: Person, workspace: string, items: Item[], total: number) => Promise<void> };

function ways(): Out[] {
  const { mail, chats } = settings;
  return [
    ...(mail ? [{ way: 'email' as const, words: mail.words, since: mail.since, send: (person: Person, workspace: string, items: Item[], total: number) => sendNewsMail(mail, person, workspace, items, total) }] : []),
    ...Object.entries(chats).map(([way, bot]) => ({ way: way as Chat, words: bot.words, since: null, send: (person: Person, _workspace: string, items: Item[], total: number) => { const speak = speakerOf(person); return services[way as Chat].send(bot.token, person.channel!, newsLines(items, speak, total), speak); } })),
  ];
}

/** Sends what is waiting. `now` is only there for tests. */
export async function sendOutside(pool: pg.Pool, now = Date.now()): Promise<void> {
  if (running) return;
  running = true;
  // At the same time, so that one that does not answer does not hold up the others.
  try { await Promise.all(ways().map((out) => sendAll(pool, out, now))); } finally { running = false; }
}

async function sendAll(pool: pg.Pool, { way, words, since, send }: Out, now: number): Promise<void> {
  if (now < (retryAt.get(way) ?? 0)) return;
  const chat = way !== 'email';
  const { rows } = await pool.query<Waiting>(
    `SELECT n.id, n.kind, n.page_id AS "pageId", coalesce(h.id, p.id) AS "shownId", coalesce(h.title, p.title) AS "pageTitle", coalesce(h.trash_root, p.trash_root) IS NOT NULL AS trashed, a.name AS actor,
            coalesce(left(c.body, 400), n.excerpt) AS excerpt, n.detail, u.id AS "userId", u.name, u.email, u.role, u.language, t.channel
     FROM notifications n JOIN users u ON u.id = n.user_id LEFT JOIN chats t ON t.user_id = u.id AND t.service = $7 LEFT JOIN pages p ON p.id = n.page_id LEFT JOIN pages h ON p.kind = 'synced' AND h.id = p.parent_id
     LEFT JOIN users a ON a.id = n.actor LEFT JOIN comments c ON c.id = n.comment_id
     WHERE n.read_at IS NULL AND NOT $7 = ANY (n.sent) AND u.disabled_at IS NULL AND n.created_at >= ${chat ? 'coalesce($1::timestamptz, t.connected_at) AND t.failed_at IS NULL' : '$1::timestamptz'}
       AND n.created_at <= $2::timestamptz - make_interval(mins => $3) AND n.created_at > $2::timestamptz - make_interval(hours => CASE WHEN n.page_id IS NULL THEN $5::int ELSE $4::int END)
       AND (n.page_id IS NULL OR NOT u.quiet && ARRAY[$7, n.kind]) AND coalesce(${chat ? 't.told_at' : 'u.mailed_at'} <= $2::timestamptz - make_interval(mins => $6), true)
     ORDER BY n.created_at LIMIT 1000`,
    [since, new Date(now), WAIT_MINUTES, PAGE_HOURS, NOTICE_HOURS, GAP_MINUTES, way],
  );
  const people = new Map<string, Waiting[]>();
  for (const row of rows) people.set(row.userId, [...(people.get(row.userId) ?? []), row]);
  const workspace = await workspaceName(pool);
  for (const [userId, waiting] of people) {
    const mark = `${way} ${userId}`;
    if (now < (retryOf.get(mark) ?? 0)) continue;
    retryOf.delete(mark);
    // Marked first: if the server stops halfway, one message is missing, which is better than getting the same one forever.
    const ids = waiting.map((one) => one.id);
    const { rows: mine } = await pool.query<{ id: string }>('UPDATE notifications SET sent = array_append(sent, $2) WHERE id = ANY ($1::uuid[]) AND read_at IS NULL AND NOT $2 = ANY (sent) RETURNING id', [ids, way]);
    const { name, email, role, language, channel } = waiting[0];
    const items: Item[] = [];
    for (const one of waiting.filter(({ id }) => mine.some((row) => row.id === id))) {
      // Someone can lose access to a page after it happened.
      if (one.pageId && (one.trashed || !(await pageLevel(pool, { id: userId, name, email, role } as User, one.pageId))?.level)) continue;
      items.push({ kind: one.kind, actor: one.actor, pageId: one.shownId, pageTitle: one.pageTitle, detail: one.detail, quote: words && isPageNews(one.kind) && one.kind !== 'assigned' ? await withNames(pool, one.excerpt, speakerOf({ language })) : '' });
    }
    if (items.length === 0) continue;
    try {
      await send({ id: userId, name, email, role, language, channel }, workspace, items.slice(0, MAX_ITEMS), items.length);
      if (chat) await pool.query('UPDATE chats SET told_at = $3 WHERE user_id = $1 AND service = $2', [userId, way, new Date(now)]);
      else await pool.query('UPDATE users SET mailed_at = $2 WHERE id = $1', [userId, new Date(now)]);
      retryAt.delete(way);
      Object.assign(statusOf[way], { sentAt: new Date().toISOString(), error: null, failedAt: null });
    } catch (error) {
      if (!(error instanceof MailError || error instanceof ChatError)) throw error;
      Object.assign(statusOf[way], { error: error.said, failedAt: new Date().toISOString() });
      console.error(`Could not send news by ${way}: ${error.message}`);
      // Trying the same person again would not help. Anything else is tried again later, for everyone.
      if (error.about === 'recipient') {
        // They see it under their account, and can connect again.
        if (chat) await pool.query('UPDATE chats SET failed_at = $4 WHERE user_id = $1 AND service = $2 AND channel = $3', [userId, way, channel, new Date(now)]);
        continue;
      }
      await pool.query('UPDATE notifications SET sent = array_remove(sent, $2) WHERE id = ANY ($1::uuid[])', [mine.map((row) => row.id), way]);
      if (error.about === 'later') { retryOf.set(mark, now + RETRY_MS); continue; }
      retryAt.set(way, now + RETRY_MS);
      return;
    }
  }
}

/** In a comment, people are written as their id. */
async function withNames(pool: pg.Pool, words: string, { t }: Speaker): Promise<string> {
  const ids = [...words.matchAll(/@\[([0-9a-f-]{36})\]/g)].map((match) => match[1]);
  if (ids.length === 0) return words;
  const { rows } = await pool.query<{ id: string; name: string }>('SELECT id, name FROM users WHERE id::text = ANY ($1)', [ids]);
  return words.replace(/@\[([0-9a-f-]{36})\]/g, (_all, id: string) => `@${rows.find((row) => row.id === id)?.name ?? t('Someone')}`);
}

export function scheduleOutside(pool: pg.Pool): void {
  setInterval(() => { sendOutside(pool).catch((error) => console.error('Could not send news to people:', error)); }, 30_000).unref();
}
