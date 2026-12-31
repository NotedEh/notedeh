import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { checkValue, cleanConfig, COLUMN_TYPES, CONVERTIBLE, convertValues, emptyConfig, freeName, MAX_COLUMNS, MAX_OPTIONS, OPTION_COLORS, VIEW_TYPES, type Column, type ColumnType, type Option, type Related, type Row, type Value, type Values, type View } from '../shared/database.ts';
import { allLevels, requireLevel, type Level, type Space } from './access.ts';
import { DAY, recordVisit } from './activity.ts';
import { transaction, type Queryable } from './db.ts';
import { speakerOf } from './language.ts';
import type { Speaker } from '../shared/i18n.ts';
import { HttpError, readJson, text, uuid, type Router, type User } from './http.ts';
import { sendNews, type News } from './notifications.ts';
import { mergeValue } from '../shared/merge.ts';
import { filesIn, shareFiles } from './files.ts';
import { insertPage, lockTree, pagesChanged } from './pages.ts';
import type { Realtime } from './realtime.ts';
import { addChanges, recordChanges, type Change } from './row-history.ts';

type ColumnRow = Column & { databaseId: string; relationId: string | null; side: 'a' | 'b' | null };
const COLUMN = `id, database_id AS "databaseId", name, type, options, target_id AS "targetId", relation_id AS "relationId", side`;

export async function columnsOf(db: Queryable, databaseId: string): Promise<ColumnRow[]> {
  return (await db.query<ColumnRow>(`SELECT ${COLUMN} FROM database_columns WHERE database_id = $1 AND deleted_at IS NULL ORDER BY position, id`, [databaseId])).rows;
}

const publicColumn = ({ id, name, type, options, targetId }: ColumnRow): Column => ({ id, name, type, options, targetId });

async function requireDatabase(db: Queryable, user: User, id: string, level: Level): Promise<{ space: Space; title: string }> {
  const { space } = await requireLevel(db, user, id, level);
  const { rows } = await db.query<{ kind: string; title: string }>('SELECT kind, title FROM pages WHERE id = $1', [id]);
  if (rows[0]?.kind !== 'database') throw new HttpError(404, 'That database does not exist.');
  return { space, title: rows[0].title };
}

/** The rows a person may see, with their references. `ids` limits it to some of them. */
export const readRows = async (db: Queryable, user: User, databaseId: string, columns: ColumnRow[], ids: string[] | null) => rowsWith(db, await allLevels(db, user), databaseId, columns, ids);
export async function rowsWith(db: Queryable, levels: { get: (id: string) => Level | null | undefined }, databaseId: string, columns: ColumnRow[], ids: string[] | null): Promise<{ rows: Row[]; related: Related }> {
  const { rows } = await db.query<{ id: string; title: string; icon: string; cells: Values; template: boolean }>(
    `SELECT id, title, icon, cells, template FROM pages
     WHERE parent_id = $1 AND trash_root IS NULL AND ($2::uuid[] IS NULL OR id = ANY ($2)) ORDER BY position, created_at, id`,
    [databaseId, ids],
  );
  const plain = columns.filter((column) => column.type !== 'reference');
  const visible = new Map<string, Row>();
  for (const row of rows) {
    const level = levels.get(row.id);
    if (!level) continue;
    // Cells of columns that are gone, or of a database this page used to be in, stay stored but are not sent.
    const values: Values = {};
    for (const { id } of plain) if (row.cells[id] !== undefined) values[id] = row.cells[id];
    visible.set(row.id, { id: row.id, title: row.title, icon: row.icon, level, values, ...(row.template && { template: true }) });
  }
  const related: Related = {};
  for (const column of columns) {
    if (column.type !== 'reference') continue;
    const [near, far] = column.side === 'a' ? ['a', 'b'] : ['b', 'a'];
    const { rows: links } = await db.query<{ near: string; far: string; title: string; icon: string }>(
      `SELECT l.${near} AS near, l.${far} AS far, p.title, p.icon FROM row_links l JOIN pages p ON p.id = l.${far}
       WHERE l.relation_id = $1 AND p.trash_root IS NULL AND NOT p.template AND p.parent_id = $2 AND ($3::uuid[] IS NULL OR l.${near} = ANY ($3)) ORDER BY l.linked_at`,
      [column.relationId, column.targetId, ids],
    );
    for (const link of links) {
      const row = visible.get(link.near);
      // A linked page this person cannot open is left out without a trace.
      if (!row || !levels.get(link.far)) continue;
      ((row.values[column.id] ??= []) as string[]).push(link.far);
      related[link.far] = { title: link.title, icon: link.icon };
    }
  }
  return { rows: [...visible.values()], related };
}

