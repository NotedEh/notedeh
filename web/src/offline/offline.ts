// Working without a connection. Answers what the app asks from what is kept on this device, keeps changes until they can be
// sent, and sends them once there is a connection. Texts are in text.ts, what takes a decision goes to reviews.tsx.
import { useSyncExternalStore } from 'react';
import { codeOf } from '../../../shared/address.ts';
import type { DatabaseData, Related, Row } from '../../../shared/database.ts';
import { api, ApiError, serverTime, setOffline, type Page, type PageSummary, type User } from '../api.ts';
import { answerTo, commentsWith, databaseWith, describe, joined, named, pageOf, pageWith, treeWith, type Change, type Was } from './changes.ts';
import { add, change, fileOf, FILES, idOfUpload, keysOf, meta, put, read, readAll, readAnswer, REFUSED, remove, saveAnswer, setMeta, unsentFiles, urls, wipe, type Draft, type Waiting } from './store.ts';
import { t } from '../i18n.ts';

/** Without a connection for longer than this, the copies go away. By then, someone may no longer be allowed to have them. */
export const KEEP_DAYS = 14;
const RECENT = 50;
const DAY = 24 * 60 * 60_000;
const RETRY_MS = 5000;
const COPY_AGAIN_MS = 10 * 60_000;
/** Files larger than this are not copied, and no more than this altogether. */
const MAX_FILE = 50 * 1024 * 1024;
const MAX_FILES = 1024 * 1024 * 1024;

export type ReviewKind = 'text' | 'cell' | 'title' | 'move' | 'trash' | 'refused' | 'merged';
export type Review = { id: string; kind: ReviewKind; pageId: string; data: Record<string, unknown>; since: string; createdAt: string; title: string | null; icon: string | null; level: 'edit' | 'view' | null; trashed: boolean; /** Who else wrote on the page meanwhile. */ others: string[] };
export type NewReview = Pick<Review, 'id' | 'kind' | 'pageId' | 'data' | 'since'>;

type State = {
  /** Whether this browser can keep copies, and this person may. */
  on: boolean;
  kept: string[];
  /** Pages that can be opened without a connection, and when that copy was made. */
  copies: Map<string, string>;
  waiting: Waiting[];
  /** Pages with text that was not sent yet. */
  drafts: Map<string, string>;
  /** Pieces of Personal that were not sent yet. */
  sealed: number;
  reviews: Review[];
  busy: '' | 'sending' | 'copying';
  copiedAt: string | null;
  /** Why something cannot be sent although there is a connection. It stays on this device, and is tried again. */
  stuck: string | null;
  /** What belongs on this device and is not all here: it has no room for the rest, or the connection broke off meanwhile. */
  partly: Partly | null;
};
export type Partly = 'room' | 'later';
const START: State = { on: false, kept: [], copies: new Map(), waiting: [], drafts: new Map(), sealed: 0, reviews: [], busy: '', copiedAt: null, stuck: null, partly: null };
let state = START;
let me: User | null = null;
const listeners = new Set<() => void>();
const set = (change: Partial<State>) => { state = { ...state, ...change }; listeners.forEach((listener) => listener()); };
export const useOffline = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => state);
export const getOffline = () => state;
export const unsent = ({ waiting, drafts, sealed }: State = state): number => waiting.filter((one) => one.kind !== 'read').length + drafts.size + (sealed > 0 ? 1 : 0);

/** Hears that everything that waited was sent, and what is on screen has to be asked for again. */
const sentListeners = new Set<() => void>();
export const onSent = (listener: () => void): (() => void) => { sentListeners.add(listener); return () => { sentListeners.delete(listener); }; };

/** Other tabs of this browser. */
const tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('noteit-offline');
export type TabNews = { sent: true } | { kept: true } | { draft: string; id: string; update: Uint8Array } | { settled: string; used: Uint8Array; how: 'same' | 'merged' | 'gone' } | { waiting: true };
export const tell = (news: TabNews) => tabs?.postMessage(news);
const newsListeners = new Set<(news: TabNews) => void>();
export const onTabNews = (listener: (news: TabNews) => void): (() => void) => { newsListeners.add(listener); return () => { newsListeners.delete(listener); }; };
if (tabs) tabs.onmessage = ({ data }: MessageEvent<TabNews>) => {
  if ('sent' in data) { void loadWaiting().then(() => { sentListeners.forEach((listener) => listener()); void loadReviews(); }); return; }
  if ('waiting' in data || 'kept' in data) { void loadWaiting(); return; }
  newsListeners.forEach((listener) => listener(data));
};

