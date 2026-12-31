// Personal, once it is encrypted. The server cannot look inside, so everything it does for other pages happens here:
// the tree, databases, history, trash and search. `handle` answers the same requests as the server, for the pages
// that are in here, and leaves the others to it.
//
// One document, the index, holds everything but the text of pages. Each page has a document of its own, and so has
// each older version of a page.
import * as Y from 'yjs';
import { blocksToUpdate, docToBlocks, replaceContent } from '../../../shared/content.ts';
import {
  checkValue, cleanConfig, COLUMN_TYPES, CONVERTIBLE, convertValues, emptyConfig, freeName, MAX_COLUMNS, MAX_OPTIONS, nextColor, OPTION_COLORS, valueToText, VIEW_TYPES,
  type Column, type ColumnType, type Option, type Related, type Row, type Value, type Values, type ViewConfig,
} from '../../../shared/database.ts';
import type { ExportSource } from '../../../shared/export.ts';
import { codeOf } from '../../../shared/address.ts';
import { blocksToText, excerpt, isBlank, leadsTo, withNewIds } from '../../../shared/text.ts';
import { ApiError, type FoundPage, type PageSummary, type TrashedPage } from '../api.ts';
import type { Call, Sync } from './sync.ts';
import { t } from '../i18n.ts';

/** The index has the same id in every space. */
const INDEX = '00000000-0000-4000-8000-000000000001';
const VERSION_MS = 10 * 60_000;
const TOUCH_MS = 4000;
const RESULTS = 30;
/** What the server takes in one request to move pages out. */
const MOVED_AT_ONCE = 20_000;
const MOVED_BYTES = 40 * 1024 * 1024;

type Kind = PageSummary['kind'];
type Page = { id: string; parentId: string | null; kind: Kind; title: string; icon: string; wide: boolean; template: boolean; position: number; trashRoot: string | null; trashedAt: string | null; createdAt: string; updatedAt: string };
type Col = Column & { databaseId: string; position: number; relationId: string | null; side: 'a' | 'b' | null; deletedAt: string | null; convertedTo: string | null };
type StoredView = { id: string; databaseId: string; position: number; name: string; type: (typeof VIEW_TYPES)[number]; config: ViewConfig };
type Cell = Value | null;
type Change = { id: string; pageId: string; columnId: string; name: string; type: string; before: Cell; after: Cell; beforeText: string; afterText: string; startedAt: string; at: string };
type StoredVersion = { id: string; pageId: string; startedAt: string; savedAt: string; sealed: boolean };
type Link = { relationId: string; a: string; b: string; linkedAt: string };
type Body = Record<string, unknown>;

/** Says that a request is not about anything in here. */
const PASS = Symbol(t('not in Personal'));
const FILES = /\/files\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/([^"/\\]+)/g;
const ONE_WAY = t('Pages from the workspace and My work stay with the workspace, so they cannot move to Personal.');
const READ_ONLY = t('This space is closed, so you can only read it. On your account page, you can move everything in it to My work.');
const now = () => new Date().toISOString();
const newId = () => crypto.randomUUID();
const byPlace = (a: { position: number; createdAt?: string; id: string }, b: typeof a) => a.position - b.position || (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id);
const same = (a: Cell, b: Cell, type: string) => (type === 'reference' ? JSON.stringify([...(a ?? []) as string[]].sort()) === JSON.stringify([...(b ?? []) as string[]].sort()) : JSON.stringify(a) === JSON.stringify(b));
const fail = (status: number, message: string): never => { throw new ApiError(status, message); };
const clean = (value: unknown, label: string, max: number, min = 0): string => {
  const text = typeof value === 'string' ? value.replaceAll('\0', '').trim() : fail(400, t('{label} is missing.', { label }));
  if (text.length < min) fail(400, t('{label} is missing.', { label }));
  if (text.length > max) fail(400, t('{label} can be at most {max} characters.', { label, max }));
  return text;
};
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)) as Uint8Array<ArrayBuffer>;
const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));

export type Progress = (part: number, what: string) => void;

export class Personal {
  readonly sync: Sync;
  private vault: string | undefined;
  private call: Call;
  private people: () => Map<string, string>;
  private index: Y.Doc;
  private pages: Y.Map<Y.Map<unknown>>;
  private columns: Y.Map<Col>;
  private views: Y.Map<StoredView>;
  private links: Y.Map<string>;
  private changes: Y.Map<Change>;
  private versions: Y.Map<StoredVersion>;
  /** Which page each uploaded file was added to. */
  private files: Y.Map<string>;
  /** What was taken over from before the encryption, until that is finished. */
  private moved: Y.Map<string>;
  readonly ready: Promise<void>;
  private listeners = new Set<() => void>();
  private touching = new Map<string, { timer: ReturnType<typeof setTimeout>; doc: Y.Doc }>();
  /** The text of pages, for searching, as of when each was changed. */
  private texts = new Map<string, { at: string; blocks: unknown[]; text: string }>();

  /** `call` reaches the server itself. `first` is for the space that everyone starts with, whose pages do not name it. */
  constructor(sync: Sync, call: Call, people: () => Map<string, string>, first = true) {
    this.vault = first ? undefined : sync.space;
    this.sync = sync;
    this.call = call;
    this.people = people;
    const { doc, ready } = sync.open(INDEX);
    this.index = doc;
    this.pages = doc.getMap('pages');
    this.columns = doc.getMap('columns');
    this.views = doc.getMap('views');
    this.links = doc.getMap('links');
    this.changes = doc.getMap('changes');
    this.versions = doc.getMap('versions');
    this.files = doc.getMap('files');
    this.moved = doc.getMap('moved');
    this.ready = ready.then(() => { doc.on('update', () => this.listeners.forEach((listener) => listener())); });
    this.ready.catch(() => {});
  }