/** The first picture on the page of each of these rows. */
export async function picturesOf(db: Queryable, databaseId: string, ids: string[]): Promise<Record<string, string>> {
  const { rows } = await db.query<{ id: string; url: unknown }>(
    `SELECT id, jsonb_path_query_first(content, 'strict $.** ? (@.type == "image" && @.props.url != "").props.url') AS url FROM pages WHERE parent_id = $1 AND trash_root IS NULL AND id = ANY ($2)`, [databaseId, ids],
  );
  return Object.fromEntries(rows.flatMap((row) => (typeof row.url === 'string' ? [[row.id, row.url]] : [])));
}

async function setLinks(db: Queryable, user: User, rowId: string, column: ColumnRow, wanted: string[]): Promise<{ touched: string[]; changes: Change[] }> {
  const levels = await allLevels(db, user);
  const [near, far] = column.side === 'a' ? ['a', 'b'] : ['b', 'a'];
  const { rows } = await db.query<{ far: string }>(`SELECT ${far} AS far FROM row_links WHERE relation_id = $1 AND ${near} = $2 ORDER BY linked_at`, [column.relationId, rowId]);
  const current = new Set(rows.map((row) => row.far));
  const added = wanted.filter((id) => !current.has(id));
  if (added.length > 0) {
    const { rows: found } = await db.query<{ id: string }>('SELECT id FROM pages WHERE id = ANY ($1::uuid[]) AND parent_id = $2 AND trash_root IS NULL', [added, column.targetId]);
    if (found.filter((page) => levels.get(page.id)).length !== added.length) throw new HttpError(400, 'One of those pages is no longer available.');
  }
  // Links this person cannot see, or that lead into the trash or to a template, are not theirs to remove by leaving them out.
  const { rows: trashed } = await db.query<{ id: string }>('SELECT id FROM pages WHERE id = ANY ($1::uuid[]) AND (trash_root IS NOT NULL OR template)', [[...current]]);
  const hidden = new Set(trashed.map((page) => page.id));
  const removed = [...current].filter((id) => !wanted.includes(id) && levels.get(id) && !hidden.has(id));
  await db.query(`DELETE FROM row_links WHERE relation_id = $1 AND ${near} = $2 AND ${far} = ANY ($3::uuid[])`, [column.relationId, rowId, removed]);
  for (const id of added) await db.query(`INSERT INTO row_links (relation_id, ${near}, ${far}) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [column.relationId, rowId, id]);
  const changes: Change[] = [{ pageId: rowId, column, before: [...current], after: [...[...current].filter((id) => !removed.includes(id)), ...added] }];
  // The row at the other end changed as well, in the column that shows this link from its side.
  const { rows: [back] } = await db.query<ColumnRow>(`SELECT ${COLUMN} FROM database_columns WHERE relation_id = $1 AND side <> $2`, [column.relationId, column.side]);
  const touched = [...added, ...removed];
  if (back && touched.length > 0) {
    const { rows: links } = await db.query<{ far: string; near: string }>(`SELECT ${far} AS far, ${near} AS near FROM row_links WHERE relation_id = $1 AND ${far} = ANY ($2::uuid[]) ORDER BY linked_at`, [column.relationId, touched]);
    for (const id of touched) {
      const after = links.filter((link) => link.far === id).map((link) => link.near);
      changes.push({ pageId: id, column: back, before: added.includes(id) ? after.filter((other) => other !== rowId) : [...after, rowId], after });
    }
  }
  return { touched, changes };
}

/** What a cell says now, where someone who was offline wrote something else. `by` is who changed it last. */
type Clash = { now: Value | null; by: string | null };
/**
 * Stores new values in a row. Returns the pages on the other end of references that changed with it, and who was put in a person column.
 * `was` holds what was in the cells for someone who changed them offline. Where that changed since, both changes are put together. If that
 * cannot be, the cell stays as it is, and is one of the `clashes`.
 */
export async function setValues(db: Queryable, user: User, rowId: string, columns: ColumnRow[], input: unknown, { isNew = false, was }: { isNew?: boolean; was?: unknown } = {}): Promise<{ touched: string[]; assigned: News[]; clashes: Record<string, Clash> }> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new HttpError(400, 'The values are missing.');
  const set: Values = {};
  const cleared: string[] = [];
  const touched: string[] = [];
  const changes: Change[] = [];
  const clashes: Record<string, Clash> = {};
  const old = typeof was === 'object' && was !== null && !Array.isArray(was) ? was as Record<string, Value | null> : {};
  const { rows: [{ cells }] } = await db.query<{ cells: Values }>('SELECT cells FROM pages WHERE id = $1 FOR UPDATE', [rowId]);
  for (const [id, raw] of Object.entries(input)) {
    const column = columns.find((candidate) => candidate.id === id);
    if (!column) throw new HttpError(409, 'That column no longer exists.');
    let value = checkValue(column, raw);
    if (value !== undefined && Object.hasOwn(old, id)) {
      const now = (column.type === 'reference' ? (await rowsWith(db, await allLevels(db, user), column.databaseId, [column], [rowId])).rows[0]?.values[id] : cells[id]) ?? null;
      const merged = mergeValue(column.type, old[id], value, now);
      if (!merged) {
        const { rows: [last] } = await db.query<{ name: string | null }>('SELECT u.name FROM row_changes c LEFT JOIN users u ON u.id = c.author WHERE c.page_id = $1 AND c.column_id = $2 ORDER BY c.changed_at DESC LIMIT 1', [rowId, id]);
        clashes[id] = { now, by: last?.name ?? null };
        continue;
      }
      value = merged.value;
    }
    if (value === undefined) throw new HttpError(400, 'That does not fit in the column “{name}”.', { values: { name: column.name } });
    if (column.type === 'reference') {
      const links = await setLinks(db, user, rowId, column, (value ?? []) as string[]);
      touched.push(...links.touched);
      changes.push(...links.changes);
      continue;
    }
    changes.push({ pageId: rowId, column, before: cells[id] ?? null, after: value });
    if (value === null) cleared.push(id);
    else set[id] = value;
  }
  await shareFiles(db, user, rowId, filesIn(JSON.stringify(set)));
  await db.query('UPDATE pages SET cells = (cells || $2::jsonb) - $3::text[], updated_at = now(), updated_by = $4 WHERE id = $1', [rowId, JSON.stringify(set), cleared, user.id]);
  // What a row starts with is not a change to it.
  await recordChanges(db, user, changes.filter((change) => !isNew || change.pageId !== rowId));
  const assigned = changes.filter((change) => change.column.type === 'person').flatMap(({ column, before, after }) => (
    ((after ?? []) as string[]).filter((id) => !((before ?? []) as string[]).includes(id)).map((userId): News => ({ userId, kind: 'assigned', pageId: rowId, excerpt: column.name }))
  ));
  return { touched, assigned, clashes };
}

/** Gives a new database something to start from. */
export async function addDefaults(db: Queryable, databaseId: string, { t }: Speaker): Promise<void> {
  const option = (name: string, color: Option['color']): Option => ({ id: randomUUID(), name, color });
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO database_columns (database_id, position, name, type, options) VALUES ($1, 1, $3, 'select', $2) RETURNING id`,
    [databaseId, JSON.stringify([option(t('To do'), 'gray'), option(t('In progress'), 'blue'), option(t('Done'), 'green')]), t('Status')],
  );
  await db.query(
    `INSERT INTO database_views (database_id, position, name, type, config) VALUES ($1, 1, $4, 'table', $2), ($1, 2, $5, 'board', $3)`,
    [databaseId, JSON.stringify(emptyConfig()), JSON.stringify({ ...emptyConfig(), groupBy: rows[0].id }), t('Table'), t('Board')],
  );
}

