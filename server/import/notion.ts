// Works out what is in Notion's HTML export: which pages there are, how they nest, and which databases their rows and columns form.
//
// The export is one HTML file for each page, with the pages inside "Title <id>.html" in the folder "Title <id>" or, in newer exports,
// "Title". A database is a table on a page, and its rows are pages in a folder of their own. Nothing states the type of a column but the
// row pages, and nothing says which tables show the same database but the rows they share.
import { say } from '../../shared/i18n.ts';
import { randomUUID } from 'node:crypto';
import path from 'node:path/posix';
import { OPTION_COLORS, type ColumnType, type StoredFile } from '../../shared/database.ts';
import { DateReader } from './dates.ts';
import { classes, find, findAll, hasClass, isElement, parseHtml, textOf, type Element } from './html.ts';
import type { Block } from './blocks.ts';
import { expires, toBlocks } from './notion-blocks.ts';
import { readNumbers, withUnit } from './numbers.ts';
import { byName, fileName, MISSING, Notes, oneLine, urlOf, type Archive, type Plan, type Planned as PlannedPage, type PlannedColumn, type PlannedFile, type PlannedLink } from './plan.ts';

type Planned = PlannedPage<Source | null>;

type Raw = { text: string; options: { name: string; color: string }[]; people: string[]; links: { href: string; text: string }[]; checked: boolean | null; time?: string; from: string };
type Property = { name: string; type: string; value: Raw };
type Source = {
  file: string; notionId: string; title: string; icon: string; properties: Property[];
  tables: Table[]; links: string[]; blank: boolean; description: string; page: Planned;
};
type Table = { title: string; columns: { name: string; type: string }[]; rows: { href: string; id: string; title: string; icon: string; cells: Raw[] }[] };
type Database = { page: Planned; folder: string | null; columns: Map<string, string>; rows: Map<Planned, Map<string, Raw>> };


const NOTION_ID = /([0-9a-f]{32})(?=\.\w+$|$)/;
const idIn = (text: string) => NOTION_ID.exec(text.replaceAll('-', ''))?.[1] ?? '';
const withoutId = (name: string) => name.replace(/[ -]?[0-9a-f]{32}$/, '');
const PLACES = /^(?:www\.|app\.)?notion\.(?:so|com|site)$|\.notion\.site$/;

const COLUMN_NAMES: Record<string, string> = { multiple_select: 'multi_select', unique_id: 'auto_increment_id', phone: 'phone_number', link: 'url', files: 'file' };
/** The icon in front of a column is called something like "typesMultipleSelect". */
const typeFromIcon = (cell: Element) => {
  const name = findAll(cell, 'svg').flatMap(classes).find((one) => /^types[A-Z]/.test(one));
  if (!name) return '';
  const type = name.slice(5).replace(/(?!^)([A-Z])/g, '_$1').toLowerCase();
  return COLUMN_NAMES[type] ?? type;
};
const EXPIRING = say('Files that are still at Notion, behind a link that stops working after a while');
const MAX_COLUMNS = 90;
const MAX_OPTIONS = 200;

