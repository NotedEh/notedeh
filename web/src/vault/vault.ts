// Which Personal spaces this person has, which of them are open in this tab, and what connects them to the rest of the app.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { api, ApiError, setLocalApi } from '../api.ts';
import { getMembers, loadPages, refreshPages, getPages } from '../pages.ts';
import { makeKeys, openWith, relock, type Keys, type Opened } from './crypto.ts';
import type { Personal, Progress } from './model.ts';
import { onCopy } from '../offline/offline.ts';
import { dropSealed, knownUpTo, throughDevice } from '../offline/sealed.ts';
import { notifyError } from '../ui.tsx';
import { t } from '../i18n.ts';

/** `first` is the one that everyone starts with, and the only one that can be without encryption (`off`). `locked` means that this browser does not have the key, `closed` that nobody may read it. */
export type PersonalSpace = { id: string; name: string; first: boolean; status: 'loading' | 'off' | 'locked' | 'open' | 'closed'; keys: Keys | null; /** Pages in it that the server can read. */ plain: number; /** In bytes. */ used: number; /** An admin turned Personal off, so all that is left is to move or delete it. */ closed: boolean; sealedAs?: string; /** Waits for an admin to say whether they may read it again. */ asked: boolean; /** Until when they may. */ openUntil: string | null };
export type VaultState = { spaces: PersonalSpace[]; /** How many someone can have. */ max: number; /** How much each may hold. */ maxBytes: number; /** An admin is turning Personal off, or did. */ ends: { until: string; off: boolean } | null };
const START: VaultState = { spaces: [], max: 1, maxBytes: Infinity, ends: null };
let state = START;
let userId = '';
const models = new Map<string, Personal>();
/** Goes up with each unlock and lock of a space, so that answers to an earlier one are ignored. */
const rounds = new Map<string, number>();
const nextRound = (id: string) => { rounds.set(id, (rounds.get(id) ?? 0) + 1); return rounds.get(id)!; };
const listeners = new Set<() => void>();
const set = (change: Partial<VaultState>) => { state = { ...state, ...change }; listeners.forEach((listener) => listener()); };
const setSpace = (id: string, change: Partial<PersonalSpace>) => set({ spaces: state.spaces.map((space) => (space.id === id ? { ...space, ...change } : space)) });
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useVault = () => useSyncExternalStore(subscribe, () => state);
const spaceOf = (id: string) => state.spaces.find((space) => space.id === id);
/** What a page of Personal is in. Pages of the first space do not name it. */
export const personalSpace = (vault?: string): PersonalSpace | undefined => (vault ? spaceOf(vault) : state.spaces.find((space) => space.first));
/** Whether an encrypted space takes something new. */
export const mayFill = (vault?: string): boolean => { const space = personalSpace(vault); return space?.status === 'open' && !space.closed && !state.ends; };
export const modelOf = (spaceId: string): Personal | undefined => models.get(spaceId);
/** The open space that a page is in. */
export const holderOf = (pageId: string): Personal | undefined => [...models.values()].find((model) => model.has(pageId));

/** Browsers only encrypt on addresses that are safe themselves. */
export const canEncrypt = () => window.isSecureContext && Boolean(crypto.subtle);

// --- The key, for as long as this browser stays signed in. It can be used from here, but not be copied out. ---

const STORE = 'keys';
function database<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open('noteit-vault', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const request = run(opening.result.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => { resolve(request.result); opening.result.close(); };
      request.onerror = () => { reject(request.error); opening.result.close(); };
    };
  });
}
const remember = (id: string, key: CryptoKey) => database('readwrite', (store) => store.put(key, id)).catch(() => { /* then it is asked for again after a reload */ });
const forgetKeys = () => database('readwrite', (store) => store.clear()).catch(() => {});
const forgetKey = (id: string) => database('readwrite', (store) => store.delete(id)).catch(() => {});
const remembered = (id: string) => database<CryptoKey | undefined>('readonly', (store) => store.get(id)).catch(() => undefined);

