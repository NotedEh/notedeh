// Turning Personal off, for teams where all work has to stay with the workspace. Everyone gets notice first. When that is
// over, pages that the server can read go to the My work of their owner. It cannot read encrypted ones, so those spaces
// are closed until their owner moves or deletes what is in them. Personal starts empty when it is turned on again.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { record } from './activity.ts';
import { transaction, type Queryable } from './db.ts';
import { speakerOf } from './language.ts';
import { HttpError, readJson, text, uuid, type Router, type User } from './http.ts';
import { refuseOutside } from './guests.ts';
import { sendNotices } from './notifications.ts';
import { insertPage, lockTree } from './pages.ts';
import { adminsWho } from './permissions.ts';
import type { Realtime } from './realtime.ts';
import { loadSettings, personalEnd, type PersonalEnd } from './settings.ts';

/** Long enough for someone who is on holiday. */
const NOTICE_DAYS = 21;
const MAX_NOTICE = 365;
const MAX_OPEN = 30;
/** People hear about it again shortly before the end, unless they only just did. */
const REMIND_DAYS = 3;
const REMIND_FROM = 7;
const DAY = 24 * 60 * 60_000;

export type Stage = 'on' | 'notice' | 'off';
export function stage(): Stage {
  const end = personalEnd();
  return !end ? 'on' : Date.now() < Date.parse(end.until) ? 'notice' : 'off';
}
/** Nothing new goes into Personal from the moment that it is announced. People from outside do not have it. */
export function requirePersonal(user: User): void {
  refuseOutside(user);
  if (stage() !== 'on') throw new HttpError(403, 'An admin is turning Personal off, so nothing new can go into it. Use My work instead.');
}

/** What a closed space still allows. The browser of the owner has to get what is in it, or nothing could leave it. That it only shows it with permission is up to the browser. */
export const mayRead = (vault: { closed: boolean; openUntil: Date | null }, leaving: boolean): boolean => (!vault.closed && stage() !== 'off') || leaving || (vault.openUntil !== null && vault.openUntil.getTime() > Date.now());
export const refuseClosed = (): never => { throw new HttpError(403, 'This Personal space is closed. You can move everything in it to My work, or delete it.', { closed: true }); };

const daysIn = (value: unknown, max: number): number => {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > max) throw new HttpError(400, 'The number of days has to be a whole number from {min} to {max}.', { values: { min: 1, max } });
  return value as number;
};
const store = (db: Queryable, end: PersonalEnd, by: string | null) => db.query(
  `INSERT INTO settings (key, value, changed_by) VALUES ('personalOff', $1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value, changed_by = excluded.changed_by, changed_at = now()`, [JSON.stringify(end), by]);

/** Everyone's Personal looks different now. */
async function tellAll(pool: pg.Pool, realtime: Realtime): Promise<void> {
  realtime.tellPeople((await pool.query<{ id: string }>('SELECT id FROM users')).rows.map((user) => user.id), 'vault');
  realtime.announce('name');
}

/** Everyone who has something in Personal: how many pages that are not encrypted, and how many encrypted spaces. */
const holders = async (db: Queryable) => (await db.query<{ id: string; pages: number; spaces: number }>(
  `SELECT * FROM (
     SELECT u.id, (SELECT count(*)::int FROM pages p WHERE p.owner_id = u.id AND NOT p.work AND p.trash_root IS NULL) AS pages,
            (SELECT count(*)::int FROM vaults v WHERE v.user_id = u.id AND v.closed_at IS NULL AND EXISTS (SELECT 1 FROM vault_entries e WHERE e.vault_id = v.id)) AS spaces
     FROM users u WHERE u.disabled_at IS NULL) found WHERE pages > 0 OR spaces > 0`,
)).rows;

