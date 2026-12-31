import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Transform } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import type pg from 'pg';
import { emptyConfig } from '../../shared/database.ts';
import { EXPORT_MARK } from '../../shared/export.ts';
import { blocksToText } from '../../shared/text.ts';
import { ownerIn, type Space } from '../access.ts';
import { record } from '../activity.ts';
import { config } from '../config.ts';
import { blocksToUpdate } from '../../shared/content.ts';
import { say, type Said, type Speaker } from '../../shared/i18n.ts';
import { transaction, type Queryable } from '../db.ts';
import { INLINE, removeStoredFile, storedPath } from '../files.ts';
import { speakerOf } from '../language.ts';
import { HttpError, isAdmin, isOutside, type Router, type User } from '../http.ts';
import { requirePermission } from '../permissions.ts';
import { insertPage, lockTree, spaceIn } from '../pages.ts';
import type { Realtime } from '../realtime.ts';
import { settings } from '../settings.ts';
import type { Block } from './blocks.ts';
import { isMarkdown, isNotionMarkdown, planMarkdown } from './markdown.ts';
import { MarkdownReader } from './markdown-reader.ts';
import { planNotion } from './notion.ts';
import { isOutline, planOutline } from './outline.ts';
import { fileName, type Member, type Plan, type Planned } from './plan.ts';
import { ZipReader } from './zip-reader.ts';

type Job = {
  userId: string;
  step: 'reading' | 'files' | 'saving' | 'done' | 'failed';
  /** From 0 to 1, within the step. */
  progress: number;
  error?: Said;
  result?: { from: string; pageId: string; pages: number; databases: number; rows: number; files: number; notes: number };
};

const MAX_HTML = 50 * 1024 * 1024;
/** Outline puts all the text of a collection in one file. */
const MAX_JSON = 100 * 1024 * 1024;
const MAX_MARKDOWN = 10 * 1024 * 1024;
const MAX_PAGES = 50_000;
/** Text packs well, so what is in the ZIP can be larger than the ZIP, but not without end. */
const MAX_GROWTH = 5;
const folder = () => path.join(config.dataDir, 'imports');

