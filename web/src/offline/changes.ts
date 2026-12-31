// Changes that wait to be sent: what each of them does, and how the app looks while they wait. Nothing here talks to the server.
import type { DatabaseData, Related, Row, Value, Values } from '../../../shared/database.ts';
import type { Page, PageSummary } from '../api.ts';

export type Kind = 'make-page' | 'make-row' | 'file' | 'cell' | 'title' | 'icon' | 'look' | 'move' | 'trash' | 'comment' | 'reply' | 'read';
export type Change = {
  kind: Kind; method: string; url: string; body: Record<string, unknown>;
  /** What was there before, for the server to compare with. */
  was?: Record<string, unknown>;
  /** What to call it, if someone has to decide about it. */
  about?: Record<string, unknown>;
  /** The page it is about. For a new row, the database. */
  pageId: string;
  at: string;
};
/** What someone who was not online meanwhile last saw. */
export type Was = Record<string, unknown>;

const ID = '([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})';
const match = (pattern: string, url: string) => new RegExp(`^${pattern.replaceAll(':id', ID)}$`).exec(url)?.[1];

/**
 * Gives everything that a request makes its id, if the request is one that can wait. The first try and all later ones have
 * the same, so when only the answer got lost, the server knows that it did this already.
 */
export function named(method: string, url: string, body: unknown): { url: string; body: unknown } {
  const change = describe(method, url, body instanceof Blob ? {} : body);
  if (!change || !['make-page', 'make-row', 'comment', 'reply', 'file'].includes(change.kind)) return { url, body };
  return { url: change.url, body: change.kind === 'file' ? body : change.body };
}

/** What a request does, if it is one that can wait. Everything that is made has an id from here on. */
export function describe(method: string, url: string, body: unknown, was?: Was): Change | null {
  const [path, query] = url.split('?');
  const input = (body ?? {}) as Record<string, unknown>;
  const at = new Date().toISOString();
  const idOf = (name = 'id') => (input[name] as string | undefined) ?? crypto.randomUUID();
  const make = (kind: Kind, pageId: string, more: Partial<Change> = {}): Change => ({ kind, method, url, body: input, ...(was && { was }), pageId, at, ...more });
  // A new database gets its first columns and views from the server.
  if (method === 'POST' && path === '/api/pages' && input.kind !== 'database') { const id = idOf(); return make('make-page', id, { body: { ...input, id } }); }
  if (method === 'POST' && path === '/api/notifications/read') return make('read', '');
  if (method === 'POST' && path === '/api/files') {
    const params = new URLSearchParams(query);
    if (!params.has('id')) params.set('id', crypto.randomUUID());
    return make('file', params.get('page') ?? '', { url: `/api/files?${params}`, body: {} });
  }
  const id = (pattern: string) => match(pattern, path);
  let found: string | undefined;
  // A template is a copy of something, and only the server can make those.
  if (method === 'POST' && (found = id('/api/databases/:id/rows')) && !input.template) return make('make-row', found, { body: { ...input, id: idOf() } });
  if (method === 'POST' && (found = id('/api/pages/:id/move'))) return make('move', found);
  if (method === 'POST' && (found = id('/api/pages/:id/comments'))) return make('comment', found, { body: { ...input, id: idOf(), threadId: idOf('threadId') } });
  if (method === 'POST' && (found = id('/api/threads/:id/comments'))) return make('reply', found, { body: { ...input, id: idOf() } });
  if (method === 'PATCH' && (found = id('/api/rows/:id')) && Object.keys((input.values ?? {}) as object).length === 1) return make('cell', found);
  if (method === 'DELETE' && (found = id('/api/pages/:id'))) return make('trash', found);
  if (method === 'PATCH' && (found = id('/api/pages/:id'))) {
    const keys = Object.keys(input);
    if (keys.length === 1 && (keys[0] === 'title' || keys[0] === 'icon')) return make(keys[0], found);
    if (keys.every((key) => key === 'wide' || key === 'importSeen')) return make('look', found);
  }
  return null;
}

/** Two changes to the same thing are sent as one, which keeps what was there before the first. */
export function joined(first: Change, second: Change): Change | null {
  if (first.kind !== second.kind || first.pageId !== second.pageId) return null;
  if (first.kind === 'title' || first.kind === 'icon') return { ...second, was: first.was };
  if (first.kind === 'cell' && Object.keys(first.body.values as object)[0] === Object.keys(second.body.values as object)[0]) return { ...second, was: first.was };
  return null;
}

/** What the server would have answered. */
export function answerTo(change: Change, find: (id: string) => PageSummary | undefined): unknown {
  const { kind, body } = change;
  if (kind === 'make-page') return { page: summaryOf(change, find) };
  if (kind === 'make-row') return { row: rowOf(change), related: {} };
  if (kind === 'file') { const params = new URL(change.url, 'http://local').searchParams; return { url: `/files/${params.get('id')}/${encodeURIComponent(params.get('name')!)}`, name: params.get('name'), size: 0 }; }
  if (kind === 'comment') return { id: body.threadId, unreached: [] };
  if (kind === 'reply') return { unreached: [] };
  return {};
}

function summaryOf({ body }: Change, find: (id: string) => PageSummary | undefined): PageSummary {
  const parent = typeof body.parentId === 'string' ? find(body.parentId) : undefined;
  return {
    id: body.id as string, parentId: (body.parentId as string | null) ?? null, title: (body.title as string) ?? '', icon: '', level: 'edit', restricted: false, landed: null, wide: false, template: false,
    space: parent?.space ?? (body.space as PageSummary['space']) ?? 'workspace', kind: (body.kind as PageSummary['kind']) ?? 'page',
  };
}
const cleanValues = (values: Record<string, Value | null>): Values => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null && !(Array.isArray(value) && value.length === 0))) as Values;
const rowOf = ({ body }: Change): Row => ({ id: body.id as string, title: (body.title as string) ?? '', icon: '', level: 'edit', values: cleanValues((body.values ?? {}) as Values) });