  /** Hears about every change to anything but the text of pages, from this tab or another. */
  onChange(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  /** Nothing new goes in anymore: an admin is turning Personal off. */
  ending = false;
  /** A space that was closed, and that its owner may read again for a while. */
  get readOnly(): boolean { return this.sync.readOnly; }
  private needWritable(): void { if (this.readOnly) fail(403, READ_ONLY); }
  private write(run: () => void): void { this.needWritable(); this.index.transact(run); }

  // --- Pages ---

  has(id: string): boolean { return this.pages.has(id); }
  hasFile(id: string): boolean { return this.files.has(id); }
  private page(id: string): Page | undefined {
    const map = this.pages.get(id);
    if (!map) return undefined;
    const get = <T>(key: string, fallback: T) => (map.get(key) as T | undefined) ?? fallback;
    return {
      id, parentId: get<string | null>('parentId', null), kind: get<Kind>('kind', 'page'), title: get('title', ''), icon: get('icon', ''), wide: get('wide', false), template: get('template', false), position: get('position', 0),
      trashRoot: get<string | null>('trashRoot', null), trashedAt: get<string | null>('trashedAt', null), createdAt: get('createdAt', ''), updatedAt: get('updatedAt', ''),
    };
  }
  private all(): Page[] { return [...this.pages.keys()].map((id) => this.page(id)!).sort(byPlace); }
  private live = (id: string | null | undefined): Page | undefined => { const page = id ? this.page(id) : undefined; return page?.trashRoot ? undefined : page; };
  private need(id: string): Page { return this.live(id) ?? fail(404, this.has(id) ? t('That page is in the trash.') : t('That page does not exist, or you do not have access to it.')); }
  private summary = ({ id, parentId, kind, title, icon, wide, template }: Page): PageSummary => ({ id, parentId: this.live(parentId) ? parentId : null, kind, title, icon, wide, template, restricted: false, space: 'personal', level: this.readOnly ? 'view' : 'edit', sealed: true, ...(this.vault && { vault: this.vault }) });
  private set(id: string, change: Partial<Page>): void {
    const map = this.pages.get(id)!;
    for (const [key, value] of Object.entries(change)) if (map.get(key) !== value) map.set(key, value);
  }

  /** Has this device keep the text of every page. What is in databases is in the index. */
  async keepHere(known: (space: string, docs: string[]) => Promise<Map<string, number>>): Promise<void> { await this.sync.keep(await known(this.sync.space, [INDEX, ...this.all().filter((page) => page.kind !== 'database').map((page) => page.id)])); }

  /** The pages of the sidebar: everything but rows, what is inside rows, and synced blocks. */
  tree(): PageSummary[] {
    const pages = this.all().filter((page) => !page.trashRoot && page.kind !== 'synced');
    const byId = new Map(pages.map((page) => [page.id, page]));
    const inDatabase = (page: Page): boolean => { for (let up = byId.get(page.parentId ?? ''); up; up = byId.get(up.parentId ?? '')) if (up.kind === 'database') return true; return false; };
    return pages.filter((page) => !inDatabase(page)).map(this.summary);
  }

  /** A page and what is in it, each after the one it is in. */
  private within(id: string, keep: (page: Page) => boolean): Page[] {
    const children = new Map<string, Page[]>();
    for (const page of this.all()) if (page.parentId && keep(page)) children.set(page.parentId, [...(children.get(page.parentId) ?? []), page]);
    const found = [this.page(id)!];
    for (let at = 0; at < found.length; at++) found.push(...(children.get(found[at].id) ?? []));
    return found;
  }

  private place(id: string, parentId: string | null, before: string | null): void {
    const order = this.all().filter((page) => page.id !== id && !page.trashRoot && page.parentId === parentId).map((page) => page.id);
    const index = before === null ? -1 : order.indexOf(before);
    order.splice(index === -1 ? order.length : index, 0, id);
    this.set(id, { parentId });
    order.forEach((page, position) => this.set(page, { position: position + 1 }));
  }

  private refuseInside(parentId: string, kind: Kind): void {
    const parent = this.need(parentId);
    if (parent.kind === 'synced') fail(400, t('A synced block cannot hold pages. Put it on the page around it instead.'));
    if (parent.kind === 'database' && kind !== 'page') fail(400, kind === 'database' ? t('A database cannot be a row of a database. Put it on a page instead.') : t('A synced block cannot be a row of a database. Put it on a page instead.'));
  }

  /** The server cannot tell a new page from other text, so this is up to the browser. */
  private needRoom(): void {
    this.needWritable();
    if (this.ending) fail(403, t('An admin is turning Personal off, so nothing new can go into it. Use My work instead.'));
    if (this.sync.full) fail(413, t('This Personal space is full. It can hold {max} MB. Delete something from the trash for good, or move pages out of it.', { max: Math.round(this.sync.max / 1024 / 1024) }));
  }

  private add(parentId: string | null, title: string, kind: Kind): Page {
    this.needRoom();
    if (parentId) this.refuseInside(parentId, kind);
    else if (kind === 'synced') fail(400, t('A synced block needs a page to belong to.'));
    const id = newId();
    this.write(() => {
      this.pages.set(id, new Y.Map(Object.entries({ parentId, kind, title, icon: '', position: 0, createdAt: now(), updatedAt: now() })));
      if (kind === 'database') this.addDefaults(id);
      this.place(id, parentId, null);
    });
    if (kind !== 'database') this.sync.write(id, blocksToUpdate([]) as Uint8Array<ArrayBuffer>);
    return this.page(id)!;
  }

  private toTrash(id: string): void {
    if (this.need(id).kind === 'synced') fail(400, t('A synced block goes in the trash with the page it was made on.'));
    this.write(() => { for (const page of this.within(id, (child) => !child.trashRoot)) this.set(page.id, { trashRoot: id, trashedAt: now() }); });
  }

  private fromTrash(id: string): void {
    const page = this.page(id);
    if (page?.trashRoot !== id) return fail(404, t('That page is no longer in the trash.'));
    this.write(() => {
      for (const other of this.all()) if (other.trashRoot === id) this.set(other.id, { trashRoot: null, trashedAt: null });
      this.place(id, this.live(page.parentId) ? page.parentId : null, null);
    });
  }

  /** Removes pages for good, with everything that belongs to them. */
  private async forget(ids: string[]): Promise<void> {
    const gone = new Set(ids);
    const versions = [...this.versions.values()].filter((version) => gone.has(version.pageId)).map((version) => version.id);
    const files = [...this.files].filter(([, page]) => gone.has(page)).map(([file]) => file);
    this.write(() => {
      for (const page of this.all()) if (page.parentId && gone.has(page.parentId) && !gone.has(page.id)) this.set(page.id, { parentId: null });
      for (const id of ids) this.pages.delete(id);
      for (const id of versions) this.versions.delete(id);
      for (const [id, change] of [...this.changes]) if (gone.has(change.pageId)) this.changes.delete(id);
      for (const [id, column] of [...this.columns]) if (gone.has(column.databaseId) || (column.targetId && gone.has(column.targetId))) this.columns.delete(id);
      for (const [id, view] of [...this.views]) if (gone.has(view.databaseId)) this.views.delete(id);
      for (const key of [...this.links.keys()]) { const link = this.linkOf(key); if (gone.has(link.a) || gone.has(link.b)) this.links.delete(key); }
    });
    this.sync.remove([...ids, ...versions]);
    for (const id of ids) this.texts.delete(id);
    if (files.length === 0) return;
    // A block that was copied to another page, or an older version of one, still needs its file.
    const used = new Set<string>();
    const note = (value: unknown) => { for (const [, id] of JSON.stringify(value).matchAll(FILES)) used.add(id); };
    for (const { blocks } of (await this.readTexts(this.all())).values()) note(blocks);
    for (const bytes of (await this.sync.readAll([...this.versions.keys()])).values()) note(decode(bytes));
    for (const map of this.pages.values()) note([...map.entries()]);
    note([...this.changes.values()]);
    const unused = files.filter((id) => !used.has(id));
    await this.dropFiles(unused);
  }

  private async dropFiles(ids: string[]): Promise<void> {
    this.write(() => ids.forEach((id) => this.files.delete(id)));
    await this.sync.flush();
    if (ids.length === 0) return;
    const { bytes } = await this.call<{ bytes: number }>('POST', '/api/vault/delete-files', { ids });
    this.sync.used -= bytes;
  }

  // --- Text and history ---

  /** Opens the text of a page for editing. `close` has to be called in the end. */
  openText(id: string): { doc: Y.Doc; ready: Promise<void>; close: () => void } {
    const { doc, ready } = this.sync.open(id);
    const onUpdate = (_update: Uint8Array, _origin: unknown, _doc: Y.Doc, { local }: Y.Transaction) => { if (local) this.touchSoon(id, doc); };
    doc.on('update', onUpdate);
    let open = true;
    return { doc, ready, close: () => {
      if (!open) return;
      open = false;
      doc.off('update', onUpdate);
      if (this.touching.has(id)) this.touch(id, doc);
      this.sync.close(id);
    } };
  }

  private touchSoon(id: string, doc: Y.Doc): void {
    if (!this.readOnly && !this.touching.has(id)) this.touching.set(id, { doc, timer: setTimeout(() => this.touch(id, doc), TOUCH_MS) });
  }

  /** After the text changed: notes when, and keeps it in the history. */
  private touch(id: string, doc: Y.Doc): void {
    clearTimeout(this.touching.get(id)?.timer);
    this.touching.delete(id);
    if (!this.has(id)) return;
    this.keepVersion(id, docToBlocks(doc));
    this.write(() => this.set(id, { updatedAt: now() }));
  }

  /** Before the key goes: everything that is still waiting is sent. */
  async settle(): Promise<void> {
    for (const [id, { doc }] of [...this.touching]) this.touch(id, doc);
    await this.sync.flush();
  }

  private keepVersion(pageId: string, content: unknown[], { seal = false } = {}): void {
    const last = [...this.versions.values()].filter((version) => version.pageId === pageId).sort((a, b) => a.savedAt.localeCompare(b.savedAt)).at(-1);
    // Without room for more, the history stops, so that the text itself can still be saved.
    if (!seal && this.sync.full) return;
    const open = last && !last.sealed && Date.now() - Date.parse(last.startedAt) < VERSION_MS;
    const version = open ? { ...last, savedAt: now(), sealed: seal } : { id: newId(), pageId, startedAt: now(), savedAt: now(), sealed: seal };
    this.sync.write(version.id, encode({ title: this.page(pageId)?.title ?? '', content }));
    this.write(() => this.versions.set(version.id, version));
  }

  private async restore(pageId: string, versionId: string): Promise<void> {
    const content = await this.versionOf(pageId, versionId);
    const { doc, ready, close } = this.openText(pageId);
    await ready;
    // What is there now is kept, so that restoring can itself be undone.
    this.keepVersion(pageId, docToBlocks(doc), { seal: true });
    doc.transact(() => replaceContent(doc, content));
    close();
  }

  private async versionOf(pageId: string, id: string): Promise<unknown[]> {
    const bytes = this.versions.get(id)?.pageId === pageId ? (await this.sync.readAll([id])).get(id) : undefined;
    return bytes ? decode(bytes).content : fail(404, t('That version no longer exists.'));
  }

  private async readTexts(pages: Page[]): Promise<Map<string, { blocks: unknown[]; text: string }>> {
    const wanted = pages.filter((page) => page.kind !== 'database');
    const stale = wanted.filter((page) => this.texts.get(page.id)?.at !== page.updatedAt || this.touching.has(page.id));
    if (stale.length > 0) {
      const read = await this.sync.readAll(stale.map((page) => page.id));
      for (const { id, updatedAt } of stale) {
        const doc = new Y.Doc();
        const update = read.get(id);
        if (update) Y.applyUpdate(doc, update);
        const blocks = docToBlocks(doc);
        doc.destroy();
        this.texts.set(id, { at: updatedAt, blocks, text: blocksToText(blocks) });
      }
    }
    return new Map(wanted.map((page) => [page.id, this.texts.get(page.id)!]));
  }
  private async contentOf(id: string): Promise<unknown[]> { const page = this.page(id); return page && page.kind !== 'database' ? (await this.readTexts([page])).get(id)!.blocks : []; }

  // --- Databases ---

  private addDefaults(databaseId: string): void {
    const option = (name: string, color: Option['color']): Option => ({ id: newId(), name, color });
    const status = this.addColumn(databaseId, { name: t('Status'), type: 'select', options: [option(t('To do'), 'gray'), option(t('In progress'), 'blue'), option(t('Done'), 'green')] });
    for (const [position, view] of ([[t('Table'), 'table', {}], [t('Board'), 'board', { groupBy: status }]] as const).entries()) {
      const id = newId();
      this.views.set(id, { id, databaseId, position, name: view[0], type: view[1], config: { ...emptyConfig(), ...view[2] } });
    }
  }
  private addColumn(databaseId: string, column: Partial<Col> & { name: string; type: ColumnType }): string {
    const others = this.columnsOf(databaseId);
    if (others.length >= MAX_COLUMNS) fail(400, t('A database can have at most {max_columns} columns.', { max_columns: MAX_COLUMNS }));
    const id = newId();
    this.columns.set(id, { options: [], targetId: null, relationId: null, side: null, deletedAt: null, convertedTo: null, ...column, id, databaseId, position: (others.at(-1)?.position ?? 0) + 1, name: freeName(column.name, others) });
    return id;
  }
  private columnsOf(databaseId: string): Col[] { return [...this.columns.values()].filter((column) => column.databaseId === databaseId && !column.deletedAt).sort(byPlace); }
  private viewsOf(databaseId: string): StoredView[] { return [...this.views.values()].filter((view) => view.databaseId === databaseId).sort(byPlace); }
  private rowsOf(databaseId: string): Page[] { return this.all().filter((page) => page.parentId === databaseId && !page.trashRoot); }
  private database(id: string): Page { const page = this.need(id); return page.kind === 'database' ? page : fail(404, t('That database does not exist.')); }
  private cell(rowId: string, columnId: string): Value | undefined { return this.pages.get(rowId)?.get(`c:${columnId}`) as Value | undefined; }
  private setCell(rowId: string, columnId: string, value: Cell | undefined): void {
    const map = this.pages.get(rowId)!;
    if (value === null || value === undefined) { if (map.has(`c:${columnId}`)) map.delete(`c:${columnId}`); } else map.set(`c:${columnId}`, value);
  }

  private linkOf(key: string): Link { const [relationId, a, b] = key.split('|'); return { relationId, a, b, linkedAt: this.links.get(key) ?? '' }; }
  /** The rows that a row refers to, by the column on its side. */
  private linked(rowId: string, column: Col): string[] {
    const [near, far] = column.side === 'a' ? ['a', 'b'] as const : ['b', 'a'] as const;
    return [...this.links.keys()].map((key) => this.linkOf(key)).filter((link) => link.relationId === column.relationId && link[near] === rowId).sort((x, y) => x.linkedAt.localeCompare(y.linkedAt)).map((link) => link[far]);
  }

  private readRows(databaseId: string, ids: string[] | null): { rows: Row[]; related: Related } {
    const columns = this.columnsOf(databaseId);
    const related: Related = {};
    const asked = ids && new Set(ids);
    const rows = this.rowsOf(databaseId).filter((row) => !asked || asked.has(row.id)).map(({ id, title, icon, template }): Row => {
      const values: Values = {};
      for (const column of columns) if (column.type !== 'reference') { const value = this.cell(id, column.id); if (value !== undefined) values[column.id] = value; }
      return { id, title, icon, level: this.readOnly ? 'view' : 'edit', values, ...(template && { template }) };
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const all = [...this.links.keys()].map((key) => this.linkOf(key)).sort((x, y) => x.linkedAt.localeCompare(y.linkedAt));
    for (const column of columns) {
      if (column.type !== 'reference') continue;
      const [near, far] = column.side === 'a' ? ['a', 'b'] as const : ['b', 'a'] as const;
      for (const link of all) {
        const row = link.relationId === column.relationId ? byId.get(link[near]) : undefined;
        const page = row && this.live(link[far]);
        if (!row || !page || page.template || page.parentId !== column.targetId) continue;
        ((row.values[column.id] ??= []) as string[]).push(page.id);
        related[page.id] = { title: page.title, icon: page.icon };
      }
    }
    return { rows, related };
  }

  private setLinks(rowId: string, column: Col, wanted: string[]): void {
    const current = this.linked(rowId, column);
    const added = wanted.filter((id) => !current.includes(id));
    if (added.some((id) => this.live(id)?.parentId !== column.targetId)) fail(400, t('One of those pages is no longer available.'));
    // Links that lead into the trash or to a template are not shown, so leaving them out does not remove them.
    const removed = current.filter((id) => !wanted.includes(id) && this.live(id)?.template === false);
    const key = (id: string) => [column.relationId, ...(column.side === 'a' ? [rowId, id] : [id, rowId])].join('|');
    const back = [...this.columns.values()].find((other) => other.relationId === column.relationId && other.side !== column.side);
    const touched = [...added, ...removed];
    const before = new Map(back ? touched.map((id) => [id, this.linked(id, back)]) : []);
    for (const id of removed) this.links.delete(key(id));
    added.forEach((id, index) => this.links.set(key(id), `${now()}${String(index).padStart(4, '0')}`));
    this.note(rowId, column, current, this.linked(rowId, column));
    if (back) for (const id of touched) this.note(id, back, before.get(id)!, this.linked(id, back));
  }

  private setValues(rowId: string, columns: Col[], input: unknown, { isNew = false } = {}): void {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) fail(400, t('The values are missing.'));
    const changes = Object.entries(input as object).map(([id, raw]) => {
      const column = columns.find((candidate) => candidate.id === id) ?? fail(409, t('That column no longer exists.'));
      const value = checkValue(column, raw);
      return { column, value: value === undefined ? fail(400, t('That does not fit in the column “{name}”.', { name: column.name })) : value };
    });
    for (const { column, value } of changes) {
      if (column.type === 'reference') { this.setLinks(rowId, column, (value ?? []) as string[]); continue; }
      const before = this.cell(rowId, column.id) ?? null;
      this.setCell(rowId, column.id, value);
      if (!isNew) this.note(rowId, column, before, value);
    }
    this.set(rowId, { updatedAt: now() });
  }

  /** Adds a change to the history of a row. Changes to one cell shortly after each other become one. */
  private note(pageId: string, column: Col, before: Cell, after: Cell): void {
    if (same(before, after, column.type)) return;
    const textOf = (value: Cell) => (column.type === 'person' || column.type === 'reference' ? '' : valueToText(column, value ?? undefined));
    const last = [...this.changes.values()].filter((change) => change.pageId === pageId && change.columnId === column.id).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
    const open = last && last.type === column.type && Date.now() - Date.parse(last.startedAt) < VERSION_MS;
    if (open && same(last.before, after, column.type)) this.changes.delete(last.id);
    else if (open) this.changes.set(last.id, { ...last, after, afterText: textOf(after), name: column.name, at: now() });
    else { const id = newId(); this.changes.set(id, { id, pageId, columnId: column.id, name: column.name, type: column.type, before, after, beforeText: textOf(before), afterText: textOf(after), startedAt: now(), at: now() }); }
  }

  private changesOf(pageId: string) {
    const columns = this.columnsOf(this.page(pageId)?.parentId ?? '');
    const people = this.people();
    const describe = (type: string, value: Cell, text: string) => {
      if (type === 'person') return ((value ?? []) as string[]).flatMap((id) => people.get(id) ?? []).join(', ');
      if (type === 'reference') return ((value ?? []) as string[]).flatMap((id) => { const page = this.page(id); return page ? page.title || t('Untitled') : []; }).join(', ');
      return text;
    };
    return [...this.changes.values()].filter((change) => change.pageId === pageId).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 500).map((change) => {
      const column = columns.find((other) => other.id === change.columnId);
      return {
        id: change.id, columnId: change.columnId, name: column?.name ?? change.name, type: change.type, author: null, at: change.at, canUndo: column?.type === change.type,
        before: describe(change.type, change.before, change.beforeText), after: describe(change.type, change.after, change.afterText),
      };
    });
  }

  private undo(id: string): void {
    const change = this.changes.get(id) ?? fail(404, t('That change is no longer in the history.'));
    const columns = this.columnsOf(this.need(change.pageId).parentId ?? '');
    const column = columns.find((other) => other.id === change.columnId);
    if (!column || column.type !== change.type) return fail(409, t('That column was deleted or holds something else now.'));
    if (change.before !== null && checkValue(column, change.before) === undefined) fail(409, t('That option was deleted, so the old value cannot come back.'));
    const before = column.type === 'reference' ? ((change.before ?? []) as string[]).filter((page) => this.live(page)?.parentId === column.targetId) : change.before;
    this.write(() => this.setValues(change.pageId, columns, { [column.id]: before }));
  }

  private changeColumn(id: string, body: Body): { option?: Option } {
    const column = this.columns.get(id);
    if (!column || column.deletedAt) return fail(404, t('That column no longer exists.'));
    let next: Col = { ...column };
    let added: Option | undefined;
    this.write(() => {
      if (body.name !== undefined) next.name = clean(body.name, t('Name'), 100, 1);
      if (body.type !== undefined && body.type !== column.type) {
        const type = CONVERTIBLE.find((known) => known === body.type);
        if (!type || !CONVERTIBLE.includes(column.type)) return fail(400, t('This column cannot change to that type. Add a new column instead.'));
        const rows = this.all().filter((page) => page.parentId === column.databaseId).flatMap((page) => { const value = this.cell(page.id, id); return value === undefined ? [] : [{ id: page.id, value }]; });
        const converted = convertValues(column, type, rows, newId);
        if (rows.length > 0) {
          // The old values stay behind in a deleted copy of the column, which can be restored.
          const copy = newId();
          this.columns.set(copy, { ...column, id: copy, deletedAt: now(), convertedTo: type });
          for (const row of rows) this.setCell(row.id, copy, row.value);
        }
        for (const row of rows) this.setCell(row.id, id, converted.values[row.id]);
        next = { ...next, type, options: converted.options };
      }
      const choices = next.type === 'select' || next.type === 'multiselect';
      if (!choices && (body.addOption || body.option || body.removeOption)) return fail(400, t('This column has no options.'));
      if (body.addOption) {
        const name = clean((body.addOption as Body).name, t('Option'), 100, 1);
        added = next.options.find((option) => option.name.toLowerCase() === name.toLowerCase());
        if (!added) {
          if (next.options.length >= MAX_OPTIONS) return fail(400, t('A column can have at most {max_options} options.', { max_options: MAX_OPTIONS }));
          added = { id: newId(), name, color: OPTION_COLORS.find((color) => color === (body.addOption as Body).color) ?? nextColor(next.options) };
          next.options = [...next.options, added];
        }
      } else if (body.option) {
        const change = body.option as Body;
        next.options = next.options.map((option) => (option.id !== change.id ? option : { id: option.id, name: change.name === undefined ? option.name : clean(change.name, t('Option'), 100, 1), color: OPTION_COLORS.find((color) => color === change.color) ?? option.color }));
      } else if (body.removeOption) {
        for (const page of this.all().filter((row) => row.parentId === column.databaseId)) {
          const value = this.cell(page.id, id);
          const holds = Array.isArray(value) ? (value as string[]).includes(String(body.removeOption)) : value === body.removeOption;
          if (!holds) continue;
          const left = Array.isArray(value) ? (value as string[]).filter((option) => option !== body.removeOption) : [];
          this.note(page.id, column, value!, left.length > 0 ? left : null);
          this.setCell(page.id, id, left.length > 0 ? left : null);
        }
        next.options = next.options.filter((option) => option.id !== body.removeOption);
      }
      this.columns.set(id, next);
      if (body.before !== undefined) {
        const order = this.columnsOf(column.databaseId).map((other) => other.id).filter((other) => other !== id);
        const index = body.before === null ? -1 : order.indexOf(String(body.before));
        order.splice(index === -1 ? order.length : index, 0, id);
        order.forEach((other, position) => this.columns.set(other, { ...this.columns.get(other)!, position: position + 1 }));
      }
    });
    return { option: added };
  }

  /** A reference is a column in two databases, so both ends go and come back together. */
  private ends(id: string, deleted: boolean): Col[] {
    const column = this.columns.get(id);
    if (!column || Boolean(column.deletedAt) !== deleted) return fail(404, t('That column no longer exists.'));
    return column.relationId ? [...this.columns.values()].filter((other) => other.relationId === column.relationId) : [column];
  }

  // --- Search and export ---

  private async search(query: string) {
    const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 10);
    if (words.length === 0) return [];
    const pages = this.all().filter((page) => !page.trashRoot);
    const texts = await this.readTexts(pages);
    const holds = (text: string) => { const lower = text.toLowerCase(); return words.every((word) => lower.includes(word)); };
    const rank = (page: Page) => (page.title.toLowerCase() === query.toLowerCase() ? 2 : holds(page.title) ? 1 : 0);
    const found = new Map<string, Page>();
    const hits = pages.filter((page) => {
      if (holds(`${page.title}\n${texts.get(page.id)?.text ?? ''}`)) return true;
      if (this.live(page.parentId)?.kind !== 'database') return false;
      const cells = this.columnsOf(page.parentId!).filter((column) => ['text', 'link', 'number', 'select', 'multiselect'].includes(column.type)).map((column) => valueToText(column, this.cell(page.id, column.id)));
      return holds([page.title, ...cells].join(' '));
    }).sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt));
    // A synced block has no page of its own to open, so it leads to the page it was made on.
    for (const hit of hits) { const target = hit.kind === 'synced' ? this.live(hit.parentId) : hit; if (target && !found.has(target.id)) found.set(target.id, hit); }
    return [...found].slice(0, RESULTS).map(([id, source]) => {
      const { title, icon, kind, parentId } = this.page(id)!;
      return { id, title, icon, kind, excerpt: excerpt(texts.get(source.id)?.text ?? '', words), parentTitle: this.parentTitle(parentId) };
    });
  }
  /** The pages in here that lead to a page, wherever that one is. */
  private async leadingTo(id: string) {
    const pages = this.all().filter((page) => !page.trashRoot);
    const texts = await this.readTexts(pages);
    const found = new Set<Page>();
    // A synced block leads to the page that it was made on.
    for (const page of pages) if (page.kind !== 'database' && leadsTo(texts.get(page.id)!.blocks, id)) { const at = page.kind === 'synced' ? pages.find((other) => other.id === page.parentId) : page; if (at && at.id !== id) found.add(at); }
    return [...found].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(({ id: page, title, icon, kind, parentId }) => ({ id: page, title, icon, kind, parentTitle: this.parentTitle(parentId) }));
  }
  private parentTitle(parentId: string | null): string | null { const parent = this.live(parentId); return parent ? parent.title || t('Untitled') : null; }

  /** For `planExport`: one page with everything inside it, or all of Personal. */
  exportSource(root: string | null): ExportSource<Uint8Array> {
    this.needWritable();
    const pages = new Map(this.all().filter((page) => !page.trashRoot).map((page) => [page.id, { ...page }]));
    return {
      pages, people: this.people(), start: root ? [this.need(root).id] : [...pages.values()].filter((page) => !page.parentId || !pages.has(page.parentId)).map((page) => page.id),
      contentOf: (id) => this.contentOf(id),
      databaseOf: async (id) => ({ columns: this.columnsOf(id), ...this.readRows(id, null) }),
      readFile: async (id) => (await this.openFile(id))?.bytes ?? null,
    };
  }

  // --- Files ---

  private async storeFile(pageId: string, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    this.needWritable();
    const id = newId();
    this.sync.sized(await this.call('PUT', `/api/vaults/${this.sync.space}/files/${id}`, new Blob([await this.sync.seal(id, bytes)])));
    this.write(() => this.files.set(id, pageId));
    return id;
  }

  /** The content of a file, and whether it was encrypted. A page can also show one that belongs to a page elsewhere, which only opens here when it is not encrypted. */
  async openFile(id: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; sealed: boolean } | null> {
    const response = await this.call<Response>('FILE', `/files/${id}/file?${this.sync.why}`);
    if (!response.ok || (response.headers.get('x-noteit-sealed') === '1' && !this.hasFile(id))) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const sealed = response.headers.get('x-noteit-sealed') === '1';
    return { bytes: sealed ? await this.sync.unseal(id, bytes) : bytes, sealed };
  }

  // --- Taking over what was there before ---

  /** Encrypts the pages of Personal that the server can still read, and has it delete those. */
  async adopt(progress: Progress = () => {}): Promise<void> {
    type PlainPage = Omit<Page, 'updatedAt'> & { updatedAt: string; stamp: string; cells: Values };
    type PlainText = { stamp: string; content: unknown[]; versions: (StoredVersion & { title: string; content: unknown[] })[]; changes: Omit<Change, 'pageId'>[]; comments: { quote: string; body: string; createdAt: string }[] };
    const plain = await this.call<{ pages: PlainPage[]; columns: Col[]; views: StoredView[]; links: Link[] }>('GET', '/api/vault/plain');
    const people = this.people();
    // A copy that was made before, when the server could not be told anymore. Only one that is still the same may go.
    const known = plain.pages.filter((page) => this.has(page.id));
    const fresh = plain.pages.filter((page) => !this.has(page.id) || this.moved.get(`page:${page.id}`) !== page.stamp);
    const as = new Map(fresh.filter((page) => this.has(page.id)).map((page) => [page.id, newId()]));
    const idOf = (id: string) => as.get(id) ?? id;

    const takeFiles = async <T>(pageId: string, value: T): Promise<T> => {
      const json = JSON.stringify(value);
      for (const id of new Set([...json.matchAll(FILES)].map((match) => match[1]))) {
        if (this.files.has(id) || this.moved.has(`file:${id}`)) continue;
        const file = await this.openFile(id);
        if (file && !file.sealed) { const copy = await this.storeFile(pageId, file.bytes); this.write(() => this.moved.set(`file:${id}`, copy)); }
      }
      return JSON.parse(json.replace(FILES, (all, id: string, name: string) => (this.moved.has(`file:${id}`) ? `/files/${this.moved.get(`file:${id}`)}/${name}` : all)));
    };

    const texts = new Map<string, PlainText>();
    for (const [index, page] of fresh.entries()) {
      progress(index / plain.pages.length, t('Encrypting your pages'));
      texts.set(page.id, await this.plainText<PlainText>(page.id));
      const text = texts.get(page.id)!;
      const id = idOf(page.id);
      page.cells = await takeFiles(id, page.cells);
      text.changes = await takeFiles(id, text.changes);
      // Nobody else can comment here, so what was said becomes part of the page.
      const said = text.comments.flatMap(({ quote, body, createdAt }) => [{ type: 'bulletListItem', content: `${quote ? `“${quote}”: ` : ''}${body.replace(/@\[([0-9a-f-]{36})\]/g, (_all, person: string) => `@${people.get(person) ?? 'someone'}`)} (${createdAt.slice(0, 10)})` }]);
      const content = await takeFiles(id, said.length > 0 ? [...text.content, { type: 'heading', props: { level: 3 }, content: t('Comments') }, ...said] : text.content);
      if (page.kind !== 'database') this.sync.write(id, blocksToUpdate(content) as Uint8Array<ArrayBuffer>);
      for (const version of text.versions) this.sync.write(version.id, encode({ title: version.title, content: await takeFiles(id, version.content) }));
      await this.sync.flush();
    }
    progress(0.95, t('Finishing'));
    const added = new Set(fresh.map((page) => page.id));
    this.write(() => {
      for (const page of fresh) {
        const id = idOf(page.id);
        const { stamp, cells, parentId, trashRoot, title, ...rest } = page;
        const cellEntries = Object.entries(cells).map(([column, value]): [string, unknown] => [`c:${column}`, value]);
        this.pages.set(id, new Y.Map<unknown>([...Object.entries({ ...rest, id, parentId: parentId && idOf(parentId), trashRoot: trashRoot && idOf(trashRoot), title: as.has(page.id) ? t('{title} (other copy)', { title: title || t('Untitled') }) : title }), ...cellEntries]));
        this.moved.set(`page:${page.id}`, stamp);
        const text = texts.get(page.id)!;
        for (const { title: _title, content: _content, ...version } of text.versions) this.versions.set(version.id, { ...version, pageId: id, sealed: true });
        for (const change of text.changes) this.changes.set(change.id, { ...change, pageId: id });
      }
      for (const column of plain.columns) if (added.has(column.databaseId) && !as.has(column.databaseId)) this.columns.set(column.id, column);
      for (const view of plain.views) if (added.has(view.databaseId) && !as.has(view.databaseId)) this.views.set(view.id, { ...view, config: cleanConfig(view.config) });
      for (const link of plain.links) if (added.has(link.a) && added.has(link.b)) this.links.set([link.relationId, idOf(link.a), idOf(link.b)].join('|'), link.linkedAt);
      for (const [from, to] of as) if (plain.pages.find((page) => page.id === from)!.kind === 'database') this.addDefaultsFor(to, plain.columns.filter((column) => column.databaseId === from), plain.views.filter((view) => view.databaseId === from));
    });
    await this.sync.flush();
    if (!this.sync.saved) return fail(0, t('NotedEh cannot be reached. Nothing was deleted; try again.'));
    // Only now that everything is stored may the readable pages go.
    const pages = [...known.filter((page) => !added.has(page.id)), ...fresh].map(({ id, stamp }) => ({ id, stamp }));
    const { gone } = await this.call<{ gone: string[] }>('POST', '/api/vault/adopted', { pages });
    if (gone.length === pages.length) this.write(() => { for (const key of [...this.moved.keys()]) this.moved.delete(key); });
    else fail(409, t('Some pages changed while they were being encrypted. Close NotedEh in other tabs and on other devices, and try again.'));
  }
  /** The columns and views of a second copy of a database, under new names inside. */
  private addDefaultsFor(databaseId: string, columns: Col[], views: StoredView[]): void {
    for (const column of columns) if (column.type !== 'reference') {
      const id = newId();
      this.columns.set(id, { ...column, id, databaseId });
      for (const page of this.all()) if (page.parentId === databaseId) { this.setCell(page.id, id, this.cell(page.id, column.id)); this.setCell(page.id, column.id, null); }
    }
    for (const view of views) { const id = newId(); this.views.set(id, { ...view, id, databaseId, config: emptyConfig() }); }
  }
  private async plainText<T>(id: string): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try { return await this.call<T>('GET', `/api/vault/plain/${id}`); } catch (error) {
        // The server lets go of a page a moment after the last tab closed it.
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        if (attempt === 12) return fail(409, t('A Personal page is open in another tab or on another device. Close NotedEh there and try again.'));
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  // --- Copies ---

  /** Copies a page with everything inside it, next to the page or into an empty one. What `into` should say is left to the caller. */
  private async copy(sourceId: string, { into, use = false }: { into?: string; use?: boolean }, onContent: (content: unknown[]) => void = () => {}): Promise<string> {
    if (this.need(sourceId).kind === 'synced') fail(400, t('A synced block stays with the page it was made on.'));
    this.needRoom();
    const pages = this.within(sourceId, (page) => !page.trashRoot && page.id !== into);
    const [source] = pages;
    const { columns, views, links } = this.around(new Set(pages.map((page) => page.id)));
    const texts = await this.readTexts(pages);
    const ids = new Map<string, string>(pages.map((page) => [page.id, newId()]));
    if (into) ids.set(sourceId, into);
    for (const { id, relationId } of columns) { ids.set(id, newId()); if (relationId && !ids.has(relationId)) ids.set(relationId, newId()); }
    for (const { id } of views) ids.set(id, newId());
    const id = ids.get(sourceId)!;
    for (const page of pages) {
      const content = withNewIds(texts.get(page.id)?.blocks ?? [], ids);
      if (page === source && into) onContent(content);
      else if (page.kind !== 'database') this.sync.write(ids.get(page.id)!, blocksToUpdate(content) as Uint8Array<ArrayBuffer>);
    }
    const parentId = into ? this.need(into).parentId : source.parentId;
    this.write(() => {
      for (const page of pages) {
        const top = page === source;
        if (top && into) { const { title, icon } = this.page(into)!; this.set(into, { title: title || page.title, icon: icon || page.icon, wide: page.wide }); continue; }
        const cells = top ? {} : withNewIds(Object.fromEntries(this.valuesOf(page, columns).map(([column, value]) => [`c:${column}`, value])), ids);
        this.pages.set(ids.get(page.id)!, new Y.Map<unknown>(Object.entries({
          parentId: top ? parentId : ids.get(page.parentId!)!, kind: page.kind, title: top && !use ? `${page.title || t('Untitled')} (copy)`.slice(0, 500) : page.title, icon: page.icon, wide: page.wide,
          template: page.template && !(top && use), position: page.position, createdAt: now(), updatedAt: now(), ...cells,
        })));
      }
      for (const column of columns) this.columns.set(ids.get(column.id)!, { ...column, ...withNewIds({ id: column.id, databaseId: column.databaseId, targetId: column.targetId, relationId: column.relationId }, ids) });
      for (const view of views) this.views.set(ids.get(view.id)!, withNewIds(view, ids));
      for (const { relationId, a, b, linkedAt } of links) this.links.set([relationId, a, b].map((key) => ids.get(key)).join('|'), linkedAt);
      if (!into) {
        const around = this.all().filter((page) => page.parentId === parentId && !page.trashRoot && page.id !== id).map((page) => page.id);
        this.place(id, parentId, around[around.indexOf(sourceId) + 1] ?? null);
      }
      // The values of a row only mean something in the same database. The new page may have some already.
      if (parentId && parentId === source.parentId && this.live(parentId)?.kind === 'database') {
        const { rows } = this.readRows(parentId, [sourceId, id]);
        const own = rows.find((row) => row.id === id)!.values;
        this.setValues(id, this.columnsOf(parentId), Object.fromEntries(Object.entries(rows.find((row) => row.id === sourceId)!.values).filter(([column]) => own[column] === undefined)), { isNew: true });
      }
    });
    return id;
  }

  /** Fills an empty page with what is in a template. */
  private async fill(id: string, template: string): Promise<void> {
    const page = this.need(id);
    if (!this.live(template)) fail(403, t('That template is in another space.'));
    if (!this.page(template)!.template) fail(404, t('That page is no longer a template.'));
    const { doc, ready, close } = this.openText(id);
    try {
      await ready;
      if (page.kind !== 'page' || this.within(id, (child) => !child.trashRoot).length > 1 || !isBlank(docToBlocks(doc))) fail(409, t('This page is no longer empty.'));
      await this.copy(template, { into: id }, (content) => doc.transact(() => replaceContent(doc, content)));
    } finally { close(); }
  }

  // --- Leaving ---

  /** What belongs to these pages as long as they stay together: columns, views, and references between them. */
  private around(ids: Set<string>): { columns: Col[]; views: StoredView[]; links: Link[] } {
    const columns = [...this.columns.values()].filter((column) => ids.has(column.databaseId) && !column.deletedAt && (!column.targetId || ids.has(column.targetId)));
    const relations = new Map(columns.filter((column) => column.relationId).map((column) => [column.relationId!, columns.filter((other) => other.relationId === column.relationId)]));
    const links = [...this.links.keys()].map((key) => this.linkOf(key)).filter((link) => {
      const ends = relations.get(link.relationId);
      return ends && this.page(link.a)?.parentId === ends.find((end) => end.side === 'a')?.databaseId && this.page(link.b)?.parentId === ends.find((end) => end.side === 'b')?.databaseId && ids.has(link.a) && ids.has(link.b);
    });
    return { columns, views: [...this.views.values()].filter((view) => ids.has(view.databaseId)), links };
  }
  private valuesOf(row: Page, columns: Col[]): [string, Value][] {
    return columns.filter((column) => column.databaseId === row.parentId && column.type !== 'reference').flatMap((column): [string, Value][] => { const value = this.cell(row.id, column.id); return value === undefined ? [] : [[column.id, value]]; });
  }

  /** Moves a page and what is in it to the workspace or My work, where the server can read it. */
  private async moveOut(id: string, to: { parentId: string | null; space?: string; before: string | null }): Promise<void> {
    this.needWritable();
    if (this.need(id).kind === 'synced') fail(400, t('A synced block stays with the page it was made on.'));
    const pages = this.within(id, (page) => !page.trashRoot);
    await this.call('POST', '/api/vault/move-out', { ...to, ...await this.pack(pages) });
    await this.forget(pages.map((page) => page.id));
  }

  /**
   * Moves everything but the trash to My work, into a page with this id and title. Nothing in here changes, because
   * the whole space is deleted after this. So it only ends well when every page is on the server: those that an
   * earlier try or a move of a single page brought there are left out, and nothing ends up there twice.
   */
  async leave(folder: { id: string; title: string }, progress: Progress = () => {}): Promise<void> {
    const holder = { ...folder, kind: 'page', parentId: null, icon: '', wide: false, template: false, content: [], cells: {} };
    const there = new Set<string>();
    /** Says whether the server took it. If not, it had some of the pages, and `there` knows them now. */
    const send = async (body: object): Promise<boolean> => {
      try { await this.call('POST', '/api/vault/move-out', { space: 'work', ...body }); return true; } catch (error) {
        const moved = error instanceof ApiError && Array.isArray(error.details.moved) ? (error.details.moved as string[]).filter((id) => !there.has(id)) : [];
        if (moved.length === 0) throw error;
        moved.forEach((id) => there.add(id));
        return false;
      }
    };
    const stays = (page: Page) => !page.trashRoot && !there.has(page.id);
    for (let split = false; ;) {
      const inside = this.all().filter((page) => stays(page) && page.kind !== 'synced' && (!this.live(page.parentId) || there.has(page.parentId!))).map((top) => this.within(top.id, stays));
      const all = inside.flat();
      if (all.length === 0) return;
      // Readable copies of files from an earlier try. The server only holds as many of them as there are encrypted ones.
      await this.call('POST', '/api/vault/delete-files', { opened: true });
      if (!split && !there.has(folder.id) && all.length < MOVED_AT_ONCE) {
        const pack = await this.pack(all, (part) => progress(part * 0.9, 'pages'));
        const tops = new Set(inside.map(([top]) => top.id));
        const body = { ...pack, pages: [holder, ...pack.pages.map((page) => (tops.has(page.id) ? { ...page, parentId: folder.id } : page))] };
        if (new Blob([JSON.stringify(body)]).size < MOVED_BYTES) { if (await send(body)) return; } else split = true;
        continue;
      }
      // Too much for one request, or the rest of an earlier try. References from one of these parts to another are lost, as when a page moves by itself.
      if (!there.has(folder.id)) { await send({ pages: [holder] }); there.add(folder.id); }
      let complete = true;
      for (const [index, pages] of inside.entries()) {
        progress(index / inside.length, 'pages');
        if (!await send({ parentId: folder.id, ...await this.pack(pages) })) complete = false;
      }
      if (complete) return;
    }
  }

  /** Pages as the server can read them, with what belongs to them. Their files are sent ahead. */
  private async pack(pages: Page[], progress: (part: number) => void = () => {}) {
    const { columns, views, links } = this.around(new Set(pages.map((page) => page.id)));
    const files: { id: string; page: string }[] = [];
    const opened = new Map<string, string>();
    const openFiles = async <T>(page: string, value: T): Promise<T> => {
      const json = JSON.stringify(value);
      for (const [, file, name] of json.matchAll(FILES)) {
        if (opened.has(file)) continue;
        const found = await this.openFile(file);
        if (!found?.sealed) continue;
        const copy = newId();
        await this.call('PUT', `/api/vault/opened-files/${copy}?name=${name}`, new Blob([found.bytes]));
        opened.set(file, copy);
        files.push({ id: copy, page });
      }
      return JSON.parse(json.replace(FILES, (all, file: string, name: string) => (opened.has(file) ? `/files/${opened.get(file)}/${name}` : all)));
    };
    const texts = await this.readTexts(pages);
    const out = [];
    for (const [index, page] of pages.entries()) {
      progress(index / pages.length);
      const cells = Object.fromEntries(this.valuesOf(page, columns));
      out.push({ id: page.id, parentId: page.parentId, kind: page.kind, title: page.title, icon: page.icon, wide: page.wide, template: page.template, content: await openFiles(page.id, texts.get(page.id)?.blocks ?? []), cells: await openFiles(page.id, cells) });
    }
    return { pages: out, columns, views, links, files };
  }

  /** Takes over a page and what is in it from another open space of the same person, with history. It is encrypted with the key of this one. */
  async bring(from: Personal, id: string, parentId: string | null, before: string | null): Promise<void> {
    from.needWritable();
    const top = from.need(id);
    if (top.kind === 'synced') fail(400, t('A synced block stays with the page it was made on.'));
    if (parentId) this.refuseInside(parentId, top.kind);
    this.needRoom();
    const pages = from.within(id, (page) => !page.trashRoot);
    const ids = new Set(pages.map((page) => page.id));
    const copies = new Map<string, string>();
    const takeFiles = async <T>(page: string, value: T): Promise<T> => {
      const json = JSON.stringify(value);
      for (const [, file] of json.matchAll(FILES)) {
        const found = copies.has(file) ? null : await from.openFile(file);
        if (found?.sealed) copies.set(file, await this.storeFile(page, found.bytes));
      }
      return JSON.parse(json.replace(FILES, (all, file: string, name: string) => (copies.has(file) ? `/files/${copies.get(file)}/${name}` : all)));
    };
    const { columns, views, links } = from.around(ids);
    const texts = await from.readTexts(pages);
    const taken: [Page, Record<string, unknown>][] = [];
    const versions = [...from.versions.values()].filter((version) => ids.has(version.pageId));
    let changes: Change[];
    try {
      for (const page of pages) {
        if (page.kind !== 'database') this.sync.write(page.id, blocksToUpdate(await takeFiles(page.id, texts.get(page.id)?.blocks ?? [])) as Uint8Array<ArrayBuffer>);
        taken.push([page, await takeFiles(page.id, Object.fromEntries(from.valuesOf(page, columns).map(([column, value]) => [`c:${column}`, value])))]);
      }
      for (const version of versions) {
        const bytes = (await from.sync.readAll([version.id])).get(version.id);
        if (bytes) this.sync.write(version.id, encode(await takeFiles(version.pageId, decode(bytes))));
      }
      changes = await Promise.all([...from.changes.values()].filter((change) => ids.has(change.pageId)).map((change) => takeFiles(change.pageId, change)));
      await this.sync.flush();
    } catch (error) {
      // There was no room for it, for one. Nothing of it stays in here.
      this.sync.remove([...ids, ...versions.map((version) => version.id)]);
      await this.dropFiles([...copies.values()]).catch(() => {});
      throw error;
    }
    this.write(() => {
      for (const [page, cells] of taken) this.pages.set(page.id, new Y.Map(Object.entries({ ...page, ...cells })));
      for (const column of columns) this.columns.set(column.id, column);
      for (const view of views) this.views.set(view.id, view);
      for (const link of links) this.links.set([link.relationId, link.a, link.b].join('|'), link.linkedAt);
      for (const version of versions) this.versions.set(version.id, version);
      for (const change of changes) this.changes.set(change.id, change);
      this.place(id, parentId, before);
    });
    await this.sync.flush();
    if (!this.sync.saved) return fail(0, t('NotedEh cannot be reached. The page is still where it was.'));
    await from.forget([...ids]);
  }

  // --- Requests ---

  /** Answers a request that is about this space, and asks `next` about pages elsewhere. `undefined` in `value` is an answer too, and null means that the server has to answer. */
  async handle(method: string, url: string, body?: unknown, next: Call = this.call): Promise<{ value: unknown } | null> {
    await this.ready;
    const { pathname, searchParams } = new URL(url, 'http://internal');
    const [, , area, id = '', part = '', sub = '', act = ''] = pathname.split('/');
    const value = await this.answer(`${method} ${area}`, id, part, { sub, act, query: searchParams, body: (body ?? {}) as Body, url, next });
    return value === PASS ? null : { value };
  }

  private async answer(what: string, id: string, part: string, { sub, act, query, body, url, next }: { sub: string; act: string; query: URLSearchParams; body: Body; url: string; next: Call }): Promise<unknown> {
    const remote = <T>() => next<T>('GET', url);
    /** Whether something without a parent is meant for this space. */
    const here = body.space === 'personal' && body.vault === this.vault;
    const mine = this.has(id);
    switch (what) {
      case 'GET pages': {
        if (!id) {
          const { pages } = await remote<{ pages: PageSummary[] }>();
          // Pages that did leave, although this tab was closed before it could say so here.
          const left = pages.filter((page) => page.space !== 'personal' && this.has(page.id)).map((page) => page.id);
          if (left.length > 0 && !this.readOnly) await this.forget(left);
          return { pages: [...pages.filter((page) => !this.has(page.id)), ...this.tree()] };
        }
        if (part === 'backlinks') {
          const own = await this.leadingTo(id);
          return { pages: mine ? own : [...own, ...(await remote<{ pages: FoundPage[] }>()).pages] };
        }
        if (!mine) return PASS;
        const page = this.page(id)!;
        if (part === 'versions') {
          if (sub) return { content: await this.versionOf(id, sub) };
          return { versions: [...this.versions.values()].filter((version) => version.pageId === id).sort((a, b) => b.savedAt.localeCompare(a.savedAt)).slice(0, 500).map(({ id: version, savedAt }) => ({ id: version, savedAt, authors: [] })) };
        }
        if (part === 'comments') return { threads: [], canManage: false };
        return { page: { id, kind: page.kind, title: page.title, icon: page.icon, trashRoot: page.trashRoot, content: page.trashRoot ? await this.contentOf(id) : null, createdAt: page.createdAt, createdBy: null, createdById: null, updatedAt: page.updatedAt, updatedBy: null, updatedById: null, canManage: false } };
      }
      case 'POST pages': {
        if (!id) {
          const parentId = (body.parentId as string | null | undefined) ?? null;
          if (parentId ? !this.has(parentId) : !here) return PASS;
          return { page: this.summary(this.add(parentId, clean(body.title ?? '', t('Title'), 500), body.kind === 'database' || body.kind === 'synced' ? body.kind : 'page')) };
        }
        if (part === 'move') {
          const parentId = (body.parentId as string | null | undefined) ?? null;
          const before = (body.before as string | null | undefined) ?? null;
          const inside = parentId ? this.has(parentId) : here || (mine && body.space === undefined);
          if (!mine) return inside ? fail(403, ONE_WAY) : PASS;
          if (!inside) return this.moveOut(id, { parentId, space: body.space as string | undefined, before });
          if (this.need(id).kind === 'synced') fail(400, t('A synced block stays with the page it was made on.'));
          if (parentId) {
            this.refuseInside(parentId, this.page(id)!.kind);
            for (let up: Page | undefined = this.page(parentId); up; up = this.page(up.parentId ?? '')) if (up.id === id) fail(400, t('A page cannot be moved inside itself.'));
          }
          this.write(() => this.place(id, parentId, before));
          return undefined;
        }
        if (mine && part === 'versions' && act === 'restore') return this.restore(id, sub);
        if (mine && part === 'copy') return { id: await this.copy(id, { use: body.use === true }) };
        if (mine && part === 'fill') return this.fill(id, String(body.template));
        return mine ? fail(400, t('That does not work in Personal.')) : PASS;
      }
      case 'PATCH pages': {
        if (!mine) return PASS;
        const { kind } = this.need(id);
        const change: Partial<Page> = body.title === undefined && body.icon === undefined ? {} : { updatedAt: now() };
        if (typeof body.wide === 'boolean') change.wide = body.wide;
        if (typeof body.template === 'boolean') change.template = kind === 'page' ? body.template : fail(400, t('Only a page can be a template.'));
        if (body.title !== undefined) change.title = clean(body.title, t('Title'), 500);
        if (body.icon !== undefined) change.icon = clean(body.icon, t('Icon'), 32);
        this.write(() => this.set(id, change));
        return undefined;
      }
      case 'DELETE pages': return mine ? this.toTrash(id) : PASS;
      case 'PUT pages': return mine ? fail(400, t('Only you can open this page. Move this page to the workspace to share it.')) : PASS;
      case 'GET addresses': {
        const found = [...this.pages.keys()].find((one) => codeOf(one) === id);
        return found ? { id: found } : PASS;
      }
      case 'GET lookup': {
        const ids = (query.get('ids') ?? '').split(',').filter(Boolean);
        const own = ids.filter((one) => this.has(one));
        if (own.length === 0) return PASS;
        const others = ids.filter((one) => !this.has(one));
        const found = new Map<string, PageSummary>();
        for (const one of own) for (let up = this.live(one); up && !found.has(up.id); up = this.live(up.parentId)) found.set(up.id, this.summary(up));
        const { pages } = others.length > 0 ? await next<{ pages: PageSummary[] }>('GET', `/api/lookup?ids=${others.join(',')}`) : { pages: [] };
        return { pages: [...pages, ...found.values()] };
      }
      case 'GET find': {
        const words = (query.get('q') ?? '').trim().toLowerCase();
        const inside = query.get('in');
        const own = this.all().filter((page) => !page.trashRoot && page.kind !== 'synced' && page.title.toLowerCase().includes(words) && (!inside || (page.parentId === inside && !page.template)))
          .map(({ id: page, title, icon, parentId }): FoundPage => ({ id: page, title, icon, parentTitle: this.parentTitle(parentId) })).slice(0, 20);
        if (inside) return this.has(inside) ? { pages: own } : PASS;
        return { pages: [...(await remote<{ pages: FoundPage[] }>()).pages, ...own].sort((a, b) => Number(b.title.toLowerCase().startsWith(words)) - Number(a.title.toLowerCase().startsWith(words))).slice(0, 20) };
      }
      case 'GET templates': {
        const page = this.live(query.get('for'));
        if (!page) return PASS;
        const database = page.kind === 'database' ? page.id : this.live(page.parentId)?.kind === 'database' ? page.parentId : null;
        const near = (other: Page) => Number(database !== null && other.parentId === database);
        const found = this.all().filter((other) => other.template && !other.trashRoot && other.id !== page.id && (near(other) || (page.kind !== 'database' && this.live(other.parentId)?.kind !== 'database')));
        return { templates: found.sort((a, b) => near(b) - near(a) || a.title.localeCompare(b.title)).map(({ id: template, title, icon }) => ({ id: template, title, icon })) };
      }
      case 'GET synced': {
        const words = (query.get('q') ?? '').trim().toLowerCase();
        const blocks = this.all().filter((page) => page.kind === 'synced' && !page.trashRoot);
        const texts = await this.readTexts(blocks);
        const own = blocks.map((block) => ({ id: block.id, text: texts.get(block.id)!.text, pageTitle: this.page(block.parentId ?? '')?.title ?? '' }))
          .filter((block) => block.text && `${block.text}\n${block.pageTitle}`.toLowerCase().includes(words)).map((block) => ({ ...block, text: block.text.slice(0, 160) }));
        return { blocks: [...own, ...(await remote<{ blocks: unknown[] }>()).blocks].slice(0, 20) };
      }
      case 'GET search': {
        const words = (query.get('q') ?? '').trim();
        // The words are only sent for the pages that the server has. It learns no more from that than before.
        const [own, { results }] = await Promise.all([this.search(words), remote<{ results: { title: string }[] }>()]);
        const exact = (result: { title: string }) => Number(result.title.toLowerCase() === words.toLowerCase());
        return { results: [...results, ...own].sort((a, b) => exact(b) - exact(a)).slice(0, RESULTS * 2) };
      }
      case 'GET trash': {
        const own = this.all().filter((page) => page.trashRoot === page.id).map((page): TrashedPage => ({ id: page.id, title: page.title, icon: page.icon, trashedAt: page.trashedAt!, subpages: this.all().filter((other) => other.trashRoot === page.id && other.kind !== 'synced').length - 1 }));
        return { pages: [...(await remote<{ pages: TrashedPage[] }>()).pages, ...own].sort((a, b) => b.trashedAt.localeCompare(a.trashedAt)) };
      }
      case 'POST trash': return mine ? this.fromTrash(id) : PASS;
      case 'DELETE trash': {
        if (!mine) return PASS;
        const pages = this.all().filter((page) => page.trashRoot === id).map((page) => page.id);
        return pages.length > 0 ? this.forget(pages) : fail(404, t('That page is no longer in the trash.'));
      }
      case 'POST files': {
        const page = query.get('page') ?? '';
        if (!this.has(page)) return PASS;
        const name = clean((query.get('name') ?? '').replaceAll('\\', '/').split('/').pop(), t('File name'), 255, 1);
        const file = body as unknown as Blob;
        const stored = await this.storeFile(page, new Uint8Array(await file.arrayBuffer()));
        return { url: `/files/${stored}/${encodeURIComponent(name)}`, name, size: file.size };
      }
      case 'GET databases': {
        if (!mine) return PASS;
        this.database(id);
        const ids = (query.get('ids') ?? '').split(',').filter(Boolean);
        if (part === 'rows') return this.readRows(id, ids);
        if (part === 'deleted-columns') return { columns: [...this.columns.values()].filter((column) => column.databaseId === id && column.deletedAt).sort((a, b) => b.deletedAt!.localeCompare(a.deletedAt!)).map((column) => ({ id: column.id, name: column.name, type: column.type, convertedTo: column.convertedTo, deletedAt: column.deletedAt, deletedBy: null })) };
        if (part === 'pictures') {
          const rows = ids.flatMap((row) => { const page = this.live(row); return page?.parentId === id ? [page] : []; });
          const texts = await this.readTexts(rows);
          const picture = (blocks: unknown[]): string | null => { for (const block of blocks as { type: string; props?: { url?: string }; children?: unknown[] }[]) { const found = block.type === 'image' && block.props?.url ? block.props.url : picture(block.children ?? []); if (found) return found; } return null; };
          return { pictures: Object.fromEntries(rows.flatMap((row) => { const found = picture(texts.get(row.id)!.blocks); return found ? [[row.id, found]] : []; })) };
        }
        return { level: this.readOnly ? 'view' : 'edit', columns: this.columnsOf(id).map(({ id: column, name, type, options, targetId }): Column => ({ id: column, name, type, options, targetId })), views: this.viewsOf(id).map((view) => ({ id: view.id, name: view.name, type: view.type, config: cleanConfig(view.config) })), ...this.readRows(id, null) };
      }
      case 'POST databases': {
        if (!mine) return body.targetId && this.has(String(body.targetId)) ? fail(400, t('Databases can only refer to each other when both are in the same space.')) : PASS;
        const database = this.database(id);
        if (part === 'rows') {
          let row!: Page;
          const values = body.values ?? {};
          const title = clean(body.title ?? '', t('Title'), 500);
          this.write(() => { row = this.add(id, title, 'page'); if (body.template === true) this.set(row.id, { template: true }); this.setValues(row.id, this.columnsOf(id), values, { isNew: true }); });
          const { rows, related } = this.readRows(id, [row.id]);
          return { row: rows[0], related };
        }
        if (part === 'views') {
          const type = VIEW_TYPES.find((known) => known === body.type) ?? fail(400, t('That kind of view does not exist.'));
          const view = newId();
          const name = clean(body.name, t('Name'), 100, 1);
          this.write(() => this.views.set(view, { id: view, databaseId: id, position: (this.viewsOf(id).at(-1)?.position ?? 0) + 1, name, type, config: cleanConfig(body.config) }));
          return { id: view };
        }
        const type = COLUMN_TYPES.find((known) => known === body.type) ?? fail(400, t('Choose what the column holds.'));
        const name = clean(body.name, t('Name'), 100, 1);
        if (type !== 'reference') { let column = ''; this.write(() => { column = this.addColumn(id, { name, type }); }); return { id: column }; }
        const targetId = String(body.targetId);
        if (!this.has(targetId)) fail(400, t('Databases can only refer to each other when both are in the same space.'));
        this.database(targetId);
        const relationId = newId();
        let column = '';
        this.write(() => {
          column = this.addColumn(id, { name, type, targetId, relationId, side: 'a' });
          this.addColumn(targetId, { name: clean(body.backName ?? database.title, t('Name'), 500).slice(0, 100) || t('Related'), type, targetId: id, relationId, side: 'b' });
        });
        return { id: column };
      }
      case 'GET rows': return mine ? { changes: this.changesOf(id) } : PASS;
      case 'PATCH rows': {
        if (!mine) return PASS;
        const parent = this.live(this.need(id).parentId);
        if (parent?.kind !== 'database') return fail(409, t('This page is no longer in a database.'));
        this.write(() => this.setValues(id, this.columnsOf(parent.id), body.values));
        return undefined;
      }
      case 'POST changes': return this.changes.has(id) ? this.undo(id) : PASS;
      case 'PATCH columns': return this.columns.has(id) ? this.changeColumn(id, body) : PASS;
      case 'DELETE columns': {
        if (!this.columns.has(id)) return PASS;
        const ends = this.ends(id, false);
        this.write(() => ends.forEach((end) => this.columns.set(end.id, { ...end, deletedAt: now() })));
        return undefined;
      }
      case 'POST deleted-columns': {
        if (!this.columns.has(id)) return PASS;
        const ends = this.ends(id, true);
        if (ends.some((end) => this.columnsOf(end.databaseId).length >= MAX_COLUMNS)) fail(400, t('A database can have at most {max_columns} columns.', { max_columns: MAX_COLUMNS }));
        this.write(() => { for (const end of ends) this.columns.set(end.id, { ...end, deletedAt: null, convertedTo: null, name: freeName(end.name, this.columnsOf(end.databaseId)) }); });
        return undefined;
      }
      case 'DELETE deleted-columns': {
        if (!this.columns.has(id)) return PASS;
        const ends = this.ends(id, true);
        this.write(() => {
          for (const end of ends) {
            this.columns.delete(end.id);
            for (const page of this.pages.values()) if (page.has(`c:${end.id}`)) page.delete(`c:${end.id}`);
            for (const [change, { columnId }] of [...this.changes]) if (columnId === end.id) this.changes.delete(change);
            if (end.relationId) for (const key of [...this.links.keys()]) if (key.startsWith(`${end.relationId}|`)) this.links.delete(key);
          }
        });
        return undefined;
      }
      case 'PATCH views': {
        const view = this.views.get(id);
        if (!view) return PASS;
        const name = body.name === undefined ? view.name : clean(body.name, t('Name'), 100, 1);
        this.write(() => this.views.set(id, { ...view, name, config: cleanConfig({ ...view.config, ...(body.config as object | undefined) }) }));
        return undefined;
      }
      case 'DELETE views': {
        const view = this.views.get(id);
        if (!view) return PASS;
        if (this.viewsOf(view.databaseId).length === 1) fail(400, t('A database needs at least one view.'));
        this.write(() => this.views.delete(id));
        return undefined;
      }
      default: return PASS;
    }
  }
}
