import type { Choices, Permission, Role } from '../../shared/permissions.ts';
import { reasonOf, t, type Language } from './i18n.ts';

export type User = { id: string; name: string; email: string; role: Role; /** Null: whatever the workspace speaks. */ language: Language | null; /** For people from outside: when their account is turned off. */ endsAt: string | null; /** What they may do in the workspace. The server decides, this is only for what to show. */ can: Permission[] };
/** Shared with everyone, private but part of the workspace, and private for good. */
export type Space = 'workspace' | 'work' | 'personal';
export type PageSummary = { id: string; parentId: string | null; title: string; icon: string; level: 'edit' | 'view'; restricted: boolean; /** Came from Personal and is not shared yet: who moved it, and when. */ landed?: { byId: string | null; by: string | null; at: string } | null; /** Uses the whole window. */ wide: boolean; /** New pages can start as a copy of it. */ template: boolean; space: Space; kind: 'page' | 'database' | 'synced'; /** In Personal, and encrypted. */ sealed?: boolean; /** In which Personal space, unless it is the first. */ vault?: string };
export type FoundPage = { id: string; title: string; icon: string; parentTitle: string | null };
export type Page = { id: string; /** People from outside can open it. */ outside?: boolean; kind: 'page' | 'database'; title: string; icon: string; content: unknown[] | null; trashRoot: string | null; createdAt: string; createdBy: string | null; createdById: string | null; updatedAt: string; updatedBy: string | null; updatedById: string | null; canManage: boolean; /** An imported page: what it is from, and who made it there, where that is known. `seen` once someone put the note about it away. */ origin?: { from: string; by: string; at: string | null; changed: string | null; seen?: boolean } | null };
export type Version = { id: string; savedAt: string; authors: string[]; /** Written without a connection. What of it is on the page was decided afterwards. */ offline: boolean };
export type RowChange = { id: string; columnId: string; name: string; type: string; before: string; after: string; author: string | null; at: string; canUndo: boolean };
export type Rule = 'edit' | 'view' | 'none';
type Grant = { level: 'edit' | 'view' };
export type Group = { id: string; name: string };
/** `groups` are the ones inside it, whose people count as its own. */
export type FullGroup = Group & { people: string[]; groups: string[]; choices: Choices; pages: { id: string; title: string; level: 'edit' | 'view' }[] };
export type Access = { canManage: boolean; /** Only the page around it decides, and that is not up to this person. */ closed: boolean; own: boolean; from: { id: string; title: string } | null; everyone: Rule; /** People from outside can open it, by name or through a group. */ outside: boolean; people: (Group & Grant & { external?: boolean })[]; groups: (Group & Grant)[] };
export type TrashedPage = { id: string; title: string; icon: string; trashedAt: string; subpages: number };
/** Members only get to see the names of others. */
export type Person = { id: string; name: string; disabled: boolean; /** Not part of the team. */ external: boolean };
export type Member = Omit<User, 'can'> & Person & { workPages: number };
export type Provider = { id: string; name: string };
export type Invite = { id: string; note: string; role: Role; expiresAt: string; endsAt: string | null };

export class ApiError extends Error {
  status: number;
  details: Record<string, unknown>;
  constructor(status: number, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** Called when the server says the session has ended. */
/** A copy of the demo is gone, and with it everything in it. */
let onDemoEnded = () => window.location.replace('/demo/ended');
export const setDemoEndedHandler = (handler: () => void) => { onDemoEnded = handler; };
let onSignedOut = () => {};
export const setSignedOutHandler = (handler: () => void) => { onSignedOut = handler; };

/** Answers requests about encrypted pages in this browser, or says that the server has to. */
type LocalApi = (method: string, url: string, body: unknown) => Promise<{ value: unknown } | null>;
let local: LocalApi | null = null;
export const setLocalApi = (answer: LocalApi | null) => { local = answer; };

type More = {
  /** Goes to the server, whatever this browser could answer. */
  direct?: boolean;
  /** Not to Personal, because it comes from there. */
  past?: boolean;
  /** What was there before, and what to call it, in case the change has to wait for a connection. */
  was?: Record<string, unknown>; about?: Record<string, unknown>;
};
/** Answers from this device while the server cannot be reached, and keeps changes until it can. See offline/offline.ts. */
type Offline = {
  read: (url: string) => Promise<{ value: unknown } | null>;
  write: (method: string, url: string, body: unknown, more: Pick<More, 'was' | 'about'>) => Promise<{ value: unknown } | null>;
  heard: (url: string, value: unknown) => unknown;
  waits: () => boolean;
  /** Gives what is made its id before the first try, so that trying again after a lost answer does not make it twice. */
  named: (method: string, url: string, body: unknown) => { url: string; body: unknown };
};
/** How much the clock of the server is ahead of the one here. */
let clock = 0;
export const serverTime = (at = Date.now()): string => new Date(at + clock).toISOString();

let offline: Offline | null = null;
export const setOffline = (layer: Offline) => { offline = layer; };

/**
 * The server always answers with a JSON object. Anything else is from whatever is in front of it, such as a maintenance or
 * sign-in page, and says nothing about the request. Two answers do: a proxy that finds something too large or suspicious.
 */
const fromElsewhere = (status: number, data: unknown): boolean => (typeof data !== 'object' || data === null || Array.isArray(data) || (status >= 400 && !('error' in data))) && status !== 403 && status !== 413;

export async function api<T = unknown>(method: string, url: string, body?: unknown, { direct = false, past = false, was, about, ...options }: RequestInit & More = {}): Promise<T> {
  const answered = local && !direct && !past ? await local(method, url, body) : null;
  if (answered) return answered.value as T;
  const layer = direct ? null : offline;
  if (layer && method === 'POST') ({ url, body } = layer.named(method, url, body));
  if (method !== 'GET' && layer?.waits()) { const kept = await layer.write(method, url, body, { was, about }); if (kept) return kept.value as T; }
  /** The server cannot be reached. */
  const without = async (): Promise<T> => {
    const found = method === 'GET' ? await layer?.read(url) : await layer?.write(method, url, body, { was, about });
    if (found) return found.value as T;
    throw new ApiError(0, t('NotedEh cannot be reached. Check your connection.'));
  };
  let response: Response;
  const raw = body instanceof Blob ? body : null;
  try {
    response = await fetch(url, {
      method,
      headers: body === undefined ? {} : { 'content-type': raw ? 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : raw ?? JSON.stringify(body),
      ...options,
    });
  } catch (error) {
    if (options.signal?.aborted) throw new ApiError(0, String(error));
    return without();
  }
  const date = Date.parse(response.headers.get('date') ?? '');
  if (date) clock = date - Date.now();
  const answer: unknown = await response.json().catch(() => null);
  if (fromElsewhere(response.status, answer)) return without();
  const data = (answer ?? {}) as Record<string, unknown>;
  if (response.ok) return (method === 'GET' && layer ? await layer.heard(url, data) : data) as T;
  if (response.status === 410 && data.demo === 'ended') onDemoEnded();
  if (response.status === 401 && url !== '/api/login') onSignedOut();
  throw new ApiError(response.status, reasonOf(data) ?? t('The server answered with an error ({status}).', { status: response.status }), data);
}
