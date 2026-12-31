import { isDeepStrictEqual } from 'node:util';
import type pg from 'pg';
import { valueToText, type Column, type Value } from '../shared/database.ts';
import { allLevels, requireLevel } from './access.ts';
import type { Queryable } from './db.ts';
import { uuid, type Router, type User } from './http.ts';
import { speakerOf } from './language.ts';

/** Changes one person makes to the same cell within this many minutes become one entry. */
const MERGE_MINUTES = 10;

type Cell = Value | null;
export type Change = { pageId: string; column: Pick<Column, 'id' | 'name' | 'type' | 'options'>; before: Cell; after: Cell };

// References have no order of their own, so only what is in them counts.
const same = (type: string, a: Cell, b: Cell) => (type === 'reference' ? isDeepStrictEqual(new Set((a ?? []) as string[]), new Set((b ?? []) as string[])) : isDeepStrictEqual(a, b));
const textOf = (column: Change['column'], value: Cell) => (column.type === 'person' || column.type === 'reference' ? '' : valueToText(column, value ?? undefined));
const stored = (value: Cell) => (value === null ? null : JSON.stringify(value));

export async function recordChanges(db: Queryable, user: User, changes: Change[]): Promise<void> {
  for (const { pageId, column, before, after } of changes) {
    if (same(column.type, before, after)) continue;
    const { rows: [last] } = await db.query<{ id: string; before: Cell; open: boolean }>(
      `SELECT id, before, author = $3 AND type = $4 AND started_at > now() - make_interval(mins => $5) AS open
       FROM row_changes WHERE page_id = $1 AND column_id = $2 ORDER BY changed_at DESC LIMIT 1`,
      [pageId, column.id, user.id, column.type, MERGE_MINUTES],
    );
    if (last?.open && same(column.type, last.before, after)) await db.query('DELETE FROM row_changes WHERE id = $1', [last.id]);
    else if (last?.open) {
      await db.query('UPDATE row_changes SET after = $2, after_text = $3, column_name = $4, changed_at = clock_timestamp() WHERE id = $1', [last.id, stored(after), textOf(column, after), column.name]);
    } else await addChanges(db, user, [{ pageId, column, before, after }]);
  }
}

/** Adds one entry for each change, in one go. For changes that touch many rows at once. */
export async function addChanges(db: Queryable, user: User, changes: Change[]): Promise<void> {
  const list = changes.filter((change) => !same(change.column.type, change.before, change.after));
  if (list.length === 0) return;
  await db.query(
    `INSERT INTO row_changes (page_id, column_id, column_name, type, before, after, before_text, after_text, author)
     SELECT c.*, $9::uuid FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::jsonb[], $6::jsonb[], $7::text[], $8::text[]) c`,
    [
      list.map((c) => c.pageId), list.map((c) => c.column.id), list.map((c) => c.column.name), list.map((c) => c.column.type),
      list.map((c) => stored(c.before)), list.map((c) => stored(c.after)), list.map((c) => textOf(c.column, c.before)), list.map((c) => textOf(c.column, c.after)), user.id,
    ],
  );
}

type Entry = { id: string; columnId: string; name: string; type: string; before: Cell; after: Cell; beforeText: string; afterText: string; author: string | null; at: string; current: boolean };

export function addRowHistoryRoutes(router: Router, pool: pg.Pool): void {
  router.add('GET', '/api/rows/:id/changes', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await requireLevel(pool, ctx.user!, id, 'view');
    const { rows } = await pool.query<Entry>(
      `SELECT c.id, c.column_id AS "columnId", coalesce(d.name, c.column_name) AS name, c.type, c.before, c.after, c.before_text AS "beforeText", c.after_text AS "afterText",
              u.name AS author, c.changed_at AS at, coalesce(d.type = c.type, false) AS current
       FROM row_changes c JOIN pages p ON p.id = c.page_id LEFT JOIN users u ON u.id = c.author
       LEFT JOIN database_columns d ON d.id = c.column_id AND d.database_id = p.parent_id AND d.deleted_at IS NULL
       WHERE c.page_id = $1 ORDER BY c.changed_at DESC LIMIT 500`,
      [id],
    );
    const idsOf = (type: string) => rows.filter((row) => row.type === type).flatMap((row) => [...((row.before ?? []) as string[]), ...((row.after ?? []) as string[])]);
    const people = await pool.query<{ id: string; name: string }>('SELECT id, name FROM users WHERE id = ANY ($1::uuid[])', [idsOf('person')]);
    const pages = await pool.query<{ id: string; title: string }>('SELECT id, title FROM pages WHERE id = ANY ($1::uuid[])', [idsOf('reference')]);
    const levels = await allLevels(pool, ctx.user!);
    const names = new Map([
      ...people.rows.map((person): [string, string] => [person.id, person.name]),
      ...pages.rows.filter((page) => levels.get(page.id)).map((page): [string, string] => [page.id, page.title || speakerOf(ctx.user!).t('Untitled')]),
    ]);
    const describe = (type: string, value: Cell, text: string) => {
      if (type !== 'person' && type !== 'reference') return text;
      return ((value ?? []) as string[]).flatMap((item) => names.get(item) ?? []).join(', ');
    };
    const changes = rows.map(({ before, after, beforeText, afterText, current, ...row }) => ({
      ...row, before: describe(row.type, before, beforeText), after: describe(row.type, after, afterText), canUndo: current,
    }));
    // A change that only concerned pages this person cannot open is left out without a trace.
    return { changes: changes.filter((change) => change.type !== 'reference' || change.before !== change.after) };
  });
}