export function addImportRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  /** One at a time. How it went stays known to each person, also when someone else starts the next. */
  let job: Job | null = null;
  const jobs = new Map<string, Job>();
  // What a restart in the middle of an import left behind. Another server that runs at the same time can still be busy with its own.
  void readdir(folder()).catch(() => []).then(async (names) => {
    for (const name of names) {
      const place = path.join(folder(), name);
      const info = await stat(place).catch(() => null);
      if (info && info.mtimeMs < Date.now() - 24 * 3600_000) await rm(place, { recursive: true, force: true });
    }
  }).catch((error) => console.error('Could not clean up after an import:', error));

  /** The import this person started last, until the server restarts. */
  router.add('GET', '/api/import', 'member', async (ctx) => {
    const { userId: _, ...shown } = jobs.get(ctx.user!.id) ?? { userId: '' };
    return { job: jobs.has(ctx.user!.id) ? shown : null, maxMb: Math.round(settings.maxImportBytes / 1024 / 1024) };
  });

  /** The body is the file itself, and `name` tells what it is: a ZIP, or a single Markdown or CSV file. The answer comes once it has arrived; the work goes on after that. */
  router.add('POST', '/api/import', 'member', async (ctx) => {
    const user = ctx.user!;
    // It looks for people by their names, also ones that someone from outside does not know.
    if (isOutside(user)) throw new HttpError(403, 'People from outside cannot import.');
    const space = spaceIn({ space: ctx.url.searchParams.get('space') ?? 'workspace' })!;
    // What a team shared in Notion must not end up where only one person can get at it.
    if (space === 'personal') throw new HttpError(403, 'An import cannot go into Personal. Choose My work.');
    if (space === 'workspace') await requirePermission(pool, user, 'import', 'You do not have permission to import into the workspace. Import into My work, and move pages from there.');
    const name = fileName(ctx.url.searchParams.get('name') ?? 'import.zip');
    if (!/\.(zip|md|markdown|csv)$/i.test(name)) throw new HttpError(400, 'Choose a ZIP, Markdown (.md) or CSV file.');
    if (job && job.step !== 'done' && job.step !== 'failed') throw new HttpError(409, job.userId === user.id ? 'Your last import is still running.' : 'Someone else is importing right now. Try again in a few minutes.');
    const tooLarge = () => new HttpError(413, 'An import can be at most {mb} MB. Export fewer pages at a time, or ask an admin to raise the limit.', { values: { mb: Math.round(settings.maxImportBytes / 1024 / 1024) } });
    if (Number(ctx.req.headers['content-length'] ?? 0) > settings.maxImportBytes) throw tooLarge();
    const mine: Job = job = { userId: user.id, step: 'reading', progress: 0 };
    jobs.set(user.id, mine);
    const place = path.join(folder(), randomUUID());
    const fail = async (error: unknown) => {
      mine.step = 'failed';
      mine.error = error instanceof HttpError ? error.said : { text: say('Something went wrong on the server. Nothing was imported.') };
      if (!(error instanceof HttpError) && !ctx.req.destroyed) console.error('An import failed:', error);
      await rm(place, { recursive: true, force: true });
    };
    try {
      await mkdir(place, { recursive: true });
      let size = 0;
      const meter = new Transform({ transform(chunk, _encoding, done) { size += chunk.length; if (size > settings.maxImportBytes) done(tooLarge()); else done(null, chunk); } });
      await pipeline(ctx.req, meter, createWriteStream(path.join(place, 'upload'), { flags: 'wx' }));
    } catch (error) {
      await fail(error);
      throw error;
    }
    run(user, space, place, name, mine).then(() => rm(place, { recursive: true, force: true })).catch(fail);
  });

  async function run(user: User, space: Space, place: string, name: string, state: Job): Promise<void> {
    const readers: ZipReader[] = [];
    const markdown = new MarkdownReader();
    const stored: string[] = [];
    try {
      const upload = path.join(place, 'upload');
      const { entries, ours } = /\.zip$/i.test(name) ? await openAll(upload, place, readers) : { entries: new Map([[name, await single(upload)]]), ours: false };
      const names = [...entries.keys()];
      // Members do not get to see email addresses. If theirs were compared, an export made for it could be used to ask who has an account.
      const { rows: members } = await pool.query<Member>('SELECT id, name, CASE WHEN $1 OR id = $2 THEN email END AS email FROM users WHERE disabled_at IS NULL', [isAdmin(user), user.id]);
      const archive = {
        names, size: (name: string) => entries.get(name)!.size, ...(ours && { ours }),
        read: async (name: string) => {
          const kind = path.extname(name).toLowerCase();
          const data = await entries.get(name)!.read(kind === '.json' ? MAX_JSON : /^\.(md|markdown)$/.test(kind) ? MAX_MARKDOWN : MAX_HTML);
          return kind === '.json' || /^\.html?$/.test(kind) ? data.toString('utf8') : decode(data);
        },
      };
      const progress = (done: number, total: number) => { state.progress = done / total; };
      const hasHtml = names.some((name) => /\.html?$/i.test(name));
      // Notion puts files that people added to a page next to the pages, and those can be Markdown or CSV.
      const plan = isOutline(names) && !ours ? await planOutline(archive, members, progress)
        : (hasHtml && !ours ? await planNotion(archive, members, progress) : null)
        ?? (isMarkdown(names) && (ours || !isNotionMarkdown(names)) ? await planMarkdown(archive, members, progress, markdown) : null);
      if (!plan) {
        throw new HttpError(400, isMarkdown(names)
          ? 'This is a Markdown export from Notion. Export again and choose HTML, which keeps much more.'
          : 'There are no pages in this file. An import can read an HTML export from Notion, a JSON export from Outline, and Markdown and CSV files.');
      }
      for (const page of plan.pages) if (page.everyone) plan.notes.add(rule(page.everyone, space), page);
      if (plan.pages.length > MAX_PAGES) throw new HttpError(400, 'An import can have at most {max} pages. Export fewer pages at a time.', { values: { max: MAX_PAGES } });

      // Page text waits in a file, so that a large import neither fills the memory nor keeps others from adding pages.
      const waiting = path.join(place, 'pages.jsonl');
      const out = createWriteStream(waiting);
      const failed = finished(out);
      failed.catch(() => {}); // seen below
      for (const [index, page] of plan.pages.entries()) {
        const content = usable(await plan.contentOf(page), page, plan);
        if (!out.write(`${JSON.stringify({ id: page.id, content, body: blocksToText(content) }).replaceAll('\\u0000', '')}\n`)) await Promise.race([new Promise((resolve) => { out.once('drain', resolve); }), failed]);
        state.progress = 0.5 + index / plan.pages.length / 2;
      }
      plan.finish?.();
      out.end();
      await failed;

      Object.assign(state, { step: 'files', progress: 0 });
      const sizes = new Map<string, number>();
      for (const [index, file] of plan.files.entries()) {
        const entry = entries.get(file.source)!;
        const staged = path.join(place, file.id);
        await entry.extract(staged);
        await mkdir(path.dirname(storedPath(file.id)), { recursive: true });
        stored.push(file.id);
        await rename(staged, storedPath(file.id));
        sizes.set(file.id, entry.size);
        state.progress = index / plan.files.length;
      }

      Object.assign(state, { step: 'saving', progress: 0 });
      const pageId = await transaction(pool, async (db) => {
        const top = await save(db, user, space, plan, waiting, sizes);
        await record(db, 'imported', { actor: user.id, detail: { space, pages: plan.pages.length } });
        return top;
      });
      const databases = plan.databases.length;
      const rows = plan.pages.filter((page) => page.parent?.kind === 'database').length;
      state.result = { from: plan.from, pageId, pages: plan.pages.length - databases - rows, databases, rows, files: plan.files.length, notes: plan.notes.found.size };
      state.step = 'done';
      realtime.announce();
    } catch (error) {
      if (state.step !== 'done') await Promise.all(stored.map(removeStoredFile));
      throw error;
    } finally {
      await markdown.close();
      await Promise.all(readers.map((reader) => reader.close().catch(() => {})));
    }
  }
}