// --- Starting and stopping ---

/** Browsers only give a page these over https, or on the computer itself. */
export const canKeep = (): boolean => typeof window !== 'undefined' && window.isSecureContext && typeof indexedDB !== 'undefined' && 'serviceWorker' in navigator && typeof caches !== 'undefined' && 'locks' in navigator;

export const refreshSealed = async () => { set({ sealed: (await readAll('sealedWaiting')).filter((one) => one.user === me?.id).length }); };
const loadWaiting = async () => {
  await refreshSealed();
  const [waiting, drafts, kept, copies] = await Promise.all([readAll('changes'), readAll('drafts'), meta<string[]>('kept'), meta<Record<string, string>>('copies')]);
  set({ waiting: waiting.filter((one) => one.user === me?.id), drafts: new Map(drafts.filter((one) => one.user === me?.id).map((one) => [one.id, one.title])), kept: kept ?? [], copies: new Map(Object.entries(copies ?? {})), copiedAt: await meta<string>('copied') ?? null, partly: await meta<Partly | null>('partly') ?? null });
};
export const refreshDrafts = async () => { const drafts = await readAll('drafts'); set({ drafts: new Map(drafts.filter((one) => one.user === me?.id).map((one) => [one.id, one.title])) }); tell({ waiting: true }); };

/** Called when someone is signed in. Copies of someone else go away, and what that person did not send yet waits until they are back. */
export async function start(user: User): Promise<void> {
  me = user;
  if (!canKeep()) return;
  try {
    const before = await meta<string>('user');
    if (before && before !== user.id) await wipe();
    if (!user.can.includes('offline')) {
      if (before) await wipe();
      await loadWaiting();
      void navigator.serviceWorker.getRegistration().then((worker) => worker?.unregister());
      set({ on: false });
      return;
    }
    if (before !== user.id) await setMeta('user', user.id);
    await loadWaiting();
    if (!online) contact = await meta<number>('contact') ?? contact;
    set({ on: true });
    void navigator.serviceWorker.register('/sw.js').catch(() => { /* then only what is open keeps working */ });
    // Asks the browser not to throw the copies away when the disk is full.
    void navigator.storage?.persist?.().catch(() => {});
    if (online) setOnline(true);
  } catch { /* A private window, or a browser that forbids it. Everything works as long as there is a connection. */ }
}
export const stop = () => { me = null; state = { ...START }; listeners.forEach((listener) => listener()); };

/** Someone signed out, or their session ended. What was not sent yet stays, unless they agreed to lose it. */
export async function forget({ all = false } = {}): Promise<void> {
  if (!canKeep()) return;
  if (!all && !(await meta<string>('user').catch(() => undefined))) return;
  await wipe({ all }).catch(() => {});
  if (all) { const worker = await navigator.serviceWorker.getRegistration().catch(() => undefined); await worker?.unregister(); }
}

// --- Reading ---

const isOld = async () => { const contact = await meta<number>('contact'); return contact !== undefined && Date.now() - contact > KEEP_DAYS * DAY; };

const known = async (): Promise<PageSummary[]> => {
  const tree = await readAnswer<{ pages: PageSummary[] }>('/api/pages');
  const others = (await readAll('answers')).filter((answer) => answer.url.startsWith('summary/')).map((answer) => answer.value as PageSummary);
  const all = new Map([...others, ...(tree?.pages ?? [])].map((page) => [page.id, page]));
  for (const page of treeWith([...all.values()], state.waiting)) all.set(page.id, page);
  for (const { kind, pageId, body } of state.waiting) {
    const row = kind === 'make-row' && !all.has(body.id as string) && all.get(pageId);
    if (row) all.set(body.id as string, { ...row, id: body.id as string, parentId: pageId, title: body.title as string, icon: '', kind: 'page', level: 'edit', restricted: false, template: false, landed: null });
  }
  return [...all.values()].flatMap((page) => pageWith(page, state.waiting) ?? []);
};
let lastKnown: PageSummary[] = [];
const find = (id: string) => lastKnown.find((page) => page.id === id);

