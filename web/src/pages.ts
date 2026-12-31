import type { Permission } from '../../shared/permissions.ts';
import { useEffect, useSyncExternalStore } from 'react';
import { seenAt } from './offline/offline.ts';
import { api, type Person, type PageSummary, type Space, type User } from './api.ts';
import { t } from './i18n.ts';

/** Pages at the top of a space are filed under the space, all others under the page they are in. */
export type Place = { parentId: string } | { parentId: null; space: Space; /** Which Personal space, unless it is the first. */ vault?: string };
type Spot = { parentId: string | null; space?: Space; vault?: string };
const keyOf = (place: Spot) => place.parentId ?? place.vault ?? place.space ?? 'workspace';
export const childrenOf = (place: Spot, { children } = state): PageSummary[] => children.get(keyOf(place)) ?? [];

/**
 * The page tree, shared by the sidebar, breadcrumbs and links between pages. Rows of databases, and what is
 * inside them, are not in the tree. They are looked up one by one when something shows them, and kept in
 * `others`, where null means that the page is gone or not shared with this person.
 */
type State = { pages: Map<string, PageSummary>; children: Map<string, PageSummary[]>; others: Map<string, PageSummary | null>; loaded: boolean };
let state: State = { pages: new Map(), children: new Map(), others: new Map(), loaded: false };
const listeners = new Set<() => void>();
const setState = (change: Partial<State>) => { state = { ...state, ...change }; listeners.forEach((listener) => listener()); };

function setPages(list: PageSummary[]): void {
  const pages = new Map(list.map((page) => [page.id, page]));
  const children: State['children'] = new Map();
  for (const page of list) {
    const siblings = children.get(keyOf(page));
    if (siblings) siblings.push(page);
    else children.set(keyOf(page), [page]);
  }
  setState({ pages, children, loaded: true });
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const usePages = () => useSyncExternalStore(subscribe, () => state);
export const getPages = () => state;
export const findPage = (id: string): PageSummary | null | undefined => state.pages.get(id) ?? state.others.get(id);

const wanted = new Set<string>();
let lookup: ReturnType<typeof setTimeout> | undefined;
function lookUp(ids: Iterable<string>): void {
  for (const id of ids) wanted.add(id);
  if (wanted.size === 0) return;
  lookup ??= setTimeout(async () => {
    lookup = undefined;
    const batch = [...wanted].slice(0, 100);
    batch.forEach((id) => wanted.delete(id));
    lookUp([]);
    try {
      const { pages } = await api<{ pages: PageSummary[] }>('GET', `/api/lookup?ids=${batch.join(',')}`);
      const others = new Map(state.others);
      batch.forEach((id) => others.set(id, null));
      pages.forEach((page) => others.set(page.id, page));
      setState({ others });
    } catch { /* offline: asked again after reconnecting */ }
  }, 20);
}

const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);
/** One page, in the tree or not. Undefined until it is known. */
export function usePage(id: string): PageSummary | null | undefined {
  const { loaded } = usePages();
  const page = isId(id) ? findPage(id) : null;
  const missing = loaded && page === undefined;
  useEffect(() => { if (missing) lookUp([id]); }, [missing, id]);
  return page;
}

export async function loadPages(): Promise<void> {
  setPages((await api<{ pages: PageSummary[] }>('GET', '/api/pages')).pages);
  lookUp(state.others.keys());
}

/** Someone changed these pages. Those shown somewhere in this tab are fetched again. */
export const refreshPages = (ids: string[]) => lookUp(ids.filter((id) => state.others.has(id)));

export async function createPage(place: Place, { title = '', kind = 'page' }: { title?: string; kind?: PageSummary['kind'] } = {}): Promise<PageSummary> {
  const { page } = await api<{ page: PageSummary }>('POST', '/api/pages', { ...place, title, kind });
  if (page.parentId && !state.pages.has(page.parentId)) setState({ others: new Map(state.others).set(page.id, page) });
  else if (!state.pages.has(page.id)) setPages([...state.pages.values(), page]);
  return page;
}

/** Shows a new title, icon, width or use at once in this tab; the caller saves it. */
export function updatePageLocally(id: string, change: Partial<Pick<PageSummary, 'title' | 'icon' | 'wide' | 'template'>>): void {
  const other = state.others.get(id);
  if (state.pages.has(id)) setPages([...state.pages.values()].map((page) => (page.id === id ? { ...page, ...change } : page)));
  else if (other) setState({ others: new Map(state.others).set(id, { ...other, ...change }) });
}

export async function movePage(id: string, place: Place, before: string | null): Promise<void> {
  const page = findPage(id);
  await api('POST', `/api/pages/${id}/move`, { ...place, before }, { was: { parentId: page?.parentId ?? null }, about: { title: page?.title, place: place.parentId ? findPage(place.parentId)?.title ?? '' : null } }).finally(loadPages);
}

export async function trashPage(id: string): Promise<void> {
  await api('DELETE', `/api/pages/${id}`, undefined, { was: { seen: seenAt() }, about: { title: findPage(id)?.title } }).finally(loadPages);
}

/** The page's ancestors, topmost first. */
export function ancestors(id: string): PageSummary[] {
  const path: PageSummary[] = [];
  let parent = findPage(id)?.parentId;
  while (parent && path.length < 200) {
    const page = findPage(parent);
    if (!page) break;
    path.unshift(page);
    parent = page.parentId;
  }
  return path;
}

export const titleOf = (page: { title: string }) => page.title || t('Untitled');

// --- Everyone in the workspace, for mentions and sharing ---

let members: Person[] = [];
const memberListeners = new Set<() => void>();
export const getMembers = () => members;
export const useMembers = () => useSyncExternalStore((listener) => { memberListeners.add(listener); return () => memberListeners.delete(listener); }, () => members);
export const setMembers = (list: Person[]) => { members = list; memberListeners.forEach((listener) => listener()); };
export async function loadMembers(): Promise<void> {
  setMembers((await api<{ members: Person[] }>('GET', '/api/members')).members);
}

/** Who is signed in. Set before anything that needs it is shown. */
let me: User | null = null;
export const setMe = (user: User) => { me = user; };
/** Whether the person at this screen may do this. */
export const mayI = (...permissions: Permission[]): boolean => permissions.some((permission) => me?.can.includes(permission));
export const getMe = () => me!;
/** People from outside have no Personal, and see less of what belongs to the team. */
export const amOutside = (): boolean => me?.role === 'external';
