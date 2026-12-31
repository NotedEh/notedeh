import type pg from 'pg';
import type { Role } from '../shared/permissions.ts';
import { allLevels, closedBy, mayShare, ownerIn, pageLevel, requireLevel, spaceOf, type Space } from './access.ts';
import { record, recordPage, recordVisit } from './activity.ts';
import { addDefaults } from './databases.ts';
import { LOCK_ACCOUNTS, LOCK_PAGE_TREE, transaction, type Queryable } from './db.ts';
import { cleanFiles } from './files.ts';
import { speakerOf } from './language.ts';
import { HttpError, isAdmin, isOutside, readJson, text, uuid, type Router, type User } from './http.ts';
import { land, landedNoMore, landedOf, tellAdmins } from './landing.ts';
import { grantedOutside, openToOutside, outsiders, requireForOutsiders } from './guests.ts';
import { requirePersonal } from './personal.ts';
import { MORE, outranks, requirePermission } from './permissions.ts';
import type { Realtime } from './realtime.ts';
import { requireRoom } from './space-size.ts';

export const lockTree = (db: Queryable) => db.query('SELECT pg_advisory_xact_lock($1)', [LOCK_PAGE_TREE]);

/** Puts a page among the live children of `parentId`, or at the top of the space it is in, in front of `before` or at the end. */
export async function place(db: Queryable, id: string, parentId: string | null, before: string | null): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT s.id FROM pages p JOIN pages s ON s.owner_id IS NOT DISTINCT FROM p.owner_id AND s.work = p.work
     WHERE p.id = $2 AND s.id <> $2 AND s.parent_id IS NOT DISTINCT FROM $1 AND s.trash_root IS NULL ORDER BY s.position, s.created_at, s.id`,
    [parentId, id],
  );
  const order = rows.map((row) => row.id);
  const index = before === null ? -1 : order.indexOf(before);
  order.splice(index === -1 ? order.length : index, 0, id);
  await db.query('UPDATE pages SET parent_id = $2 WHERE id = $1', [id, parentId]);
  await db.query('UPDATE pages p SET position = o.n FROM unnest($1::uuid[]) WITH ORDINALITY AS o (id, n) WHERE p.id = o.id AND p.position <> o.n', [order]);
}

/** One emoji. Anything longer would run over what is next to it. */
export function readIcon(value: unknown): string {
  const icon = text(value ?? '', 'Icon', { max: 32 });
  if ([...new Intl.Segmenter().segment(icon)].length > 1) throw new HttpError(400, 'An icon is a single emoji.');
  return icon;
}

/** The space a request names, if it does. Tabs opened before 1.5 send `personal` instead. */
export function spaceIn(body: Record<string, unknown>): Space | undefined {
  if (body.space === undefined) return body.personal === undefined ? undefined : body.personal === true ? 'personal' : 'workspace';
  if (body.space !== 'workspace' && body.space !== 'work' && body.space !== 'personal') throw new HttpError(400, 'That space does not exist.');
  return body.space;
}

export const requireTop = (db: Queryable, user: User) => requirePermission(db, user, 'pages.top', 'You do not have permission to make pages at the top level of the workspace. Put it inside another page.');
/** Deleting, also from the trash. Someone's own spaces are up to them. */
const requireTrash = async (db: Queryable, user: User, space: Space) => { if (space === 'workspace') await requirePermission(db, user, 'pages.trash', 'You do not have permission to delete workspace pages.'); };

/** `space` only matters without a parent: inside another page, a page is in the space of that page. */
type NewPage = { /** Made by someone who was offline, so that sending it twice makes one page. */ id?: string; parentId: string | null; space?: Space; title: string; kind: 'page' | 'database' | 'synced' };

const NEW_PAGE = `id, parent_id AS "parentId", title, icon, kind, wide, template, false AS restricted, ${spaceOf('pages')} AS space`;
type InsertedPage = { id: string; parentId: string | null; /** It was there already. */ known?: true };

/** Refuses ids that a browser chose, when they lead to the address of a page that is there or was deleted for good. */
export async function requireFreeIds(db: Queryable, ids: string[]): Promise<void> {
  const { rowCount: taken } = await db.query(
    `SELECT 1 FROM unnest($1::uuid[]) AS wanted (id) WHERE EXISTS (SELECT 1 FROM pages p WHERE page_code(p.id) = page_code(wanted.id)) OR EXISTS (SELECT 1 FROM taken_codes WHERE code = page_code(wanted.id)) LIMIT 1`, [ids]);
  if (taken) throw new HttpError(409, 'This page cannot be made again.');
}

/** Adds a page at the end of a page, a database or a space. The caller holds the tree lock. */
export async function insertPage(db: Queryable, user: User, { id, parentId, space = 'workspace', title, kind }: NewPage): Promise<InsertedPage> {
  if (id) {
    const { rows: [known] } = await db.query<InsertedPage & { mine: boolean }>(`SELECT ${NEW_PAGE}, 'edit' AS level, created_by = $2 AND trash_root IS NULL AS mine FROM pages WHERE id = $1`, [id, user.id]);
    if (known && (!known.mine || (await pageLevel(db, user, id))?.level !== 'edit')) throw new HttpError(409, 'This page cannot be made again.');
    if (known) return { ...known, known: true };
    await requireFreeIds(db, [id]);
  }
  if (parentId) space = (await requireLevel(db, user, parentId, 'edit')).space;
  if (space === 'personal' && (await db.query('SELECT 1 FROM users WHERE id = $1 AND (NOT first_space OR EXISTS (SELECT 1 FROM vaults WHERE id = $1))', [user.id])).rowCount) throw new HttpError(409, 'Your Personal pages are encrypted. Unlock Personal to add one.');
  if (space === 'personal') { requirePersonal(user); await requireRoom(db, user.id, null); }
  if (!parentId && space === 'workspace') await requireTop(db, user);
  if (parentId) await refuseInside(db, parentId, kind);
  else if (kind === 'synced') throw new HttpError(400, 'A synced block needs a page to belong to.');
  const { rows } = await db.query<InsertedPage>(
    `INSERT INTO pages (id, parent_id, position, title, created_by, updated_by, owner_id, work, kind) VALUES (coalesce($7::uuid, gen_random_uuid()), $1, 0, $2, $3, $3, $4, $5, $6)
     RETURNING ${NEW_PAGE}, 'edit' AS level`,
    [parentId, title, user.id, ownerIn(space, user), space === 'work', kind, id ?? null],
  );
  if (kind === 'database') await addDefaults(db, rows[0].id, speakerOf(user));
  await place(db, rows[0].id, parentId, null);
  return rows[0];
}

export async function refuseInside(db: Queryable, parentId: string, kind: string): Promise<void> {
  const { rows: [parent] } = await db.query<{ kind: string }>('SELECT kind FROM pages WHERE id = $1', [parentId]);
  if (parent?.kind === 'synced') throw new HttpError(400, 'A synced block cannot hold pages. Put it on the page around it instead.');
  if (parent?.kind !== 'database' || kind === 'page') return;
  throw new HttpError(400, kind === 'database' ? 'A database cannot be a row of a database. Put it on a page instead.' : 'A synced block cannot be a row of a database. Put it on a page instead.');
}

/** Tells every open tab that shows these pages, as rows, as references or in the tree. */
export async function pagesChanged(db: Queryable, realtime: Realtime, ids: string[], databases: string[] = []): Promise<void> {
  // The pages themselves where they are rows, and the rows that refer to them.
  const { rows } = await db.query<{ id: string; database: string | null; own: boolean }>(
    `SELECT p.id, CASE WHEN d.kind = 'database' THEN d.id END AS database, p.id = ANY ($1::uuid[]) AS own FROM pages p LEFT JOIN pages d ON d.id = p.parent_id
     WHERE p.id = ANY ($1::uuid[]) OR p.id IN (SELECT a FROM row_links WHERE b = ANY ($1::uuid[]) UNION SELECT b FROM row_links WHERE a = ANY ($1::uuid[]))`,
    [ids],
  );
  const changed = new Map<string, string[]>(databases.map((id) => [id, [...ids]]));
  for (const row of rows) if (row.database) changed.set(row.database, [...(changed.get(row.database) ?? []), row.id]);
  for (const [database, pages] of changed) realtime.tellDatabase(database, pages);
  await realtime.announcePages(ids);
  if (rows.some((row) => row.own && !row.database)) realtime.announce();
}

/** What there is to say about pages, apart from their text: that travels over the live connection. A page in the trash cannot be edited, so its text comes along. */
export async function pageDetails(db: Queryable, ids: string[]) {
  const { rows } = await db.query<{ id: string; kind: string }>(
    `SELECT p.id, p.kind, p.title, p.icon, p.trash_root AS "trashRoot", CASE WHEN p.trash_root IS NOT NULL THEN p.content END AS content,
            p.created_at AS "createdAt", c.name AS "createdBy", c.id AS "createdById", coalesce(r.updated_at, p.updated_at) AS "updatedAt", u.name AS "updatedBy", u.id AS "updatedById",
            p.origin || jsonb_build_object('by', coalesce(o.name, p.origin ->> 'by')) AS origin
     FROM pages p
     -- The last change in a database is most often one in a row.
     LEFT JOIN LATERAL (SELECT updated_at, updated_by FROM pages WHERE parent_id = p.id AND p.kind = 'database' AND trash_root IS NULL AND updated_at > p.updated_at ORDER BY updated_at DESC LIMIT 1) r ON true
     LEFT JOIN users c ON c.id = p.created_by LEFT JOIN users u ON u.id = CASE WHEN r.updated_at IS NULL THEN p.updated_by ELSE r.updated_by END LEFT JOIN users o ON o.id = p.origin_user WHERE p.id = ANY ($1::uuid[])`,
    [ids],
  );
  return rows;
}

export function addPageRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  /** After anything that can change who sees what: move open editors to their new rights, then refresh everyone's tree. */
  const treeChanged = async (ids: string[], databases: (string | null)[] = []) => {
    await realtime.recheck();
    await pagesChanged(pool, realtime, ids, databases.filter((id) => id !== null));
    realtime.announce();
  };

  router.add('GET', '/api/pages', 'member', async (ctx) => {
    const levels = await allLevels(pool, ctx.user!);
    const { rows } = await pool.query<{ id: string; parentId: string | null; kind: string }>(
      `SELECT id, parent_id AS "parentId", kind, title, icon, wide, template, coalesce(everyone = 'none', false) AS "restricted", ${landedOf('pages')}, ${spaceOf('pages')} AS space
       FROM pages WHERE trash_root IS NULL AND kind <> 'synced' ORDER BY position, created_at, id`,
    );
    // A database can have thousands of rows, so neither they nor what is inside them is part of the tree.
    const all = new Map(rows.map((page) => [page.id, page]));
    const inDatabase = (page: { parentId: string | null }): boolean => {
      for (let parent = page.parentId && all.get(page.parentId); parent; parent = parent.parentId && all.get(parent.parentId)) if (parent.kind === 'database') return true;
      return false;
    };
    const visible = rows.filter((page) => levels.get(page.id) && (!inDatabase(page) || !levels.get(page.parentId!)));
    // A shared page inside a page this person cannot see shows up at the top level, without a hint of what is above it.
    return { pages: visible.map((page) => ({ ...page, level: levels.get(page.id), parentId: page.parentId && levels.get(page.parentId) ? page.parentId : null })) };
  });

  router.add('POST', '/api/pages', 'member', async (ctx) => {
    const body = await readJson(ctx);
    const parentId = body.parentId == null ? null : uuid(body.parentId, 'parent page');
    const title = text(body.title ?? '', 'Title', { max: 500 });
    const kind = body.kind === 'database' || body.kind === 'synced' ? body.kind : 'page';
    const space = spaceIn(body);
    const id = body.id === undefined ? undefined : uuid(body.id, 'page');
    const page = await transaction(pool, async (db) => {
      await lockTree(db);
      return insertPage(db, ctx.user!, { id, parentId, space, title, kind });
    });
    await pagesChanged(pool, realtime, [page.id]);
    return { page };
  });

  /** Pages that are not in the tree, such as rows, together with the pages they are in. */
  /** The page that an address leads to. Whoever cannot open it gets the same answer as for one that does not exist. */
  router.add('GET', '/api/addresses/:code', 'member', async (ctx) => {
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM pages WHERE page_code(id) = $1 ORDER BY id', [ctx.params.code]);
    for (const { id } of rows) if ((await pageLevel(pool, ctx.user!, id))?.level) return { id };
    throw new HttpError(404, 'This page does not exist, or it is not shared with you.');
  });

  router.add('GET', '/api/lookup', 'member', async (ctx) => {
    const ids = (ctx.url.searchParams.get('ids') ?? '').split(',').filter(Boolean).slice(0, 200).map((id) => uuid(id, 'page'));
    const levels = await allLevels(pool, ctx.user!);
    const { rows } = await pool.query<{ id: string; parentId: string | null }>(
      `WITH RECURSIVE up AS (
         SELECT id, parent_id FROM pages WHERE id = ANY ($1::uuid[]) AND trash_root IS NULL
         UNION SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id
       )
       SELECT p.id, p.parent_id AS "parentId", p.kind, p.title, p.icon, p.wide, p.template, coalesce(p.everyone = 'none', false) AS "restricted", ${landedOf('p')}, ${spaceOf('p')} AS space
       FROM pages p JOIN up USING (id) WHERE p.trash_root IS NULL`,
      [ids],
    );
    return { pages: rows.filter((page) => levels.get(page.id)).map((page) => ({ ...page, level: levels.get(page.id), parentId: page.parentId && levels.get(page.parentId) ? page.parentId : null })) };
  });

  /** Finds pages and rows by title, for menus that link to one. `in` limits it to the rows of a database. */
  router.add('GET', '/api/find', 'member', async (ctx) => {
    const query = text(ctx.url.searchParams.get('q') ?? '', 'Search', { max: 200 }).toLowerCase();
    const inside = ctx.url.searchParams.get('in');
    const levels = await allLevels(pool, ctx.user!);
    const { rows } = await pool.query<{ id: string }>(
      `SELECT p.id, p.title, p.icon, p.parent_id AS "parentId", d.title AS "parentTitle" FROM pages p LEFT JOIN pages d ON d.id = p.parent_id
       WHERE p.trash_root IS NULL AND p.kind <> 'synced' AND strpos(lower(p.title), $1) > 0 AND ($2::uuid IS NULL OR (p.parent_id = $2 AND NOT p.template))
       ORDER BY strpos(lower(p.title), $1) = 1 DESC, p.updated_at DESC`,
      [query, inside === null ? null : uuid(inside, 'database')],
    );
    const found = (rows as { id: string; title: string; icon: string; parentId: string | null; parentTitle: string | null }[]).filter((page) => levels.get(page.id)).slice(0, 20);
    return { pages: found.map(({ parentId, parentTitle, ...page }) => ({ ...page, parentTitle: parentId && levels.get(parentId) ? parentTitle || speakerOf(ctx.user!).t('Untitled') : null })) };
  });

  /** Synced blocks that can be shown on another page, the last changed first. */
  router.add('GET', '/api/synced', 'member', async (ctx) => {
    const query = text(ctx.url.searchParams.get('q') ?? '', 'Search', { max: 200 }).toLowerCase();
    const levels = await allLevels(pool, ctx.user!);
    const { rows } = await pool.query<{ id: string; text: string; pageTitle: string }>(
      `SELECT s.id, left(s.body, 160) AS text, p.title AS "pageTitle" FROM pages s JOIN pages p ON p.id = s.parent_id
       WHERE s.kind = 'synced' AND s.trash_root IS NULL AND s.body <> '' AND (strpos(s.search_text, $1) > 0 OR strpos(lower(p.title), $1) > 0) ORDER BY s.updated_at DESC`,
      [query],
    );
    return { blocks: rows.filter((block) => levels.get(block.id)).slice(0, 20) };
  });

  router.add('GET', '/api/pages/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const { canManage } = await requireLevel(pool, ctx.user!, id, 'view', { inTrash: true });
    await recordVisit(pool, ctx.user!, id);
    const [page] = await pageDetails(pool, [id]);
    // So that whoever writes there knows who reads along.
    const outside = !isOutside(ctx.user!) && await openToOutside(pool, (await ruleSource(pool, id))?.id);
    return { page: { ...page, canManage, outside } };
  });

  router.add('PATCH', '/api/pages/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    const title = body.title === undefined ? null : text(body.title, 'Title', { max: 500 });
    const icon = body.icon === undefined ? null : readIcon(body.icon);
    if (body.wide !== undefined && typeof body.wide !== 'boolean') throw new HttpError(400, 'The width is not valid.');
    if (body.template !== undefined && typeof body.template !== 'boolean') throw new HttpError(400, 'Whether this is a template is not valid.');
    if (body.importSeen !== undefined && body.importSeen !== true) throw new HttpError(400, 'The note about the import can only be put away.');
    await requireLevel(pool, ctx.user!, id, 'edit');
    // Neither how a page is shown nor what it is used for is an edit of what it says.
    if (body.template !== undefined && !(await pool.query(`UPDATE pages SET template = $2 WHERE id = $1 AND kind = 'page'`, [id, body.template])).rowCount) throw new HttpError(400, 'Only a page can be a template.');
    if (body.importSeen) await pool.query(`UPDATE pages SET origin = origin || '{"seen": true}' WHERE id = $1`, [id]);
    if (body.wide !== undefined) await pool.query('UPDATE pages SET wide = $2 WHERE id = $1', [id, body.wide]);
    // What it was for someone who changed it offline. If someone else changed it since, it stays, and they are asked.
    const was = (typeof body.was === 'object' && body.was !== null ? body.was : {}) as Record<string, unknown>;
    const clashes: Record<string, { now: string; by: string | null }> = {};
    if (title !== null || icon !== null) await transaction(pool, async (db) => {
      const { rows: [now] } = await db.query<{ title: string; icon: string; by: string | null }>('SELECT p.title, p.icon, u.name AS by FROM pages p LEFT JOIN users u ON u.id = p.updated_by WHERE p.id = $1 FOR UPDATE OF p', [id]);
      const take = (name: 'title' | 'icon', wanted: string | null) => {
        if (wanted === null || was[name] === undefined || now[name] === was[name] || now[name] === wanted) return wanted;
        clashes[name] = { now: now[name], by: now.by };
        return null;
      };
      const [newTitle, newIcon] = [take('title', title), take('icon', icon)];
      if (newTitle !== null || newIcon !== null) await db.query('UPDATE pages SET title = coalesce($2, title), icon = coalesce($3, icon), updated_at = now(), updated_by = $4 WHERE id = $1', [id, newTitle, newIcon, ctx.user!.id]);
    });
    await pagesChanged(pool, realtime, [id]);
    return { clashes };
  });

  router.add('POST', '/api/pages/:id/move', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    let parentId = body.parentId == null ? null : uuid(body.parentId, 'parent page');
    const before = body.before == null ? null : uuid(body.before, 'position');
    const asked = spaceIn(body);
    let lands = false;
    let clash: { title: string | null } | undefined;
    const from = await transaction(pool, async (db) => {
      await lockTree(db);
      const { space: oldSpace } = await requireLevel(db, ctx.user!, id, 'edit');
      // At the top level a page stays in the space it is in unless the request names another one.
      let space = asked ?? oldSpace;
      const { rows: [{ parent_id: oldParent, kind }] } = await db.query<{ parent_id: string | null; kind: string }>('SELECT parent_id, kind FROM pages WHERE id = $1', [id]);
      if (kind === 'synced') throw new HttpError(400, 'A synced block stays with the page it was made on.');
      // Moved offline from a place where it is not any more. Then someone else moved it too.
      if (body.was !== undefined) {
        const seen = oldParent && (await pageLevel(db, ctx.user!, oldParent))?.level ? oldParent : null;
        if (seen !== (body.was as { parentId?: unknown } | null)?.parentId && seen !== parentId) {
          clash = { title: seen && (await db.query<{ title: string }>('SELECT title FROM pages WHERE id = $1', [seen])).rows[0].title };
          return null;
        }
      }
      if (parentId) {
        space = (await requireLevel(db, ctx.user!, parentId, 'edit')).space;
      }
      // Into the workspace only at the top level, wherever it was dropped: inside another page it would be open to whoever opens that one.
      lands = oldSpace === 'personal' && space === 'workspace';
      if (lands) parentId = null;
      if (!parentId && space === 'workspace' && (oldParent || oldSpace !== 'workspace')) await requireTop(db, ctx.user!);
      if (parentId) {
        await refuseInside(db, parentId, kind);
        const { rowCount } = await db.query(
          `WITH RECURSIVE up AS (
             SELECT id, parent_id FROM pages WHERE id = $1
             UNION ALL SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id
           ) SELECT 1 FROM up WHERE id = $2`,
          [parentId, id],
        );
        if (rowCount) throw new HttpError(400, 'A page cannot be moved inside itself.');
      } else if (oldParent && !(await allLevels(db, ctx.user!)).get(oldParent)) {
        // This person sees the page at the top level only because its real parent is hidden from them.
        throw new HttpError(403, 'This page belongs to a page you cannot see, so it cannot be reordered.');
      }
      if (isOutside(ctx.user!) && oldSpace === 'workspace') {
        // What is shared with them stays where it is shared. They can only put things in order in there.
        const [here, there] = [await ruleSource(db, id), parentId && await ruleSource(db, parentId)];
        if (here?.id === id || !there || there.id !== here?.id) throw new HttpError(403, 'You can only move this page to another place inside the page that is shared with you.');
      }
      const closed = oldParent !== parentId && await closedBy(db, ctx.user!, oldParent);
      if (closed && (await closedBy(db, ctx.user!, parentId))?.id !== closed.id) throw new HttpError(403, 'This page is in “{title}”, which is only open to some. Whoever made that page or an admin can move it out.', { values: { title: closed.title || { text: 'Untitled' } } });
      // Inside another page it follows that page's sharing. At the top level there is nothing to follow, and
      // dragging a private page out must not quietly open it to everyone.
      if (space !== oldSpace) {
        // With the title that others could see. Where it came from is not told, because that can be Personal.
        if (oldSpace === 'workspace') {
          await requireTrash(db, ctx.user!, oldSpace);
          await recordPage(db, 'page-moved', ctx.user!.id, id, { to: space });
        }
        await changeSpace(db, ctx.user!, id, space);
        if (space === 'workspace') await recordPage(db, 'page-moved', ctx.user!.id, id, { to: space });
        if (lands) await land(db, id, ctx.user!.id);
      } else if (!parentId && oldParent) await keepRules(db, id, oldParent);
      await place(db, id, parentId, before);
      return oldParent;
    });
    if (clash) return { clash };
    // Reordering rows changes nobody's rights and nothing in the tree.
    const isRow = parentId === from && from !== null && (await pool.query(`SELECT 1 FROM pages WHERE id = $1 AND kind = 'database'`, [from])).rowCount;
    if (isRow) realtime.tellDatabase(from, 'all');
    else await treeChanged([id], [from]);
    if (lands) await tellAdmins(pool, realtime, ctx.user!.id, id);
  });

  router.add('DELETE', '/api/pages/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    // Deleted offline, by someone who last saw the page at this time.
    const seen = ctx.url.searchParams.get('seen');
    if (seen !== null && Number.isNaN(Date.parse(seen))) throw new HttpError(400, 'That time is not valid.');
    let clash: { by: string | null } | undefined;
    await transaction(pool, async (db) => {
      await lockTree(db);
      await requireTrash(db, ctx.user!, (await requireLevel(db, ctx.user!, id, 'edit')).space);
      if ((await db.query(`SELECT 1 FROM pages WHERE id = $1 AND kind = 'synced'`, [id])).rowCount) throw new HttpError(400, 'A synced block goes in the trash with the page it was made on.');
      const { rows } = await db.query<{ id: string }>(
        `WITH RECURSIVE down AS (
           SELECT id FROM pages WHERE id = $1
           UNION ALL SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trash_root IS NULL
         ) SELECT id FROM down`,
        [id],
      );
      const { rows: [changed] } = seen === null ? { rows: [] } : await db.query<{ by: string | null }>(
        'SELECT u.name AS by FROM pages p LEFT JOIN users u ON u.id = p.updated_by WHERE p.id = ANY ($1::uuid[]) AND p.updated_at > $2 AND p.updated_by IS DISTINCT FROM $3 ORDER BY p.updated_at DESC LIMIT 1', [rows.map((page) => page.id), new Date(seen), ctx.user!.id]);
      if (changed) { clash = changed; return; }
      const levels = await allLevels(db, ctx.user!);
      if (rows.some((page) => levels.get(page.id) !== 'edit')) throw new HttpError(403, 'This page holds other pages that you cannot change, so it cannot go in the trash.');
      await db.query('UPDATE pages SET trash_root = $1, trashed_at = now() WHERE id = ANY ($2::uuid[])', [id, rows.map((page) => page.id)]);
      await recordPage(db, 'page-trashed', ctx.user!.id, id, { pages: rows.length });
    });
    if (clash) return { clash };
    await treeChanged([id]);
  });

  router.add('GET', '/api/trash', 'member', async (ctx) => {
    const levels = await allLevels(pool, ctx.user!);
    const { rows } = await pool.query<{ id: string }>(
      `SELECT p.id, p.title, p.icon, p.trashed_at AS "trashedAt",
              (SELECT count(*)::int - 1 FROM pages c WHERE c.trash_root = p.id AND c.kind <> 'synced') AS "subpages"
       FROM pages p WHERE p.trash_root = p.id ORDER BY p.trashed_at DESC`,
    );
    return { pages: rows.filter((page) => levels.get(page.id) === 'edit') };
  });

  router.add('POST', '/api/trash/:id/restore', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await transaction(pool, async (db) => {
      await lockTree(db);
      await requireLevel(db, ctx.user!, id, 'edit', { inTrash: true });
      const { rows } = await db.query<{ parent_id: string | null }>('SELECT parent_id FROM pages WHERE id = $1 AND trash_root = $1', [id]);
      if (!rows[0]) throw new HttpError(404, 'That page is no longer in the trash.');
      await db.query('UPDATE pages SET trash_root = NULL, trashed_at = NULL WHERE trash_root = $1', [id]);
      const parent = rows[0].parent_id;
      const parentLives = parent !== null && (await db.query('SELECT 1 FROM pages WHERE id = $1 AND trash_root IS NULL', [parent])).rowCount;
      if (parent !== null && !parentLives) await keepRules(db, id, parent);
      await place(db, id, parentLives ? parent : null, null);
      await recordPage(db, 'page-restored', ctx.user!.id, id);
    });
    await treeChanged([id]);
  });

  router.add('DELETE', '/api/trash/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const files = await transaction(pool, async (db) => {
      await lockTree(db);
      await requireTrash(db, ctx.user!, (await requireLevel(db, ctx.user!, id, 'edit', { inTrash: true })).space);
      const { rows: inside } = await db.query<{ id: string }>('SELECT id FROM pages WHERE trash_root = $1', [id]);
      const levels = await allLevels(db, ctx.user!);
      if (inside.some((page) => levels.get(page.id) !== 'edit')) throw new HttpError(403, 'This page holds other pages that you cannot change, so only someone who can may delete it forever.');
      const { rows } = await db.query<{ id: string }>(
        'SELECT f.id FROM files f WHERE f.page_id = ANY ($1::uuid[]) OR (f.page_id IS NULL AND f.vault_owner IS NULL AND f.id IN (SELECT file_id FROM file_pages WHERE page_id = ANY ($1::uuid[])))', [inside.map((page) => page.id)],
      );
      // Pages trashed earlier from inside this one lose their parent now, and must not become public because of it.
      const { rows: children } = await db.query<{ id: string; parent_id: string }>(
        'SELECT c.id, c.parent_id FROM pages c JOIN pages p ON p.id = c.parent_id WHERE p.trash_root = $1 AND c.trash_root IS DISTINCT FROM $1', [id],
      );
      for (const child of children) await keepRules(db, child.id, child.parent_id);
      await recordPage(db, 'page-deleted', ctx.user!.id, id, { pages: inside.length });
      const { rowCount } = await db.query('DELETE FROM pages WHERE trash_root = $1', [id]);
      if (!rowCount) throw new HttpError(404, 'That page is no longer in the trash.');
      return rows.map((row) => row.id);
    });
    // Not in the same step: that keeps everyone else from changing the tree, and there can be a lot to read.
    cleanFiles(pool, files).catch((error) => console.error('Could not clean up the files of a deleted page:', error));
  });

  // --- Who can open a page ---

  router.add('GET', '/api/pages/:id/access', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    if (isOutside(ctx.user!)) {
      // Who else is on it, and through which groups, is not for people from outside.
      await requireLevel(pool, ctx.user!, id, 'view');
      return { canManage: false, closed: false, own: false, from: null, everyone: 'none', people: [], groups: [], outside: false };
    }
    const canManage = await mayShare(pool, ctx.user!, (await requireLevel(pool, ctx.user!, id, 'view')).canManage);
    const source = await ruleSource(pool, id);
    const own = source?.id === id;
    const { rows: groups } = source
      ? await pool.query('SELECT g.id, g.name, s.level FROM page_groups s JOIN groups g ON g.id = s.group_id WHERE s.page_id = $1 ORDER BY lower(g.name)', [source.id])
      : { rows: [] };
    const { rows: people } = source
      ? await pool.query(`SELECT u.id, u.name, u.role = 'external' AS external, g.level FROM page_people g JOIN users u ON u.id = g.user_id WHERE g.page_id = $1 ORDER BY lower(u.name)`, [source.id])
      : { rows: [] };
    const sourceVisible = source && !own && (await allLevels(pool, ctx.user!)).get(source.id);
    const closed = canManage && await closedBy(pool, ctx.user!, await parentOf(pool, id));
    return { canManage: canManage && !closed, closed: Boolean(closed), own, from: sourceVisible ? { id: source.id, title: source.title } : null, everyone: source?.everyone ?? 'edit', people, groups, outside: await openToOutside(pool, source?.id) };
  });

  router.add('PUT', '/api/pages/:id/access', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    const user = ctx.user!;
    await transaction(pool, async (db) => {
      await lockTree(db);
      const { canManage, space } = await requireLevel(db, user, id, 'edit');
      if (space !== 'workspace') throw new HttpError(400, 'Only you can open this page. Move this page to the workspace to share it.');
      if (!canManage) throw new HttpError(403, 'Only the person who made this page or an admin can change who opens it.');
      if (!(await mayShare(db, user, canManage))) throw new HttpError(403, 'You do not have permission to choose who can open pages.');
      const closed = await closedBy(db, user, await parentOf(db, id));
      if (closed) throw new HttpError(403, 'This page is in “{title}”, which is only open to some. Whoever made that page or an admin can change who opens it.', { values: { title: closed.title || { text: 'Untitled' } } });
      const before = (await grantedOutside(db, (await ruleSource(db, id))?.id));
      await db.query('DELETE FROM page_people WHERE page_id = $1', [id]);
      await db.query('DELETE FROM page_groups WHERE page_id = $1', [id]);
      if (body.inherit === true) {
        await db.query('UPDATE pages SET everyone = NULL WHERE id = $1', [id]);
        await landedNoMore(db, id);
        await recordPage(db, 'page-shared', user.id, id, { inherit: true });
        return;
      }
      if (body.everyone !== 'edit' && body.everyone !== 'view' && body.everyone !== 'none') throw new HttpError(400, 'Choose what everyone may do.');
      if (!Array.isArray(body.people)) throw new HttpError(400, 'The list of people is missing.');
      const people = new Map<string, string>();
      for (const person of body.people) people.set(uuid(person?.id, 'person'), person.level === 'edit' ? 'edit' : 'view');
      const groups = new Map<string, string>();
      if (body.groups !== undefined && !Array.isArray(body.groups)) throw new HttpError(400, 'The list of groups is not valid.');
      for (const group of body.groups ?? []) groups.set(uuid(group?.id, 'group'), group.level === 'edit' ? 'edit' : 'view');
      await requireForOutsiders(db, user, before, await outsiders(db, [...people.keys()], [...groups.keys()]));
      // Nobody can lock themselves out of a page they are sharing.
      if (!isAdmin(user)) people.set(user.id, 'edit');
      await db.query('UPDATE pages SET everyone = $2 WHERE id = $1', [id, body.everyone]);
      await db.query(
        'INSERT INTO page_people (page_id, user_id, level) SELECT $1, u.id, p.level FROM unnest($2::uuid[], $3::text[]) AS p (id, level) JOIN users u ON u.id = p.id',
        [id, [...people.keys()], [...people.values()]],
      );
      const { rows: shared } = await db.query<{ name: string; level: string }>(
        `WITH given AS (INSERT INTO page_groups (page_id, group_id, level) SELECT $1, g.id, s.level FROM unnest($2::uuid[], $3::text[]) AS s (id, level) JOIN groups g ON g.id = s.id RETURNING group_id, level)
         SELECT g.name, given.level FROM given JOIN groups g ON g.id = given.group_id ORDER BY lower(g.name)`,
        [id, [...groups.keys()], [...groups.values()]],
      );
      await landedNoMore(db, id);
      await recordPage(db, 'page-shared', user.id, id, { everyone: body.everyone, groups: shared, people: [...people].map(([person, level]) => ({ id: person, level })) });
    });
    await treeChanged([id]);
  });

  // --- Handover ---

  /** Moves everything in the My work of someone whose account is turned off to that of the admin who asks. */
  router.add('POST', '/api/members/:id/take-work', 'people.manage', async (ctx) => {
    const id = uuid(ctx.params.id);
    const user = ctx.user!;
    const { folder, ids } = await transaction(pool, async (db) => {
      await lockTree(db);
      // The account must not be turned on again halfway.
      await db.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ACCOUNTS]);
      const { rows: [person] } = await db.query<{ name: string; role: Role; disabled: boolean }>('SELECT name, role, disabled_at IS NOT NULL AS disabled FROM users WHERE id = $1', [id]);
      if (!person) throw new HttpError(404, 'That person no longer exists.');
      if (!(await outranks(db, user, { id, role: person.role }))) throw new HttpError(403, MORE);
      if (!person.disabled) throw new HttpError(409, 'Work pages can only be taken over once the account is turned off.');
      const { rows: tops } = await db.query<{ id: string }>('SELECT id FROM pages WHERE owner_id = $1 AND work AND parent_id IS NULL AND trash_root IS NULL ORDER BY position, created_at, id', [id]);
      const { rows: taken } = await db.query<{ id: string }>('UPDATE pages SET owner_id = $2 WHERE owner_id = $1 AND work RETURNING id', [id, user.id]);
      if (taken.length === 0) throw new HttpError(409, 'There are no work pages to take over.');
      const folder = await insertPage(db, user, { parentId: null, space: 'work', title: speakerOf(user).t('Work of {name}', { name: person.name }), kind: 'page' });
      await db.query('UPDATE pages p SET parent_id = $2, position = o.n FROM unnest($1::uuid[]) WITH ORDINALITY AS o (id, n) WHERE p.id = o.id', [tops.map((page) => page.id), folder.id]);
      await record(db, 'work-taken', { actor: user.id, target: id, detail: { pages: taken.length } });
      return { folder, ids: [folder.id, ...taken.map((page) => page.id)] };
    });
    await treeChanged(ids);
    realtime.announce('members');
    return { pageId: folder.id };
  });

  // --- History ---

  router.add('GET', '/api/pages/:id/versions', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await requireLevel(pool, ctx.user!, id, 'view');
    const { rows } = await pool.query(
      `SELECT v.id, v.saved_at AS "savedAt", ARRAY(SELECT u.name FROM users u WHERE u.id = ANY (v.authors) ORDER BY lower(u.name)) AS authors, v.offline
       FROM page_versions v WHERE v.page_id = $1 ORDER BY v.saved_at DESC LIMIT 500`,
      [id],
    );
    return { versions: rows };
  });

  router.add('GET', '/api/pages/:id/versions/:version', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await requireLevel(pool, ctx.user!, id, 'view');
    const { rows } = await pool.query('SELECT content FROM page_versions WHERE id = $1 AND page_id = $2', [uuid(ctx.params.version), id]);
    if (!rows[0]) throw new HttpError(404, 'That version no longer exists.');
    await recordVisit(pool, ctx.user!, id);
    return { content: rows[0].content };
  });

  router.add('POST', '/api/pages/:id/versions/:version/restore', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await requireLevel(pool, ctx.user!, id, 'edit');
    await realtime.restore(id, uuid(ctx.params.version), ctx.user!);
  });
}

const parentOf = async (db: Queryable, id: string) => (await db.query<{ parent: string | null }>('SELECT parent_id AS parent FROM pages WHERE id = $1', [id])).rows[0]?.parent ?? null;

/** The page whose rule decides who can open this one: itself, or the closest page above it that has a rule. */
async function ruleSource(db: Queryable, id: string): Promise<{ id: string; title: string; everyone: string } | undefined> {
  const { rows } = await db.query<{ id: string; title: string; everyone: string }>(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, title, everyone, 0 AS depth FROM pages WHERE id = $1
       UNION ALL SELECT p.id, p.parent_id, p.title, p.everyone, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.everyone IS NULL
     ) SELECT id, title, everyone FROM up WHERE everyone IS NOT NULL ORDER BY depth LIMIT 1`,
    [id],
  );
  return rows[0];
}