/** Other tabs of this browser open and lock along. */
const tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('noteit-vault');
if (tabs) tabs.onmessage = ({ data }) => { if (data === 'open') { if (userId) void check(); } else for (const id of [...models.keys()]) if (data === 'locked' || data === id) close(id); };

// --- Opening and locking ---

/** Requests that go to the server, whatever is in Personal. */
const remote = async <T>(method: string, url: string, body?: unknown): Promise<T> => {
  const ask = (how: string, where: string, what?: unknown) => api<T>(how, where, what, how === 'GET' && !where.startsWith('/api/vaults') ? { past: true } : { direct: true });
  const space = spaceOf(/^\/api\/vaults\/([0-9a-f-]{36})\/entries/.exec(url)?.[1] ?? '');
  // Of a closed space that can only be read for some days, nothing stays on a device.
  if (space && !space.closed) return throughDevice<T>(space.id, method, url, body, userId, { used: space.used, max: state.maxBytes }, ask);
  if (method !== 'FILE') return ask(method, url, body);
  try { return await fetch(url) as T; } catch { throw new ApiError(0, t('NotedEh cannot be reached. Check your connection.')); }
};

/** Each open space answers for what is in it, and asks the next one for the rest. The server comes last. */
async function answer(method: string, url: string, body?: unknown): Promise<{ value: unknown } | null> {
  const open = [...models.values()];
  const from = async (start: number, how: string, where: string, what?: unknown): Promise<{ value: unknown } | null> => {
    for (let index = start; index < open.length; index++) {
      const found = await open[index].handle(how, where, what, async <T>(nextHow: string, nextWhere: string) => { const next = await from(index + 1, nextHow, nextWhere); return (next ? next.value : await remote(nextHow, nextWhere)) as T; });
      if (found) return found;
    }
    return null;
  };
  const place = (body ?? {}) as { parentId?: string | null; space?: string; vault?: string; before?: string | null };
  // What is meant for an encrypted space must not reach the server when that was locked a moment ago.
  if (place.vault && !models.has(place.vault)) throw new ApiError(409, t('Unlock {name} first.', { name: personalSpace(place.vault)?.name ?? t('that space') }));
  const moving = method === 'POST' && /^\/api\/pages\/([0-9a-f-]{36})\/move$/.exec(url)?.[1];
  if (moving) {
    const holder = holderOf(moving);
    const target = place.parentId ? holderOf(place.parentId) : place.space === 'personal' ? models.get(place.vault ?? userId) : undefined;
    if (holder && target && holder !== target) return { value: await target.bring(holder, moving, place.parentId ?? null, place.before ?? null) };
  }
  return from(0, method, url, body);
}

let telling: ReturnType<typeof setTimeout> | undefined;
/** Something in Personal changed: the tree, open databases and links follow. */
function changed(): void {
  telling ??= setTimeout(() => {
    telling = undefined;
    void loadPages().catch(() => {});
    refreshPages([...getPages().others.keys()].filter(holderOf));
    news.forEach((listener) => listener());
  }, 30);
}
const news = new Set<() => void>();
export const onPersonalChange = (listener: () => void) => { news.add(listener); return () => { news.delete(listener); }; };

async function open(id: string, key: CryptoKey): Promise<boolean> {
  const mine = nextRound(id);
  const [{ Personal }, { Sync }] = await Promise.all([import('./model.ts'), import('./sync.ts')]);
  const { sealedAs, closed } = spaceOf(id) ?? {};
  const next = new Personal(new Sync(remote, key, id, { sealedAs, mode: closed ? 'read' : 'edit' }), remote, () => new Map(getMembers().map((person) => [person.id, person.name])), id === userId);
  try { await next.ready; } catch (error) {
    next.sync.end();
    // A key from before someone started over. Anything else, such as no connection, is not the fault of the key.
    if (error instanceof ApiError) throw error;
    return false;
  }
  if (mine !== rounds.get(id)) { next.sync.end(); return false; }
  models.get(id)?.sync.end();
  models.set(id, next);
  next.sync.sized({ used: spaceOf(id)?.used ?? 0, max: state.maxBytes });
  next.ending = state.ends !== null;
  next.sync.onRefused = (message) => notifyError(new Error(message));
  next.onChange(changed);
  setLocalApi(answer);
  setSpace(id, { status: 'open' });
  await loadPages().catch(() => {});
  refreshPages([...getPages().others.keys()]);
  return true;
}