function newOption(name: unknown, options: Option[], color?: unknown): Option {
  if (options.length >= MAX_OPTIONS) throw new HttpError(400, 'A column can have at most {max} options.', { values: { max: MAX_OPTIONS } });
  return { id: randomUUID(), name: text(name, 'Option', { min: 1, max: 100 }), color: OPTION_COLORS.find((known) => known === color) ?? OPTION_COLORS[options.length % OPTION_COLORS.length] };
}

/** Switches a column to another type, carrying each value over as text where that makes sense. */
async function convert(db: Queryable, user: User, column: ColumnRow, type: ColumnType): Promise<void> {
  const { rows } = await db.query<{ id: string; value: Value }>('SELECT id, cells -> $2::text AS value FROM pages WHERE parent_id = $1 AND cells ? $2::text', [column.databaseId, column.id]);
  const { options, values: changes } = convertValues(column, type, rows, randomUUID);
  if (rows.length > 0) {
    // The old values stay behind in a deleted copy of the column, which can be restored.
    const { rows: [copy] } = await db.query<{ id: string }>(
      `INSERT INTO database_columns (database_id, position, name, type, options, deleted_at, deleted_by, converted_to)
       SELECT database_id, position, name, type, options, now(), $2, $3 FROM database_columns WHERE id = $1 RETURNING id`,
      [column.id, user.id, type],
    );
    await db.query('UPDATE pages SET cells = cells || jsonb_build_object($3::text, cells -> $2::text) WHERE parent_id = $1 AND cells ? $2::text', [column.databaseId, column.id, copy.id]);
  }
  await db.query('UPDATE pages SET cells = cells - $2::text WHERE parent_id = $1', [column.databaseId, column.id]);
  await db.query('UPDATE pages p SET cells = p.cells || jsonb_build_object($2::text, c.value) FROM jsonb_each($3::jsonb) c WHERE p.parent_id = $1 AND p.id = c.key::uuid', [column.databaseId, column.id, JSON.stringify(changes)]);
  await db.query('UPDATE database_columns SET type = $2, options = $3 WHERE id = $1', [column.id, type, JSON.stringify(options)]);
}

