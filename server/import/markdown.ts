// Works out what is in a folder of Markdown and CSV files, or in one such file: which pages there are, how they nest, and what the
// columns of a database hold. NotedEh's own exports are such folders, and so are those of many apps that keep notes as files.
//
// "Garden.md" is a page, and what is in the folder "Garden" is inside it. "Plants.csv" is a database, and the folder "Plants" has the
// pages of its rows. A folder without a page of its own becomes one.
import { randomUUID } from 'node:crypto';
import { say } from '../../shared/i18n.ts';
import path from 'node:path/posix';
import type { Value } from '../../shared/database.ts';
import type { Block } from './blocks.ts';
import { makeColumn, readCsv } from './csv.ts';
import { DateReader } from './dates.ts';
import { plainText, splitIcon, toBlocks, type Target } from './markdown-blocks.ts';
import { MarkdownReader } from './markdown-reader.ts';
import { byName, fileName, Notes, oneLine, urlOf, type Archive, type Member, type Plan, type Planned as PlannedPage, type PlannedFile } from './plan.ts';

type Source = {
  /** The file with the text, if the page has one. */
  file: string | null;
  /** The names of the columns, for a page that is a row. They are repeated at the top of its text. */
  columns: string[] | null;
};
type Planned = PlannedPage<Source>;
type Database = { page: Planned; names: string[]; rows: { page: Planned; values: string[] }[]; decimalComma: boolean };

const isText = (name: string) => /\.(md|markdown)$/i.test(name);
const isTable = (name: string) => /\.csv$/i.test(name);
/** Uploaded files in our own exports. They can be Markdown or CSV as well, and are not pages. */
const OUR_FILE = /^files\/[0-9a-f]{8} /;
export const isMarkdown = (names: string[]) => names.some((name) => (isText(name) || isTable(name)) && !OUR_FILE.test(name));
/** Notion puts an id behind every name. Its HTML export has much more in it. */
export const isNotionMarkdown = (names: string[]) => names.some((name) => /[ -][0-9a-f]{32}(_all)?\.(md|csv)$/i.test(name));

const MAX_COLUMNS = 90;
const withoutEnd = (name: string) => name.replace(/\.[^./]+$/, '');
const inOrder = new Intl.Collator('en', { numeric: true }).compare;
const same = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Takes apart what is above the text of a page: properties between dashes, and a title. */
export function splitTop(source: string): { front: string; title: string | null; text: string } {
  let text = source.replace(/^\ufeff/, '').replaceAll('\0', '').replace(/\r\n?/g, '\n');
  let front = '';
  if (text.startsWith('---\n')) {
    const end = /\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text.slice(3));
    const inside = end ? text.slice(4, 3 + end.index) : '';
    if (/^[\w][\w -]{0,60}:/m.test(inside)) { front = inside; text = text.slice(3 + end!.index + end![0].length); }
  }
  const body = text.replace(/^(?:[ \t]*\n)+/, '');
  const [first, second = ''] = body.slice(0, 2000).split('\n');
  if (first.length < 1000 && /^ {0,3}#[ \t]+\S/.test(first)) return { front, title: first.trim().slice(1).trim().replace(/[ \t]#+$/, ''), text: body.slice(first.length + 1) };
  if (first.trim() && first.length < 1000 && /^=+[ \t]*$/.test(second)) return { front, title: first.trim(), text: body.slice(first.length + second.length + 2) };
  return { front, title: null, text };
}

/** The values of a row, which an export repeats at the top of its page. */
function splitValues(source: string, names: string[]): { values: Map<string, string>; text: string } {
  const values = new Map<string, string>();
  const lines = source.replace(/^(?:[ \t]*\n)+/, '').split('\n');
  let at = 0;
  for (; at < lines.length; at++) {
    const [, name, value] = /^- \*\*([^\n]{1,120}?):\*\* ([^\n]*)$/.exec(lines[at]) ?? [];
    if (name === undefined || !names.includes(name) || values.has(name)) break;
    values.set(name, value.trim());
  }
  return at > 0 && !lines[at]?.trim() ? { values, text: lines.slice(at).join('\n') } : { values: new Map(), text: source };
}