/** What the server answered, with the changes that it does not know yet. */
async function withWaiting(url: string, value: unknown): Promise<unknown> {
  const { waiting } = state;
  if (waiting.length === 0 || !me) return value;
  const [path] = url.split('?');
  if (path === '/api/pages') return { pages: treeWith((value as { pages: PageSummary[] }).pages, waiting) };
  if (path === '/api/lookup') return { pages: (value as { pages: PageSummary[] }).pages.flatMap((page) => pageWith(page, waiting) ?? []) };
  const [, kind, id, part] = /^\/api\/(pages|databases)\/([0-9a-f-]{36})(?:\/(\w+))?$/.exec(path) ?? [];
  if (kind === 'pages' && !part) { const { page } = value as { page: Page }; return { page: pageWith(page, waiting) ?? page }; }
  if (kind === 'pages' && part === 'comments') return commentsWith(id, value as { threads: { id: string; comments: object[] }[] }, waiting, me);
  if (kind === 'databases' && (!part || part === 'rows')) {
    if (waiting.some((one) => one.kind === 'cell' && JSON.stringify(one.body).includes('["'))) lastKnown = await known();
    const data = databaseWith(id, { level: 'edit', columns: [], views: [], ...(value as { rows: Row[]; related: Related }) } as DatabaseData, waiting, find);
    return part ? { rows: data.rows, related: data.related } : data;
  }
  return value;
}

/** Answers from what is on this device. */
async function answer(url: string): Promise<unknown> {
  if (await isOld()) { await wipe(); return undefined; }
  const [path, query] = url.split('?');
  const params = new URLSearchParams(query);
  const exact = await readAnswer(url);
  if (exact !== undefined) return exact;
  if (!me) return undefined;
  const makes = (id: string) => state.waiting.find((one) => (one.kind === 'make-page' || one.kind === 'make-row') && one.body.id === id);
  if (path === '/api/lookup') {
    const all = new Map((await known()).map((page) => [page.id, page]));
    const found = new Map<string, PageSummary>();
    for (const id of params.get('ids')!.split(',')) for (let page = all.get(id); page && !found.has(page.id); page = page.parentId ? all.get(page.parentId) : undefined) found.set(page.id, page);
    // A page that this device knows nothing about can well be there, so nothing is said about it.
    if (found.size === 0) return undefined;
    return { pages: [...found.values()] };
  }
  if (path === '/api/find' || path === '/api/search') {
    const words = (params.get('q') ?? '').toLowerCase().trim();
    const inside = params.get('in');
    const all = await known();
    const titles = new Map(all.map((page) => [page.id, page.title]));
    const pages = all.filter((page) => page.kind !== 'synced' && page.title.toLowerCase().includes(words) && (!inside || page.parentId === inside)).slice(0, 20)
      .map(({ id, title, icon, kind, parentId }) => ({ id, title, icon, kind, parentTitle: parentId ? titles.get(parentId) ?? null : null, excerpt: null }));
    return path === '/api/find' ? { pages } : { results: words ? pages : [] };
  }
  const [, code] = /^\/api\/addresses\/(\w+)$/.exec(path) ?? [];
  if (code) { const page = (await known()).find((one) => codeOf(one.id) === code); return page && { id: page.id }; }
  const [, kind, id, part] = /^\/api\/(pages|databases)\/([0-9a-f-]{36})(?:\/(\w+))?$/.exec(path) ?? [];
  if (kind === 'pages' && !part) {
    const made = makes(id);
    if (made) return { page: pageOf(made, me) };
    const page = await readAnswer<PageSummary>(urls.summary(id));
    return page && { page: { ...pageOf({ kind: 'make-page', method: '', url: '', body: page, pageId: id, at: new Date().toISOString() }, { id: '', name: '' }), kind: page.kind, createdBy: null, updatedBy: null } };
  }
  if (kind === 'pages' && part === 'comments') return { threads: [], canManage: false };
  if (kind === 'databases' && part === 'rows') {
    const all = await readAnswer<DatabaseData>(urls.database(id));
    const ids = params.get('ids')!.split(',');
    return all && { rows: all.rows.filter((row) => ids.includes(row.id)), related: all.related };
  }
  return undefined;
}

