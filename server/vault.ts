// Personal, encrypted in the browser. This file stores and hands out what the browser made, and never sees a key
// or a passphrase. What is inside is described in docs/vault.md and lives in web/src/vault.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { checkValue, cleanConfig, COLUMN_TYPES, OPTION_COLORS, VIEW_TYPES, type Column, type Option, type Values } from '../shared/database.ts';
import { blocksToUpdate } from '../shared/content.ts';
import { blocksToText } from '../shared/text.ts';
import { ownerIn, requireLevel } from './access.ts';
import { recordPage } from './activity.ts';
import { transaction, type Queryable } from './db.ts';
import { cleanFileName, deleteUnused, filesIn, INLINE, receiveFile, removeStoredFile, shareFiles } from './files.ts';
import { refuseOutside } from './guests.ts';
import { HttpError, isOutside, readJson, text, uuid, type Context, type Router } from './http.ts';
import { land, tellAdmins } from './landing.ts';
import { lockTree, pagesChanged, place, readIcon, refuseInside, requireFreeIds, spaceIn } from './pages.ts';
import { hashToken, verifyPassword } from './passwords.ts';
import { RateLimit } from './ratelimit.ts';
import { mayRead, refuseClosed, requirePersonal, stage } from './personal.ts';
import type { Realtime } from './realtime.ts';
import { personalEnd, settings } from './settings.ts';
import { checkText, maxBytes, plainBytes, requireOpened, requireRoom, sealedBytes } from './space-size.ts';

const MAX_BODY = 48 * 1024 * 1024;
/** How much one answer may hold before the rest has to be asked for again. */
const MAX_ANSWER = 16 * 1024 * 1024;
const MAX_PAGES = 20_000;

const base64 = (value: unknown, label: string, max: number): Buffer => {
  if (typeof value !== 'string' || value.length > max * 1.4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new HttpError(400, '{label} is not valid.', { values: { label: { text: label } } });
  return Buffer.from(value, 'base64');
};

/** The two locked copies of the key, and how each was locked. */
function readKeys(value: unknown): string {
  const from = value as Record<string, Record<string, unknown>> | null;
  const locked = (part: Record<string, unknown> | undefined) => {
    if (typeof part?.rounds !== 'number' || !Number.isInteger(part.rounds) || part.rounds < 1 || part.rounds > 10_000_000) throw new HttpError(400, 'The key is not valid.');
    return { rounds: part.rounds, salt: base64(part.salt, 'The key', 64).toString('base64'), data: base64(part.data, 'The key', 256).toString('base64') };
  };
  return JSON.stringify({ passphrase: locked(from?.passphrase), words: locked(from?.words) });
}
const proofHash = (value: unknown) => hashToken(base64(value, 'The proof', 64).toString('base64'));

/** Pages of someone's Personal that are not encrypted: from before they turned that on, or just imported. */
const PLAIN = 'owner_id = $1 AND NOT work';
const list = (value: unknown, label: string, max: number): Record<string, unknown>[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max || value.some((item) => typeof item !== 'object' || item === null)) throw new HttpError(400, 'The {label} are not valid.', { values: { label } });
  return value;
};

/** Deletes pages for good, and says which files nothing needs anymore. */
async function deletePages(db: Queryable, ids: string[]): Promise<string[]> {
  const { rows: files } = await db.query<{ id: string }>('SELECT id FROM files WHERE page_id = ANY ($1::uuid[])', [ids]);
  await db.query('DELETE FROM pages WHERE id = ANY ($1::uuid[])', [ids]);
  return deleteUnused(db, files.map((file) => file.id));
}