const shut = (space: Pick<PersonalSpace, 'closed' | 'openUntil'>) => space.closed && !space.openUntil;
function close(id: string): void {
  nextRound(id);
  models.get(id)?.sync.end();
  models.delete(id);
  if (models.size === 0) setLocalApi(null);
  for (const [file, { space, url }] of opened) if (space === id) { opened.delete(file); void url.then((address) => { if (address?.startsWith('blob:')) URL.revokeObjectURL(address); }, () => {}); }
  const space = spaceOf(id);
  setSpace(id, { status: !space?.keys ? 'off' : shut(space) ? 'closed' : 'locked' });
  if (userId) { void loadPages().catch(() => {}); refreshPages([...getPages().others.keys()]); }
}

type Answer = { vaults: (Pick<PersonalSpace, 'id' | 'name' | 'used' | 'closed' | 'sealedAs' | 'asked' | 'openUntil'> & { keys: Keys; seq: number })[]; ends: VaultState['ends']; first: boolean; plain: number; plainUsed: number; max: number; maxBytes: number };
/** Takes over what the server says about the spaces. */
async function read(): Promise<Answer> {
  const found = await api<Answer>('GET', '/api/vaults');
  if (!userId) return found;
  const spaces = found.vaults.map(({ seq: _seq, ...vault }): PersonalSpace => ({ ...vault, first: vault.id === userId, plain: vault.id === userId ? found.plain : 0, status: shut(vault) ? 'closed' : models.has(vault.id) ? 'open' : spaceOf(vault.id)?.status === 'locked' ? 'locked' : 'loading' }));
  if (found.first && !spaces.some((space) => space.first)) spaces.unshift({ id: userId, name: t('Personal'), first: true, keys: null, plain: found.plain, used: found.plainUsed, status: 'off', closed: false, asked: false, openUntil: null });
  set({ spaces, max: found.max, maxBytes: found.maxBytes, ends: found.ends });
  watch();
  void dropSealed(spaces.filter((space) => space.keys && !space.closed).map((space) => space.id)).catch(() => {});
  for (const [id, model] of models) {
    const space = spaceOf(id);
    // Closed in the meantime, or open to read and not anymore.
    if (!space?.keys || shut(space) || space.closed !== model.readOnly) { close(id); continue; }
    model.sync.sized({ used: space.used, max: found.maxBytes });
    model.ending = found.ends !== null;
  }
  return found;
}

let watching: ReturnType<typeof setTimeout> | undefined;
/** Looks again when Personal ends, or when the time to read a closed space is over. */
function watch(): void {
  clearTimeout(watching);
  const times = [...(state.ends && !state.ends.off ? [state.ends.until] : []), ...state.spaces.flatMap((space) => space.openUntil ?? [])].map((at) => Date.parse(at) - Date.now()).filter((left) => left > 0);
  // Browsers cannot wait for longer than 24 days at once.
  if (times.length > 0) watching = setTimeout(vaultNews, Math.min(...times, 24 * 60 * 60_000) + 1000);
}

/** How many pages of Personal the server can read right now. */
export const countPlain = async (): Promise<number> => (await read()).plain;