/** Copies the rule a page followed onto the page itself, for when it is about to lose the page above it. */
async function keepRules(db: Queryable, id: string, parentId: string): Promise<void> {
  const { rows } = await db.query<{ everyone: string | null }>('SELECT everyone FROM pages WHERE id = $1', [id]);
  const source = rows[0]?.everyone === null ? await ruleSource(db, parentId) : undefined;
  if (!source) return;
  await db.query('UPDATE pages SET everyone = $2 WHERE id = $1', [id, source.everyone]);
  await db.query('INSERT INTO page_people (page_id, user_id, level) SELECT $1, user_id, level FROM page_people WHERE page_id = $2', [id, source.id]);
  await db.query('INSERT INTO page_groups (page_id, group_id, level) SELECT $1, group_id, level FROM page_groups WHERE page_id = $2', [id, source.id]);
}

/** Moves a page and the live pages inside it to the workspace or this person's My work. What belongs to the workspace never goes to Personal. */
async function changeSpace(db: Queryable, user: User, id: string, space: Space): Promise<void> {
  if (space === 'personal') throw new HttpError(403, 'Pages from the workspace and My work stay with the workspace, so they cannot move to Personal.');
  const { rows } = await db.query<{ id: string; created_by: string | null }>(
    `WITH RECURSIVE down AS (
       SELECT id, created_by FROM pages WHERE id = $1
       UNION ALL SELECT p.id, p.created_by FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trash_root IS NULL
     ) SELECT id, created_by FROM down`,
    [id],
  );
  // Admins included: this would take the page away from everyone else.
  if (space !== 'workspace' && rows.some((page) => page.created_by !== user.id)) throw new HttpError(403, 'Someone else made this page or a page inside it, so it cannot move to My work.');
  const ids = rows.map((page) => page.id);
  // What is in the trash stays in the space it was thrown away in: publishing a page must not publish what was removed from it.
  const { rows: trashed } = await db.query<{ id: string; parent_id: string }>('SELECT id, parent_id FROM pages WHERE parent_id = ANY ($1::uuid[]) AND trash_root IS NOT NULL', [ids]);
  for (const page of trashed) await keepRules(db, page.id, page.parent_id);
  await db.query('UPDATE pages SET parent_id = NULL WHERE id = ANY ($1::uuid[])', [trashed.map((page) => page.id)]);
  await db.query('DELETE FROM page_people WHERE page_id = ANY ($1::uuid[])', [ids]);
  await db.query('DELETE FROM page_groups WHERE page_id = ANY ($1::uuid[])', [ids]);
  await db.query('UPDATE pages SET owner_id = $2, work = $3, everyone = NULL, landed_by = NULL, landed_at = NULL WHERE id = ANY ($1::uuid[])', [ids, ownerIn(space, user), space === 'work']);
}