export function addVaultRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  const attempts = new RateLimit(20, 15 * 60_000);

  /** The space with this id, if it is this person's. */
  const own = async (ctx: Context) => {
    const { rows: [vault] } = await pool.query<{ id: string; name: string; proof_hash: Buffer; closed: boolean; openUntil: Date | null }>('SELECT id, name, proof_hash, closed_at IS NOT NULL AS closed, open_until AS "openUntil" FROM vaults WHERE id = $1 AND user_id = $2', [uuid(ctx.params.id), ctx.user!.id]);
    if (!vault) throw new HttpError(404, 'That Personal space does not exist.');
    return vault;
  };
  /** The same, to change what is in it. Nobody can do that once it is closed. */
  const ownOpen = async (ctx: Context) => {
    const vault = await own(ctx);
    if (vault.closed || stage() === 'off') refuseClosed();
    return vault;
  };
  /** Deletes a space with everything in it. After a move, pages that were never encrypted stay where they are. */
  const removeSpace = async (userId: string, id: string, { moved = false } = {}) => {
    const files = await transaction(pool, async (db) => {
      await lockTree(db);
      await db.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
      // Readable copies that a move out of Personal left behind go along.
      const { rows } = await db.query<{ id: string }>('DELETE FROM files WHERE vault_id = $1 OR (vault_owner = $2 AND NOT sealed) RETURNING id', [id, userId]);
      await db.query('DELETE FROM vaults WHERE id = $1 AND user_id = $2', [id, userId]);
      const plain = id === userId && !moved ? await deletePages(db, (await db.query<{ id: string }>(`SELECT id FROM pages WHERE ${PLAIN} FOR UPDATE`, [userId])).rows.map((page) => page.id)) : [];
      const { rowCount: left } = await db.query('SELECT 1 FROM vaults WHERE user_id = $1 AND closed_at IS NULL', [userId]);
      await db.query('UPDATE users SET first_space = CASE WHEN $2 THEN true WHEN $3 THEN false ELSE first_space END WHERE id = $1', [userId, !left || (moved && id === userId), id === userId]);
      return [...rows.map((file) => file.id), ...plain];
    });
    await Promise.all(files.map(removeStoredFile));
    await realtime.recheck();
    realtime.announce();
    realtime.tellPeople([userId], 'vault');
  };
  const named = async <T>(change: Promise<T>): Promise<T> => change.catch((error) => { throw error.constraint === 'vaults_name' ? new HttpError(409, 'You have a Personal space with that name already.') : error; });

  router.add('GET', '/api/vaults', 'member', async (ctx) => {
    const { rows: [found] } = await pool.query<{ first: boolean; plain: number }>(`SELECT first_space AS first, (SELECT count(*)::int FROM pages WHERE ${PLAIN}) AS plain FROM users WHERE id = $1`, [ctx.user!.id]);
    const { rows } = await pool.query<{ id: string; name: string; keys: unknown; seq: string; closed: boolean }>(`SELECT id, name, keys, seq, closed_at IS NOT NULL AS closed, coalesce(sealed_as, id) AS "sealedAs", asked_at IS NOT NULL AS asked, CASE WHEN open_until > now() THEN open_until END AS "openUntil"
       FROM vaults WHERE user_id = $1 ORDER BY closed_at IS NOT NULL, id <> user_id, created_at, id`, [ctx.user!.id]);
    const off = stage() === 'off';
    const vaults = await Promise.all(rows.map(async (vault) => ({ ...vault, closed: vault.closed || off, seq: Number(vault.seq), used: await sealedBytes(pool, vault.id) })));
    return { ...found, first: found.first && !off && !isOutside(ctx.user!), none: isOutside(ctx.user!), ends: personalEnd() && { until: personalEnd()!.until, off }, plainUsed: found.plain > 0 ? await plainBytes(pool, ctx.user!.id) : 0, vaults, max: settings.personalSpaces, maxBytes: maxBytes() };
  });

  /** Encrypts the space that everyone starts with (`first`), or adds another one. */
  router.add('POST', '/api/vaults', 'member', async (ctx) => {
    const user = ctx.user!;
    requirePersonal(user);
    const body = await readJson(ctx);
    const keys = readKeys(body.keys);
    const proof = proofHash(body.proof);
    const name = body.first === true ? 'Personal' : text(body.name, 'Name', { min: 1, max: 60 });
    const id = await named(transaction(pool, async (db) => {
      // One at a time, or two tabs could go over the limit together.
      const { rows: [{ first }] } = await db.query<{ first: boolean }>('SELECT first_space AS first FROM users WHERE id = $1 FOR UPDATE', [user.id]);
      const { rows: vaults } = await db.query<{ id: string }>('SELECT id FROM vaults WHERE user_id = $1 AND closed_at IS NULL', [user.id]);
      const hasKey = vaults.some((vault) => vault.id === user.id);
      if (body.first === true && (!first || hasKey)) throw new HttpError(409, 'Your Personal pages are already encrypted. Reload the page.');
      if (body.first !== true) {
        if (vaults.length + Number(first && !hasKey) >= settings.personalSpaces) throw new HttpError(403, settings.personalSpaces === 1 ? 'Everyone has one Personal space here. An admin can allow more.' : 'You can have at most {max} Personal spaces.', { values: { max: settings.personalSpaces } });
        if (first && !hasKey && name.toLowerCase() === 'personal') throw new HttpError(409, 'You have a Personal space with that name already.');
      }
      const { rows: [vault] } = await db.query<{ id: string }>('INSERT INTO vaults (id, user_id, name, keys, proof_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id', [body.first === true ? user.id : randomUUID(), user.id, name, keys, proof]);
      return vault.id;
    }));
    realtime.tellPeople([user.id], 'vault');
    return { id };
  });

  router.add('PATCH', '/api/vaults/:id', 'member', async (ctx) => {
    const { id } = await own(ctx);
    const name = text((await readJson(ctx)).name, 'Name', { min: 1, max: 60 });
    await named(pool.query('UPDATE vaults SET name = $2 WHERE id = $1', [id, name]));
    realtime.tellPeople([ctx.user!.id], 'vault');
  });

  /** A new passphrase or new recovery words. Being signed in is not enough, or an admin who reset the password could lock the owner out. */
  router.add('PUT', '/api/vaults/:id/keys', 'member', async (ctx) => {
    attempts.take(ctx.user!.id);
    const vault = await own(ctx);
    const body = await readJson(ctx);
    const keys = readKeys(body.keys);
    if (!timingSafeEqual(vault.proof_hash, proofHash(body.proof))) throw new HttpError(403, 'Unlock {name} first.', { values: { name: vault.name } });
    await pool.query('UPDATE vaults SET keys = $2 WHERE id = $1', [vault.id, keys]);
  });

  /**
   * Deletes a space with everything in it, also for someone who lost both the passphrase and the words. The first one
   * may not be encrypted, and then has no entry of its own. Nobody is left without any: the last one starts anew.
   */
  router.add('POST', '/api/vaults/:id/delete', 'member', async (ctx) => {
    const user = ctx.user!;
    const id = uuid(ctx.params.id);
    attempts.take(user.id);
    const { rows: [{ first }] } = await pool.query<{ first: boolean }>('SELECT first_space AS first FROM users WHERE id = $1', [user.id]);
    const name = id === user.id && first ? (await pool.query<{ name: string }>('SELECT name FROM vaults WHERE id = $1', [id])).rows[0]?.name ?? 'Personal' : (await own(ctx)).name;
    const body = await readJson(ctx);
    if (String(body.name ?? '').trim().toLowerCase() !== name.toLowerCase()) throw new HttpError(400, 'Type “{name}” to delete it.', { values: { name } });
    const { rows: [identity] } = await pool.query<{ secret: string }>(`SELECT secret FROM identities WHERE provider = 'password' AND user_id = $1`, [user.id]);
    if (identity && !(await verifyPassword(String(body.password ?? '').slice(0, 256), identity.secret))) throw new HttpError(403, 'Your password is not right.');
    await removeSpace(user.id, id);
  });

  // --- Entries ---

  /** The browser has moved everything in this space to My work, so what is left of it goes: the encrypted copies, the trash and the history. The proof takes the opened key. */
  router.add('POST', '/api/vaults/:id/moved', 'member', async (ctx) => {
    attempts.take(ctx.user!.id);
    const vault = await own(ctx);
    if (!timingSafeEqual(vault.proof_hash, proofHash((await readJson(ctx)).proof))) throw new HttpError(403, 'Unlock {name} first.', { values: { name: vault.name } });
    await removeSpace(ctx.user!.id, vault.id, { moved: true });
  });

  /** What was added to some documents after the entry named for each: `docs=<id>:<seq>,…`. */
  router.add('GET', '/api/vaults/:id/entries', 'member', async (ctx) => {
    const vault = await own(ctx);
    if (!mayRead(vault, ctx.url.searchParams.get('for') === 'move')) refuseClosed();
    const asked = (ctx.url.searchParams.get('docs') ?? '').split(',').filter(Boolean).slice(0, 200).map((item) => {
      const [doc, seq] = item.split(':');
      if (!/^\d{1,15}$/.test(seq ?? '')) throw new HttpError(400, 'The position is not valid.');
      return { doc: uuid(doc, 'document'), seq };
    });
    const { rows } = await pool.query<{ doc: string; seq: string; data: Buffer; total: string }>(
      `SELECT * FROM (
         SELECT e.doc, e.seq, e.data, sum(length(e.data)) OVER (ORDER BY e.seq) - length(e.data) AS total
         FROM vault_entries e JOIN unnest($2::uuid[], $3::bigint[]) AS a (doc, seq) ON a.doc = e.doc WHERE e.vault_id = $1 AND e.seq > a.seq
       ) found WHERE total < $4 ORDER BY seq`,
      [vault.id, asked.map((item) => item.doc), asked.map((item) => item.seq), MAX_ANSWER],
    );
    const size = rows.reduce((sum, row) => sum + row.data.length, 0);
    return { entries: rows.map(({ doc, seq, data }) => ({ doc, seq: Number(seq), data: data.toString('base64') })), more: size >= MAX_ANSWER };
  });

  /**
   * Adds entries. `upTo` on one replaces everything in its document up to that number, `drop` removes whole
   * documents. All of it happens or none.
   */
  router.add('POST', '/api/vaults/:id/entries', 'member', async (ctx) => {
    const { id } = await ownOpen(ctx);
    const body = await readJson(ctx, MAX_BODY);
    const entries = list(body.entries, 'entries', 1000).map((entry) => ({
      doc: uuid(entry.doc, 'document'), data: base64(entry.data, 'An entry', MAX_BODY),
      upTo: entry.upTo === undefined ? null : Number.isSafeInteger(entry.upTo) ? entry.upTo as number : null,
    }));
    const drop = Array.isArray(body.drop) ? body.drop.slice(0, 20_000).map((doc) => uuid(doc, 'document')) : [];
    const { seqs, used } = await transaction(pool, async (db) => {
      // Holds back other tabs, so that nobody sees a number before all lower ones are there.
      const { rows: [vault] } = await db.query<{ seq: string }>('UPDATE vaults SET seq = seq + $2 WHERE id = $1 AND closed_at IS NULL RETURNING seq', [id, entries.length]);
      if (!vault) throw new HttpError(404, 'That Personal space does not exist.');
      const first = Number(vault.seq) - entries.length + 1;
      let removed = 0;
      const remove = async (sql: string, values: unknown[]) => { for (const row of (await db.query<{ size: number }>(`DELETE FROM vault_entries WHERE vault_id = $1 AND ${sql} RETURNING length(data) AS size`, [id, ...values])).rows) removed += row.size; };
      if (drop.length > 0) await remove('doc = ANY ($2::uuid[])', [drop]);
      for (const [index, entry] of entries.entries()) {
        if (entry.upTo !== null) await remove('doc = $2 AND seq <= $3', [entry.doc, entry.upTo]);
        await db.query('INSERT INTO vault_entries (vault_id, seq, doc, data) VALUES ($1, $2, $3, $4)', [id, first + index, entry.doc, entry.data]);
      }
      const added = entries.reduce((sum, entry) => sum + entry.data.length, 0);
      return { seqs: entries.map((_, index) => first + index), used: await checkText(db, ctx.user!.id, id, added, removed) };
    });
    realtime.tellPeople([ctx.user!.id], 'vault');
    return { seqs, used, max: maxBytes() };
  });

  // --- Files ---

  router.add('PUT', '/api/vaults/:id/files/:file', 'member', async (ctx) => {
    const vault = await ownOpen(ctx);
    const id = uuid(ctx.params.file);
    if ((await pool.query('SELECT 1 FROM files WHERE id = $1', [id])).rowCount) throw new HttpError(409, 'That file exists already.');
    // Before a large file is sent for nothing, and again once its size is certain.
    await requireRoom(pool, ctx.user!.id, vault.id, Number(ctx.req.headers['content-length'] ?? 0));
    await receiveFile(ctx, id, (size, keep) => transaction(pool, async (db) => {
      if (!(await db.query('SELECT 1 FROM vaults WHERE id = $1 AND closed_at IS NULL FOR UPDATE', [vault.id])).rowCount) refuseClosed();
      await requireRoom(db, ctx.user!.id, vault.id, size);
      await db.query(`INSERT INTO files (id, name, type, size, created_by, vault_owner, vault_id, sealed) VALUES ($1, '', 'application/octet-stream', $2, $3, $3, $4, true)`, [id, size, ctx.user!.id, vault.id]);
      await keep();
    }));
    return { used: await sealedBytes(pool, vault.id), max: maxBytes() };
  });

  /** The readable copy of a file on a page that is about to leave Personal. Moving the page out ties the two together. */
  router.add('PUT', '/api/vault/opened-files/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const name = cleanFileName(ctx.url.searchParams.get('name'));
    if ((await pool.query('SELECT 1 FROM files WHERE id = $1', [id])).rowCount) throw new HttpError(409, 'That file exists already.');
    // Left behind by moves that were cut short.
    const { rows: old } = await pool.query<{ id: string }>(`DELETE FROM files WHERE vault_owner = $1 AND NOT sealed AND created_at < now() - interval '1 day' RETURNING id`, [ctx.user!.id]);
    await Promise.all(old.map((file) => removeStoredFile(file.id)));
    const type = INLINE[/\.[^.]*$/.exec(name)?.[0].toLowerCase() ?? ''] ?? 'application/octet-stream';
    await receiveFile(ctx, id, (size, keep) => transaction(pool, async (db) => {
      await db.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [ctx.user!.id]);
      await requireOpened(db, ctx.user!.id, size);
      await db.query('INSERT INTO files (id, name, type, size, created_by, vault_owner) VALUES ($1, $2, $3, $4, $5, $5)', [id, name, type, size, ctx.user!.id]);
      await keep();
    }));
  });

  router.add('POST', '/api/vault/delete-files', 'member', async (ctx) => {
    const body = await readJson(ctx, 1024 * 1024);
    const ids = Array.isArray(body.ids) ? body.ids.map((id) => uuid(id, 'file')) : [];
    // `opened` is for readable copies that a move left behind when it was cut short.
    const { rows } = await pool.query<{ id: string; size: string }>('DELETE FROM files WHERE vault_owner = $1 AND (id = ANY ($2::uuid[]) OR ($3 AND NOT sealed)) RETURNING id, size', [ctx.user!.id, ids, body.opened === true]);
    await Promise.all(rows.map((file) => removeStoredFile(file.id)));
    return { bytes: rows.reduce((sum, file) => sum + Number(file.size), 0) };
  });

  // --- Encrypting what is there already ---

  const DATABASES = `SELECT id FROM pages WHERE ${PLAIN} AND kind = 'database'`;
  /** Everything around the text of the pages that are not encrypted yet. */
  router.add('GET', '/api/vault/plain', 'member', async (ctx) => {
    const mine = async (sql: string) => (await pool.query(sql, [ctx.user!.id])).rows;
    return {
      pages: await mine(
        `SELECT id, parent_id AS "parentId", kind, title, icon, wide, template, position, cells, trash_root AS "trashRoot", trashed_at AS "trashedAt", created_at AS "createdAt", updated_at AS "updatedAt", updated_at::text AS stamp
         FROM pages WHERE ${PLAIN} ORDER BY created_at, id`,
      ),
      columns: await mine(
        `SELECT id, database_id AS "databaseId", position, name, type, options, target_id AS "targetId", relation_id AS "relationId", side, deleted_at AS "deletedAt", converted_to AS "convertedTo"
         FROM database_columns WHERE database_id IN (${DATABASES})`,
      ),
      views: await mine(`SELECT id, database_id AS "databaseId", position, name, type, config FROM database_views WHERE database_id IN (${DATABASES})`),
      links: await mine(`SELECT relation_id AS "relationId", a, b, linked_at AS "linkedAt" FROM row_links WHERE a IN (SELECT id FROM pages WHERE ${PLAIN}) AND b IN (SELECT id FROM pages WHERE ${PLAIN})`),
    };
  });

  router.add('GET', '/api/vault/plain/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    if (realtime.isOpen(id)) throw new HttpError(409, 'This page is still open.');
    const one = async (sql: string) => (await pool.query(sql, [ctx.user!.id, id])).rows;
    const mine = `page_id = $2 AND EXISTS (SELECT 1 FROM pages p WHERE p.id = $2 AND p.owner_id = $1 AND NOT p.work)`;
    const [page] = await one(`SELECT content, updated_at::text AS stamp FROM pages WHERE id = $2 AND ${PLAIN}`);
    if (!page) throw new HttpError(404, 'That page does not exist.');
    return {
      ...page,
      versions: await one(`SELECT id, title, content, started_at AS "startedAt", saved_at AS "savedAt" FROM page_versions WHERE ${mine} ORDER BY saved_at`),
      changes: await one(`SELECT id, column_id AS "columnId", column_name AS name, type, before, after, before_text AS "beforeText", after_text AS "afterText", started_at AS "startedAt", changed_at AS at FROM row_changes WHERE ${mine}`),
      comments: await one(`SELECT t.quote, c.body, c.created_at AS "createdAt" FROM comment_threads t JOIN comments c ON c.thread_id = t.id WHERE t.${mine} ORDER BY t.created_at, t.id, c.created_at`),
    };
  });

  /** The browser has encrypted these pages, so the readable ones go. One that changed in the meantime stays, to be done again. */
  router.add('POST', '/api/vault/adopted', 'member', async (ctx) => {
    const user = ctx.user!;
    const body = await readJson(ctx, 4 * 1024 * 1024);
    const wanted = list(body.pages, 'pages', 50_000).map((page) => ({ id: uuid(page.id, 'page'), stamp: text(page.stamp, 'Stamp', { max: 40 }) })).filter((page) => !realtime.isOpen(page.id));
    const { gone, files } = await transaction(pool, async (db) => {
      await lockTree(db);
      if (!(await db.query('SELECT 1 FROM vaults WHERE id = $1', [user.id])).rowCount) throw new HttpError(409, 'Personal is not encrypted.');
      const { rows: ready } = await db.query<{ id: string }>(
        `SELECT p.id FROM pages p JOIN unnest($2::uuid[], $3::text[]) AS w (id, stamp) ON w.id = p.id AND w.stamp = p.updated_at::text WHERE p.owner_id = $1 AND NOT p.work FOR UPDATE OF p`,
        [user.id, wanted.map((page) => page.id), wanted.map((page) => page.stamp)],
      );
      const ids = ready.map((page) => page.id);
      return { gone: ids, files: await deletePages(db, ids) };
    });
    await Promise.all(files.map(removeStoredFile));
    await realtime.recheck();
    realtime.announce();
    return { gone };
  });

  // --- Leaving Personal ---

  /** Pages that the browser opened, to be ordinary ones from now on. The first is the top, and each comes after the one it is in. */
  router.add('POST', '/api/vault/move-out', 'member', async (ctx) => {
    const user = ctx.user!;
    refuseOutside(user);
    const body = await readJson(ctx, MAX_BODY);
    let parentId = body.parentId == null ? null : uuid(body.parentId, 'parent page');
    const before = body.before == null ? null : uuid(body.before, 'position');
    let lands = false;
    const pages = list(body.pages, 'pages', MAX_PAGES);
    if (pages.length === 0) throw new HttpError(400, 'There is no page to move.');
    const known = new Map<string, 'page' | 'database' | 'synced'>();
    const top = uuid(pages[0].id, 'page');

    const columns = list(body.columns, 'columns', 10_000).map((column) => {
      const type = COLUMN_TYPES.find((one) => one === column.type);
      if (!type) throw new HttpError(400, 'A column is not valid.');
      const options = (type === 'select' || type === 'multiselect' ? list(column.options, 'options', 200) : []).map((option): Option => (
        { id: uuid(option.id, 'option'), name: text(option.name, 'Option', { min: 1, max: 100 }), color: OPTION_COLORS.find((color) => color === option.color) ?? 'gray' }));
      const reference = type === 'reference';
      return {
        id: uuid(column.id, 'column'), databaseId: uuid(column.databaseId, 'database'), position: Number(column.position) | 0, name: text(column.name, 'Name', { min: 1, max: 100 }), type, options,
        targetId: reference ? uuid(column.targetId, 'database') : null, relationId: reference ? uuid(column.relationId, 'reference') : null, side: reference ? (column.side === 'b' ? 'b' : 'a') : null,
      };
    });

    const ready = pages.map((page, index) => {
      const id = uuid(page.id, 'page');
      const kind = page.kind === 'database' || page.kind === 'synced' ? page.kind : 'page';
      const parent = index === 0 ? null : uuid(page.parentId, 'parent page');
      const holder = parent && known.get(parent);
      if ((parent && !holder) || known.has(id) || holder === 'synced' || (holder === 'database' && kind !== 'page') || (index === 0 && kind === 'synced')) throw new HttpError(400, 'The pages are not in a valid order.');
      known.set(id, kind);
      const cells: Values = {};
      for (const column of columns) {
        if (holder !== 'database' || column.databaseId !== parent) continue;
        const raw = (page.cells as Record<string, unknown> | undefined)?.[column.id];
        if (raw === undefined || column.type === 'reference') continue;
        const value = checkValue(column as Column, raw);
        if (value !== undefined && value !== null) cells[column.id] = value;
      }
      const content = Array.isArray(page.content) && kind !== 'database' ? page.content : [];
      let ydoc: Buffer;
      try { ydoc = Buffer.from(blocksToUpdate(content)); } catch { throw new HttpError(400, 'The text of a page is not valid.'); }
      return { id, parent, kind, position: index, title: text(page.title ?? '', 'Title', { max: 500 }), icon: readIcon(page.icon), wide: page.wide === true, template: page.template === true && kind === 'page', cells, content: JSON.stringify(content).replaceAll('\\u0000', ''), body: blocksToText(content), ydoc };
    });
    const views = list(body.views, 'views', 10_000).map((view) => {
      const type = VIEW_TYPES.find((one) => one === view.type);
      if (!type) throw new HttpError(400, 'A view is not valid.');
      return { databaseId: uuid(view.databaseId, 'database'), position: Number(view.position) | 0, name: text(view.name, 'Name', { min: 1, max: 100 }), type, config: cleanConfig(view.config) };
    });
    for (const { databaseId, targetId } of columns) if (known.get(databaseId) !== 'database' || (targetId && known.get(targetId) !== 'database')) throw new HttpError(400, 'A column belongs to another database.');
    for (const { databaseId } of views) if (known.get(databaseId) !== 'database') throw new HttpError(400, 'A view belongs to another database.');
    const parentOf = new Map(ready.map((page) => [page.id, page.parent]));
    const links = list(body.links, 'references', 100_000).map((link) => ({ relation: uuid(link.relationId, 'reference'), a: uuid(link.a, 'row'), b: uuid(link.b, 'row') }));
    for (const link of links) {
      const ends = columns.filter((column) => column.relationId === link.relation);
      const fits = (row: string, side: string) => ends.some((column) => column.side === side && parentOf.get(row) === column.databaseId);
      if (!fits(link.a, 'a') || !fits(link.b, 'b')) throw new HttpError(400, 'A reference is not valid.');
    }
    const files = list(body.files, 'files', 10_000).map((file) => ({ id: uuid(file.id, 'file'), page: uuid(file.page, 'page') })).filter((file) => known.has(file.page));

    await transaction(pool, async (db: Queryable) => {
      await lockTree(db);
      const space = parentId ? (await requireLevel(db, user, parentId, 'edit')).space : spaceIn({ space: body.space }) ?? 'workspace';
      if (space === 'personal') throw new HttpError(400, 'Choose where the page should go.');
      // In the workspace always at the top level, like a page that was not encrypted (pages.ts).
      lands = space === 'workspace';
      if (lands) parentId = null;
      if (parentId) await refuseInside(db, parentId, ready[0].kind);
      const { rows: moved } = await db.query<{ id: string }>('SELECT id FROM pages WHERE id = ANY ($1::uuid[])', [ready.map((page) => page.id)]);
      if (moved.length > 0) throw new HttpError(409, 'This page was moved already. Reload to see it.', { moved: moved.map((page) => page.id) });
      await requireFreeIds(db, ready.map((page) => page.id));
      // A relation belongs to two columns that exist together. Joining one from outside would open up what it links.
      const { rowCount: taken } = await db.query('SELECT 1 FROM database_columns WHERE id = ANY ($1::uuid[]) OR relation_id = ANY ($2::uuid[])', [columns.map((column) => column.id), columns.flatMap((column) => column.relationId ?? [])]);
      if (taken) throw new HttpError(409, 'A column of this page exists already. Reload the page and try again.');
      for (const page of ready) {
        await db.query(
          `INSERT INTO pages (id, parent_id, position, title, icon, kind, cells, content, body, ydoc, owner_id, work, created_by, updated_by, wide, template) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13, $14, $15)`,
          [page.id, page.parent, page.position, page.title, page.icon, page.kind, JSON.stringify(page.cells), page.content, page.body, page.ydoc, ownerIn(space, user), space === 'work', user.id, page.wide, page.template],
        );
      }
      for (const column of columns) {
        await db.query(
          'INSERT INTO database_columns (id, database_id, position, name, type, options, target_id, relation_id, side) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
          [column.id, column.databaseId, column.position, column.name, column.type, JSON.stringify(column.options), column.targetId, column.relationId, column.side],
        );
      }
      for (const view of views) await db.query('INSERT INTO database_views (database_id, position, name, type, config) VALUES ($1, $2, $3, $4, $5)', [view.databaseId, view.position, view.name, view.type, JSON.stringify(view.config)]);
      for (const link of links) await db.query('INSERT INTO row_links (relation_id, a, b) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [link.relation, link.a, link.b]);
      for (const page of ready) await shareFiles(db, user, page.id, filesIn(page.content + JSON.stringify(page.cells)));
      for (const file of files) await db.query('UPDATE files SET page_id = $2, vault_owner = NULL WHERE id = $1 AND vault_owner = $3 AND NOT sealed', [file.id, file.page, user.id]);
      await place(db, top, parentId, before);
      if (lands) {
        await land(db, top, user.id);
        await recordPage(db, 'page-moved', user.id, top, { to: space });
      }
    });
    await pagesChanged(pool, realtime, [top]);
    realtime.announce();
    if (lands) await tellAdmins(pool, realtime, user.id, top);
  });
}
