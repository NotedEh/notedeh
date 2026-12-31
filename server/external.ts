// Links that let anyone read a page of the workspace, without an account. Everything that visitors get comes through here:
// they never count as a user, so nothing else on the server answers them.
import { randomBytes } from 'node:crypto';
import { stat } from 'node:fs/promises';
import type pg from 'pg';
import { codeOf } from '../shared/address.ts';
import { cleanConfig, type Column, type DatabaseData, type Row, type Value, type View } from '../shared/database.ts';
import { applyView } from '../shared/query.ts';
import { closedBy, mayShare, requireLevel } from './access.ts';
import { recordPage } from './activity.ts';
import { columnsOf, picturesOf, rowsWith } from './databases.ts';
import { transaction, type Queryable } from './db.ts';
import { sendFile, storedPath } from './files.ts';
import { HttpError, network, readJson, uuid, type Context, type Router, type User } from './http.ts';
import { may } from './permissions.ts';
import { RateLimit } from './ratelimit.ts';
import { settings, workspaceName } from './settings.ts';

type Page = { id: string; parentId: string | null; kind: 'page' | 'database' | 'synced'; title: string; icon: string; wide: boolean };
const PAGE = (table: string) => `${table}.id, ${table}.parent_id AS "parentId", ${table}.kind, ${table}.title, ${table}.icon, ${table}.wide`;
const WORKS = 'l.expires_at IS NULL OR l.expires_at > now()';
const MINUTE = 60_000;

/**
 * What visitors see of a database: the rows that at least one view shows, and nothing about the others. A column that is hidden in one view is
 * not sent at all: whoever hides the prices in a table easily forgets the board next to it. Calendars do not count, because they start with all hidden.
 */
type Shown = DatabaseData & { /** The rows of each view, in order. */ shown: Record<string, string[]>; people: { id: string; name: string }[]; /** Whether the pages of the rows can be opened. */ opens: boolean };

/** What one link gives access to, worked out for each request so that every change counts at once. */
class Visit {
  private db: Queryable;
  readonly token: string;
  readonly root: string;
  /** The page, what is inside it if that was chosen, and the synced blocks on them. */
  private pages: Map<string, Page>;
  /** Databases of these pages that are shown on them. Without the pages inside, only as a part of the page. */
  private embedded: Map<string, Page>;
  private raw = new Map<string, Promise<{ columns: Column[]; views: View[]; rows: Row[]; related: DatabaseData['related']; order: Map<string, string[]> }>>();

  private constructor(db: Queryable, token: string, root: string, pages: Page[], embedded: Page[]) {
    this.db = db;
    this.token = token;
    this.root = root;
    this.pages = new Map(pages.map((page) => [page.id, page]));
    this.embedded = new Map(embedded.map((page) => [page.id, page]));
  }

  static async open(db: Queryable, token: string): Promise<Visit> {
    const gone = () => new HttpError(404, 'This link does not work. It may have expired or been turned off. Ask the person who gave it to you.');
    if (settings.externalLinks === 'none') throw gone();
    const { rows: [link] } = await db.query<{ page_id: string; inside: boolean }>(`SELECT page_id, inside FROM external_links l WHERE token = $1 AND (${WORKS})`, [token]);
    if (!link) throw gone();
    // Pages inside that are only open to some stay closed, with everything in them. So do the templates of a database.
    const { rows: pages } = await db.query<Page>(
      `WITH RECURSIVE down AS (
         SELECT id, kind FROM pages WHERE id = $1 AND owner_id IS NULL AND trash_root IS NULL AND kind <> 'synced'
         UNION ALL
         SELECT p.id, p.kind FROM pages p JOIN down d ON p.parent_id = d.id
         WHERE p.owner_id IS NULL AND p.trash_root IS NULL AND p.everyone IS DISTINCT FROM 'none' AND NOT (p.template AND d.kind = 'database') AND ($2 OR p.kind = 'synced')
       )
       SELECT ${PAGE('p')} FROM pages p JOIN down USING (id) ORDER BY p.position, p.created_at, p.id`,
      [link.page_id, link.inside],
    );
    if (pages.length === 0) throw gone();
    const { rows: embedded } = await db.query<Page>(
      `SELECT ${PAGE('p')} FROM pages p WHERE p.kind = 'database' AND p.parent_id = ANY ($1) AND NOT p.id = ANY ($1) AND p.owner_id IS NULL AND p.trash_root IS NULL AND p.everyone IS DISTINCT FROM 'none'
       AND EXISTS (SELECT 1 FROM pages s WHERE s.id = ANY ($1) AND s.content::text LIKE '%"databaseId": "' || p.id || '"%')`,
      [pages.map((page) => page.id)],
    );
    return new Visit(db, token, link.page_id, pages, embedded);
  }