const ALWAYS = ['/api/me', '/api/pages', '/api/members', '/api/notifications', '/api/vaults'];
/** Keeps an answer for when there is no connection. */
async function heard(url: string, value: unknown): Promise<void> {
  const [path] = url.split('?');
  if (path === '/api/me') {
    const { user } = value as { user?: User | null };
    // Only when the server says so: this deletes the copies.
    if (user === null) { await forget(); return; }
    if (user?.id !== await meta<string>('user')) return;
  }
  if (!state.on && path !== '/api/me') return;
  if (path === '/api/me' || path === '/api/pages') await setMeta('contact', Date.now());
  if (ALWAYS.includes(url)) { await saveAnswer(url, value); return; }
  if (path === '/api/lookup') { for (const page of (value as { pages: PageSummary[] }).pages) if (isHere(page.id) || state.copies.has(page.parentId ?? '')) await saveAnswer(urls.summary(page.id), page); return; }
  const [, , id, part] = /^\/api\/(pages|databases)\/([0-9a-f-]{36})(?:\/(\w+))?$/.exec(path) ?? [];
  if (!id || !isHere(id)) return;
  if (part === 'rows') {
    const asked = new Set(new URLSearchParams(url.split('?')[1]).get('ids')!.split(','));
    const { rows, related } = value as { rows: Row[]; related: Related };
    await change('answers', urls.database(id), (now) => {
      if (!now) return undefined;
      const data = now.value as DatabaseData;
      const fresh = new Map(rows.map((row) => [row.id, row]));
      const kept = data.rows.flatMap((row) => { const next = fresh.get(row.id); fresh.delete(row.id); return !asked.has(row.id) ? [row] : next ? [next] : []; });
      return { url: urls.database(id), value: { ...data, rows: [...kept, ...fresh.values()], related: { ...data.related, ...related } } };
    });
  } else if (!part || ['comments', 'backlinks', 'pictures'].includes(part)) await saveAnswer(part ? url : path, value);
}

let recent: string[] = [];
const isHere = (id: string) => recent.includes(id) || state.copies.has(id);
/** Someone looks at a page. The last ones are kept on the device. */
export function opened(id: string): void {
  if (!state.on || recent[0] === id) return;
  void (async () => {
    const list = await meta<string[]>('recent') ?? [];
    recent = [id, ...list.filter((other) => other !== id)].slice(0, RECENT);
    await setMeta('recent', recent);
    if (await readAnswer(urls.page(id)) !== undefined) return;
    // Opened here for the first time: without waiting for the next round, or it would be missing if the connection broke off soon.
    await new Promise((resolve) => { setTimeout(resolve, 1000); });
    await copying;
    if (recent.includes(id)) await copyPages({ now: true });
  })().catch(() => {});
}

/** The text of an open page, as the server has it. */
export async function saveCopy(id: string, bytes: Uint8Array): Promise<void> {
  if (!state.on || !isHere(id)) return;
  await put('copies', { id, at: new Date().toISOString(), state: bytes });
  if (!state.copies.has(id)) await noteCopies([id]);
}
async function noteCopies(added: string[], removed: string[] = []): Promise<void> {
  const copies = new Map(Object.entries(await meta<Record<string, string>>('copies') ?? {}));
  for (const id of added) copies.set(id, new Date().toISOString());
  for (const id of removed) copies.delete(id);
  await setMeta('copies', Object.fromEntries(copies));
  set({ copies });
}

// --- Writing ---

/** The same limits as the server sets, or a file with a script in it could run in NotedEh when someone opens it. */
const localHeaders = (type: string) => ({ 'content-type': type || 'application/octet-stream', 'x-content-type-options': 'nosniff', 'content-security-policy': type === 'application/pdf' ? "frame-ancestors 'self'" : "default-src 'none'; sandbox" });

type About = Record<string, unknown>;
/** Keeps a change until it can be sent, and answers as if it had been. Null when it is not one that can wait. */
async function write(method: string, url: string, body: unknown, { was, about }: { was?: Was; about?: About }): Promise<{ value: unknown } | null> {
  if (!state.on || !me) return null;
  const what = describe(method, url, body instanceof Blob ? {} : body, was);
  if (!what) return null;
  if (body instanceof Blob) await (await caches.open(FILES)).put(`/files/${idOfUpload(what.url)}`, new Response(body, { headers: localHeaders(body.type) }));
  lastKnown = await known();
  const entry = { ...what, ...(about && { about }), user: me.id };
  // The same thing again, unless the first is just being sent.
  const before = state.waiting.findLast((one) => !sending.has(one.n) && joined(one, what));
  let next: Waiting | undefined;
  // Another tab may have sent it by now. Then this is a new change, and starts from what that one left.
  if (before) await change('changes', before.n, (now) => { next = now && { ...entry, ...joined(now, what)!, n: now.n }; return next; });
  if (next) { const same = next; set({ waiting: state.waiting.map((one) => (one.n === same.n ? same : one)) }); } else {
    const n = await add('changes', entry);
    set({ waiting: [...state.waiting.filter((one) => one.n !== before?.n), { ...entry, n }] });
  }
  tell({ waiting: true });
  if (online) kick();
  return { value: answerTo(what, find) };
}