/** Tells everyone who still has something in Personal once more, a few days before it ends. */
export async function remindPersonal(pool: pg.Pool, realtime: Realtime): Promise<void> {
  const due = (end: PersonalEnd | null) => {
    const at = end && end.remindAt === undefined ? new Date(Date.parse(end.until) - REMIND_DAYS * DAY).toISOString() : end?.remindAt;
    return Boolean(at) && Date.parse(at!) <= Date.now() && Date.now() < Date.parse(end!.until);
  };
  if (!due(personalEnd())) return;
  await transaction(pool, async (db) => {
    const { rows: [row] } = await db.query<{ value: PersonalEnd }>(`SELECT value FROM settings WHERE key = 'personalOff' FOR UPDATE`);
    if (!row || !due(row.value)) return;
    await db.query(`UPDATE settings SET value = $1 WHERE key = 'personalOff'`, [JSON.stringify({ ...row.value, remindAt: null })]);
    await sendNotices(db, realtime, (await holders(db)).map(({ id }) => ({ userId: id, kind: 'personal-ending', detail: { until: row.value.until } })));
  });
  await loadSettings(pool);
}

/** Pages that are not encrypted go to My work, with their trash and history. Says how many. */
async function movePlain(db: Queryable): Promise<number> {
  const { rows: owners } = await db.query<User & { tops: string[] }>(
    `SELECT u.id, u.name, u.email, u.role, u.language, ARRAY(SELECT p.id FROM pages p WHERE p.owner_id = u.id AND NOT p.work AND p.parent_id IS NULL AND p.trash_root IS NULL ORDER BY p.position, p.created_at, p.id) AS tops
     FROM users u WHERE EXISTS (SELECT 1 FROM pages p WHERE p.owner_id = u.id AND NOT p.work)`,
  );
  let moved = 0;
  for (const { tops, ...owner } of owners) {
    const { rows } = await db.query<{ trashed: boolean }>('UPDATE pages SET work = true WHERE owner_id = $1 AND NOT work RETURNING trash_root IS NOT NULL AS trashed', [owner.id]);
    moved += rows.filter((page) => !page.trashed).length;
    if (tops.length === 0) continue;
    const folder = await insertPage(db, owner, { parentId: null, space: 'work', title: speakerOf(owner).t('From Personal'), kind: 'page' });
    await db.query('UPDATE pages p SET parent_id = $2, position = o.n FROM unnest($1::uuid[]) WITH ORDINALITY AS o (id, n) WHERE p.id = o.id', [tops, folder.id]);
  }
  return moved;
}

/** Closes the encrypted spaces. Says how many. */
async function closeVaults(db: Queryable): Promise<number> {
  await db.query('DELETE FROM vaults v WHERE closed_at IS NULL AND NOT EXISTS (SELECT 1 FROM vault_entries WHERE vault_id = v.id) AND NOT EXISTS (SELECT 1 FROM files WHERE vault_id = v.id)');
  const { rows: open } = await db.query<{ id: string; user_id: string }>('SELECT id, user_id FROM vaults WHERE closed_at IS NULL FOR UPDATE');
  for (const vault of open) {
    if (vault.id !== vault.user_id) { await db.query('UPDATE vaults SET closed_at = now() WHERE id = $1', [vault.id]); continue; }
    // The id of the person is for the space that everyone starts with.
    const id = randomUUID();
    await db.query(
      `INSERT INTO vaults (id, user_id, name, keys, proof_hash, seq, created_at, sealed_as, closed_at) SELECT $2, user_id, name, keys, proof_hash, seq, created_at, coalesce(sealed_as, id), now() FROM vaults WHERE id = $1`, [vault.id, id]);
    await db.query('UPDATE vault_entries SET vault_id = $2 WHERE vault_id = $1', [vault.id, id]);
    await db.query('UPDATE files SET vault_id = $2 WHERE vault_id = $1', [vault.id, id]);
    await db.query('DELETE FROM vaults WHERE id = $1', [vault.id]);
  }
  await db.query('UPDATE users SET first_space = true WHERE NOT first_space');
  return open.length;
}

