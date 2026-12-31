import { codeOf, readPath, slugOf } from '../../shared/address.ts';
import type { DatabaseData } from '../../shared/database.ts';
import { api, ApiError, setLocalApi, type PageSummary } from './api.ts';
import { findPage, setMe, setMembers } from './pages.ts';
import { t } from './i18n.ts';

/** Someone without an account reads what a link shares. The pages look the same as inside, but everything comes from /api/shared and nothing can be changed. */
type Visit = { token: string; root: string };
let visit: Visit | null = null;
export const getVisit = () => visit;

/** Pages that the link opens, as far as they were seen in this tab. Others are shown without a link. */
const open = new Map<string, string>();
const add = (id: string) => open.set(codeOf(id), id);

const start = (path: string) => /^\/shared\/([\w-]+)(\/.*)?$/.exec(path);
export const tokenOf = (path: string): string | null => start(path)?.[1] ?? null;

/** The address of a page for visitors, or null when it is not theirs to open. */
export function visitorAddress(id: string): string | null {
  if (!visit) return null;
  if (id === visit.root) return `/shared/${visit.token}`;
  if (open.get(codeOf(id)) !== id) return null;
  const slug = encodeURIComponent(slugOf(findPage(id)?.title ?? ''));
  return `/shared/${visit.token}/${slug && `${slug}-`}${codeOf(id)}`;
}

/** What a path under /shared says about the page. */
export function readVisitorPath(path: string): { id: string } | { code: string } | null {
  if (!visit) return null;
  const rest = start(path)?.[2] ?? '';
  return rest === '' || rest === '/' ? { id: visit.root } : readPath(`/page${rest}`);
}

export const visitorPage = (code: string): string | null => (visit && codeOf(visit.root) === code ? visit.root : open.get(code) ?? null);

export type Shared = { workspace: string; root: string; pages: PageSummary[] };
export async function startVisit(token: string): Promise<Shared> {
  const from = `/api/shared/${encodeURIComponent(token)}`;
  const ask = <T>(path: string) => api<T>('GET', `${from}${path}`, undefined, { direct: true });
  // They count as encrypted pages here, because those do not use the live connection either.
  const known = (pages: PageSummary[]) => pages.map((page) => { add(page.id); return { ...page, sealed: true }; });
  const shared = await ask<Shared>('');
  const people = new Map<string, string>();
  visit = { token, root: shared.root };
  setMe({ id: '', name: '', email: '', role: 'member', language: null, endsAt: null, can: [] });
  setLocalApi(async (method, url) => {
    const { pathname, search, searchParams } = new URL(url, window.location.origin);
    const [, , part, id, more] = pathname.split('/');
    if (method === 'GET' && part === 'me') return null;
    if (method === 'GET' && part === 'pages') return { value: id ? await ask(`/pages/${id}`) : { pages: known((await ask<Shared>('')).pages) } };
    if (method === 'GET' && part === 'lookup') return { value: { pages: known((await ask<{ pages: PageSummary[] }>(`/lookup${search}`)).pages) } };
    if (method === 'GET' && part === 'addresses') {
      const { pages } = await ask<{ pages: PageSummary[] }>(`/lookup?code=${id}`);
      known(pages);
      const found = visitorPage(id);
      if (!found) throw new ApiError(404, t('This page is not part of what was shared with you.'));
      return { value: { id: found } };
    }
    if (method === 'GET' && part === 'databases' && more === 'pictures') return { value: await ask(`/databases/${id}/pictures?${searchParams}`) };
    if (method === 'GET' && part === 'databases' && !more) {
      const data = await ask<DatabaseData & { people: { id: string; name: string }[]; opens: boolean }>(`/databases/${id}`);
      if (data.opens) for (const row of data.rows) add(row.id);
      for (const person of data.people) people.set(person.id, person.name);
      setMembers([...people].map(([person, name]) => ({ id: person, name, disabled: false, external: false })));
      return { value: data };
    }
    throw new ApiError(403, t('Sign in to do this.'));
  });
  return shared;
}