setOffline({
  read: async (url) => {
    try {
      const found = await answer(url);
      return found === undefined ? null : { value: await withWaiting(url, found) };
    } catch { return null; }
  },
  heard: (url, value) => { if (canKeep()) void heard(url, value).catch(() => { /* the disk is full */ }); return state.waiting.length > 0 ? withWaiting(url, value) : value; },
  write: (method, url, body, more) => write(method, url, body, more).catch(() => null),
  /** What waits goes first, or a later change would be overwritten by an earlier one. */
  waits: () => state.waiting.length > 0,
  // Without copies on this device nothing is tried again by itself. Browsers also only make ids over https.
  named: (method, url, body) => (state.on ? named(method, url, body) : { url, body }),
});

// --- Sending ---

let online = false;
const sending = new Set<number>();
let running: Promise<boolean> | null = null;
let again = false;
let retry: ReturnType<typeof setTimeout> | undefined;
export const isOnline = () => online;
/** When this device last had contact, by its own clock. */
let contact = Date.now();
/** The time up to which this person knew what others did. */
export const seenAt = () => serverTime(online ? Date.now() : contact);
/** The live connection is there or broke off. */
export function setOnline(now: boolean): void {
  if (online && !now) { contact = Date.now(); if (state.on) void setMeta('contact', contact).catch(() => {}); }
  online = now;
  clearTimeout(retry);
  if (!now) return;
  void send().then((sent) => { if (sent || state.stuck !== null) void copyPages(); });
}
const kick = () => { clearTimeout(retry); retry = setTimeout(() => { if (online) void send(); }, 200); };

/** Sends everything that waits. True once nothing is left. */
export function send(): Promise<boolean> {
  if (running) { again = true; return running; }
  running = (async () => {
    let done = false;
    do { again = false; done = await sendOnce(); } while (again && done);
    return done;
  })().finally(() => { running = null; });
  return running;
}

/**
 * The server has no room for one more thing to look at. What it is about stays on this device, and is tried again once in
 * a while: someone has to answer some of the others first. Everything else goes on.
 */
class Full extends Error {}
const STUCK_MS = 60_000;

/** Something that can be tried again later. Anything else is an answer. */
const isTemporary = (error: unknown) => !(error instanceof ApiError) || error.status === 0 || error.status === 401 || error.status === 429 || error.status >= 500;

async function sendOnce(): Promise<boolean> {
  if (!state.on || !me) return true;
  const user = me.id;
  let some = false;
  let stuck: string | null = null;
  const orStuck = async (run: Promise<void>) => { try { await run; some = true; } catch (error) { if (!(error instanceof Full) && isTemporary(error)) throw error; stuck = (error as Error).message; } };
  try {
    // One tab at a time. The others find nothing left.
    await navigator.locks.request('noteit-offline', async () => {
      await loadWaiting();
      if (state.waiting.length === 0 && state.drafts.size === 0) return;
      set({ busy: 'sending' });
      const makes = (one: Waiting) => one.kind === 'make-page' || one.kind === 'make-row' || one.kind === 'file';
      // New pages first, or there would be nothing to put their text on. Deleting comes last.
      for (const one of state.waiting.filter(makes)) await orStuck(sendChange(one.n));
      const drafts = (await readAll('drafts')).filter((draft) => draft.user === user);
      if (drafts.length > 0) { const { sendDraft } = await import('./text.ts'); for (const draft of drafts) await orStuck(sendDraft(draft)); }
      for (const one of state.waiting.filter((other) => !makes(other))) await orStuck(sendChange(one.n));
    });
  } catch (error) {
    if (!isTemporary(error)) console.error('Could not send what was written offline:', error);
    set({ busy: '' });
    sendLater(RETRY_MS);
    return false;
  }
  await loadWaiting();
  // Copying may have begun meanwhile, and says itself when it is done.
  set({ ...(state.busy === 'sending' && { busy: '' as const }), stuck });
  if (some) {
    sentListeners.forEach((listener) => listener());
    tell({ sent: true });
    void loadReviews();
  }
  if (stuck !== null) { sendLater(STUCK_MS); return false; }
  // Something that was changed again while it was on its way.
  if (state.waiting.length > 0) again = true;
  return true;
}
const sendLater = (ms: number) => { clearTimeout(retry); retry = setTimeout(() => { if (online) void send(); }, ms); };