/** What systems and other apps keep for themselves. A page can be called ".NET" all the same. */
const HIDDEN = /(^|\/)(\._[^/]*|\.(?![^/]*\.(html?|md|markdown|csv)$)[^/]*|\.(git|github|obsidian|trash|vscode)\/.*)$/i;

/** A file in the export. */
type Entry = { size: number; read: (limit: number) => Promise<Buffer>; extract: (target: string) => Promise<void> };

/** Every file in the export. Notion puts one or more ZIP files, the parts of the export, inside the one it gives out. */
async function openAll(zip: string, place: string, readers: ZipReader[]): Promise<{ entries: Map<string, Entry>; ours: boolean }> {
  const entries = new Map<string, Entry>();
  let total = 0;
  const count = (size: number) => { if ((total += size) > settings.maxImportBytes * MAX_GROWTH) throw new HttpError(400, 'This ZIP file unpacks to more than an import can hold.'); };
  const open = async (file: string, isPart: boolean) => {
    const reader = await ZipReader.open(file);
    readers.push(reader);
    for (const entry of reader.entries) {
      const name = path.posix.normalize(entry.name).replace(/^(\.{0,2}\/)+/, '');
      if (name.startsWith('__MACOSX/') || HIDDEN.test(name)) continue;
      count(entry.size);
      // A ZIP file deeper inside is something that a person added to a page.
      if (!isPart && reader.comment !== EXPORT_MARK && /^[^/]+\.zip$/i.test(name)) {
        const part = path.join(place, `part-${readers.length}-${randomUUID()}.zip`);
        await reader.extract(entry, part);
        await open(part, true);
      } else if (!entries.has(name)) entries.set(name, { size: entry.size, read: (limit) => reader.read(entry, limit), extract: (target) => reader.extract(entry, target) });
    }
  };
  await open(zip, false);
  return { entries, ours: readers[0].comment === EXPORT_MARK };
}