  /** Files have an address of their own for visitors. */
  private address<T>(value: T): T {
    return JSON.parse(JSON.stringify(value ?? null).replace(/\/files\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\//g, `/api/shared/${this.token}/files/$1/`));
  }

  private rawDatabase(id: string) {
    let found = this.raw.get(id);
    if (!found) this.raw.set(id, found = this.readDatabase(id));
    return found;
  }

  private async readDatabase(id: string) {
    const columns = await columnsOf(this.db, id);
    const { rows: views } = await this.db.query<View>('SELECT id, name, type, config FROM database_views WHERE database_id = $1 ORDER BY position, id', [id]);
    const { rows: closed } = await this.db.query<{ id: string }>(`SELECT id FROM pages WHERE parent_id = $1 AND everyone = 'none'`, [id]);
    const { rows: all, related } = await rowsWith(this.db, { get: () => 'view' }, id, columns, null);
    const rows = all.filter((row) => !row.template && !closed.some((one) => one.id === row.id));
    const { rows: people } = await this.db.query<{ id: string; name: string }>('SELECT id, name FROM users');
    const names = { related, people, me: '', today: new Date().toLocaleDateString('sv') };
    const order = new Map(views.map((view) => [view.id, applyView(rows, cleanConfig(view.config), columns, names).map((row) => row.id)]));
    return { columns, views: views.map((view) => ({ ...view, config: cleanConfig(view.config) })), rows, related, order };
  }

  /** Whether visitors can open a page. A row that no view shows is not there for them, nor is what is inside it. */
  async mayOpen(id: string): Promise<boolean> {
    let page = this.pages.get(id);
    while (page && page.id !== this.root) {
      const parent: Page | undefined = page.parentId ? this.pages.get(page.parentId) : undefined;
      if (parent?.kind === 'database') {
        const { order } = await this.rawDatabase(parent.id);
        const row = page.id;
        if (![...order.values()].some((ids) => ids.includes(row))) return false;
      }
      page = parent;
    }
    return page !== undefined;
  }

  private summary(page: Page) {
    // A database in a synced block belongs to the page that the block was made on.
    const above = this.pages.get(page.parentId ?? '');
    return { ...page, parentId: page.id === this.root ? null : above?.kind === 'synced' ? above.parentId : page.parentId, level: 'view', restricted: false, template: false, space: 'workspace' };
  }

  /** The pages to choose from. Rows of databases, and what is inside them, are not in it. */
  tree() {
    const inDatabase = (page: Page): boolean => {
      for (let at: Page | undefined = page; at && at.id !== this.root; at = this.pages.get(at.parentId ?? '')) if (this.pages.get(at.parentId ?? '')?.kind === 'database') return true;
      return false;
    };
    return [...this.pages.values(), ...this.embedded.values()].filter((page) => page.kind !== 'synced' && !inDatabase(page)).map((page) => this.summary(page));
  }

  async lookUp(ids: string[]) {
    const found = new Map<string, Page>();
    for (const id of ids) {
      if (this.embedded.has(id)) found.set(id, this.embedded.get(id)!);
      if (!(await this.mayOpen(id))) continue;
      for (let page = this.pages.get(id); page && !found.has(page.id); page = page.id === this.root ? undefined : this.pages.get(page.parentId ?? '')) found.set(page.id, page);
    }
    return [...found.values()].map((page) => this.summary(page));
  }

  /** The page with this code at the end of its address. */
  async byCode(code: string) {
    return this.lookUp([...this.pages.keys(), ...this.embedded.keys()].filter((id) => codeOf(id) === code));
  }

  async content(id: string): Promise<unknown[]> {
    if (!(await this.mayOpen(id))) throw new HttpError(404, 'This page is not part of what was shared with you.');
    const { rows: [page] } = await this.db.query<{ content: unknown[] | null }>('SELECT content FROM pages WHERE id = $1', [id]);
    return this.address(page.content ?? []);
  }

  private async requireDatabase(id: string): Promise<void> {
    if (this.embedded.has(id) || (this.pages.get(id)?.kind === 'database' && (await this.mayOpen(id)))) return;
    throw new HttpError(404, 'This database is not part of what was shared with you.');
  }

  async database(id: string): Promise<Shown> {
    await this.requireDatabase(id);
    const { columns, views, rows, related, order } = await this.rawDatabase(id);
    const visible = new Map<string, Set<string>>();
    const cells = new Map<string, Set<string>>();
    const neededBy = ({ type, config: { groupBy, dateBy, cover } }: View) => (type === 'board' ? groupBy : type === 'calendar' ? dateBy : type === 'gallery' ? cover : null);
    const secret = new Set(columns.filter(({ id: column }) => views.some((view) => view.type !== 'calendar' && view.config.hidden.includes(column) && neededBy(view) !== column)).map((column) => column.id));
    for (const view of views) {
      visible.set(view.id, new Set(columns.map((column) => column.id).filter((column) => !secret.has(column) && (!view.config.hidden.includes(column) || column === neededBy(view)))));
      for (const row of order.get(view.id)!) {
        if (!cells.has(row)) cells.set(row, new Set());
        for (const column of visible.get(view.id)!) cells.get(row)!.add(column);
      }
    }
    const people = new Set<string>();
    const linked: DatabaseData['related'] = {};
    const used = new Set<string>();
    const shown: Row[] = [];
    for (const row of rows) {
      const allowed = cells.get(row.id);
      if (!allowed) continue;
      const values: Record<string, Value> = {};
      for (const column of columns) {
        let value = row.values[column.id];
        if (value === undefined || !allowed.has(column.id)) continue;
        if (column.type === 'reference') {
          const open: string[] = [];
          // A linked page that is not shared is left out without a trace.
          for (const far of value as string[]) if (await this.mayOpen(far)) { open.push(far); linked[far] = related[far]; }
          if (open.length === 0) continue;
          value = open;
        }
        if (column.type === 'person') for (const person of value as string[]) people.add(person);
        if (column.type === 'select' || column.type === 'multiselect') for (const option of [value].flat()) used.add(String(option));
        values[column.id] = value;
      }
      shown.push({ id: row.id, title: row.title, icon: row.icon, level: 'view', values });
    }
    const boards = new Set(views.filter((view) => view.type === 'board').map((view) => view.config.groupBy));
    const sent = columns.filter((column) => [...visible.values()].some((ids) => ids.has(column.id)));
    const { rows: names } = await this.db.query<{ id: string; name: string }>('SELECT id, name FROM users WHERE id = ANY ($1::uuid[])', [[...people]]);
    return this.address({
      level: 'view', opens: this.pages.has(id) && [...this.pages.values()].some((page) => page.parentId === id), people: names, rows: shown, related: linked,
      columns: sent.map(({ id: column, name, type, options }) => ({ id: column, name, type, targetId: null, options: boards.has(column) ? options : options.filter((option) => used.has(option.id)) })),
      views: views.map(({ id: view, name, type, config }) => {
        const known = (column: string | null) => (column !== null && visible.get(view)!.has(column) ? column : null);
        // What a view filters on says something about the rows that are not there, so visitors only get the outcome.
        const widths = Object.fromEntries(Object.entries(config.widths).filter(([column]) => column === 'title' || visible.get(view)!.has(column)));
        const works = (type !== 'board' || known(config.groupBy)) && (type !== 'calendar' || known(config.dateBy));
        return { id: view, name, type: works ? type : 'list' as const, config: { filters: [], match: 'all' as const, sorts: [], hidden: sent.map((column) => column.id).filter((column) => config.hidden.includes(column) || !visible.get(view)!.has(column)), widths, groupBy: known(config.groupBy), dateBy: known(config.dateBy), cover: config.cover === 'page' ? 'page' : known(config.cover) } };
      }),
      shown: Object.fromEntries(order),
    });
  }

  /** The first picture on the page of each row, where a gallery shows it. */
  async pictures(id: string): Promise<Record<string, string>> {
    await this.requireDatabase(id);
    const { views, order } = await this.rawDatabase(id);
    const rows = views.filter((view) => view.type === 'gallery' && view.config.cover === 'page').flatMap((view) => order.get(view.id)!);
    return this.address(await picturesOf(this.db, id, [...new Set(rows)]));
  }

  /** A file is only there for visitors where they are shown it. That a page is shared does not open what was on it before. */
  async file(id: string): Promise<{ name: string; type: string }> {
    const { rows: [file] } = await this.db.query<{ name: string; type: string; pages: string[] }>(
      `SELECT f.name, f.type, array_remove(ARRAY(SELECT page_id FROM file_pages WHERE file_id = f.id) || f.page_id, NULL) AS pages FROM files f WHERE f.id = $1 AND NOT f.sealed`, [id],
    );
    const { rows: places } = file ? await this.db.query<{ id: string; parentId: string | null; onPage: boolean }>(
      `SELECT id, parent_id AS "parentId", coalesce(content::text LIKE '%/files/' || $2::text || '/%', false) AS "onPage" FROM pages WHERE id = ANY ($1)`, [file.pages, id],
    ) : { rows: [] };
    const has = (value: unknown) => JSON.stringify(value ?? null).includes(`/files/${id}/`);
    for (const { id: page, parentId, onPage } of places) {
      if (onPage && (await this.mayOpen(page))) return file;
      if (!parentId || !(this.embedded.has(parentId) || (this.pages.get(parentId)?.kind === 'database' && (await this.mayOpen(parentId))))) continue;
      if (has((await this.database(parentId)).rows.find((row) => row.id === page)?.values) || has((await this.pictures(parentId))[page])) return file;
    }
    throw new HttpError(404, 'That file does not exist, or it was not shared with you.');
  }
}

/** The link that lets visitors read a page: its own, or one of a page around it that takes along what is inside. */
export async function externalOf(db: Queryable, pageId: string): Promise<{ id: string; title: string } | null> {
  if (settings.externalLinks === 'none') return null;
  const { rows: [found] } = await db.query<{ id: string; title: string }>(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, title, everyone, owner_id, 0 AS depth FROM pages WHERE id = $1
       UNION ALL SELECT p.id, p.parent_id, p.title, p.everyone, p.owner_id, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.everyone IS DISTINCT FROM 'none'
     )
     SELECT up.id, up.title FROM up JOIN external_links l ON l.page_id = up.id WHERE up.owner_id IS NULL AND (${WORKS}) AND (up.depth = 0 OR l.inside) ORDER BY up.depth LIMIT 1`,
    [pageId],
  );
  return found ?? null;
}

export function addExternalRoutes(router: Router, pool: pg.Pool): void {
  /** Whoever decides who can open a page also decides about its link, as far as they have permission for that. */
  const rights = async (db: Queryable, user: User, id: string) => {
    const { canManage, space } = await requireLevel(db, user, id, 'view');
    const { rows: [page] } = await db.query<{ parent_id: string | null; kind: string }>('SELECT parent_id, kind FROM pages WHERE id = $1', [id]);
    const manages = space === 'workspace' && (await mayShare(db, user, canManage)) && page.kind !== 'synced' && !(await closedBy(db, user, page.parent_id));
    return { manages, mayMake: manages && settings.externalLinks !== 'none' && (await may(db, user, 'links.make')) };
  };
  const LINK = `l.token, l.inside, l.created_at AS "createdAt", l.expires_at AS "expiresAt", l.opened_at AS "openedAt", u.name AS "createdBy", (${WORKS}) AS works`;

  router.add('GET', '/api/pages/:id/link', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const { manages, mayMake } = await rights(pool, ctx.user!, id);
    const { rows: [link] } = await pool.query(`SELECT ${LINK} FROM external_links l LEFT JOIN users u ON u.id = l.created_by WHERE l.page_id = $1`, [id]);
    const from = await externalOf(pool, id);
    // Others hear that there is a link, not what it is.
    const visible = from && from.id !== id && (await requireLevel(pool, ctx.user!, from.id, 'view').then(() => true, () => false));
    return { manages, mayMake, off: settings.externalLinks === 'none', link: link ? { ...link, token: manages ? link.token : null } : null, from: from && from.id !== id ? { id: visible ? from.id : null, title: visible ? from.title : null } : null };
  });

  /** Makes a link, or changes the one that is there. The address stays the same until it is turned off. */
  router.add('PUT', '/api/pages/:id/link', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    const user = ctx.user!;
    const days = body.days;
    if (typeof body.inside !== 'boolean') throw new HttpError(400, 'Choose whether the pages inside are shared too.');
    if (days !== undefined && days !== null && !(Number.isInteger(days) && (days as number) >= 1 && (days as number) <= 365)) throw new HttpError(400, 'A link can work for 1 to 365 days, or until it is turned off.');
    await transaction(pool, async (db) => {
      const { manages, mayMake } = await rights(db, user, id);
      if (!mayMake) throw new HttpError(403, settings.externalLinks === 'none' ? 'Links for people outside are turned off.' : manages ? 'You do not have permission to make links for people outside.' : 'Only the person who made this page or an admin can share it with people outside.');
      const until = typeof days === 'number' ? new Date(Date.now() + days * 24 * 60 * MINUTE) : null;
      const { rows: [before] } = await db.query<{ expires_at: Date | null }>('SELECT expires_at FROM external_links WHERE page_id = $1 FOR UPDATE', [id]);
      // Without `days`, the date stays.
      const expires = days === undefined && before ? before.expires_at : until;
      if (before) await db.query('UPDATE external_links SET inside = $2, expires_at = $3 WHERE page_id = $1', [id, body.inside, expires]);
      else await db.query('INSERT INTO external_links (page_id, token, inside, created_by, expires_at) VALUES ($1, $2, $3, $4, $5)', [id, randomBytes(24).toString('base64url'), body.inside, user.id, expires]);
      await recordPage(db, before ? 'link-changed' : 'link-made', user.id, id, { inside: body.inside, until: expires });
    });
  });

  router.add('DELETE', '/api/pages/:id/link', 'member', async (ctx) => {
    const id = uuid(ctx.params.id);
    await transaction(pool, async (db) => {
      const { rows: [page] } = await db.query<{ trash_root: string | null; owner_id: string | null }>('SELECT trash_root, owner_id FROM pages WHERE id = $1', [id]);
      // Whoever sees all links can also turn off the one of a page in the trash, so that it does not come back with the page.
      const all = page && page.owner_id === null && (await may(db, ctx.user!, 'links.all'));
      if (!all && !(await rights(db, ctx.user!, id)).manages) throw new HttpError(403, 'Only the person who made this page or an admin can turn off its link.');
      const { rowCount } = await db.query('DELETE FROM external_links WHERE page_id = $1', [id]);
      if (rowCount) await recordPage(db, 'link-removed', ctx.user!.id, id);
    });
  });

  router.add('GET', '/api/external-links', 'links.all', async () => {
    const { rows } = await pool.query(
      `SELECT p.id, p.title, p.icon, p.kind, p.trash_root IS NOT NULL AS trashed, ${LINK} FROM external_links l JOIN pages p ON p.id = l.page_id LEFT JOIN users u ON u.id = l.created_by WHERE p.owner_id IS NULL ORDER BY l.created_at DESC, p.id`,
    );
    return { links: rows };
  });

  // --- For visitors ---

  // Anyone who has a link can ask, and a large database is a lot of work each time. More than a whole office of readers needs.
  const [reading, loading] = [new RateLimit(1000, 5 * MINUTE), new RateLimit(4000, 5 * MINUTE)];
  const visitOf = (ctx: Context, limit = reading) => { limit.take(network(ctx.ip)); return Visit.open(pool, ctx.params.token); };

  router.add('GET', '/api/shared/:token', 'public', async (ctx) => {
    const visit = await visitOf(ctx);
    await pool.query(`UPDATE external_links SET opened_at = now() WHERE token = $1 AND (opened_at IS NULL OR opened_at < now() - interval '1 minute')`, [visit.token]);
    return { workspace: await workspaceName(pool), root: visit.root, pages: visit.tree() };
  });
  router.add('GET', '/api/shared/:token/lookup', 'public', async (ctx) => {
    const visit = await visitOf(ctx);
    const code = ctx.url.searchParams.get('code');
    if (code !== null) return { pages: await visit.byCode(code) };
    return { pages: await visit.lookUp((ctx.url.searchParams.get('ids') ?? '').split(',').filter(Boolean).slice(0, 200).map((id) => uuid(id, 'page'))) };
  });
  router.add('GET', '/api/shared/:token/pages/:id', 'public', async (ctx) => ({ content: await (await visitOf(ctx)).content(uuid(ctx.params.id)) }));
  router.add('GET', '/api/shared/:token/databases/:id', 'public', async (ctx) => (await visitOf(ctx)).database(uuid(ctx.params.id)));
  router.add('GET', '/api/shared/:token/databases/:id/pictures', 'public', async (ctx) => ({ pictures: await (await visitOf(ctx)).pictures(uuid(ctx.params.id)) }));
  router.add('GET', '/api/shared/:token/files/:id/:name', 'public', async (ctx) => {
    const id = uuid(ctx.params.id);
    const { name, type } = await (await visitOf(ctx, loading)).file(id);
    const info = await stat(storedPath(id)).catch(() => null);
    if (!info) throw new HttpError(404, 'That file does not exist, or it was not shared with you.');
    return sendFile(ctx, id, { name, type, size: info.size });
  });
}