/** Does what was announced, once the time is up. */
export async function closePersonal(pool: pg.Pool, realtime: Realtime): Promise<void> {
  if (stage() !== 'off' || personalEnd()!.closed) return;
  const done = await transaction(pool, async (db) => {
    await lockTree(db);
    await db.query('SELECT 1 FROM users ORDER BY id FOR UPDATE');
    // An admin may have changed their mind just now.
    const { rows: [row] } = await db.query<{ value: PersonalEnd }>(`SELECT value FROM settings WHERE key = 'personalOff' FOR UPDATE`);
    if (!row || row.value.closed || Date.parse(row.value.until) > Date.now()) return false;
    const affected = await holders(db);
    const detail = { step: 'closed', pages: await movePlain(db), spaces: await closeVaults(db) };
    const by = (await db.query('SELECT 1 FROM users WHERE id = $1', [row.value.by])).rowCount ? row.value.by : null;
    await store(db, { ...row.value, closed: true }, by);
    await record(db, 'personal-off', { actor: by, detail });
    await sendNotices(db, realtime, affected.map(({ id, pages, spaces }) => ({ userId: id, kind: 'personal-closed', detail: { pages, spaces } })));
    return true;
  });
  await loadSettings(pool);
  if (!done) return;
  await realtime.recheck();
  realtime.announce();
  realtime.announce('members');
  await tellAll(pool, realtime);
  console.log('Personal is turned off now.');
}
export function schedulePersonal(pool: pg.Pool, realtime: Realtime): void {
  const run = () => { remindPersonal(pool, realtime).then(() => closePersonal(pool, realtime)).catch((error) => console.error('Could not turn Personal off:', error)); };
  run();
  setInterval(run, 20_000).unref();
}