/** Puts something in front of `before`, or at the end of those it belongs with. */
function moveTo<T extends { id: string }>(list: T[], item: T, before: unknown): T[] {
  const rest = list.filter((other) => other.id !== item.id);
  const at = rest.findIndex((other) => other.id === before);
  rest.splice(at === -1 ? rest.length : at, 0, item);
  return rest;
}

/** One page as it is with the changes that wait. Null when one of them deletes it. */
export function pageWith<T extends { id: string; title: string; icon: string }>(page: T, changes: Change[]): T | null {
  let now: T | null = page;
  for (const { kind, pageId, body } of changes) {
    if (pageId !== page.id || !now) continue;
    if (kind === 'title' || kind === 'icon' || (kind === 'look' && 'wide' in body)) now = { ...now, ...body };
    else if (kind === 'trash') now = null;
    else if (kind === 'move' && 'parentId' in now) now = { ...now, parentId: body.parentId };
  }
  return now;
}

/** The pages in the tree. New rows are not in it, because databases show those themselves. */
export function treeWith(pages: PageSummary[], changes: Change[]): PageSummary[] {
  let list = pages;
  const find = (id: string) => list.find((page) => page.id === id);
  for (const change of changes) {
    const { kind, pageId, body } = change;
    if (kind === 'make-page') { if (!find(body.id as string) && body.kind !== 'synced' && (!body.parentId || find(body.parentId as string))) list = [...list, summaryOf(change, find)]; continue; }
    const page = find(pageId);
    if (!page) continue;
    if (kind === 'trash') {
      const gone = new Set([pageId]);
      for (let grew = true; grew;) { grew = false; for (const other of list) if (other.parentId && gone.has(other.parentId) && !gone.has(other.id)) { gone.add(other.id); grew = true; } }
      list = list.filter((other) => !gone.has(other.id));
    } else if (kind === 'move') {
      const parent = typeof body.parentId === 'string' ? find(body.parentId) : undefined;
      list = moveTo(list, { ...page, parentId: (body.parentId as string | null) ?? null, space: parent?.space ?? (body.space as PageSummary['space']) ?? page.space }, body.before);
    } else { const next = pageWith(page, [change])!; list = list.map((other) => (other.id === pageId ? next : other)); }
  }
  return list;
}

export function databaseWith(id: string, data: DatabaseData, changes: Change[], find: (id: string) => PageSummary | undefined): DatabaseData {
  let { rows } = data;
  const related: Related = { ...data.related };
  for (const change of changes) {
    const { kind, pageId, body } = change;
    if (kind === 'make-row' && pageId === id) { if (!rows.some((row) => row.id === body.id)) rows = [...rows, rowOf(change)]; }
    else if (kind === 'cell') {
      const [[column, value]] = Object.entries(body.values as Record<string, Value | null>);
      rows = rows.map((row) => (row.id === pageId ? { ...row, values: cleanValues({ ...row.values, [column]: value }) } : row));
    } else if (kind === 'title' || kind === 'icon') rows = rows.map((row) => (row.id === pageId ? { ...row, ...body } : row));
    else if (kind === 'trash') rows = rows.filter((row) => row.id !== pageId);
    else if (kind === 'move') { const row = rows.find((one) => one.id === pageId); if (row) rows = body.parentId === id ? moveTo(rows, row, body.before) : rows.filter((one) => one !== row); }
  }
  // A page that was put in a reference offline is known by its title in the tree or in its own database.
  for (const row of rows) for (const value of Object.values(row.values)) if (Array.isArray(value)) for (const one of value) if (typeof one === 'string' && !related[one]) { const page = find(one); if (page) related[one] = { title: page.title, icon: page.icon }; }
  return { ...data, rows, related };
}

/** What there is to say about a page that only this device knows. */
export function pageOf(change: Change, me: { id: string; name: string }): Page {
  return {
    id: change.body.id as string, kind: 'page', title: (change.body.title as string) ?? '', icon: '', content: null, trashRoot: null,
    createdAt: change.at, createdBy: me.name, createdById: me.id, updatedAt: change.at, updatedBy: me.name, updatedById: me.id, canManage: false,
  };
}

type Thread = { id: string; anchor: unknown; quote: string; resolvedAt: null; resolvedBy: null; comments: { id: string; authorId: string; author: string; body: string; createdAt: string; editedAt: null }[] };
export function commentsWith<T extends { threads: { id: string; comments: object[] }[] }>(pageId: string, data: T, changes: Change[], me: { id: string; name: string }): T {
  let { threads } = data;
  for (const { kind, pageId: on, body, at } of changes) {
    const comment = () => ({ id: body.id as string, authorId: me.id, author: me.name, body: body.body as string, createdAt: at, editedAt: null });
    if (kind === 'comment' && on === pageId && !threads.some((thread) => thread.id === body.threadId)) threads = [...threads, { id: body.threadId as string, anchor: body.anchor ?? null, quote: (body.quote as string) ?? '', resolvedAt: null, resolvedBy: null, comments: [comment()] } as Thread];
    else if (kind === 'reply') threads = threads.map((thread) => (thread.id === on && !thread.comments.some((one) => (one as { id: string }).id === body.id) ? { ...thread, comments: [...thread.comments, comment()] } : thread));
  }
  return { ...data, threads };
}
