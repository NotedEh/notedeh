import type pg from 'pg';
import { allLevels, requireLevel } from './access.ts';
import { uuid, type Router } from './http.ts';
import { speakerOf } from './language.ts';

export function addBacklinkRoutes(router: Router, pool: pg.Pool): void {
  /** The pages that lead to this one, the last changed first. Only those that this person can open: there is no word about others, not even how many. */
  router.add('GET', '/api/pages/:id/backlinks', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await requireLevel(pool, ctx.user!, id, 'view');
    const levels = await allLevels(pool, ctx.user!);
    // A synced block leads to the page that it was made on.
    const { rows } = await pool.query<{ source: string; id: string; title: string; icon: string; kind: string; parentId: string | null; parentTitle: string | null }>(
      `SELECT s.id AS source, p.id, p.title, p.icon, p.kind, p.parent_id AS "parentId", d.title AS "parentTitle"
       FROM pages s JOIN pages p ON p.id = CASE WHEN s.kind = 'synced' THEN s.parent_id ELSE s.id END LEFT JOIN pages d ON d.id = p.parent_id
       WHERE (s.links @> ARRAY[$1::uuid] OR s.link_codes @> ARRAY[page_code($1)]) AND s.trash_root IS NULL AND p.trash_root IS NULL AND p.id <> $1 ORDER BY p.updated_at DESC, p.id`,
      [id],
    );
    const found = new Map(rows.filter((row) => levels.get(row.source) && levels.get(row.id)).map((row) => [row.id, row]));
    return { pages: [...found.values()].map(({ id: page, title, icon, kind, parentId, parentTitle }) => ({ id: page, title, icon, kind, parentTitle: parentId && levels.get(parentId) ? parentTitle || speakerOf(ctx.user!).t('Untitled') : null })) };
  });
}