export async function planMarkdown(archive: Archive, members: Member[], progress: (done: number, total: number) => void, reader: MarkdownReader): Promise<Plan | null> {
  const sources = archive.names.filter((name) => (isText(name) || isTable(name)) && !OUR_FILE.test(name));
  if (sources.length === 0) return null;
  // Older exports of ours do not say so, but can be told by where they keep files.
  const ours = archive.ours ?? archive.names.some((name) => OUR_FILE.test(name));
  const notes = new Notes();
  const dates = new DateReader();
  const person = byName(members);
  const names = members.map((member) => member.name).filter(Boolean).sort((a, b) => b.length - a.length).map((name) => name.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'));
  const people = names.length > 0 ? new RegExp(`(?<![\\p{L}\\p{N}_.@])@(?:${names.join('|')})(?![\\p{L}\\p{N}_])`, 'u') : null;

  const pages: Planned[] = [];
  const byFile = new Map<string, Planned>();
  const files = new Map<string, PlannedFile>();
  const newPage = (kind: Planned['kind'], title: string, source: Source, icon = ''): Planned => {
    const page: Planned = { id: randomUUID(), kind, title: oneLine(title), icon, parent: null, source, cells: {}, columns: [], order: pages.length };
    pages.push(page);
    return page;
  };

  // --- Read every file once, to see what there is. ---

  const databases: Database[] = [];
  const databaseIn = new Map<string, Database>();
  const top = async (file: string) => {
    const { front, title, text } = splitTop(await archive.read(file));
    const given = title ?? (/^title:[ \t]*(["']?)(.+?)\1[ \t]*$/m.exec(front)?.[2] ?? '');
    const plain = title === null ? given : plainText(await reader.read(title) ?? [{ type: 'text', value: title }]);
    return { ...splitIcon(oneLine(plain)), front, text };
  };
  let done = 0;
  // Databases come first, because they tell which pages are rows.
  const ordered = [...sources.filter(isTable), ...sources.filter(isText)];
  const waiting: { database: Database; file: string; title: string; icon: string; values: Map<string, string> }[] = [];
  for (const file of ordered) {
    progress(done++, ordered.length * 2);
    if (isTable(file)) {
      const { rows, separator } = readCsv(await archive.read(file));
      const [head = [], ...body] = rows;
      const width = Math.max(head.length, ...body.map((row) => row.length));
      const taken = new Set<string>();
      const columns = Array.from({ length: Math.min(width, MAX_COLUMNS + 1) }, (_, index) => {
        const label = oneLine(head[index] ?? '', 100) || `Column ${index + 1}`;
        let name = label;
        for (let n = 2; index > 0 && taken.has(name); n++) name = `${label} ${n}`;
        if (index > 0) taken.add(name);
        return name;
      });
      const page = newPage('database', withoutEnd(path.basename(file)), { file: null, columns: null });
      if (head[0] && !/^(name|title)$/i.test(head[0])) notes.add('First columns that were called something else. They are the names of the rows now, in a column called “Name”', page);
      if (width > MAX_COLUMNS + 1) notes.add('Columns after the first {max}', page, { max: MAX_COLUMNS });
      const database: Database = { page, names: columns.slice(1), decimalComma: separator === ';', rows: body.map((row) => {
        const made = newPage('page', row[0] ?? '', { file: null, columns: null });
        made.parent = page;
        return { page: made, values: columns.slice(1).map((_, index) => row[index + 1] ?? '') };
      }) };
      databases.push(database);
      byFile.set(file, page);
      databaseIn.set(withoutEnd(file), database);
      continue;
    }
    const { title, icon, text } = await top(file);
    const database = databaseIn.get(path.dirname(file));
    if (database) { waiting.push({ database, file, title: title || withoutEnd(path.basename(file)), icon, values: splitValues(text, database.names).values }); continue; }
    byFile.set(file, newPage('page', title || withoutEnd(path.basename(file)), { file, columns: null }, icon));
  }
  /** Which row a page belongs to. Rows can have the same name, and then their values tell them apart. */
  const byTitle = new Map<string, Database['rows']>();
  for (const { page, rows } of databases) for (const row of rows) { const key = `${page.id} ${row.page.title}`; const list = byTitle.get(key); if (list) list.push(row); else byTitle.set(key, [row]); }
  for (const { database, file, title, icon, values } of waiting) {
    let best: { row: Database['rows'][number]; score: number } | null = null;
    for (const row of (byTitle.get(`${database.page.id} ${title}`) ?? []).slice(0, 1000)) {
      if (row.page.source.file !== null) continue;
      const score = database.names.reduce((sum, name, index) => sum + (same(values.get(name) ?? '') === same(row.values[index]) ? 1 : 0), 0);
      if (!best || score > best.score) best = { row, score };
      if (score === database.names.length) break;
    }
    if (best) {
      Object.assign(best.row.page, { icon, source: { file, columns: database.names } });
      byFile.set(file, best.row.page);
    } else byFile.set(file, newPage('page', title, { file, columns: database.names }, icon));
  }
  // A folder can have the name of a CSV file without holding its rows.
  const found = new Map<Database, { page: Planned; values: Map<string, string> }[]>();
  for (const { database, file, values } of waiting) { const list = found.get(database); const one = { page: byFile.get(file)!, values }; if (list) list.push(one); else found.set(database, [one]); }
  for (const [folder, database] of databaseIn) {
    const inside = found.get(database) ?? [];
    const others = inside.filter(({ page }) => !page.parent);
    if (!ours && others.length === inside.length) { databaseIn.delete(folder); for (const { page } of others) page.source.columns = null; continue; }
    for (const { page, values } of others) {
      page.parent = database.page;
      database.rows.push({ page, values: database.names.map((name) => values.get(name) ?? '') });
      notes.add('Pages in the folder of a database that are not in its CSV file, such as templates. They are rows now', page);
    }
  }

  // --- Where every page goes. ---

  // A folder around everything says nothing.
  let base = path.dirname(sources[0]);
  while (base !== '.' && !sources.every((file) => file.startsWith(`${base}/`))) base = path.dirname(base);
  const lower = new Map<string, Planned>();
  for (const [file, page] of byFile) if (isText(file) || !lower.has(withoutEnd(file).toLowerCase())) lower.set(withoutEnd(file).toLowerCase(), page);
  const folders = new Map<string, Planned>();
  const place = new Map<Planned, string>([...byFile].map(([file, page]) => [page, withoutEnd(file)]));
  const holderOf = (folder: string): Planned | null => {
    if (folder === base || folder === '.') return null;
    const known = folders.get(folder);
    if (known) return known;
    const name = path.basename(folder);
    const beside = lower.get(folder.toLowerCase());
    // Some apps keep the page of a folder inside it.
    const inside = ['readme', 'index', '_index', name.toLowerCase()].map((one) => lower.get(`${folder}/${one}`.toLowerCase())).find((page) => page?.kind === 'page' && !page.parent);
    let page = beside && (beside.kind === 'page' || databaseIn.has(folder)) ? beside : inside;
    if (page && page === inside && page !== beside) {
      folders.set(folder, page);
      page.parent = holderOf(path.dirname(folder));
      if (/^(readme|index|_index)$/i.test(page.title)) page.title = oneLine(name);
      place.set(page, folder);
    } else if (!page) {
      page = newPage('page', name, { file: null, columns: null });
      folders.set(folder, page);
      page.parent = holderOf(path.dirname(folder));
      place.set(page, folder);
    }
    folders.set(folder, page);
    return page;
  };
  for (const file of sources) {
    const page = byFile.get(file)!;
    if (page.parent) continue;
    const holder = holderOf(path.dirname(file));
    // The page of a folder that is inside it already has its place.
    if (holder !== page) page.parent = holder;
  }
  for (const page of pages) {
    const above = new Set([page]);
    for (let at = page; at.parent; at = at.parent) { if (above.has(at.parent)) { at.parent = null; break; } above.add(at.parent); }
    // Only pages can be rows.
    while (page.kind === 'database' && page.parent?.kind === 'database') page.parent = page.parent.parent;
  }
  // Our own exports have everything in the order of the pages. Other folders have none, so there it goes by name.
  const at = new Map(archive.names.map((name, index) => [byFile.get(name), index]));
  const placed = pages.filter((page) => place.has(page) && page.parent?.kind !== 'database');
  placed.sort((a, b) => (ours ? (at.get(a) ?? 0) - (at.get(b) ?? 0) : inOrder(place.get(a)!, place.get(b)!))).forEach((page, order) => { page.order = order; });
  for (const { rows } of databases) rows.forEach(({ page }, order) => { page.order = order; });

  // --- What the columns hold. ---

  for (const { rows } of databases) for (const { values } of rows) for (const value of values) if (value.length < 40) dates.observe(value);
  for (const { page, names, rows, decimalComma } of databases) names.forEach((name, index) => {
    const { column, cells, cut } = makeColumn(name, rows.map((row) => row.values[index]), { person, dates, decimalComma });
    // A sign that was added to the name can make it one that is there already.
    for (let n = 2; page.columns.some((other) => other.name === column.name); n++) column.name = `${name} ${n}`;
    if (cut) notes.add('Text in a cell that was longer than 5,000 characters, and was cut', page);
    page.columns.push(column);
    rows.forEach((row, at) => { const value: Value | undefined = cells[at]; if (value !== undefined) row.page.cells[column.id] = value; });
  });

  // --- The text of a page, one page at a time. ---

  const byPlace = new Map<string, string>();
  const byBase = new Map<string, string>();
  for (const name of [...archive.names].sort((a, b) => a.split('/').length - b.split('/').length)) {
    for (const key of [name, ...(isText(name) || isTable(name) ? [withoutEnd(name)] : [])]) {
      if (!byPlace.has(key.toLowerCase())) byPlace.set(key.toLowerCase(), name);
      const short = path.basename(key).toLowerCase();
      if (!byBase.has(short)) byBase.set(short, name);
    }
  }
  const targetOf = (file: string, from: Planned): Target => {
    const page = byFile.get(file);
    if (page) return { page: page.id, title: page.title, database: page.kind === 'database', inside: page.parent === from };
    let known = files.get(file);
    if (known) known.also.add(from);
    else {
      const name = path.basename(file);
      files.set(file, known = { id: randomUUID(), name: fileName(ours && OUR_FILE.test(file) ? name.slice(9) : name), source: file, page: from, also: new Set() });
    }
    return { file: urlOf(known), name: known.name };
  };
  const outside = (href: string): Target | undefined => {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(href)) return href.startsWith('//') ? null : undefined;
    return /^(https?|mailto|tel):/i.test(href) && URL.canParse(href) ? { url: new URL(href).href } : null;
  };
  const locate = (href: string, from: Planned): Target => {
    const away = outside(href);
    if (away !== undefined) return away;
    if (!href || href.startsWith('#')) return null;
    const folder = path.dirname(from.source.file!);
    const tries = [href, href.replace(/[?#].*$/s, '')];
    for (const one of [...tries]) try { tries.push(decodeURIComponent(one)); } catch { /* a "%" that means itself */ }
    for (const one of tries) for (const root of one.startsWith('/') ? [base, '.'] : [folder]) {
      const spot = path.normalize(path.join(root, one)).replace(/\/$/, '');
      const file = byPlace.get(spot.toLowerCase());
      if (file) return targetOf(file, from);
      const page = folders.get(spot);
      if (page) return { page: page.id, title: page.title, database: false, inside: page.parent === from };
    }
    return null;
  };
  /** Between square brackets, a name is enough. */
  const wiki = (name: string, from: Planned): Target => {
    const plain = name.replace(/#.*$/s, '').trim();
    if (!plain) return null;
    const file = byPlace.get(path.normalize(path.join(base, plain)).toLowerCase()) ?? byPlace.get(path.normalize(path.join(path.dirname(from.source.file!), plain)).toLowerCase()) ?? byBase.get(path.basename(plain).toLowerCase());
    return file ? targetOf(file, from) : null;
  };

  const contentOf = async (page: Planned): Promise<Block[]> => {
    const { file, columns } = page.source;
    if (file === null) return [];
    const { front, text } = splitTop(await archive.read(file));
    const source = columns ? splitValues(text, columns).text : text;
    const nodes = await reader.read(source);
    const more = front.split('\n').filter((line) => line.trim() && !/^title:/.test(line)).join('\n');
    const above: Block[] = more ? [{ type: 'codeBlock', props: { language: 'yaml' }, content: [{ type: 'text', text: more, styles: {} }] }] : [];
    if (more) notes.add('Properties above the text of a page, which are in a block of code now', page);
    if (!nodes) {
      notes.add('Pages that could only be imported as plain text', page);
      return [...above, ...source.split(/\n{2,}/).filter((part) => part.trim()).map((part) => ({ type: 'paragraph', content: [{ type: 'text', text: part.trim(), styles: {} }] }))];
    }
    return [...above, ...toBlocks(nodes, { people, person, note: (what) => notes.add(what, page), link: (href) => locate(href, page), ...(!ours && { wiki: (name) => wiki(name, page) }) })];
  };

  return {
    from: ours ? 'NotedEh' : sources.some(isText) ? 'Markdown' : 'CSV', pages, databases: databases.map((database) => database.page), links: [], notes, topInOrder: true,
    // Which files are needed is only known once every page has been read.
    get files() { return [...files.values()]; },
    contentOf: (page) => contentOf(page as Planned),
    finish: () => {
      const left = archive.names.filter((name) => !byFile.has(name) && !files.has(name));
      if (left.length > 0) notes.add(left.length > 20 ? 'Files that no page has, which were left out: {files} and {more} more' : 'Files that no page has, which were left out: {files}', null, { files: left.slice(0, 20).join(', '), more: left.length - 20 });
    },
    never: ours
      ? say('An export has no colors, columns, tabs, toggles, comments, page history, sharing, or views and filters of databases. References between databases, and files in a database, became text. The kind of each column was worked out from what is in it.')
      : say('The kind of each column of a database was worked out from what is in it. You can change it in the menu of the column.'),
  };
}
