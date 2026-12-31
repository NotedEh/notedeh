// Works out what is in Outline's JSON export: collections, the documents in them, and the files on those.
//
// The export has a file for each collection, with the text of all its documents and the order they are in, next to "metadata.json".
// Uploaded files are in folders, and a list in the collection says which file is where.
import { randomUUID } from 'node:crypto';
import { say } from '../../shared/i18n.ts';
import path from 'node:path/posix';
import { HttpError } from '../http.ts';
import { INLINE } from '../files.ts';
import type { Block } from './blocks.ts';
import { emojiReader, iconReader } from './emoji.ts';
import { readNode, str, toBlocks, type OutlineNode } from './outline-blocks.ts';
import { byName, fileName, MISSING, Notes, oneLine, urlOf, type Archive, type Member, type Origin, type Plan, type Planned as PlannedPage, type PlannedFile } from './plan.ts';

/** Where the text of a page is: which file, and which document in it. Without a document it is the page of the collection. */
type Source = { file: string; document: string | null };
type Planned = PlannedPage<Source>;
type Data = Record<string, unknown>;

const isRecord = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value);
const record = (value: unknown): Data => (isRecord(value) ? value : {});
const inTop = (name: string) => /^[^/]+\.json$/i.test(name) && name !== 'metadata.json';