/** Always the same id for the same thing, so that trying again after a broken connection does not ask twice. */
export async function idFor(...parts: unknown[]): Promise<string> {
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts))))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
export const ask = async ({ id, ...review }: NewReview): Promise<void> => {
  try { await api('PUT', `/api/reviews/${id}`, review, { direct: true }); } catch (error) {
    if (isTemporary(error)) throw error;
    throw new Full((error as ApiError).message);
  }
};

async function sendChange(n: number): Promise<void> {
  // From here on, this tab writes something new next to it instead of into it. As it is now, because it may have changed since the round began.
  sending.add(n);
  try {
    const one = await read('changes', n);
    const left = one && await sendAsItIs(one);
    set({ waiting: state.waiting.flatMap((other) => (other.n !== n ? [other] : left ? [left] : [])) });
  } finally { sending.delete(n); }
}

/** What someone makes of a thing, for the next change of it to be compared with. */
const leaves = ({ kind, body, was }: Waiting) => (kind === 'cell' ? { value: Object.values(body.values as object)[0] } : kind === 'title' || kind === 'icon' ? { [kind]: body[kind] } : was);

/** Says what is left to send of it. */
async function sendAsItIs(one: Waiting): Promise<Waiting | null> {
  const { kind, method, url, body, was, pageId, at } = one;
  const about = one.about ?? {};
  const review = async (as: ReviewKind, data: Record<string, unknown>) => ask({ id: await idFor(user(one), one.n, at), kind: as, pageId, since: at, data: { ...about, ...data } });
  const to = (path: string, payload: unknown) => api<{ clashes?: Record<string, { now: unknown; by: string | null }>; clash?: Record<string, unknown> }>(method, path, payload, { direct: true });
  try {
    if (kind === 'file') {
      const file = await (await caches.open(FILES)).match(`/files/${idOfUpload(url)}`);
      if (!file) throw new ApiError(410, t('This file is not on this device any more, so it could not be sent.'));
      await to(url, await file.blob());
    } else if (kind === 'cell') {
      const [[column, mine]] = Object.entries(body.values as Record<string, unknown>);
      const clash = (await to(url, { ...body, was: { [column]: was?.value ?? null } })).clashes?.[column];
      if (clash) await review('cell', { columnId: column, was: was?.value ?? null, mine, ...clash });
    } else if (kind === 'title' || kind === 'icon') {
      const clash = (await to(url, { ...body, was })).clashes?.[kind];
      if (clash) await review('title', { field: kind, was: was?.[kind], mine: body[kind], ...clash });
    } else if (kind === 'move') {
      const { clash } = await to(url, { ...body, ...(was && { was }) });
      if (clash) await review('move', { to: body, now: clash.title ?? null });
    } else if (kind === 'trash') {
      const { clash } = await to(`${url}?seen=${encodeURIComponent((was?.seen as string) ?? at)}`, undefined);
      if (clash) await review('trash', { by: clash.by });
    } else await to(url, body);
  } catch (error) {
    if (isTemporary(error)) throw error;
    const { message, status } = error as ApiError;
    if (kind === 'make-page' && body.parentId) {
      // The page it was made in is gone or closed. Nothing that was written may be lost, so it goes where nobody can refuse it.
      await api('POST', '/api/pages', { id: body.id, title: body.title, space: 'work', parentId: null }, { direct: true });
      await ask({ id: await idFor(user(one), one.n, at), kind: 'refused', pageId: body.id as string, since: at, data: { what: kind, message, title: body.title } });
    } else if (kind === 'trash' && status === 404) { /* somebody else did the same */ } else if (kind === 'file') {
      const kept = await keepRefused(idOfUpload(url));
      await review('refused', { what: kind, message, title: titleOf(pageId), name: new URLSearchParams(url.split('?')[1]).get('name'), ...(kept && { url: (answerTo(one, find) as { url: string }).url }) });
    } else if (kind !== 'read' && kind !== 'look') await review('refused', { what: kind, message, body, was });
  }
  // Another tab may have written into it meanwhile. That stays, and starts from what the server has now.
  let left: Waiting | null = null;
  await change('changes', one.n, (now) => { left = now && (now.at !== one.at || JSON.stringify(now.body) !== JSON.stringify(one.body)) ? { ...now, was: leaves(one) } : null; return left; });
  return left;
}
const titleOf = (id: string) => find(id)?.title ?? '';