/** A file that came by itself, without a ZIP around it. */
async function single(file: string): Promise<Entry> {
  const { size } = await stat(file);
  return { size, extract: (target) => rename(file, target), read: (limit) => { if (size > limit) throw new HttpError(400, 'This file is too large to read.'); return readFile(file); } };
}

/** Spreadsheets do not always save text as UTF-8. */
function decode(data: Buffer): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return new TextDecoder('windows-1252').decode(data); }
}

/** The blocks, or their words alone if the editor could not open them. One odd page must not stop the others. */
function usable(content: Block[], page: Planned, plan: Plan): Block[] {
  try {
    if (content.length > 0) blocksToUpdate(content);
    return content;
  } catch (error) {
    console.error('Imported a page as plain text:', error);
    plan.notes.add('Pages that could only be imported as plain text', page);
    return blocksToText(content).split('\n').map((text) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }));
  }
}

async function save(db: Queryable, user: User, space: Space, plan: Plan, waiting: string, sizes: Map<string, number>): Promise<string> {
  await lockTree(db);
  // One page holds the whole import, so moving that page to the trash takes all of it back.
  const root = await insertPage(db, user, { parentId: null, space, title: speakerOf(user).t('Imported from {from}', { from: plan.from }), kind: 'page' });
  const inBatches = async (list: object[], sql: string, ...more: unknown[]) => { for (let at = 0; at < list.length; at += 500) await db.query(sql, [JSON.stringify(list.slice(at, at + 500)), ...more]); };

  const siblings = new Map<Planned | null, Planned[]>();
  for (const page of plan.pages) {
    const list = siblings.get(page.parent);
    if (list) list.push(page); else siblings.set(page.parent, [page]);
  }
  siblings.get(null)?.sort((a, b) => (plan.topInOrder ? a.order - b.order : a.title.localeCompare(b.title, undefined, { numeric: true })));
  const position = new Map<Planned, number>();
  const ordered: Planned[] = [];
  const add = (list: Planned[]) => { for (const [index, page] of list.entries()) { position.set(page, index + 1); ordered.push(page); } };
  add(siblings.get(null) ?? []);
  for (let index = 0; index < ordered.length; index++) add((siblings.get(ordered[index]) ?? []).sort((a, b) => a.order - b.order));

  // Parents are in front of what is inside them, as the table requires.
  await inBatches(
    ordered.map((page) => ({ id: page.id, parent: page.parent?.id ?? root.id, position: position.get(page), title: page.title, icon: page.icon, kind: page.kind, cells: page.cells, wide: page.wide ?? false, origin: { from: plan.from, by: page.origin?.by ?? '', at: page.origin?.at ?? null, changed: page.origin?.changed ?? null }, origin_user: page.origin?.user, everyone: space === 'workspace' ? page.everyone ?? null : null })),
    `INSERT INTO pages (id, parent_id, position, title, icon, kind, cells, wide, everyone, origin, origin_user, owner_id, work, created_by, updated_by)
     SELECT id, parent, position, title, icon, kind, cells, wide, everyone, origin, origin_user, $2, $3, $4, $4
     FROM jsonb_to_recordset($1::jsonb) AS p (id uuid, parent uuid, position int, title text, icon text, kind text, cells jsonb, wide boolean, everyone text, origin jsonb, origin_user uuid)`,
    ownerIn(space, user), space === 'work', user.id,
  );
  const fill = `UPDATE pages p SET content = n.content, body = n.body FROM jsonb_to_recordset($1::jsonb) AS n (id uuid, content jsonb, body text) WHERE p.id = n.id`;
  let batch: string[] = [];
  let size = 0;
  const flush = async () => { if (batch.length > 0) await db.query(fill, [`[${batch.join(',')}]`]); batch = []; size = 0; };
  for await (const line of createInterface({ input: createReadStream(waiting), crlfDelay: Infinity })) {
    batch.push(line);
    size += line.length;
    if (size > 4_000_000 || batch.length >= 500) await flush();
  }
  await flush();

  await inBatches(
    plan.databases.flatMap((database) => database.columns.map(({ id, name, type, options, target, relationId, side }, index) => ({ id, database: database.id, position: index + 1, name, type, options, target: target?.id ?? null, relation: relationId, side }))),
    `INSERT INTO database_columns (id, database_id, position, name, type, options, target_id, relation_id, side)
     SELECT id, database, position, name, type, options, target, relation, side
     FROM jsonb_to_recordset($1::jsonb) AS c (id uuid, database uuid, position int, name text, type text, options jsonb, target uuid, relation uuid, side text)`,
  );
  await inBatches(
    plan.databases.map((database) => ({ database: database.id })),
    `INSERT INTO database_views (database_id, position, name, type, config) SELECT database, 1, $3, 'table', $2 FROM jsonb_to_recordset($1::jsonb) AS v (database uuid)`,
    JSON.stringify(emptyConfig()), speakerOf(user).t('Table'),
  );
  await inBatches(plan.links, `INSERT INTO row_links (relation_id, a, b) SELECT "relationId", a, b FROM jsonb_to_recordset($1::jsonb) AS l ("relationId" uuid, a uuid, b uuid) ON CONFLICT DO NOTHING`);
  await inBatches(
    plan.files.map((file) => ({ id: file.id, page: file.page.id, name: file.name, type: INLINE[path.extname(file.name).toLowerCase()] ?? 'application/octet-stream', size: sizes.get(file.id) })),
    `INSERT INTO files (id, page_id, name, type, size, created_by) SELECT id, page, name, type, size, $2 FROM jsonb_to_recordset($1::jsonb) AS f (id uuid, page uuid, name text, type text, size bigint)`,
    user.id,
  );
  await inBatches(
    plan.files.flatMap((file) => [...file.also].filter((page) => page !== file.page).map((page) => ({ file: file.id, page: page.id }))),
    `INSERT INTO file_pages (file_id, page_id) SELECT file, page FROM jsonb_to_recordset($1::jsonb) AS f (file uuid, page uuid) ON CONFLICT DO NOTHING`,
  );
  const report = reportBlocks(plan, speakerOf(user));
  await db.query('UPDATE pages SET content = $2, body = $3 WHERE id = $1', [root.id, JSON.stringify(report), blocksToText(report)]);
  return root.id;
}