export async function planNotion(archive: Archive, members: { id: string; name: string }[], progress: (done: number, total: number) => void): Promise<Plan | null> {
  const notes = new Notes();
  const dates = new DateReader();
  const known = new Set(archive.names);
  const htmlFiles = archive.names.filter((name) => /\.html?$/i.test(name));
  const person = byName(members);

  // --- Read every page once, to see what there is. ---

  const byFile = new Map<string, Source>();
  const byId = new Map<string, Planned>();
  const files = new Map<string, PlannedFile>();
  const pages: Planned[] = [];
  const newPage = (kind: Planned['kind'], title: string, icon = '', source: Source | null = null): Planned => {
    const page: Planned = { id: randomUUID(), kind, title: oneLine(title), icon, parent: null, source, cells: {}, columns: [], order: pages.length };
    pages.push(page);
    return page;
  };

  /** The file or address that a link in `from` leads to. */
  const locate = (href: string, from: string): { file: string } | { notionId: string; url?: string } | { url: string } | null => {
    if (/^(https?|mailto|tel):/i.test(href)) {
      const address = URL.canParse(href) ? new URL(href) : null;
      if (!address) return null;
      const id = PLACES.test(address.hostname) ? idIn(address.pathname) : '';
      return id ? { notionId: id, url: address.href } : { url: address.href };
    }
    if (!href || href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
    const tries = [href, href.split(/[?#]/)[0]];
    for (const one of [...tries]) try { tries.push(decodeURIComponent(one)); } catch { /* a "%" that means itself */ }
    for (const one of tries) {
      const place = path.normalize(path.join(path.dirname(from), one));
      if (known.has(place)) return { file: place };
    }
    const id = idIn(tries.at(-1)!);
    return id ? { notionId: id } : null;
  };

  const readCell = (cell: Element, from: string): Raw => {
    const options = [...findAll(cell, 'span.selected-value'), ...findAll(cell, 'span.status-value')].map((option) => ({
      name: oneLine(textOf(option)),
      color: [option, ...findAll(option, 'div.status-dot')].flatMap(classes).map((name) => /-color-(\w+)$/.exec(name)?.[1]).find(Boolean) ?? 'default',
    })).filter((option) => option.name);
    const box = find(cell, 'div.checkbox');
    const time = find(cell, 'time');
    for (const one of findAll(cell, 'time')) dates.observe(textOf(one));
    return {
      text: textOf(cell).replaceAll('\ufeff', '').trim(), options, from,
      people: findAll(cell, 'span.user').map((user) => textOf(user).replace(/^\s*@/, '').trim()).filter(Boolean),
      links: findAll(cell, 'a').map((link) => ({ href: link.attrs.href ?? '', text: textOf(link).trim() })),
      checked: box ? hasClass(box, 'checkbox-on') : null,
      ...(time?.attrs.datetime && { time: time.attrs.datetime }),
    };
  };
  const iconIn = (element: Element | undefined) => {
    const icon = find(element, 'span.icon');
    const text = textOf(icon).trim();
    return [...text].length <= 10 ? text : '';
  };

  const titleIn = (cell: Element | undefined) => {
    const text = oneLine(textOf(cell));
    const icon = iconIn(cell);
    return icon && text.startsWith(icon) ? text.slice(icon.length).trim() : text;
  };

  const readTable = (table: Element, title: string, from: string): Table => {
    const heads = findAll(find(table, 'thead') ?? table, 'th');
    const body = findAll(find(table, 'tbody') ?? table, 'tr').filter((row) => find(row, 'td'));
    const cellsOf = (row: Element) => row.children.filter(isElement).filter((cell) => cell.tag === 'td');
    let titleAt = heads.findIndex((head) => typeFromIcon(head) === 'title');
    if (titleAt === -1) titleAt = Math.max(0, body[0] ? cellsOf(body[0]).findIndex((cell) => hasClass(cell, 'cell-title')) : 0);
    const others = <T,>(list: T[]) => list.filter((_item, index) => index !== titleAt);
    return {
      title,
      columns: others(heads).map((head) => ({ name: oneLine(textOf(head), 100) || 'Column', type: typeFromIcon(head) })),
      rows: body.map((row) => {
        const cells = cellsOf(row);
        const name = cells[titleAt];
        return { href: find(name, 'a')?.attrs.href ?? '', id: idIn(row.attrs.id ?? ''), title: titleIn(name), icon: iconIn(name), cells: others(cells).map((cell) => readCell(cell, from)) };
      }),
    };
  };

  /** The tables on a page that show a database, in the order of the page. A database without rows or columns is still one. */
  const databaseTables = (body: Element) => findAll(body, 'table').filter((table) => hasClass(table, 'collection-content'));

  let done = 0;
  for (const file of htmlFiles) {
    progress(done++, htmlFiles.length * 2);
    const html = parseHtml(await archive.read(file));
    const article = find(html, 'article');
    const body = find(html, 'div.page-body');
    const top = article ?? find(html, 'body') ?? html;
    if (!body && !find(top, 'table.collection-content')) { if (article) notes.add('Files that could not be read as a page', null); continue; }
    const header = find(top, 'header');
    const whole = body ?? top;
    const titles = new Map<Element, string>();
    const boxed = new Set<Element>();
    for (const box of findAll(top, 'div.collection-content')) for (const table of databaseTables(box)) {
      boxed.add(table);
      titles.set(table, oneLine(textOf(find(box, '.collection-title'))));
    }
    const shown = databaseTables(whole);
    // The table of a database page is not always inside the body.
    const outside = databaseTables(top).filter((table) => !shown.includes(table));
    const title = textOf(find(top, 'h1.page-title')) || textOf(find(html, 'title'));
    const source: Source = {
      file, notionId: idIn(article?.attrs.id ?? '') || idIn(file), title, icon: iconIn(find(header, 'div.page-header-icon')),
      properties: findAll(find(top, 'table.properties') ?? { tag: '', attrs: {}, children: [] }, 'tr').flatMap((row) => {
        const [head, value] = row.children.filter(isElement);
        if (!head || !value) return [];
        const type = classes(row).find((name) => name.startsWith('property-row-'))?.slice('property-row-'.length) ?? '';
        return [{ name: oneLine(textOf(head), 100) || 'Column', type: type || typeFromIcon(head), value: readCell(value, file) }];
      }),
      tables: [...shown, ...outside].map((table) => readTable(table, titles.get(table) ?? '', file)),
      links: findAll(whole, '.link-to-page').map((link) => (link.tag === 'a' ? link : find(link, 'a'))?.attrs.href ?? ''),
      // Whether the page shows nothing but one table, which makes it the page of that database.
      blank: shown.length + outside.length === 1 && ![...shown, ...outside].some((table) => titles.get(table) && boxed.has(table)) && textOf(whole).trim() === textOf([...shown, ...outside][0]).trim(),
      description: textOf(find(top, '.page-description')).trim(), page: null as unknown as Planned,
    };
    // A row can hold a table of its own, but never be a database.
    if (source.properties.length > 0) source.blank = false;
    if (body) for (const time of findAll(body, 'time')) dates.observe(textOf(time));
    source.page = newPage('page', title, source.icon, source);
    byFile.set(file, source);
    if (source.notionId) byId.set(source.notionId, source.page);
    if (find(top, 'img.page-cover-image')) notes.add('Cover pictures, which NotedEh does not have', source.page);
    if (find(find(header, 'div.page-header-icon'), 'img')) notes.add('Page icons that are a picture instead of an emoji', source.page);

    // Files are fetched from the ZIP in one go later, so note which ones are needed.
    const wanted = [...findAll(top, 'a').map((link) => link.attrs.href), ...findAll(whole, 'img').filter((image) => !hasClass(image, 'icon')).map((image) => image.attrs.src), ...['video', 'audio', 'source'].flatMap((tag) => findAll(whole, tag)).map((one) => one.attrs.src)];
    for (const href of wanted) {
      const target = href ? locate(href, file) : null;
      if (!target || !('file' in target) || /\.html?$/i.test(target.file)) continue;
      const known = files.get(target.file);
      if (known) { known.also.add(source.page); continue; }
      let name = path.basename(target.file);
      try { name = decodeURIComponent(name); } catch { /* not encoded */ }
      files.set(target.file, { id: randomUUID(), name: fileName(name), source: target.file, page: source.page, also: new Set() });
    }
  }
  const sources = [...byFile.values()];
  if (sources.length === 0) return null;

  // --- Which tables are the same database, and which pages are its rows. ---

  const pageAt = (href: string, from: string): Planned | undefined => {
    const target = locate(href, from);
    if (!target) return undefined;
    if ('file' in target) return byFile.get(target.file)?.page;
    return 'notionId' in target ? byId.get(target.notionId) : undefined;
  };
  const folderOf = (source: Source) => source.file.replace(/\.html?$/i, '');
  /** Pages by the folder that holds what is inside them, with and without the id at the end. */
  const folders = new Map<string, Source[]>();
  for (const source of sources) {
    const folder = folderOf(source);
    for (const name of new Set([folder, path.join(path.dirname(folder), withoutId(path.basename(folder)))])) folders.set(name, [...(folders.get(name) ?? []), source]);
  }
  const ownsFolder = (source: Source, folder: string) => (folders.get(folder) ?? []).includes(source);

  const databases: Database[] = [];
  const databaseOfRow = new Map<Planned, Database>();
  const databaseIn = new Map<string, Database>();
  const shownBy = new Map<Source, Database[]>();
  // The page of a database shows all of it, so those come first and decide the order of columns and rows.
  for (const source of [...sources].sort((a, b) => Number(b.blank) - Number(a.blank))) {
    shownBy.set(source, source.tables.map((table) => {
      const linked = table.rows.map((row) => pageAt(row.href, source.file) ?? byId.get(row.id));
      const inside = linked.map((page) => page?.source && path.dirname(page.source.file)).find((folder) => folder && folder !== path.dirname(source.file)) ?? null;
      const main = source.blank;
      let database = linked.map((page) => page && databaseOfRow.get(page)).find(Boolean) ?? (inside !== null ? databaseIn.get(inside) : undefined);
      if (!database) {
        if (main) source.page.kind = 'database';
        database = { page: main ? source.page : newPage('database', table.title || 'Untitled'), folder: inside, columns: new Map(), rows: new Map() };
        // A page and a database on it can have the same folder. Then only the rows that the table shows are known to be rows.
        if (!main && inside !== null && ownsFolder(source, inside)) database.folder = null;
        databases.push(database);
        if (database.folder !== null) databaseIn.set(database.folder, database);
        if (!main) database.page.parent = source.page;
      }
      const target = database;
      for (const { name, type } of table.columns) target.columns.set(name, target.columns.get(name) || type);
      table.rows.forEach((row, index) => {
        let page = linked[index];
        // A page is a row of one database only.
        if (page && (databaseOfRow.get(page) ?? target) !== target) return;
        if (!page) {
          page = newPage('page', row.title, row.icon);
          if (row.id) byId.set(row.id, page);
        }
        const cells = target.rows.get(page) ?? new Map<string, Raw>();
        row.cells.forEach((cell, at) => { const name = table.columns[at]?.name; if (name && !cells.has(name)) cells.set(name, cell); });
        target.rows.set(page, cells);
        databaseOfRow.set(page, target);
      });
      return target;
    }));
  }
  // A table can be filtered. The rows it leaves out are in the folder all the same.
  for (const source of sources) {
    const database = databaseIn.get(path.dirname(source.file));
    if (!database || database.page === source.page || databaseOfRow.has(source.page) || source.page.kind === 'database') continue;
    database.rows.set(source.page, new Map());
    databaseOfRow.set(source.page, database);
  }
  for (const database of databases) for (const [page, cells] of database.rows) {
    page.parent = database.page;
    for (const { name, type, value } of page.source?.properties ?? []) {
      if (!database.columns.has(name) || !database.columns.get(name)) database.columns.set(name, type);
      cells.set(name, value);
    }
  }

  // --- Where every other page goes. ---

  const mentions = new Map<Planned, Set<Planned>>();
  const parentLinks = (source: Source) => source.links.map((href) => pageAt(href, source.file)).filter((page) => page !== undefined);
  for (const source of sources) mentions.set(source.page, new Set(parentLinks(source)));
  // Folders without a page around everything say nothing, but one among others, such as a teamspace, does.
  let base = path.dirname(sources[0].file);
  while (base !== '.' && !sources.every((source) => source.file.startsWith(`${base}/`))) base = path.dirname(base);
  while (base !== '.' && (folders.has(base) || databaseIn.has(base))) base = path.dirname(base);
  const groups = new Map<string, Planned>();
  const holderOf = (folder: string, child: Planned): Planned | null => {
    if (folder === base || folder === '.') return null;
    const owners = (folders.get(folder) ?? []).filter((source) => source.page !== child);
    const database = databaseIn.get(folder);
    if (owners.length === 0 && database) return database.page;
    if (owners.length > 0) return (owners.find((owner) => mentions.get(owner.page)?.has(child)) ?? owners[0]).page;
    const name = path.basename(folder);
    if (/^Export-[0-9a-f-]+$/i.test(name)) return holderOf(path.dirname(folder), child);
    let group = groups.get(folder);
    if (!group) {
      groups.set(folder, group = newPage('page', withoutId(name)));
      group.parent = holderOf(path.dirname(folder), group);
    }
    return group;
  };
  const linkedFrom = new Map<Planned, Planned>();
  for (const [page, linked] of mentions) for (const one of linked) if (one !== page && !linkedFrom.has(one)) linkedFrom.set(one, page);
  const flat = sources.every((source) => path.dirname(source.file) === base);
  for (const source of sources) {
    if (databaseOfRow.has(source.page)) continue;
    // "Create folders for subpages" can be turned off when exporting. Then only links tell what is inside what.
    if (flat) source.page.parent = linkedFrom.get(source.page) ?? null;
    else source.page.parent = holderOf(path.dirname(source.file), source.page);
  }
  for (const database of databases) {
    if (database.folder === null || database.page.source) continue;
    const holder = holderOf(path.dirname(database.folder), database.page);
    if (holder && holder !== database.page) database.page.parent = holder;
  }
  for (const page of pages) {
    // Two pages that link to each other cannot be inside each other.
    const above = new Set([page]);
    for (let at = page; at.parent; at = at.parent) {
      if (above.has(at.parent)) { at.parent = null; break; }
      above.add(at.parent);
    }
    // Only pages can be rows.
    while (page.kind === 'database' && page.parent?.kind === 'database') page.parent = page.parent.parent;
  }
  // Pages come in the order in which the page around them links to them.
  for (const source of sources) {
    let place = 0;
    for (const child of mentions.get(source.page)!) if (child.parent === source.page) child.order = place++ - 1e6;
  }
  databases.forEach((database) => { let place = 0; for (const page of database.rows.keys()) page.order = place++; });

  // --- What the columns hold. ---

  const links: PlannedLink[] = [];
  const fileValue = (raw: Raw): StoredFile[] | null => {
    const list = raw.links.map((link) => { const target = locate(link.href, raw.from); return target && 'file' in target ? files.get(target.file) : undefined; });
    return list.every((file) => file !== undefined) ? list.map((file) => ({ url: urlOf(file), name: file.name })) : null;
  };
  /** A cell as words, with the addresses that the words lead to. */
  const words = (raw: Raw): string => {
    if (raw.options.length > 0) return raw.options.map((option) => option.name).join(', ');
    if (raw.people.length > 0) return raw.people.join(', ');
    if (raw.checked !== null) return raw.checked ? 'Yes' : '';
    const outside = raw.links.filter((link) => /^https?:/i.test(link.href) && link.text !== link.href && !link.href.includes(link.text));
    return [raw.text.replace(/^@/, ''), ...outside.map((link) => `(${link.href})`)].join(' ').trim();
  };
  type Relation = { database: Database; name: string; column: PlannedColumn; target: Database; pairs: [Planned, Planned][] };
  const relations: Relation[] = [];

  const makeColumn = (database: Database, name: string, notionType: string): void => {
    const { page } = database;
    const taken = new Set(page.columns.map((column) => column.name));
    const add = (type: ColumnType, label = name): PlannedColumn => {
      let free = label;
      for (let n = 2; taken.has(free); n++) free = `${label} ${n}`;
      taken.add(free);
      const column: PlannedColumn = { id: randomUUID(), name: free, type, options: [], target: null, relationId: null, side: null };
      page.columns.push(column);
      return column;
    };
    const values = [...database.rows].map(([row, cells]) => [row, cells.get(name)] as const).filter((entry): entry is readonly [Planned, Raw] => {
      const raw = entry[1];
      return raw !== undefined && Boolean(raw.text || raw.options.length || raw.links.length || raw.people.length || raw.checked);
    });
    const asText = (label = name, type: ColumnType = 'text', only: Set<Planned> | null = null) => {
      const column = add(type, label);
      for (const [row, raw] of values) {
        const text = words(raw);
        if (text.length > 5000) notes.add('Text in a cell that was longer than 5,000 characters, and was cut', row);
        if (text && (!only || only.has(row))) row.cells[column.id] = text.slice(0, 5000).trim();
      }
      return column;
    };
    /** What a cell said, next to what NotedEh could make of it. */
    const keepRest = (rows: Set<Planned>, why: string) => { if (rows.size > 0) { asText(`${name} (in Notion)`.slice(0, 100), 'text', rows); notes.add(why, page); } };

    // Without row pages or icons, the cells show what kind they are.
    const type = notionType || (values.length === 0 ? '' : values.some(([, raw]) => raw.options.length > 1) ? 'multi_select' : values.some(([, raw]) => raw.options.length > 0) ? 'select'
      : values.some(([, raw]) => raw.checked !== null) ? 'checkbox' : values.some(([, raw]) => raw.people.length > 0) ? 'person' : 'text');

    if (/^(formula|rollup)$/.test(type)) notes.add('Formulas and rollups, which became the value they had when you exported', page);
    if (type === 'button' && values.length === 0) return;
    if (type === 'select' || type === 'status' || type === 'multi_select') {
      const all = new Map<string, string>();
      for (const [, raw] of values) for (const option of raw.options) if (!all.has(option.name)) all.set(option.name, option.color);
      if (all.size > MAX_OPTIONS || [...all.keys()].some((option) => option.length > 100)) { notes.add('Select columns with too many or too long options, which became text', page); asText(); return; }
      const column = add(type === 'multi_select' ? 'multiselect' : 'select');
      const ids = new Map<string, string>();
      for (const [option, color] of all) {
        const id = randomUUID();
        ids.set(option, id);
        const known = color === 'brown' ? 'orange' : color === 'teal' ? 'green' : color;
        column.options.push({ id, name: option, color: OPTION_COLORS.find((one) => one === known) ?? 'gray' });
      }
      for (const [row, raw] of values) {
        const chosen = [...new Set(raw.options.map((option) => ids.get(option.name)!))];
        if (chosen.length > 0) row.cells[column.id] = type === 'multi_select' ? chosen : chosen[0];
      }
      return;
    }
    if (type === 'checkbox' || (type === 'formula' && values.length > 0 && values.every(([, raw]) => raw.checked !== null))) {
      const column = add('checkbox');
      for (const [row, raw] of values) if (raw.checked) row.cells[column.id] = true;
      return;
    }
    if (/^(number|auto_increment_id|formula|rollup)$/.test(type)) {
      const read = readNumbers(values.map(([, raw]) => raw.text));
      if (read && (values.length > 0 || type === 'number')) {
        const column = add('number', withUnit(name, read.unit));
        values.forEach(([row], index) => { row.cells[column.id] = read.numbers[index]; });
      } else asText();
      return;
    }
    if (/^(date|created_time|last_edited_time)$/.test(type)) {
      const read = values.map(([row, raw]) => [row, dates.read(raw.text, raw.time)] as const);
      if (read.some(([, date]) => !date.date)) { notes.add('Dates that could not be read for certain, which became text', page); asText(); return; }
      const column = add('date');
      for (const [row, { date }] of read) row.cells[column.id] = date!;
      if (type === 'date') keepRest(new Set(read.filter(([, date]) => date.more).map(([row]) => row)), 'Times and end dates, which are in a text column next to the date');
      return;
    }
    if (/^(person|created_by|last_edited_by)$/.test(type)) {
      const missing = new Set<Planned>();
      const matched = values.map(([row, raw]) => {
        const names = raw.people.length > 0 ? raw.people : raw.text.split(',').map((one) => one.trim()).filter(Boolean);
        const found = names.map(person);
        if (found.includes(undefined)) missing.add(row);
        return [row, [...new Set(found.filter((one) => one !== undefined).map((one) => one.id))]] as [Planned, string[]];
      });
      if (values.length > 0 && matched.every(([, ids]) => ids.length === 0)) { notes.add('People who have no account here with the same name. Their names became text', page); asText(); return; }
      const column = add('person');
      for (const [row, ids] of matched) if (ids.length > 0) row.cells[column.id] = ids;
      keepRest(missing, 'People who have no account here with the same name. Their names became text');
      return;
    }
    if (type === 'file') {
      const column = add('file');
      const rest = new Set<Planned>();
      for (const [row, raw] of values) {
        const stored = fileValue(raw);
        if (stored) { if (stored.length > 0) row.cells[column.id] = stored.slice(0, 100); } else {
          rest.add(row);
          for (const link of raw.links) {
            const target = locate(link.href, raw.from);
            if (target && 'url' in target && target.url) { if (expires(target.url)) notes.add(EXPIRING, row); } else if (!target || !('file' in target)) notes.add(MISSING, row);
          }
        }
      }
      keepRest(rest, 'Files that are links to somewhere else, or not in the export. They are in a text column');
      return;
    }
    if (type === 'relation') {
      const found = values.map(([row, raw]) => [row, raw.links.map((link) => pageAt(link.href, raw.from))] as const);
      const targets = new Map<Database, number>();
      for (const [, linked] of found) for (const one of linked) { const target = one && databaseOfRow.get(one); if (target) targets.set(target, (targets.get(target) ?? 0) + 1); }
      const target = [...targets].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!target) { if (values.length > 0) notes.add('References to a database that is not in the export, which became text', page); asText(); return; }
      const column = add('reference');
      column.target = target.page;
      const lost = new Set<Planned>();
      const pairs: [Planned, Planned][] = [];
      for (const [row, linked] of found) {
        for (const one of new Set(linked)) if (one && databaseOfRow.get(one) === target) pairs.push([row, one]); else lost.add(row);
        if (linked.length === 0) lost.add(row);
      }
      relations.push({ database, name, column, target, pairs });
      keepRest(lost, 'References to rows that are not in the export. Their names are in a text column');
      return;
    }
    if (type === 'url') {
      const column = add('link');
      for (const [row, raw] of values) row.cells[column.id] = (/^https?:/i.test(raw.links[0]?.href ?? '') ? raw.links[0].href : raw.text).slice(0, 5000);
      return;
    }
    asText();
  };
  for (const database of databases) {
    for (const [name, type] of database.columns) {
      if (database.page.columns.length >= MAX_COLUMNS) { notes.add('Columns after the first {max}', database.page, { max: MAX_COLUMNS }); break; }
      makeColumn(database, name, type);
    }
  }

  // A reference is one relation with a column on both sides. Notion shows them as two columns that say the same thing.
  const paired = new Set<Relation>();
  for (const relation of relations) {
    if (paired.has(relation)) continue;
    paired.add(relation);
    const { column, target, database, pairs } = relation;
    const relationId = randomUUID();
    Object.assign(column, { relationId, side: 'a' });
    const key = (a: Planned, b: Planned) => `${a.id} ${b.id}`;
    const mine = new Set(pairs.map(([row, other]) => key(row, other)));
    const back = relations.find((other) => !paired.has(other) && other.database === target && other.target === database && other.pairs.length === pairs.length && other.pairs.every(([row, to]) => mine.has(key(to, row))));
    if (back) {
      paired.add(back);
      Object.assign(back.column, { relationId, side: 'b' });
    } else {
      const names = new Set(target.page.columns.map((other) => other.name));
      const label = (database.page.title || 'Related').slice(0, 90);
      let name = label;
      for (let n = 2; names.has(name); n++) name = `${label} ${n}`;
      target.page.columns.push({ id: randomUUID(), name, type: 'reference', options: [], target: database.page, relationId, side: 'b' });
    }
    for (const [row, other] of pairs) links.push({ relationId, a: row.id, b: other.id });
  }

  // --- The text of a page, one page at a time. ---

  const contentOf = async (page: Planned): Promise<Block[]> => {
    const { source } = page;
    if (!source || page.kind === 'database') return [];
    const html = parseHtml(await archive.read(source.file));
    const body = find(html, 'div.page-body') ?? find(html, 'article') ?? html;
    const tables = databaseTables(body);
    const shown = shownBy.get(source)!;
    const out = toBlocks(body, {
      dates, person,
      link: (href) => {
        const target = locate(href, source.file);
        if (!target) return null;
        if ('file' in target) {
          const to = byFile.get(target.file)?.page;
          if (to) return { page: to.id, kind: to.kind };
          const file = files.get(target.file);
          return file ? { file: urlOf(file), name: file.name } : null;
        }
        const to = 'notionId' in target && byId.get(target.notionId);
        if (to) return { page: to.id, kind: to.kind };
        if ('notionId' in target && target.url) notes.add('Links to pages in Notion that are not in the export. They still lead to Notion', page);
        return target.url ? { url: target.url } : null;
      },
      database: (table) => shown[tables.indexOf(table)]?.page.id,
      missing: (what) => notes.add(what === 'file' ? MISSING : EXPIRING, page),
    });
    const { description } = source;
    if (description) out.unshift({ type: 'paragraph', content: [{ type: 'text', text: description, styles: {} }] });
    // A row that was exported without its database keeps its values as a table.
    if (!databaseOfRow.has(page) && source.properties.length > 0) {
      const cell = (text: string) => (text ? [{ type: 'text', text, styles: {} }] : []);
      out.unshift({ type: 'table', content: { type: 'tableContent', rows: source.properties.map(({ name, value }) => ({ cells: [cell(name), cell(words(value))] })) } });
      notes.add('Rows without the database they belong to. Their values are in a table at the top', page);
    }
    return out;
  };
  for (const { page } of databases) if (page.source?.description) notes.add('Descriptions of databases', page);

  return {
    from: 'Notion', pages, databases: databases.map((database) => database.page), links, files: [...files.values()], contentOf, notes,
    never: say('Comments, page history, sharing, and the views and filters of databases do not come along. Each database starts with one table.'),
  };
}
