// Copies of pages: to duplicate one, or to start a new one from a template.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { ColumnType, Values, View } from '../shared/database.ts';
import { isBlank, withNewIds } from '../shared/text.ts';
import { allLevels, ownerIn, requireLevel, spaceOf, type Space } from './access.ts';
import { recordPage } from './activity.ts';
import { columnsOf, readRows, setValues } from './databases.ts';
import { transaction, type Queryable } from './db.ts';
import { filesIn, shareFiles } from './files.ts';
import { speakerOf } from './language.ts';
import { HttpError, isAdmin, readJson, uuid, type Router, type User } from './http.ts';
import { sendNews, type News } from './notifications.ts';
import { lockTree, pagesChanged, place } from './pages.ts';
import { requireTop } from './pages.ts';
import { requirePersonal } from './personal.ts';
import type { Realtime } from './realtime.ts';
import { requireRoom } from './space-size.ts';

const MAX_PAGES = 1000;

type Page = {
  id: string; parentId: string | null; kind: string; title: string; icon: string; wide: boolean; template: boolean; position: number; space: Space;
  everyone: string | null; cells: Values; content: unknown[]; body: string;
};
/** Next to the page itself, or into an empty page that is there already. */
type Target = { into: string } | { beside: true; /** As a new page, not as a second one of the same. */ use: boolean };
type Copy = { id: string; content: unknown[]; touched: string[]; assigned: News[] };

/**
 * Copies a page with everything inside it that this person can open. Links between the copied pages lead to the copies.
 * History and comments stay behind. The caller holds the tree lock.
 */