const rule = (everyone: 'view' | 'none', space: Space) => (space !== 'workspace' ? say('Collections that not everyone could open or change. If you move them to the workspace, everyone there can, until you change that under Share')
  : everyone === 'none' ? say('Private collections. Only admins can open them, until someone changes that under Share')
    : say('Collections that others could only read. Everyone can view them, and admins can change them'));

const MAX_MENTIONS = 50;

/** The page around the import says what is different from where it came from, and links to where. */
function reportBlocks(plan: Plan, { t, tn }: Speaker): Block[] {
  const text = (words: string) => ({ type: 'text', text: words, styles: {} });
  const line = (type: string, ...content: object[]): Block => ({ type, content });
  const out = [
    line('paragraph', text(t('Everything that was imported is inside this page. Move pages to where you want them. To take the import back, move this page to the trash.'))),
    { type: 'heading', props: { level: 2 }, content: [text(/^(Notion|Outline)$/.test(plan.from) ? t('What is different from {from}', { from: plan.from }) : t('What is different from the files'))] },
  ];
  for (const [what, places] of [...plan.notes.found].sort((a, b) => b[1].size - a[1].size)) {
    const pages = [...places.keys()].filter((page) => page !== null);
    const children: Block[] = pages.slice(0, MAX_MENTIONS).map((page) => line('bulletListItem', { type: 'pageMention', props: { pageId: page.id } }));
    if (pages.length > MAX_MENTIONS) children.push(line('bulletListItem', text(t('and {count} more', { count: pages.length - MAX_MENTIONS }))));
    out.push({ type: 'toggleListItem', content: [text(`${t(what, plan.notes.values.get(what))}${pages.length > 0 ? ` (${tn(pages.length, '1 page', '{count} pages')})` : ''}`)], children });
  }
  out.push(line('bulletListItem', text(t(plan.never))));
  return out;
}
