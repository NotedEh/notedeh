// Lays pages out as files: Markdown for pages, CSV for databases, and the uploaded files next to them. The server does
// this for what it can read, and the browser for what is encrypted.
import { valueToText, type Column, type Related, type Row, type Value } from './database.ts';
import { toMarkdown, type MarkdownLinks } from './markdown.ts';

export type ExportPage = { id: string; parentId: string | null; kind: string; title: string; icon: string };
export type ExportSource<File> = {
  /** Every page the reader may know about, in the order of the tree. */
  pages: Map<string, ExportPage>;
  /** The pages to export, with everything inside them. */
  start: string[];
  people: Map<string, string>;
  contentOf: (id: string) => Promise<unknown[]>;
  databaseOf: (id: string) => Promise<{ columns: Column[]; rows: Row[]; related: Related }>;
  readFile: (id: string) => Promise<File | null>;
};
/** The name of a file in the ZIP. `packed` files gain nothing from compression. */
export type AddFile<File> = (name: string, data: string | File, packed?: boolean) => Promise<void>;

/** At the end of the ZIP file, so that an import knows that the pages were ours. */
export const EXPORT_MARK = 'NotedEh';

/** A name that every system accepts for a file. Half an emoji, where it was cut, is not even text. */
export const fileName = (title: string) => title.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80).replace(/\p{Surrogate}/gu, '').trim() || 'Untitled';

/** Someone can write any address on a page, also one that does not decode. */
function lastPart(url: string): string {
  const part = url.split('/').pop()!;
  try { return decodeURIComponent(part); } catch { return part; }
}