async function copyPage(db: Queryable, user: User, sourceId: string, target: Target): Promise<Copy> {
  const { space: from } = await requireLevel(db, user, sourceId, 'view');
  const levels = await allLevels(db, user);
  const into = 'into' in target ? target.into : null;
  const duplicate = 'beside' in target && !target.use;
  const { rows } = await db.query<Page>(
    `WITH RECURSIVE down AS (
       SELECT id, 0 AS depth FROM pages WHERE id = $1
       UNION ALL SELECT p.id, down.depth + 1 FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trash_root IS NULL AND p.id IS DISTINCT FROM $2
     )
     SELECT p.id, p.parent_id AS "parentId", p.kind, p.title, p.icon, p.wide, p.template, p.position, p.everyone, p.cells, p.content, p.body, ${spaceOf('p')} AS space
     FROM down JOIN pages p USING (id) ORDER BY down.depth, p.position, p.created_at, p.id`,
    [sourceId, into],
  );
  const ids = new Map<string, string>();
  const pages = rows.filter((page) => {
    if (page.id !== sourceId && !(ids.has(page.parentId!) && levels.get(page.id))) return false;
    ids.set(page.id, page.id === sourceId && into ? into : randomUUID());
    return true;
  });
  if (pages.length > MAX_PAGES) throw new HttpError(400, 'There are more than {max} pages in there, which is too much to copy at once.', { values: { max: MAX_PAGES } });
  const [source] = pages;
  if (source.kind === 'synced') throw new HttpError(400, 'A synced block stays with the page it was made on.');
  const id = ids.get(sourceId)!;

  let parentId = source.parentId;
  let space = from;
  if (into) {
    space = (await requireLevel(db, user, into, 'edit')).space;
    if ((space === 'personal') !== (from === 'personal')) throw new HttpError(403, 'That template is in another space.');
    parentId = (await db.query<{ parent: string | null }>('SELECT parent_id AS parent FROM pages WHERE id = $1', [into])).rows[0].parent;
  } else if (parentId) await requireLevel(db, user, parentId, 'edit');

  if (!parentId && !into && space === 'workspace') await requireTop(db, user);
  if (space === 'personal') { requirePersonal(user); await requireRoom(db, user.id, null); }

  // What belongs to the databases inside. A reference comes along when the database at its other end does.
  const databases = pages.filter((page) => page.kind === 'database').map((page) => page.id);
  const { rows: found } = await db.query<{ id: string; databaseId: string; position: number; name: string; type: ColumnType; options: unknown; targetId: string | null; relationId: string | null; side: string | null }>(
    `SELECT id, database_id AS "databaseId", position, name, type, options, target_id AS "targetId", relation_id AS "relationId", side
     FROM database_columns WHERE database_id = ANY ($1::uuid[]) AND deleted_at IS NULL`, [databases],
  );
  const columns = found.filter((column) => !column.targetId || databases.includes(column.targetId));
  const { rows: views } = await db.query<View & { databaseId: string; position: number }>('SELECT id, database_id AS "databaseId", position, name, type, config FROM database_views WHERE database_id = ANY ($1::uuid[])', [databases]);
  for (const { id: old, relationId } of columns) { ids.set(old, randomUUID()); if (relationId && !ids.has(relationId)) ids.set(relationId, randomUUID()); }
  for (const view of views) ids.set(view.id, randomUUID());

  const keepsRules = space === 'workspace' && from === 'workspace';
  let content: unknown[] = [];
  for (const page of pages) {
    const top = page === source;
    const kept = columns.filter((column) => column.databaseId === page.parentId && column.type !== 'reference' && page.cells[column.id] !== undefined);
    const cells = withNewIds(top ? {} : Object.fromEntries(kept.map((column) => [column.id, page.cells[column.id]])), ids);
    const text = withNewIds(page.content, ids);
    const newId = ids.get(page.id)!;
    if (top) content = text;
    if (top && into) await db.query(`UPDATE pages SET title = CASE WHEN title = '' THEN $2 ELSE title END, icon = CASE WHEN icon = '' THEN $3 ELSE icon END, wide = $4 WHERE id = $1`, [into, page.title, page.icon, page.wide]);
    else {
      const template = top ? duplicate && page.template : page.template;
      const title = top && duplicate ? speakerOf(user).t('{title} (copy)', { title: page.title || { text: 'Untitled' } }).slice(0, 500) : page.title;
      // Who can open the pages inside stays the same, and so it does for a duplicate. A new page follows the place it is made in.
      const everyone = keepsRules && (!top || duplicate) ? page.everyone : null;
      await db.query(
        `INSERT INTO pages (id, parent_id, position, title, icon, kind, wide, template, cells, content, body, owner_id, work, created_by, updated_by, everyone)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14, $15)`,
        [newId, top ? parentId : ids.get(page.parentId!), page.position, title, page.icon, page.kind, page.wide, template, JSON.stringify(cells), JSON.stringify(text), page.body, ownerIn(space, user), space === 'work', user.id, everyone],
      );
      if (everyone !== null) {
        await db.query('INSERT INTO page_people (page_id, user_id, level) SELECT $1, user_id, level FROM page_people WHERE page_id = $2', [newId, page.id]);
        await db.query('INSERT INTO page_groups (page_id, group_id, level) SELECT $1, group_id, level FROM page_groups WHERE page_id = $2', [newId, page.id]);
        // The copy is this person's own.
        if (!isAdmin(user)) await db.query(`INSERT INTO page_people (page_id, user_id, level) VALUES ($1, $2, 'edit') ON CONFLICT (page_id, user_id) DO UPDATE SET level = 'edit'`, [newId, user.id]);
      }
    }
    await shareFiles(db, user, newId, filesIn(JSON.stringify([text, cells])));
  }
  for (const column of columns) {
    const { id: newId, databaseId, targetId, relationId } = withNewIds({ id: column.id, databaseId: column.databaseId, targetId: column.targetId, relationId: column.relationId }, ids);
    await db.query(
      'INSERT INTO database_columns (id, database_id, position, name, type, options, target_id, relation_id, side) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [newId, databaseId, column.position, column.name, column.type, JSON.stringify(column.options), targetId, relationId, column.side],
    );
  }
  for (const view of views) await db.query('INSERT INTO database_views (id, database_id, position, name, type, config) VALUES ($1, $2, $3, $4, $5, $6)', [ids.get(view.id), ids.get(view.databaseId), view.position, view.name, view.type, JSON.stringify(withNewIds(view.config, ids))]);
  const { rows: links } = await db.query<{ relation: string; a: string; b: string; at: Date }>('SELECT relation_id AS relation, a, b, linked_at AS at FROM row_links WHERE relation_id = ANY ($1::uuid[])', [columns.flatMap((column) => column.relationId ?? [])]);
  for (const { relation, a, b, at } of links) if (ids.has(a) && ids.has(b)) await db.query('INSERT INTO row_links (relation_id, a, b, linked_at) VALUES ($1, $2, $3, $4)', [ids.get(relation), ids.get(a), ids.get(b), at]);
  if (!into) {
    const { rows: [next] } = await db.query<{ id: string }>(
      `SELECT s.id FROM pages p JOIN pages s ON s.parent_id IS NOT DISTINCT FROM p.parent_id AND s.owner_id IS NOT DISTINCT FROM p.owner_id AND s.work = p.work
       WHERE p.id = $1 AND s.trash_root IS NULL AND s.id <> $2 AND (s.position, s.created_at, s.id) > (p.position, p.created_at, p.id) ORDER BY s.position, s.created_at, s.id LIMIT 1`,
      [sourceId, id],
    );
    await place(db, id, parentId, next?.id ?? null);
  }

  // The values of a row only mean something in the same database. The new page may have some already.
  let changed: Pick<Copy, 'touched' | 'assigned'> = { touched: [], assigned: [] };
  if (parentId && parentId === source.parentId && (await db.query(`SELECT 1 FROM pages WHERE id = $1 AND kind = 'database'`, [parentId])).rowCount) {
    const around = await columnsOf(db, parentId);
    const { rows: both } = await readRows(db, user, parentId, around, [sourceId, id]);
    const own = both.find((row) => row.id === id)?.values ?? {};
    const values = Object.fromEntries(Object.entries(both.find((row) => row.id === sourceId)?.values ?? {}).filter(([column]) => own[column] === undefined));
    changed = await setValues(db, user, id, around, values, { isNew: true });
  }
  await recordPage(db, 'page-copied', user.id, sourceId, { pages: pages.length });
  return { id, content, ...changed };
}

