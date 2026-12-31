import { readFile } from 'node:fs/promises';
import type pg from 'pg';
import { EXPORT_MARK, fileName, planExport } from '../shared/export.ts';
import { allLevels, requireLevel, spaceOf, type Space } from './access.ts';
import { record, recordPage } from './activity.ts';
import { columnsOf, readRows } from './databases.ts';
import { openFiles, storedPath } from './files.ts';
import { HANDLED, HttpError, uuid, type Router } from './http.ts';
import { requirePermission } from './permissions.ts';
import { spaceIn } from './pages.ts';
import { RateLimit } from './ratelimit.ts';
import { MAX_ZIP_ENTRIES, ZipWriter } from './zip.ts';

type Page = { id: string; parentId: string | null; kind: string; title: string; icon: string; space: Space };

export function addExportRoutes(router: Router, pool: pg.Pool): void {
  const limit = new RateLimit(20, 10 * 60_000);

  /**
   * A ZIP with Markdown files, laid out like the pages, a CSV file for each database, and uploaded files. It holds a page with
   * everything inside it, or without `page` everything in one of the three spaces. Only what this person can open is in it.
   * Members can only export their Personal: what is in the workspace and My work stays there.
   */
  router.add('GET', '/api/export', 'member', async (ctx) => {
    const user = ctx.user!;
    const asked = ctx.url.searchParams.get('page');
    const root = asked === null ? null : uuid(asked, 'page');
    const space = spaceIn({ space: ctx.url.searchParams.get('space') ?? 'workspace' })!;
    const from = root ? (await requireLevel(pool, user, root, 'view')).space : space;
    if (from !== 'personal') await requirePermission(pool, user, 'export', 'You do not have permission to export pages from the workspace and My work.');
    limit.take(user.id);
    const levels = await allLevels(pool, user);
    const { rows } = await pool.query<Page>(
      `SELECT id, parent_id AS "parentId", kind, title, icon, ${spaceOf('pages')} AS space FROM pages WHERE trash_root IS NULL ORDER BY position, created_at, id`,
    );
    const pages = new Map(rows.filter((page) => levels.get(page.id)).map((page) => [page.id, page]));
    const atTop = (page: Page) => !page.parentId || !pages.has(page.parentId);
    const people = new Map((await pool.query<{ id: string; name: string }>('SELECT id, name FROM users')).rows.map((person) => [person.id, person.name]));
    const plan = planExport<Buffer>({
      pages, people, start: root ? [root] : [...pages.values()].filter((page) => atTop(page) && page.space === space).map((page) => page.id),
      contentOf: async (id) => (await pool.query<{ content: unknown[] }>('SELECT content FROM pages WHERE id = $1', [id])).rows[0]?.content ?? [],
      databaseOf: async (id) => { const columns = await columnsOf(pool, id); return { columns, ...(await readRows(pool, user, id, columns, null)) }; },
      // A page can still point at a file that is gone, or hold the address of one that this person may not open.
      readFile: async (id) => ((await openFiles(pool, user, [id], levels)).has(id) ? readFile(storedPath(id)).catch(() => null) : null),
    });
    if (plan.count === 0) throw new HttpError(404, 'There is nothing to export yet.');
    if (plan.count > MAX_ZIP_ENTRIES / 2) throw new HttpError(400, 'That is too much for one export. Export single pages instead.');

    // Written down before anything goes out.
    if (root) await recordPage(pool, 'exported', user.id, root, { pages: plan.count });
    else if (space !== 'personal') await record(pool, 'exported', { actor: user.id, detail: { space, pages: plan.count } });

    const { res } = ctx;
    const name = root ? fileName(pages.get(root)!.title) : { workspace: 'Workspace', work: 'My work', personal: 'Personal' }[space];
    res.writeHead(200, { 'content-type': 'application/zip', 'cache-control': 'no-store', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}.zip` });
    const zip = new ZipWriter(res);

    await plan.write((name, data, packed) => zip.add(name, data, { store: packed }));
    await zip.finish(EXPORT_MARK);
    return HANDLED;
  });
}