/** Everything there is in a database, as far as this person may see it. */
export async function readDatabase(db: Queryable, user: User, id: string) {
  await requireDatabase(db, user, id, 'view');
  const columns = await columnsOf(db, id);
  const { rows: views } = await db.query<View>('SELECT id, name, type, config FROM database_views WHERE database_id = $1 ORDER BY position, id', [id]);
  const levels = await allLevels(db, user);
  const { rows, related } = await rowsWith(db, levels, id, columns, null);
  return { level: levels.get(id), columns: columns.map(publicColumn), views: views.map((view) => ({ ...view, config: cleanConfig(view.config) })), rows, related };
}

export function addDatabaseRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  router.add('GET', '/api/databases/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const database = await readDatabase(pool, ctx.user!, id);
    await recordVisit(pool, ctx.user!, id);
    return database;
  });

  /** The current state of some rows. One that is asked for and not in the answer is gone. */
  router.add('GET', '/api/databases/:id/rows', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await requireDatabase(pool, ctx.user!, id, 'view');
    await recordVisit(pool, ctx.user!, id, { again: DAY });
    const ids = (ctx.url.searchParams.get('ids') ?? '').split(',').filter(Boolean).slice(0, 200).map((row) => uuid(row, 'row'));
    return readRows(pool, ctx.user!, id, await columnsOf(pool, id), ids);
  });

  router.add('POST', '/api/databases/:id/rows', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    const title = text(body.title ?? '', 'Title', { max: 500 });
    const rowId = body.id === undefined ? undefined : uuid(body.id, 'row');
    const { page, touched, assigned } = await transaction(pool, async (db) => {
      await lockTree(db);
      await requireDatabase(db, ctx.user!, id, 'edit');
      const page = await insertPage(db, ctx.user!, { id: rowId, parentId: id, title, kind: 'page' });
      if (page.known) return { page, touched: [], assigned: [] };
      if (body.template === true) await db.query('UPDATE pages SET template = true WHERE id = $1', [page.id]);
      return { page, ...(await setValues(db, ctx.user!, page.id, await columnsOf(db, id), body.values ?? {}, { isNew: true })) };
    });
    await pagesChanged(pool, realtime, [page.id, ...touched]);
    await sendNews(pool, realtime, ctx.user!.id, assigned);
    const { rows: [row], related } = await readRows(pool, ctx.user!, id, await columnsOf(pool, id), [page.id]);
    return { row, related };
  });

  router.add('PATCH', '/api/rows/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx, 256 * 1024);
    const { touched, assigned, clashes } = await transaction(pool, async (db) => {
      await requireLevel(db, ctx.user!, id, 'edit');
      const { rows } = await db.query<{ parent_id: string }>(
        `SELECT p.parent_id FROM pages p JOIN pages d ON d.id = p.parent_id AND d.kind = 'database' WHERE p.id = $1`, [id],
      );
      if (!rows[0]) throw new HttpError(409, 'This page is no longer in a database.');
      return setValues(db, ctx.user!, id, await columnsOf(db, rows[0].parent_id), body.values, { was: body.was });
    });
    await pagesChanged(pool, realtime, [id, ...touched]);
    await sendNews(pool, realtime, ctx.user!.id, assigned);
    return { clashes };
  });

  // --- Columns ---

  /** Runs a change to one column while nobody else can change it. */
  const changeColumn = async (user: User, id: string, run: (db: Queryable, column: ColumnRow) => Promise<void>, { deleted = false } = {}) => {
    const databases = await transaction(pool, async (db) => {
      const { rows } = await db.query<ColumnRow>(`SELECT ${COLUMN} FROM database_columns WHERE id = $1 AND (deleted_at IS NOT NULL) = $2 FOR UPDATE`, [id, deleted]);
      if (!rows[0]) throw new HttpError(404, 'That column no longer exists.');
      await requireDatabase(db, user, rows[0].databaseId, 'edit');
      await run(db, rows[0]);
      return [rows[0].databaseId, rows[0].targetId];
    });
    for (const database of new Set(databases)) if (database) realtime.tellDatabase(database, 'all');
  };

  router.add('POST', '/api/databases/:id/columns', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    const type = COLUMN_TYPES.find((known) => known === body.type);
    if (!type) throw new HttpError(400, 'Choose what the column holds.');
    const name = text(body.name, 'Name', { min: 1, max: 100 });
    const targetId = type === 'reference' ? uuid(body.targetId, 'database') : null;
    const columnId = await transaction(pool, async (db) => {
      await lockTree(db);
      const database = await requireDatabase(db, ctx.user!, id, 'edit');
      const add = async (to: string, columnName: string, target: string | null, relation: string | null, side: string | null) => {
        const columns = await columnsOf(db, to);
        if (columns.length >= MAX_COLUMNS) throw new HttpError(400, 'A database can have at most {max} columns.', { values: { max: MAX_COLUMNS } });
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO database_columns (database_id, position, name, type, target_id, relation_id, side)
           VALUES ($1, (SELECT coalesce(max(position), 0) + 1 FROM database_columns WHERE database_id = $1), $2, $3, $4, $5, $6) RETURNING id`,
          [to, freeName(columnName, columns), type, target, relation, side],
        );
        return rows[0].id;
      };
      if (!targetId) return add(id, name, null, null, null);
      const target = await requireDatabase(db, ctx.user!, targetId, 'edit');
      // The other side gets a column too, which would tell others about a private database.
      if (target.space !== database.space) throw new HttpError(400, 'Databases can only refer to each other when both are in the workspace, in My work or in Personal.');
      const relation = randomUUID();
      const own = await add(id, name, targetId, relation, 'a');
      await add(targetId, text(body.backName ?? database.title, 'Name', { max: 100 }) || speakerOf(ctx.user!).t('Related'), id, relation, 'b');
      return own;
    });
    realtime.tellDatabase(id, 'all');
    if (targetId) realtime.tellDatabase(targetId, 'all');
    return { id: columnId };
  });

  router.add('PATCH', '/api/columns/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    let added: Option | undefined;
    await changeColumn(ctx.user!, id, async (db, column) => {
      if (body.name !== undefined) await db.query('UPDATE database_columns SET name = $2 WHERE id = $1', [id, text(body.name, 'Name', { min: 1, max: 100 })]);
      if (body.type !== undefined && body.type !== column.type) {
        const type = CONVERTIBLE.find((known) => known === body.type);
        if (!type || !CONVERTIBLE.includes(column.type)) throw new HttpError(400, 'This column cannot change to that type. Add a new column instead.');
        await convert(db, ctx.user!, column, type);
      }
      if (body.before !== undefined) {
        const before = body.before === null ? null : uuid(body.before, 'position');
        await db.query('SELECT 1 FROM pages WHERE id = $1 FOR UPDATE', [column.databaseId]);
        const order = (await columnsOf(db, column.databaseId)).map((other) => other.id).filter((other) => other !== id);
        const index = before === null ? -1 : order.indexOf(before);
        order.splice(index === -1 ? order.length : index, 0, id);
        await db.query('UPDATE database_columns c SET position = o.n FROM unnest($1::uuid[]) WITH ORDINALITY AS o (id, n) WHERE c.id = o.id', [order]);
      }
      // Options change one at a time, so two people adding one at the same moment both keep theirs.
      const choices = column.type === 'select' || column.type === 'multiselect';
      if (!choices && (body.addOption || body.option || body.removeOption)) throw new HttpError(400, 'This column has no options.');
      const saveOptions = (options: Option[]) => db.query('UPDATE database_columns SET options = $2 WHERE id = $1', [id, JSON.stringify(options)]);
      if (body.addOption) {
        const wanted = body.addOption as { name?: unknown; color?: unknown };
        added = column.options.find((option) => typeof wanted.name === 'string' && option.name.toLowerCase() === wanted.name.trim().toLowerCase());
        if (!added) {
          added = newOption(wanted.name, column.options, wanted.color);
          await saveOptions([...column.options, added]);
        }
      } else if (body.option) {
        const change = body.option as { id?: unknown; name?: unknown; color?: unknown };
        await saveOptions(column.options.map((option) => (option.id !== change.id ? option : {
          id: option.id,
          name: change.name === undefined ? option.name : text(change.name, 'Option', { min: 1, max: 100 }),
          color: OPTION_COLORS.find((color) => color === change.color) ?? option.color,
        })));
      } else if (body.removeOption) {
        const option = String(body.removeOption);
        const { rows: holders } = await db.query<{ id: string; value: Value }>('SELECT id, cells -> $2::text AS value FROM pages WHERE parent_id = $1 AND (cells -> $2::text) @> to_jsonb($3::text)', [column.databaseId, id, option]);
        await addChanges(db, ctx.user!, holders.map(({ id: pageId, value }) => {
          const left = Array.isArray(value) ? (value as string[]).filter((other) => other !== option) : [];
          return { pageId, column, before: value, after: left.length > 0 ? left : null };
        }));
        await saveOptions(column.options.filter((other) => other.id !== option));
        await db.query('UPDATE pages SET cells = cells - $2::text WHERE parent_id = $1 AND cells -> $2::text = to_jsonb($3::text)', [column.databaseId, id, option]);
        await db.query(`UPDATE pages SET cells = jsonb_set(cells, ARRAY[$2::text], (cells -> $2::text) - $3::text) WHERE parent_id = $1 AND jsonb_typeof(cells -> $2::text) = 'array'`, [column.databaseId, id, option]);
        await db.query(`UPDATE pages SET cells = cells - $2::text WHERE parent_id = $1 AND cells -> $2::text = '[]'`, [column.databaseId, id]);
      }
    });
    return { option: added };
  });

  /** A reference is a column in two databases, so what happens to one end takes the right to change both. */
  const bothEnds = async (db: Queryable, user: User, column: ColumnRow) => {
    if (column.type === 'reference') await requireDatabase(db, user, column.targetId!, 'edit');
  };
  const BOTH = 'id = $1 OR relation_id = (SELECT relation_id FROM database_columns WHERE id = $1)';

  router.add('DELETE', '/api/columns/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await changeColumn(ctx.user!, id, async (db, column) => {
      await bothEnds(db, ctx.user!, column);
      await db.query(`UPDATE database_columns SET deleted_at = now(), deleted_by = $2 WHERE ${BOTH}`, [id, ctx.user!.id]);
    });
  });

  router.add('GET', '/api/databases/:id/deleted-columns', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await requireDatabase(pool, ctx.user!, id, 'edit');
    const { rows } = await pool.query(
      `SELECT c.id, c.name, c.type, c.converted_to AS "convertedTo", c.deleted_at AS "deletedAt", u.name AS "deletedBy"
       FROM database_columns c LEFT JOIN users u ON u.id = c.deleted_by WHERE c.database_id = $1 AND c.deleted_at IS NOT NULL ORDER BY c.deleted_at DESC, c.id`,
      [id],
    );
    return { columns: rows };
  });

  router.add('POST', '/api/deleted-columns/:id/restore', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await changeColumn(ctx.user!, id, async (db, column) => {
      await bothEnds(db, ctx.user!, column);
      const { rows: ends } = await db.query<ColumnRow>(`SELECT ${COLUMN} FROM database_columns WHERE ${BOTH} ORDER BY id`, [id]);
      for (const end of ends) {
        // One at a time: both ends can be in the same database.
        await db.query('SELECT 1 FROM pages WHERE id = $1 FOR UPDATE', [end.databaseId]);
        const others = await columnsOf(db, end.databaseId);
        if (others.length >= MAX_COLUMNS) throw new HttpError(400, 'A database can have at most {max} columns.', { values: { max: MAX_COLUMNS } });
        await db.query('UPDATE database_columns SET deleted_at = NULL, deleted_by = NULL, converted_to = NULL, name = $2 WHERE id = $1', [end.id, freeName(end.name, others)]);
      }
    }, { deleted: true });
  });

  /** Deletes a column for good, with everything it held and the history of it. */
  router.add('DELETE', '/api/deleted-columns/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await changeColumn(ctx.user!, id, async (db, column) => {
      await bothEnds(db, ctx.user!, column);
      const { rows: ends } = await db.query<ColumnRow>(`DELETE FROM database_columns WHERE ${BOTH} RETURNING ${COLUMN}`, [id]);
      if (column.relationId) await db.query('DELETE FROM row_links WHERE relation_id = $1', [column.relationId]);
      for (const end of ends) {
        await db.query('DELETE FROM row_changes WHERE column_id = $1', [end.id]);
        await db.query('UPDATE pages SET cells = cells - $1::text WHERE cells ? $1::text', [end.id]);
      }
    }, { deleted: true });
  });

  router.add('POST', '/api/changes/:id/undo', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const touched = await transaction(pool, async (db) => {
      const { rows: [change] } = await db.query<{ page_id: string; column_id: string; type: string; before: Value | null; parent_id: string | null }>(
        'SELECT c.page_id, c.column_id, c.type, c.before, p.parent_id FROM row_changes c JOIN pages p ON p.id = c.page_id WHERE c.id = $1', [id],
      );
      if (!change) throw new HttpError(404, 'That change is no longer in the history.');
      await requireLevel(db, ctx.user!, change.page_id, 'edit');
      const columns = change.parent_id ? await columnsOf(db, change.parent_id) : [];
      const column = columns.find((candidate) => candidate.id === change.column_id);
      if (!column || column.type !== change.type) throw new HttpError(409, 'That column was deleted or holds something else now.');
      if (change.before !== null && checkValue(column, change.before) === undefined) throw new HttpError(409, 'That option was deleted, so the old value cannot come back.');
      let before = change.before;
      if (column.type === 'reference' && before) {
        // Pages that are gone, or that this person cannot open, cannot be linked again.
        const levels = await allLevels(db, ctx.user!);
        const { rows } = await db.query<{ id: string }>('SELECT id FROM pages WHERE id = ANY ($1::uuid[]) AND parent_id = $2 AND trash_root IS NULL', [before, column.targetId]);
        before = rows.map((page) => page.id).filter((page) => levels.get(page));
      }
      return [change.page_id, ...(await setValues(db, ctx.user!, change.page_id, columns, { [column.id]: before })).touched];
    });
    await pagesChanged(pool, realtime, touched);
  });

  // --- Views ---

  /** The first picture on the page of each row, for galleries. */
  router.add('GET', '/api/databases/:id/pictures', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await requireDatabase(pool, ctx.user!, id, 'view');
    const ids = (ctx.url.searchParams.get('ids') ?? '').split(',').filter(Boolean).slice(0, 100).map((row) => uuid(row, 'row'));
    const levels = await allLevels(pool, ctx.user!);
    return { pictures: await picturesOf(pool, id, ids.filter((row) => levels.get(row))) };
  });

  router.add('POST', '/api/databases/:id/views', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    await requireDatabase(pool, ctx.user!, id, 'edit');
    const type = VIEW_TYPES.find((known) => known === body.type);
    if (!type) throw new HttpError(400, 'That kind of view does not exist.');
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO database_views (database_id, position, name, type, config)
       VALUES ($1, (SELECT coalesce(max(position), 0) + 1 FROM database_views WHERE database_id = $1), $2, $3, $4) RETURNING id`,
      [id, text(body.name, 'Name', { min: 1, max: 100 }), type, JSON.stringify(cleanConfig(body.config))],
    );
    realtime.tellDatabase(id, 'all');
    return { id: rows[0].id };
  });

  const changeView = async (user: User, id: string, run: (db: Queryable, view: View & { databaseId: string }) => Promise<void>) => {
    const database = await transaction(pool, async (db) => {
      const { rows } = await db.query<View & { databaseId: string }>('SELECT id, name, type, config, database_id AS "databaseId" FROM database_views WHERE id = $1 FOR UPDATE', [id]);
      if (!rows[0]) throw new HttpError(404, 'That view no longer exists.');
      await requireDatabase(db, user, rows[0].databaseId, 'edit');
      await run(db, rows[0]);
      return rows[0].databaseId;
    });
    realtime.tellDatabase(database, 'all');
  };

  router.add('PATCH', '/api/views/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    await changeView(ctx.user!, id, async (db, view) => {
      const name = body.name === undefined ? view.name : text(body.name, 'Name', { min: 1, max: 100 });
      // Only the settings that were sent change, so one person's sorting survives another's new filter.
      const config = cleanConfig({ ...view.config, ...(body.config as object | undefined) });
      await db.query('UPDATE database_views SET name = $2, config = $3 WHERE id = $1', [id, name, JSON.stringify(config)]);
    });
  });

  router.add('DELETE', '/api/views/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await changeView(ctx.user!, id, async (db, view) => {
      await db.query('SELECT 1 FROM pages WHERE id = $1 FOR UPDATE', [view.databaseId]);
      const { rows } = await db.query<{ count: number }>('SELECT count(*)::int AS count FROM database_views WHERE database_id = $1', [view.databaseId]);
      if (rows[0].count === 1) throw new HttpError(400, 'A database needs at least one view.');
      await db.query('DELETE FROM database_views WHERE id = $1', [id]);
    });
  });
}