export const isOutline = (names: string[]) => names.includes('metadata.json') && names.some(inTop);

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ATTACHMENT = /\/api\/attachments\.redirect\?(?:[^#]*&)?id=([0-9a-f-]{36})/i;
/** Far more than real text has for its size. A file made of nothing but brackets would keep the server busy for a minute. */
const MAX_PARTS = 5_000_000;
function tooManyParts(json: string): boolean {
  let parts = 0;
  for (let at = 0; at < json.length; at++) { const code = json.charCodeAt(at); if ((code === 0x7b || code === 0x5b) && ++parts > MAX_PARTS) return true; }
  return false;
}

const byIndex = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export async function planOutline(archive: Archive, members: Member[], progress: (done: number, total: number) => void): Promise<Plan | null> {
  const notes = new Notes();
  const person = byName(members);
  const emoji = await emojiReader();
  const drawing = iconReader(emoji);
  const byEmail = new Map(members.flatMap(({ id, email }) => (email ? [[email.toLowerCase(), id]] : [])));
  /** A name says too little to know whose account it is, so only an address counts. */
  const originOf = (document: Data): Origin | undefined => {
    const by = oneLine(str(document.createdByName), 100);
    const when = (value: unknown) => { const time = Date.parse(str(value)); return Number.isNaN(time) ? null : new Date(time).toISOString(); };
    const at = when(document.createdAt);
    return by || at ? { by, user: byEmail.get(str(document.createdByEmail).toLowerCase()) ?? null, at, changed: when(document.updatedAt) } : undefined;
  };
  const inZip = new Set(archive.names);
  const pages: Planned[] = [];
  /** Pages by the ids that links and mentions use: a long one, and a short one at the end of an address. */
  const byId = new Map<string, Planned>();
  const files = new Map<string, PlannedFile>();

  /** One collection at a time stays in memory, because the text of all of them can be a lot. */
  let open: { file: string; collection: Data; documents: Map<string, Data>; attachments: Data } | null = null;
  const read = async (file: string) => {
    if (open?.file === file) return open;
    open = null;
    const json = await archive.read(file);
    if (tooManyParts(json)) throw new HttpError(400, '“{name}” is too large to read.', { values: { name: file } });
    let data: unknown;
    try { data = JSON.parse(json); } catch { throw new HttpError(400, '“{name}” in this ZIP file is damaged.', { values: { name: file } }); }
    const { collection, documents, attachments } = record(data);
    if (!isRecord(collection) || !isRecord(documents)) return null;
    return open = { file, collection, documents: new Map(Object.entries(documents).filter((entry): entry is [string, Data] => isRecord(entry[1]))), attachments: record(attachments) };
  };

  const newPage = (data: Data, title: string, parent: Planned | null, source: Source): Planned => {
    const icon = str(data.icon) || str(data.emoji);
    const isDrawing = /^[a-z][\w-]*$/i.test(icon);
    const isEmoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(icon) && [...icon].length <= 10;
    const page: Planned = { id: randomUUID(), kind: 'page', title: oneLine(title), icon: isEmoji ? icon : (isDrawing && drawing(icon)) || '', parent, source, cells: {}, columns: [], order: pages.length };
    if (page.icon && !isEmoji) notes.add('Icons that were a drawing, and became the emoji that is closest', page);
    else if (icon && !isEmoji) notes.add('Icons that were a drawing, and have no emoji like it', page);
    pages.push(page);
    for (const id of [str(data.id), str(data.urlId)]) if (id && !byId.has(id)) byId.set(id, page);
    return page;
  };

  /** Notes which files a page needs. They are fetched from the ZIP in one go later. */
  const findFiles = (page: Planned, content: unknown, attachments: Data) => {
    const waiting: unknown[] = [content];
    while (waiting.length > 0) {
      const node = waiting.pop();
      if (Array.isArray(node)) { for (const one of node) waiting.push(one); continue; }
      if (!isRecord(node)) continue;
      const { href, src } = record(node.attrs);
      for (const address of [href, src]) {
        const id = ATTACHMENT.exec(str(address))?.[1].toLowerCase();
        if (!id) continue;
        const known = files.get(id);
        if (known) { known.also.add(page); continue; }
        const about = Object.hasOwn(attachments, id) ? record(attachments[id]) : {};
        const place = path.normalize(str(about.key));
        // A file that Outline had lost is in the export without anything in it.
        if (!inZip.has(place) || (archive.size(place) === 0 && Number(about.size) > 0)) continue;
        let name = fileName(str(about.name) || path.basename(place));
        const ending = Object.keys(INLINE).find((one) => INLINE[one] === about.contentType);
        if (!path.extname(name) && ending) name += ending;
        files.set(id, { id: randomUUID(), name, source: place, page, also: new Set() });
      }
      waiting.push(node.content, node.marks);
    }
  };

  // --- Read every collection once, to see what there is. ---

  const sources = archive.names.filter(inTop);
  const collections: { page: Planned; index: string }[] = [];
  for (const [at, file] of sources.entries()) {
    progress(at, sources.length * 2);
    const found = await read(file);
    if (!found) { notes.add('Files that could not be read as a collection', null); continue; }
    const { collection, documents, attachments } = found;
    const top = newPage(collection, str(collection.name) || 'Untitled', null, { file, document: null });
    // Fewer people should not turn into more, also where an export says nothing about it.
    if (collection.permission === 'read') top.everyone = 'view';
    else if (collection.permission !== 'read_write' && collection.permission !== 'admin') top.everyone = 'none';
    collections.push({ page: top, index: str(collection.index) });
    findFiles(top, collection.data, attachments);

    const made = new Map<string, Planned>();
    const add = (id: string, parent: Planned) => {
      const document = documents.get(id);
      if (!document || made.has(id)) return made.get(id);
      const page = newPage({ ...document, id }, str(document.title), parent, { file, document: id });
      if (document.fullWidth === true) page.wide = true;
      page.origin = originOf(document);
      made.set(id, page);
      findFiles(page, document.data, attachments);
      return page;
    };
    // The tree of the collection has the order of the documents.
    const waiting = [{ nodes: collection.documentStructure, parent: top }];
    for (let next = waiting.shift(); next; next = waiting.shift()) for (const node of Array.isArray(next.nodes) ? next.nodes : []) {
      const page = isRecord(node) && !made.has(str(node.id)) ? add(str(node.id), next.parent) : undefined;
      if (page) waiting.push({ nodes: node.children, parent: page });
    }
    // Documents that the tree leaves out say themselves what they are in.
    for (const id of documents.keys()) {
      const above: string[] = [];
      for (let at = id; at && documents.has(at) && !made.has(at) && !above.includes(at); at = str(documents.get(at)!.parentDocumentId)) above.push(at);
      for (const one of above.reverse()) add(one, made.get(str(documents.get(one)!.parentDocumentId)) ?? top);
    }
    const sort = record(collection.sort);
    if (sort.field === 'title') {
      const way = sort.direction === 'desc' ? -1 : 1;
      [...made.values()].sort((a, b) => way * a.title.localeCompare(b.title, undefined, { numeric: true })).forEach((page, order) => { page.order = order; });
    }
  }
  if (collections.length === 0) return null;
  collections.sort((a, b) => byIndex(a.index, b.index) || a.page.title.localeCompare(b.page.title, undefined, { numeric: true })).forEach(({ page }, order) => { page.order = order; });

  // --- The text of a page, one page at a time. ---

  const contentOf = async (page: Planned): Promise<Block[]> => {
    const found = (await read(page.source.file))!;
    const from = page.source.document === null ? found.collection : found.documents.get(page.source.document)!;
    // Older exports have the text of a collection as Markdown.
    if (!isRecord(from.data)) return str(from.description).split(/\n{2,}/).filter((part) => part.trim()).map((part) => ({ type: 'paragraph', content: [{ type: 'text', text: part.trim(), styles: {} }] }));
    const document: OutlineNode = readNode(from.data, () => notes.add('Text that was nested too deeply, and was left out', page));
    return toBlocks(document.content, {
      person, emoji, note: (what) => notes.add(what, page),
      page: (id) => byId.get(id)?.id,
      link: (href) => {
        const attachment = ATTACHMENT.exec(href)?.[1].toLowerCase();
        if (attachment) {
          const file = files.get(attachment);
          if (file) return { file: urlOf(file), name: file.name };
          notes.add(MISSING, page);
          return null;
        }
        const outside = /^(https?|mailto|tel):/i.test(href) && URL.canParse(href) ? new URL(href) : null;
        const slug = /^\/(?:doc|collection)\/([^/?#]+)/.exec(outside?.pathname ?? href)?.[1];
        if (slug) {
          const to = byId.get(UUID.test(slug) ? slug.toLowerCase() : slug.slice(slug.lastIndexOf('-') + 1));
          if (to) return { page: to.id, title: to.title };
          if (!outside) notes.add('Links to documents that are not in the export. Their words are still there', page);
        }
        return outside ? { url: outside.href } : null;
      },
    });
  };

  return {
    from: 'Outline', pages, databases: [], links: [], files: [...files.values()], notes, contentOf, topInOrder: true,
    never: say('Comments, document history, templates, drafts, archived documents and who a collection was shared with do not come along.'),
  };
}
