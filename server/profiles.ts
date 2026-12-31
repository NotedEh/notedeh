// What colleagues can see of someone: their name, what they say about themselves, and the pages in the workspace they worked on.
import type pg from 'pg';
import { allLevels } from './access.ts';
import { peopleOf } from './guests.ts';
import { HttpError, isOutside, readJson, text, uuid, type Router } from './http.ts';
import { speakerOf } from './language.ts';

const SHOWN = 100;

function timezone(value: unknown): string {
  const name = text(value, 'Time zone', { max: 60 });
  if (!name) return '';
  try {
    if (!/^[A-Za-z][\w+/-]*$/.test(name)) throw new RangeError();
    return new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions().timeZone;
  } catch { throw new HttpError(400, 'That time zone does not exist.'); }
}

export function addProfileRoutes(router: Router, pool: pg.Pool): void {
  router.add('GET', '/api/people/:id', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const viewer = ctx.user!;
    const { rows: [person] } = await pool.query(
      `SELECT id, name, role, bio, timezone, disabled_at IS NOT NULL AS disabled, email FROM users WHERE id = $1`, [id]);
    // Everyone on the team is a colleague, so the email address is not kept from them. People from outside only know those they work with, by name.
    const outside = isOutside(viewer);
    if (!person || (outside && !(await peopleOf(pool, viewer)).has(id))) throw new HttpError(404, 'That person does not exist.');
    const levels = await allLevels(pool, viewer);
    // My work and Personal are never in here, not even for their owner, so that nobody wonders what others see. An import is not work on every page in it.
    const { rows } = await pool.query<{ id: string; title: string; icon: string; kind: string; at: Date; parentId: string | null; parentTitle: string | null }>(
      `SELECT p.id, p.title, p.icon, p.kind, max(w.at) AS at, p.parent_id AS "parentId", d.title AS "parentTitle"
       FROM (
         SELECT id AS page, created_at AS at FROM pages WHERE created_by = $1 AND origin IS NULL
         UNION ALL SELECT id, updated_at FROM pages WHERE updated_by = $1 AND (origin IS NULL OR updated_at > created_at)
         UNION ALL SELECT page_id, saved_at FROM page_versions WHERE authors @> ARRAY[$1::uuid]
         UNION ALL SELECT page_id, changed_at FROM row_changes WHERE author = $1
       ) w JOIN pages s ON s.id = w.page
       -- The text of a synced block belongs to the page that it was made on.
       JOIN pages p ON p.id = CASE WHEN s.kind = 'synced' THEN s.parent_id ELSE s.id END LEFT JOIN pages d ON d.id = p.parent_id
       WHERE p.owner_id IS NULL AND p.trash_root IS NULL AND s.trash_root IS NULL GROUP BY p.id, d.id ORDER BY max(w.at) DESC, p.id`, [id]);
    // There is no word about pages that the viewer cannot open, not even how many there are.
    const open = rows.filter((page) => levels.get(page.id));
    return { person: outside && id !== viewer.id ? { ...person, email: '', timezone: '', bio: '' } : person, more: Math.max(0, open.length - SHOWN), pages: open.slice(0, SHOWN).map(({ parentId, parentTitle, ...page }) => ({ ...page, parentTitle: parentId && levels.get(parentId) ? parentTitle || speakerOf(ctx.user!).t('Untitled') : null })) };
  });

  router.add('PUT', '/api/me/profile', 'member', async (ctx) => {
    const body = await readJson(ctx);
    await pool.query('UPDATE users SET bio = $2, timezone = $3 WHERE id = $1', [ctx.user!.id, text(body.bio, 'The text about you', { max: 500 }), timezone(body.timezone)]);
  });
}