export function addTemplateRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  const finish = async (user: User, { id, touched, assigned }: Copy) => {
    await pagesChanged(pool, realtime, [id, ...touched]);
    await sendNews(pool, realtime, user.id, assigned);
  };

  /** What a new page can start from: `for` is that page, or the database that it will be a row of. */
  router.add('GET', '/api/templates', 'member', async (ctx) => {
    const id = uuid(ctx.url.searchParams.get('for'), 'page');
    const { space } = await requireLevel(pool, ctx.user!, id, 'view');
    const levels = await allLevels(pool, ctx.user!);
    const { rows } = await pool.query<{ id: string; title: string; icon: string; space: Space; row: boolean; near: boolean }>(
      `WITH here AS (SELECT CASE WHEN h.kind = 'database' THEN h.id WHEN d.kind = 'database' THEN d.id END AS database, h.kind FROM pages h LEFT JOIN pages d ON d.id = h.parent_id WHERE h.id = $1)
       SELECT p.id, p.title, p.icon, ${spaceOf('p')} AS space, coalesce(d.kind = 'database', false) AS row, coalesce(p.parent_id = here.database, false) AS near
       FROM here, pages p LEFT JOIN pages d ON d.id = p.parent_id
       WHERE p.template AND p.trash_root IS NULL AND p.id <> $1 AND (here.kind <> 'database' OR p.parent_id = here.database) ORDER BY near DESC, lower(p.title), p.id`,
      [id],
    );
    // A template of another database would lose its values. Personal keeps to itself, both ways.
    return { templates: rows.filter((page) => levels.get(page.id) && (page.near || !page.row) && (page.space === 'personal') === (space === 'personal')).map(({ id: template, title, icon }) => ({ id: template, title, icon })) };
  });

  /** Makes a copy next to the original. With `use`, it is a new page made from a template. */
  router.add('POST', '/api/pages/:id/copy', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    const copy = await transaction(pool, async (db) => {
      await lockTree(db);
      return copyPage(db, ctx.user!, id, { beside: true, use: body.use === true });
    });
    await finish(ctx.user!, copy);
    return { id: copy.id };
  });

  /** Fills an empty page with what is in a template. */
  router.add('POST', '/api/pages/:id/fill', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const user = ctx.user!;
    const body = await readJson(ctx);
    const template = uuid(body.template, 'template');
    await requireLevel(pool, user, id, 'edit');
    let copy: Copy | undefined;
    await realtime.rewrite(id, user, async (now) => {
      copy = await transaction(pool, async (db) => {
        await lockTree(db);
        const { rows: [page] } = await db.query<{ kind: string; inside: boolean }>('SELECT kind, EXISTS (SELECT 1 FROM pages c WHERE c.parent_id = p.id AND c.trash_root IS NULL) AS inside FROM pages p WHERE id = $1', [id]);
        if (page?.kind !== 'page' || page.inside || !isBlank(now)) throw new HttpError(409, 'This page is no longer empty.');
        await requireLevel(db, user, template, 'view');
        if (!(await db.query('SELECT 1 FROM pages WHERE id = $1 AND template', [template])).rowCount) throw new HttpError(404, 'That page is no longer a template.');
        return copyPage(db, user, template, { into: id });
      });
      return copy.content;
    });
    await finish(user, copy!);
  });
}