export function addPersonalRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  /** Who still has something in Personal, but never what, or what their spaces are called. */
  router.add('GET', '/api/personal', ['personal.access', 'settings.personal'], async () => {
    const { rows: people } = await pool.query(
      `SELECT * FROM (
         SELECT u.id, u.name, u.disabled_at IS NOT NULL AS disabled,
                (SELECT count(*)::int FROM pages p WHERE p.owner_id = u.id AND NOT p.work AND p.trash_root IS NULL) AS pages,
                (SELECT count(*)::int FROM vaults v WHERE v.user_id = u.id AND EXISTS (SELECT 1 FROM vault_entries e WHERE e.vault_id = v.id)) AS spaces
         FROM users u) found WHERE pages > 0 OR spaces > 0 ORDER BY lower(name)`,
    );
    const { rows: asked } = await pool.query(`SELECT v.id, u.name AS person, v.asked_for AS reason, v.asked_at AS at FROM vaults v JOIN users u ON u.id = v.user_id WHERE v.closed_at IS NOT NULL AND v.asked_at IS NOT NULL AND u.disabled_at IS NULL ORDER BY v.asked_at`);
    const { rows: open } = await pool.query(`SELECT v.id, u.name AS person, v.open_until AS until FROM vaults v JOIN users u ON u.id = v.user_id WHERE v.closed_at IS NOT NULL AND v.open_until > now() ORDER BY v.open_until`);
    const end = personalEnd();
    return { stage: stage(), until: end?.until ?? null, days: { standard: NOTICE_DAYS, max: MAX_NOTICE, maxOpen: MAX_OPEN }, people, asked, open };
  });

  /** Announces it. From now on nothing new goes into Personal, and in so many days it ends. */
  router.add('POST', '/api/personal/end', 'settings.personal', async (ctx) => {
    const days = daysIn((await readJson(ctx)).days ?? NOTICE_DAYS, MAX_NOTICE);
    const until = new Date(Date.now() + days * DAY).toISOString();
    await transaction(pool, async (db) => {
      await db.query('LOCK TABLE settings IN SHARE ROW EXCLUSIVE MODE');
      if ((await db.query(`SELECT 1 FROM settings WHERE key = 'personalOff'`)).rowCount) throw new HttpError(409, 'Personal is being turned off already. Reload the page.');
      await store(db, { until, by: ctx.user!.id, closed: false, remindAt: days >= REMIND_FROM ? new Date(Date.parse(until) - REMIND_DAYS * DAY).toISOString() : null }, ctx.user!.id);
      await record(db, 'personal-off', { actor: ctx.user!.id, detail: { step: 'planned', until } });
      await sendNotices(db, realtime, (await holders(db)).filter(({ id }) => id !== ctx.user!.id).map(({ id }) => ({ userId: id, kind: 'personal-ending', actor: ctx.user!.id, detail: { until } })));
    });
    await loadSettings(pool);
    await tellAll(pool, realtime);
  });

  /** Calls it off, or turns Personal on again. Spaces that are closed stay closed, and everyone starts with an empty one. */
  router.add('POST', '/api/personal/keep', 'settings.personal', async (ctx) => {
    await transaction(pool, async (db) => {
      const { rows: [row] } = await db.query<{ value: PersonalEnd }>(`DELETE FROM settings WHERE key = 'personalOff' RETURNING value`);
      if (!row) throw new HttpError(409, 'Personal is on already. Reload the page.');
      await record(db, 'personal-off', { actor: ctx.user!.id, detail: { step: row.value.closed ? 'on' : 'kept' } });
      if (row.value.closed) return;
      // Whoever has not seen the notice yet does not have to hear about it any more. The others can put their mind at rest.
      const { rows: unread } = await db.query<{ id: string; sent: boolean }>(`DELETE FROM notifications WHERE kind = 'personal-ending' AND read_at IS NULL RETURNING user_id AS id, sent <> '{}' AS sent`);
      const never = new Set(unread.map((one) => one.id));
      for (const { id, sent } of unread) if (sent) never.delete(id);
      await sendNotices(db, realtime, (await holders(db)).filter(({ id }) => id !== ctx.user!.id && !never.has(id)).map(({ id }) => ({ userId: id, kind: 'personal-kept', actor: ctx.user!.id })));
      realtime.tellPeople([...never]);
    });
    await loadSettings(pool);
    await tellAll(pool, realtime);
  });

  // --- Reading a closed space again ---

  router.add('POST', '/api/vaults/:id/ask', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const reason = text((await readJson(ctx)).reason ?? '', 'Reason', { max: 300 });
    const { rowCount: before } = await pool.query('SELECT 1 FROM vaults WHERE id = $1 AND asked_at IS NOT NULL', [id]);
    const { rowCount } = await pool.query('UPDATE vaults SET asked_at = coalesce(asked_at, now()), asked_for = $3 WHERE id = $1 AND user_id = $2 AND closed_at IS NOT NULL', [id, ctx.user!.id, reason]);
    if (!rowCount) throw new HttpError(404, 'That Personal space does not exist, or is not closed.');
    await record(pool, 'personal-access', { actor: ctx.user!.id, detail: { step: 'asked' } });
    // Asking again only changes the reason.
    const admins = before ? [] : (await adminsWho(pool, 'personal.access')).filter((id) => id !== ctx.user!.id);
    await sendNotices(pool, realtime, admins.map((userId) => ({ userId, kind: 'personal-asked', actor: ctx.user!.id })));
    realtime.tellPeople([ctx.user!.id], 'vault');
    realtime.announce('name');
  });

  /** Answers someone who asked, or ends what was allowed before. The admin sees nothing of the space: it still takes the passphrase of its owner. */
  router.add('POST', '/api/personal/access/:id', 'personal.access', async (ctx) => {
    const id = uuid(ctx.params.id);
    const given = (await readJson(ctx)).days;
    const days = given === null ? null : daysIn(given, MAX_OPEN);
    const until = days === null ? null : new Date(Date.now() + days * DAY);
    const owner = await transaction(pool, async (db) => {
      const { rows: [vault] } = await db.query<{ owner: string; asked: boolean }>('SELECT user_id AS owner, asked_at IS NOT NULL AS asked FROM vaults WHERE id = $1 AND closed_at IS NOT NULL AND (asked_at IS NOT NULL OR open_until > now()) FOR UPDATE', [id]);
      if (!vault || (until && !vault.asked)) throw new HttpError(409, 'Nobody asks for this anymore. Reload the page.');
      await db.query(`UPDATE vaults SET asked_at = NULL, asked_for = '', open_until = $2 WHERE id = $1`, [id, until]);
      await record(db, 'personal-access', { actor: ctx.user!.id, target: vault.owner, detail: until ? { step: 'allowed', until } : { step: vault.asked ? 'refused' : 'ended' } });
      if (vault.asked && vault.owner !== ctx.user!.id) await sendNotices(db, realtime, [{ userId: vault.owner, kind: until ? 'personal-allowed' : 'personal-refused', actor: ctx.user!.id, detail: until ? { until: until.toISOString() } : {} }]);
      return vault.owner;
    });
    realtime.tellPeople([owner], 'vault');
    realtime.announce('name');
  });
}