/** The server did not take a file, so this device has the only one. Says whether it is here. */
async function keepRefused(id: string): Promise<boolean> {
  const cache = await caches.open(FILES);
  const file = await cache.match(`/files/${id}`);
  if (!file) return false;
  const headers = new Headers(file.headers);
  headers.set(REFUSED, '1');
  await cache.put(`/files/${id}`, new Response(await file.blob(), { headers }));
  return true;
}
export const refusedFile = async (address: string): Promise<Blob | undefined> => (await (await caches.open(FILES)).match(`/files/${address.split('/')[2]}`))?.blob();
export const dropRefused = async (address: string): Promise<void> => { await (await caches.open(FILES)).delete(`/files/${address.split('/')[2]}`); };
const user = (one: { user: string }) => one.user;

export async function loadReviews(): Promise<void> {
  try { set({ reviews: (await api<{ reviews: Review[] }>('GET', '/api/reviews', undefined, { direct: true })).reviews }); } catch { /* asked again after reconnecting */ }
}

// --- Copies ---

/** Marks a page to be kept with everything inside it, or takes the mark off. Says what is not here yet. */
export async function keep(id: string, on: boolean): Promise<Partly | null> {
  const kept = [...(await meta<string[]>('kept') ?? []).filter((other) => other !== id), ...(on ? [id] : [])];
  await setMeta('kept', kept);
  set({ kept });
  tell({ kept: true });
  await copyPages({ now: true });
  return state.partly;
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
/** Addresses are plain letters inside the text of a page, also in the form that the editor uses. */
const filesOf = (bytes: Uint8Array): string[] => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return [...text.matchAll(/\/files\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\//g)].map((match) => match[1]);
};

let copying: Promise<void> | null = null;
let nextCopy: Promise<void> | null = null;
const notePartly = async (partly: Partly | null) => { set({ partly }); await setMeta('partly', partly); };
/** Gets what belongs on this device and changed, and takes off what does not belong there any more. `partly` says how that went. */
export function copyPages({ now = false } = {}): Promise<void> {
  if (!state.on) return Promise.resolve();
  if (!online) return now ? notePartly('later').catch(() => {}) : Promise.resolve();
  // What is being copied can be from before someone marked another page.
  if (copying && now) { nextCopy ??= copying.then(() => { nextCopy = null; return copyPages({ now }); }); return nextCopy; }
  copying ??= navigator.locks.request('noteit-copies', async () => {
    const last = await meta<string>('copied');
    if (!now && last && Date.now() - Date.parse(last) < COPY_AGAIN_MS) return;
    set({ busy: state.busy || 'copying' });
    const kept = await meta<string[]>('kept') ?? [];
    recent = await meta<string[]>('recent') ?? [];
    type Planned = { id: string; kind: PageSummary['kind']; at: string; kept: boolean };
    const { pages, more } = await api<{ pages: Planned[]; more: boolean }>('POST', '/api/offline/plan', { kept, recent }, { direct: true });
    const seen = new Map(Object.entries(await meta<Record<string, string>>('seen') ?? {}));
    const wanted = new Set(pages.map((page) => page.id));
    const here = new Set((await keysOf('copies')) as string[]);
    const stale = pages.filter((page) => seen.get(page.id) !== page.at || (page.kind !== 'database' && !here.has(page.id)));
    // In the tree or not, a page has to be known by its name and place.
    for (let at = 0; at < pages.length; at += 100) {
      const { pages: found } = await api<{ pages: PageSummary[] }>('GET', `/api/lookup?ids=${pages.slice(at, at + 100).map((page) => page.id).join(',')}`, undefined, { direct: true });
      for (const page of found) await saveAnswer(urls.summary(page.id), page);
    }
    const texts = stale.filter((page) => page.kind !== 'database');
    for (let at = 0; at < texts.length; at += 20) {
      const answer = await api<{ pages: { id: string; state: string | null; content: unknown[] | null; at: string; page: Page }[] }>('GET', `/api/offline/pages?ids=${texts.slice(at, at + 20).map((page) => page.id).join(',')}`, undefined, { direct: true });
      for (const { id, state: text, content, at: changed, page } of answer.pages) {
        const bytes = text ? fromBase64(text) : (await import('../../../shared/content.ts')).blocksToUpdate(content ?? []);
        await put('copies', { id, at: changed, state: bytes });
        await saveAnswer(urls.page(id), { page });
        seen.set(id, changed);
      }
      await noteCopies(answer.pages.map((page) => page.id));
    }
    // What is in a row does not count as a change of its database, so those are always asked for.
    for (const { id, at } of pages.filter((page) => page.kind === 'database')) {
      const { database, page } = await api<{ database: DatabaseData; page: Page }>('GET', `/api/offline/databases/${id}`, undefined, { direct: true });
      await saveAnswer(urls.database(id), database);
      await saveAnswer(urls.page(id), { page });
      seen.set(id, at);
      await noteCopies([id]);
    }
    // Deleted, closed, or not opened for a while.
    const gone = [...new Set([...here, ...state.copies.keys()])].filter((id) => !wanted.has(id));
    await remove('copies', gone);
    const answers = (await keysOf('answers')) as string[];
    await remove('answers', answers.filter((url) => { const id = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/.exec(url)?.[0]; return id !== undefined && (url.startsWith('summary/') ? gone.includes(id) : !wanted.has(id)); }));
    await noteCopies([], gone);
    const files = await copyFiles();
    await alsoCopy();
    await setMeta('seen', Object.fromEntries([...seen].filter(([id]) => wanted.has(id))));
    await setMeta('copied', new Date().toISOString());
    set({ copiedAt: new Date().toISOString() });
    await notePartly(more ? 'room' : files);
    tell({ kept: true });
  }).catch(async (error) => {
    const full = error instanceof DOMException && error.name === 'QuotaExceededError';
    if (!isTemporary(error)) console.error('Could not copy pages to this device:', error);
    await notePartly(full ? 'room' : 'later').catch(() => {});
  }).finally(() => { copying = null; if (state.busy === 'copying') set({ busy: '' }); });
  return copying;
}

/** The pictures and files on the pages that are kept. Says what is missing. */
async function copyFiles(): Promise<Partly | null> {
  const cache = await caches.open(FILES);
  const wanted = new Set((await readAll('copies')).flatMap((copy) => filesOf(copy.state)));
  for (const answer of await readAll('answers')) if (answer.url.startsWith('/api/databases/')) for (const match of JSON.stringify(answer.value).matchAll(/\/files\/([0-9a-f-]{36})\//g)) wanted.add(match[1]);
  for (const draft of await readAll('drafts')) for (const id of filesOf(draft.mine)) wanted.add(id);
  for (const id of await unsentFiles()) wanted.add(id);
  const have = new Set<string>();
  for (const request of await cache.keys()) { const id = fileOf(request); if (wanted.has(id) || (await cache.match(request))?.headers.has(REFUSED)) have.add(id); else await cache.delete(request); }
  let missing: Partly | null = null;
  for (const id of wanted) {
    if (have.has(id)) continue;
    const { usage = 0, quota = Infinity } = await navigator.storage?.estimate?.() ?? {};
    if (usage > Math.min(MAX_FILES, quota * 0.6)) return 'room';
    const response = await fetch(`/files/${id}/file`).catch(() => null);
    if (!response) return 'later';
    // Whatever is in front of the server can answer too, and its page is not the file.
    const isFile = response.ok && response.headers.has('content-security-policy') && response.headers.has('content-disposition');
    const fits = Number(response.headers.get('content-length') ?? 0) <= MAX_FILE;
    if (isFile && fits) await cache.put(`/files/${id}`, response); else await response.body?.cancel();
    if (isFile && !fits) missing = 'room'; else if (!isFile && (response.ok || response.status >= 500)) missing ??= 'later';
  }
  return missing;
}

/** Hears that it is time to copy what is in Personal as well. */
let alsoCopy: () => Promise<unknown> = async () => {};
export const onCopy = (run: () => Promise<unknown>) => { alsoCopy = run; };

/** How much room the copies take, in bytes. */
export const roomUsed = async (): Promise<number> => (await navigator.storage?.estimate?.())?.usage ?? 0;
export const takeOff = async (): Promise<void> => { await wipe(); recent = []; if (me) { await setMeta('user', me.id); await loadWaiting(); } };
export const readDrafts = () => readAll('drafts');
export const readCopy = (id: string) => read('copies', id).then((copy) => copy?.state);
export const makesPage = (id: string): Change | undefined => state.waiting.find((one) => (one.kind === 'make-page' || one.kind === 'make-row') && one.body.id === id);
export type { Draft };
