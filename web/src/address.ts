import { useEffect, useState } from 'react';
import { codeOf, readPath, slugOf } from '../../shared/address.ts';
import { api } from './api.ts';
import { findPage, getPages, usePages } from './pages.ts';
import { getVisit, readVisitorPath, visitorAddress, visitorPage } from './visit.ts';

/** Pages that this tab knows the code of. */
const ids = new Map<string, string>();

/** The address to show for a page. Only pages in the workspace have their title in it: addresses end up in the log of a reverse proxy, and nobody else should read there what someone has in My work or Personal. */
export function addressOf(id: string): string {
  if (getVisit()) return visitorAddress(id) ?? `/shared/${getVisit()!.token}/${codeOf(id)}`;
  const code = codeOf(id);
  ids.set(code, id);
  const page = findPage(id);
  const slug = page?.space === 'workspace' ? encodeURIComponent(slugOf(page.title)) : '';
  return `/page/${slug && `${slug}-`}${code}`;
}

/** Turns /page/<id>, as the app writes it everywhere, into the address to show. Leaves other paths alone. */
export function shown(path: string): string {
  const page = path.startsWith('/page/') ? readPath(path) : null;
  return page && 'id' in page ? addressOf(page.id) : path;
}

const read = (path: string) => (getVisit() && path.startsWith('/shared/') ? readVisitorPath(path) : readPath(path));
const isPage = (path: string) => /^\/(page|shared)\//.test(path);

/** The page at a path, as far as it is known in this tab. */
export function pageAt(path: string): string | null {
  const page = read(path);
  if (!page) return null;
  if ('id' in page) return page.id;
  if (getVisit()) return visitorPage(page.code);
  const known = ids.get(page.code);
  if (known) return known;
  for (const id of getPages().pages.keys()) if (codeOf(id) === page.code) { ids.set(page.code, id); return id; }
  return null;
}

/** The page at a path. Rows of databases and pages in the trash are not known in advance, so the server is asked. */
export async function findPageAt(path: string): Promise<string | null> {
  const known = pageAt(path);
  const page = read(path);
  if (known || !page || 'id' in page) return known;
  const { id } = await api<{ id: string }>('GET', `/api/addresses/${page.code}`);
  ids.set(page.code, id);
  return id;
}

/** The page in view. Undefined while looking for it, null if there is none. */
export function usePageAt(path: string): string | null | undefined {
  const { loaded, pages } = usePages();
  const [missing, setMissing] = useState<{ path: string; pages: typeof pages } | null>(null);
  const [, again] = useState(0);
  const known = pageAt(path);
  const wanted = isPage(path) && loaded && !known;
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    findPageAt(path).then((id) => { if (current) { if (id) again((count) => count + 1); else setMissing({ path, pages }); } }, () => { if (current) setMissing({ path, pages }); });
    return () => { current = false; };
  }, [path, wanted, pages]);
  if (known) return known;
  return wanted && missing?.path !== path ? undefined : loaded || !isPage(path) ? null : undefined;
}
