import type pg from 'pg';
import { excerpt } from '../shared/text.ts';
import { allLevels } from './access.ts';
import { text, type Router } from './http.ts';
import { speakerOf } from './language.ts';

const RESULTS = 30;
type Hit = { id: string; kind: string; parentId: string | null; title: string };

export function addSearchRoutes(router: Router, pool: pg.Pool): void {
  /** Pages, synced blocks and rows that hold every word, in the title, the text or the columns. */
  router.add('GET', '/api/search', 'member', async (ctx) => {
    const query = text(ctx.url.searchParams.get('q') ?? '', 'Search', { max: 200 }).toLowerCase();
    const words = [...new Set(query.split(/\s+/).filter(Boolean))].slice(0, 10);
    if (words.length === 0) return { results: [] };
    const patterns = words.map((word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`);
    const all = (value: string) => patterns.map((_, index) => `${value} LIKE $${index + 1}`).join(' AND ');
    const [levels, { rows }] = await Promise.all([
      allLevels(pool, ctx.user!),
      pool.query<Hit>(
        `WITH in_columns AS (
           SELECT p.id FROM pages p JOIN pages d ON d.id = p.parent_id AND d.kind = 'database'
           CROSS JOIN LATERAL (
             SELECT lower(p.title || ' ' || string_agg(CASE WHEN c.type IN ('select', 'multiselect')
               THEN (SELECT string_agg(o ->> 'name', ' ') FROM jsonb_array_elements(c.options) o WHERE p.cells -> c.id::text @> (o -> 'id'))
               ELSE p.cells ->> c.id::text END, ' ')) AS words
             FROM database_columns c WHERE c.database_id = d.id AND c.deleted_at IS NULL AND c.type IN ('text', 'link', 'number', 'select', 'multiselect') AND p.cells ? c.id::text
           ) v WHERE p.trash_root IS NULL AND ${all('v.words')}
         )
         SELECT id, kind, parent_id AS "parentId", title FROM pages
         WHERE id IN (SELECT id FROM pages WHERE trash_root IS NULL AND ${all('search_text')} UNION SELECT id FROM in_columns)
         ORDER BY (lower(title) = $${words.length + 1}) DESC, (${all('lower(title)')}) DESC, updated_at DESC`,
        [...patterns, query],
      ),
    ]);
    // A synced block has no page of its own to open, so it leads to the page it was made on.
    const found = new Map<string, string>();
    for (const row of rows) {
      if (found.size === RESULTS) break;
      if (!levels.get(row.id)) continue;
      const target = row.kind === 'synced' ? row.parentId : row.id;
      if (target && levels.get(target) && !found.has(target)) found.set(target, row.id);
    }
    const details = await pool.query<{ id: string; title: string; icon: string; kind: string; body: string; parentId: string | null; parentTitle: string | null }>(
      `SELECT p.id, p.title, p.icon, p.kind, s.body, p.parent_id AS "parentId", d.title AS "parentTitle"
       FROM unnest($1::uuid[], $2::uuid[]) WITH ORDINALITY AS f (id, source, n) JOIN pages p ON p.id = f.id JOIN pages s ON s.id = f.source LEFT JOIN pages d ON d.id = p.parent_id ORDER BY f.n`,
      [[...found.keys()], [...found.values()]],
    );
    return {
      results: details.rows.map(({ body, parentId, parentTitle, ...page }) => ({ ...page, excerpt: excerpt(body, words), parentTitle: parentId && levels.get(parentId) ? parentTitle || speakerOf(ctx.user!).t('Untitled') : null })),
    };
  });
}
