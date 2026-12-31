// What is kept on this device for working without a connection. Copies of pages, what was written on them, and changes that
// wait to be sent. Files are in a cache of their own, because the service worker (web/sw.js) answers for them.
import * as Y from 'yjs';
import type { DatabaseData } from '../../../shared/database.ts';
import type { Page, PageSummary } from '../api.ts';
import type { Change } from './changes.ts';

/** The text of a page as the server had it. */
export type Copy = { id: string; at: string; state: Uint8Array };
/** What someone wrote on a page offline. `base` is what it started from. Tabs that write on the same one share it. */
export type Draft = {
  key: string; id: string; user: string; title: string;
  base: Uint8Array; mine: Uint8Array;
  /** Letters that were on their way when the connection broke off. Nobody knows which of them arrived. */
  sent: Uint8Array[];
  /** When the server last had the same. */
  since: string;
};
export type Waiting = Change & { n: number; user: string };
/** Documents of Personal, as encrypted as on the server, and what was written in them here. */
type Sealed = { key: string; entries: { seq: number; data: string }[] };
export type SealedWaiting = { n: number; user: string; space: string; body: unknown };
type Stores = { copies: Copy; drafts: Draft; changes: Waiting; sealed: Sealed; sealedWaiting: SealedWaiting; answers: { url: string; value: unknown }; meta: { name: string; value: unknown } };
const KEYS = { copies: 'id', drafts: 'key', changes: 'n', sealed: 'key', sealedWaiting: 'n', answers: 'url', meta: 'name' } as const;

const NAME = 'noteit-offline';
export const FILES = 'noteit-files';

let opening: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => { for (const [store, keyPath] of Object.entries(KEYS)) request.result.createObjectStore(store, { keyPath, autoIncrement: keyPath === 'n' }); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); opening = undefined; };
      resolve(request.result);
    };
  });
  opening.catch(() => { opening = undefined; });
  return opening;
}

/** Runs something on one store. It is done once everything is on the disk. */
async function use<K extends keyof Stores, T>(name: K, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const database = await open();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(name, mode);
    const request = run(transaction.objectStore(name));
    transaction.oncomplete = () => resolve(request?.result as T);
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });
}

export const read = <K extends keyof Stores>(name: K, key: IDBValidKey) => use<K, Stores[K] | undefined>(name, 'readonly', (store) => store.get(key));
export const readAll = <K extends keyof Stores>(name: K) => use<K, Stores[K][]>(name, 'readonly', (store) => store.getAll());
export const keysOf = (name: keyof Stores) => use<keyof Stores, IDBValidKey[]>(name, 'readonly', (store) => store.getAllKeys());
export const put = <K extends keyof Stores>(name: K, value: Stores[K]) => use(name, 'readwrite', (store) => store.put(value));
export const add = <K extends 'changes' | 'sealedWaiting'>(name: K, value: Omit<Stores[K], 'n'>) => use<K, IDBValidKey>(name, 'readwrite', (store) => store.add(value)) as Promise<number>;
export const remove = (name: keyof Stores, keys: IDBValidKey[]) => use<keyof Stores, void>(name, 'readwrite', (store) => { for (const key of keys) store.delete(key); });

/** Reads one thing and writes what becomes of it, with nobody in between, also not another tab. Null deletes it. */
export async function change<K extends keyof Stores>(name: K, key: IDBValidKey, run: (now: Stores[K] | undefined) => Stores[K] | null | undefined): Promise<void> {
  await use<K, void>(name, 'readwrite', (store) => {
    const request = store.get(key);
    request.onsuccess = () => {
      const next = run(request.result);
      if (next === null) store.delete(key); else if (next) store.put(next);
    };
  });
}

export const meta = async <T>(name: string): Promise<T | undefined> => (await read('meta', name))?.value as T | undefined;
export const setMeta = (name: string, value: unknown) => put('meta', { name, value });

/** Adds what this tab has to what other tabs wrote on the same draft. */
export const saveDraft = (draft: Draft) => change('drafts', draft.key, (now) => ({ ...draft, base: now?.base ?? draft.base, sent: now?.sent ?? draft.sent, mine: now ? Y.mergeUpdates([now.mine, draft.mine]) : draft.mine }));

/**
 * The server has this much of a draft now. What was written after that starts from there.
 * Returns whether there is something left.
 */
export async function settleDraft(key: string, used: Uint8Array): Promise<boolean> {
  let left = false;
  await change('drafts', key, (now) => {
    if (!now) return undefined;
    left = now.mine.length !== used.length || now.mine.some((byte, at) => byte !== used[at]);
    return left ? { ...now, base: used, sent: [], since: new Date().toISOString() } : null;
  });
  return left;
}

// --- Answers of the server, by their address ---

export const readAnswer = async <T>(url: string): Promise<T | undefined> => (await read('answers', url))?.value as T | undefined;
export const saveAnswer = (url: string, value: unknown) => put('answers', { url, value });
export const urls = { page: (id: string) => `/api/pages/${id}`, database: (id: string) => `/api/databases/${id}`, summary: (id: string) => `summary/${id}` };
export type Kept = { summary: PageSummary; page: Page; database: DatabaseData };

/** Takes everything off this device, except what was not sent yet. With `all`, that too. */
export async function wipe({ all = false } = {}): Promise<void> {
  const keep = all ? [] : ['drafts', 'changes', 'sealedWaiting'];
  for (const name of Object.keys(KEYS) as (keyof Stores)[]) if (!keep.includes(name)) await use(name, 'readwrite', (store) => { store.clear(); });
  if (typeof caches === 'undefined') return;
  if (all) { await caches.delete(FILES); return; }
  const cache = await caches.open(FILES);
  const unsent = await unsentFiles();
  for (const request of await cache.keys()) if (!unsent.has(fileOf(request)) && !(await cache.match(request))?.headers.has(REFUSED)) await cache.delete(request);
}

// --- Files that are only on this device ---

/** On a file that the server did not take. It stays until someone saved it or let it go, because it is nowhere else. */
export const REFUSED = 'x-noteit-refused';
export const fileOf = (request: Request): string => new URL(request.url).pathname.split('/')[2];
export const idOfUpload = (url: string): string => new URLSearchParams(url.split('?')[1]).get('id')!;
/** The files that wait to be sent, whoever added them. */
export const unsentFiles = async (): Promise<Set<string>> => new Set((await readAll('changes')).filter((one) => one.kind === 'file').map((one) => idOfUpload(one.url)));