/** Finds out how things are: after signing in, and when another device changed them. */
export async function check(): Promise<void> {
  const seen = new Map([...models].map(([id, model]) => [id, model.sync.last]));
  const { vaults } = await read();
  await Promise.all(vaults.map(async ({ id, seq, closed, openUntil }) => {
    if (shut({ closed, openUntil })) return;
    const model = models.get(id);
    // After a backup was put back, what this tab holds no longer fits what the server has, so it is read again.
    if (model && seq >= (seen.get(id) ?? 0)) { await model.sync.pull(); return; }
    const key = canEncrypt() ? await remembered(id) : undefined;
    const round = (rounds.get(id) ?? 0) + (key ? 1 : 0);
    if (key && await open(id, key)) return;
    // Unless someone unlocked it in the meantime.
    if (!models.has(id) && (rounds.get(id) ?? 0) === round) setSpace(id, { status: 'locked' });
  }));
}

export function start(user: string): () => void {
  userId = user;
  onCopy(() => Promise.all([...models.values()].map((model) => model.keepHere(knownUpTo))));
  check().catch(() => { /* asked again once there is a connection */ });
  return () => { userId = ''; clearTimeout(watching); for (const id of [...models.keys()]) close(id); state = START; };
}

/** Takes the key out of this browser. Everything has to be on the server by then, or it would be lost. */
export async function lock(id: string): Promise<void> {
  await models.get(id)?.settle();
  await forgetKey(id);
  close(id);
  tabs?.postMessage(id);
}
/** Before signing out: what was just written has to be stored while that is still possible. */
export const settle = async () => { await Promise.all([...models.values()].map((model) => model.settle())); };
/** Whoever is signed out does not keep the keys. */
export const signedOut = () => { void forgetKeys(); tabs?.postMessage('locked'); };

async function use(id: string, opened: Opened): Promise<void> {
  if (!await open(id, opened.key)) throw new Error(t('The space could not be opened. Reload the page and try again.'));
  await remember(id, opened.key);
  tabs?.postMessage('open');
}

/** Moves everything in a space to My work, where the server can read it, and deletes the space. Null means that the secret is not right. */
export async function leaveSpace(id: string, by: 'passphrase' | 'words', secret: string, progress: Progress): Promise<true | null> {
  await read();
  const space = spaceOf(id);
  const key = space?.keys && await openWith(space.keys, by, secret);
  if (!space || !key) return null;
  // What was just written comes along.
  await models.get(id)?.settle();
  const [{ Personal }, { Sync }] = await Promise.all([import('./model.ts'), import('./sync.ts')]);
  const leaving = new Personal(new Sync(remote, key.key, id, { sealedAs: space.sealedAs, mode: 'move' }), remote, () => new Map(), space.first);
  try {
    await leaving.ready;
    await leaving.leave({ id: await pageFor(key.proof), title: t('From {name}', { name: space.name }) }, progress);
  } finally { leaving.sync.end(); }
  if (models.has(id)) close(id);
  await api('POST', `/api/vaults/${id}/moved`, { proof: key.proof });
  await forgetKey(id);
  await check();
  await loadPages();
  return true;
}
/** Always the same page id for the same space, in the form of a random one. The proof is different for each space, also when a new one gets the id of an old one. */
async function pageFor(proof: string): Promise<string> {
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`noteit page for ${proof}`)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export async function askToRead(id: string, reason: string): Promise<void> {
  await api('POST', `/api/vaults/${id}/ask`, { reason });
  await read();
}

/** Encrypts the first space, or adds another one with this name. */
export async function setUp(passphrase: string, words: string, name?: string): Promise<void> {
  const { keys, opened } = await makeKeys(passphrase, words);
  const { id } = await api<{ id: string }>('POST', '/api/vaults', { keys, proof: opened.proof, ...(name === undefined ? { first: true } : { name }) });
  await read();
  await use(id, opened);
}

/** Says whether it was the right one. */
export async function unlock(id: string, by: 'passphrase' | 'words', secret: string): Promise<Opened | null> {
  await read();
  const keys = spaceOf(id)?.keys;
  const opened = keys && await openWith(keys, by, secret);
  if (opened) await use(id, opened);
  return opened ?? null;
}

