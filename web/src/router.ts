import { useSyncExternalStore, type MouseEvent } from 'react';
import { getVisit, visitorAddress } from './visit.ts';
import { readPath } from '../../shared/address.ts';
import { pageAt, shown } from './address.ts';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
window.addEventListener('popstate', notify);

export function navigate(to: string, { replace = false } = {}): void {
  const path = shown(to);
  const { pathname } = window.location;
  if (path === pathname) return;
  // The same page under an older title.
  const page = pageAt(path);
  if (page && page === pageAt(pathname)) replace = true;
  window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
  notify();
}

/** The page in view got another title, or came in under an older one. The address follows, without a step to go back to. */
export function correct(path: string): void {
  if (path === window.location.pathname) return;
  window.history.replaceState(null, '', path);
  notify();
}

export function usePath(): string {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => window.location.pathname);
}

/** Whether a click opens a link right here, and not in a new tab or window. */
export const staysHere = (event: MouseEvent): boolean => event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);

/** Props for a link that changes page without a reload, but still opens in a new tab when asked to. `first` sees the click before that. */
export function linkTo(path: string, first?: (event: MouseEvent) => void): { href?: string; onClick: (event: MouseEvent) => void } {
  if (getVisit()) {
    const page = readPath(path);
    // Visitors get no links to what they cannot open, such as profiles.
    if (!page || !('id' in page) || !visitorAddress(page.id)) return { onClick: (event) => first?.(event) };
  }
  return {
    href: shown(path),
    onClick: (event: MouseEvent) => {
      first?.(event);
      if (!staysHere(event)) return;
      event.preventDefault();
      navigate(path);
    },
  };
}