function csv(rows: string[][]): string {
  // Spreadsheets run a cell that starts like a formula, which someone else may have written.
  const cell = (value: string) => { const safe = /^[=+@\t\r-]/.test(value) && !Number.isFinite(Number(value)) ? `'${value}` : value; return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe; };
  // The mark at the start tells Excel that this is UTF-8.
  return `\ufeff${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** Decides where everything goes, and returns how many pages there are and what writes them. */
export function planExport<File>(source: ExportSource<File>): { count: number; write: (add: AddFile<File>) => Promise<void> } {
  const { pages } = source;
  const children = new Map<string | null, ExportPage[]>();
  for (const page of pages.values()) {
    const parent = page.parentId && pages.has(page.parentId) ? page.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), page]);
  }

  // Where each page goes. Decided first, because links lead there from anywhere.
  const paths = new Map<string, string>();
  const taken = new Set<string>();
  const place = (page: ExportPage, folder: string) => {
    if (page.kind === 'synced') return;
    const base = folder + fileName(page.title);
    let path = base;
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${base} ${n}`;
    taken.add(path.toLowerCase());
    paths.set(page.id, path);
    for (const child of children.get(page.id) ?? []) place(child, `${path}/`);
  };
  for (const id of source.start) place(pages.get(id)!, '');

  const extension = (page: ExportPage) => (page.kind === 'database' ? '.csv' : '.md');
  const from = (path: string) => '../'.repeat(path.split('/').length - 1);
  const files = new Map<string, string>();
  const fileAt = (url: string, name: string) => {
    const id = /^\/files\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\//.exec(url)?.[1];
    if (!id) return null;
    if (!files.has(id)) files.set(id, `files/${id.slice(0, 8)} ${fileName(name || lastPart(url))}`);
    return files.get(id)!;
  };
  const encode = (path: string) => path.split('/').map(encodeURIComponent).join('/');

  const write = async (add: AddFile<File>) => {
    /** Synced blocks are read before the page around them, since they may hold links and files too. */
    const syncedIn = async (blocks: unknown[]) => {
      const found = new Map<string, unknown[] | null>();
      const look = async (list: unknown[]): Promise<void> => {
        for (const block of list as { type?: string; props?: { pageId?: string }; children?: unknown[] }[]) {
          const id = block.type === 'synced' && block.props?.pageId;
          if (id && !found.has(id)) found.set(id, pages.get(id)?.kind === 'synced' ? await source.contentOf(id) : null);
          if (block.children) await look(block.children);
        }
      };
      await look(blocks);
      return found;
    };
    // The rows of one database come one after the other, so remembering the last one is enough.
    let open: { id: string; columns: Column[]; rows: Map<string, Row>; related: Related } | null = null;
    const databaseOf = async (id: string) => {
      if (open?.id === id) return open;
      const { columns, rows, related } = await source.databaseOf(id);
      open = { id, columns, rows: new Map(rows.map((row) => [row.id, row])), related };
      return open;
    };
    const cellText = (column: Column, value: Value | undefined, titles: Record<string, { title: string }>) => {
      if (column.type === 'person') return ((value ?? []) as string[]).map((id) => source.people.get(id) ?? 'Someone').join(', ');
      if (column.type === 'reference') return ((value ?? []) as string[]).map((id) => titles[id]?.title || 'Untitled').join(', ');
      return valueToText(column, value);
    };

    /** Rows with nothing written on them, which are only added if another page links to them. */
    const bare = new Map<string, string>();
    const linked = new Set<string>();
    for (const [id, path] of paths) {
      const page = pages.get(id)!;
      if (page.kind === 'database') {
        const { columns, rows: byId, related } = await databaseOf(id);
        const list = [...byId.values()].filter((row) => !row.template);
        for (const column of columns) if (column.type === 'file') for (const row of list) for (const file of (row.values[column.id] ?? []) as { url: string; name: string }[]) fileAt(file.url, file.name);
        await add(`${path}.csv`, csv([['Name', ...columns.map((column) => column.name)], ...list.map((row) => [row.title, ...columns.map((column) => cellText(column, row.values[column.id], related))])]));
        continue;
      }
      const content = await source.contentOf(id);
      const synced = await syncedIn(content);
      const links: MarkdownLinks = {
        page: (target) => { const to = pages.get(target); const at = paths.get(target); if (at) linked.add(target); return to ? { title: to.title || 'Untitled', href: at ? encode(from(path) + at + extension(to)).replaceAll('%2E%2E/', '../') : null } : null; },
        person: (person) => source.people.get(person),
        file: (url, given) => { const at = fileAt(url, given); return at ? from(path) + encode(at) : url; },
        synced: (block) => synced.get(block) ?? null,
      };
      const lines = [`# ${`${page.icon} ${page.title || 'Untitled'}`.trim()}`];
      const parent = page.parentId ? pages.get(page.parentId) : undefined;
      let template = false;
      if (parent?.kind === 'database') {
        const { columns, rows: byId, related } = await databaseOf(parent.id);
        const row = byId.get(id);
        template = row?.template === true;
        // Without the table around it, this is the only place that leads to the files in its columns.
        const alone = !paths.has(parent.id);
        const said = (column: Column, value: Value | undefined) => (alone && column.type === 'file'
          ? ((value ?? []) as { url: string; name: string }[]).map((file) => `[${file.name.replace(/[[\]\\]/g, '\\$&')}](${links.file(file.url, file.name)})`).join(', ') : cellText(column, value, related));
        const values = columns.map((column) => [column.name, row ? said(column, row.values[column.id]) : '']).filter(([, value]) => value);
        if (values.length > 0) lines.push(values.map(([label, value]) => `- **${label}:** ${value.replace(/\s*\n\s*/g, ' ')}`).join('\n'));
      }
      const text = toMarkdown(content, links);
      if (text) lines.push(text);
      const whole = `${lines.join('\n\n')}\n`;
      // A row without anything written on it is complete in the CSV file, if that comes along. A template is not in there.
      if (parent && paths.has(parent.id) && parent.kind === 'database' && !template && !text && !children.get(id)?.length) bare.set(id, whole);
      else await add(`${path}.md`, whole);
    }
    for (const [id, whole] of bare) if (linked.has(id)) await add(`${paths.get(id)!}.md`, whole);
    for (const [id, path] of files) {
      // A page can still point at a file that is gone.
      const data = await source.readFile(id);
      if (data) await add(path, data, true);
    }
  };
  return { count: paths.size, write };
}