/** Locks the key with something new. `secret` is the passphrase or the words as they are now. */
export async function replaceKey(id: string, current: Opened, by: 'passphrase' | 'words', secret: string): Promise<void> {
  const keys = await relock(spaceOf(id)!.keys!, current, by, secret);
  await api('PUT', `/api/vaults/${id}/keys`, { keys, proof: current.proof });
  setSpace(id, { keys });
}

export async function openedBy(id: string, passphrase: string): Promise<Opened | null> {
  const keys = spaceOf(id)?.keys;
  return keys ? openWith(keys, 'passphrase', passphrase) : null;
}

export async function renameSpace(id: string, name: string): Promise<void> {
  await api('PATCH', `/api/vaults/${id}`, { name });
  await read();
}

export async function deleteSpace(id: string, name: string, password: string): Promise<void> {
  await api('POST', `/api/vaults/${id}/delete`, { name, password });
  await forgetKey(id);
  if (models.has(id)) close(id);
  await check();
  await loadPages();
}

/** Encrypts what the server can still read. Nothing may be open for editing meanwhile, so the page view makes room. */
export async function encryptPlain(progress: Progress): Promise<void> {
  await models.get(userId)!.adopt(progress);
  await check();
  await loadPages();
}

/** Something was added on this or another device. */
export const vaultNews = () => { if (userId) check().catch(() => {}); };

// --- Files ---

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', pdf: 'application/pdf',
};
/** Encrypted files that were opened, by id, with the space whose key it took. */
const opened = new Map<string, { space: string; url: Promise<string | null> }>();
const partsOf = (url: string) => /^\/files\/([0-9a-f-]{36})\/([^/?#]*)/.exec(url);
const typeOf = (name: string) => TYPES[/\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? ''];

/** Where the browser can get a file: the same address, or one of its own once it is decrypted. Null when it is gone. */
export async function readableUrl(url: string): Promise<string | null> {
  const parts = partsOf(url);
  if (!parts || models.size === 0) return url;
  const [, id, name] = parts;
  const known = opened.get(id);
  if (known) return known.url;
  const [space, personal] = [...models].find(([, model]) => model.hasFile(id)) ?? [...models][0];
  const found = personal.openFile(id).then((file) => {
    if (!file) return null;
    // Only what is safe to show gets a type of its own. Anything else could run as if it were part of NotedEh.
    return file.sealed ? URL.createObjectURL(new Blob([file.bytes], { type: typeOf(name) ?? 'application/octet-stream' })) : url;
  });
  opened.set(id, { space, url: found });
  found.then((at) => { if (!at) opened.delete(id); }, () => opened.delete(id));
  return found;
}

/** The address to show a file by. Empty until it is known. */
export function useFileUrl(url: string): string {
  const wanted = models.size > 0 && url.startsWith('/files/');
  const [ready, setReady] = useState<{ url: string; at: string } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    readableUrl(url).then((at) => { if (current) setReady({ url, at: at ?? '' }); }, () => {});
    return () => { current = false; };
  }, [url, wanted]);
  return wanted ? (ready?.url === url ? ready.at : '') : url;
}

/** Links to encrypted files lead to something only this page can read, so they are opened here. */
export function openFileLinks(event: MouseEvent): void {
  const link = (event.target as Element | null)?.closest?.('a[href^="/files/"]');
  const href = link?.getAttribute('href');
  const parts = href && partsOf(href);
  const holder = parts && [...models.values()].find((model) => model.hasFile(parts[1]));
  if (!parts || !holder) return;
  event.preventDefault();
  // Pictures and the like open in the browser. Anything else would only be saved, and a closed space is for reading.
  if (holder.readOnly && !typeOf(parts[2])) { notifyError(new Error(t('This Personal space is closed, so its files cannot be downloaded.'))); return; }
  void readableUrl(href).then((url) => {
    if (!url) return;
    const name = decodeURIComponent(parts[2]);
    const anchor = document.createElement('a');
    anchor.href = url;
    if (typeOf(name)) { anchor.target = '_blank'; anchor.rel = 'noreferrer'; } else anchor.download = name;
    anchor.click();
  });
}
