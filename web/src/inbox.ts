// What happened that concerns this person, kept up to date for as long as they are signed in.
import { useSyncExternalStore } from 'react';
import { explain, headline as line, placeOf, type Notice, type NoticeDetail, type PageNews } from '../../shared/news.ts';
import { api } from './api.ts';
import { membersIn } from './comment-text.ts';
import { navigate } from './router.ts';
import { notify, notifyError } from './ui.tsx';
import { spoken, t } from './i18n.ts';

export type News = {
  id: string; kind: PageNews | Notice; pageId: string | null; pageTitle: string | null; pageIcon: string | null; detail: NoticeDetail; threadId: string | null;
  actorId: string | null; actor: string | null; excerpt: string; createdAt: string; read: boolean;
};
type Inbox = { unread: number; notifications: News[] };

let inbox: Inbox | null = null;
const listeners = new Set<() => void>();
const set = (next: Inbox | null) => { inbox = next; listeners.forEach((listener) => listener()); };
export const useInbox = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => inbox);
export const clearInbox = () => set(null);

export const headline = (news: News) => line(news, spoken());
export const detail = ({ kind, excerpt, detail: more }: News) => explain(kind, more, spoken()) || (kind === 'assigned' ? t('In the column “{excerpt}”', { excerpt }) : membersIn(excerpt));

export async function loadInbox(): Promise<void> {
  try {
    const next = await api<Inbox>('GET', '/api/notifications');
    const known = inbox && new Set(inbox.notifications.map((news) => news.id));
    set(next);
    // What was waiting before this tab was opened shows as a number, not as a message.
    for (const news of next.notifications.filter((one) => known && !known.has(one.id) && !one.read).slice(0, 3)) {
      if (!document.hidden) notify(headline(news));
      else if ('Notification' in window && Notification.permission === 'granted') {
        // The tag keeps several open tabs from showing the same thing.
        const shown = new Notification(headline(news), { body: detail(news), tag: news.id, icon: '/app-icon-192.png' });
        shown.onclick = () => { window.focus(); openNews(news); shown.close(); };
      }
    }
  } catch { /* asked again after reconnecting */ }
}

export function markRead(which: 'all' | News[]): void {
  if (!inbox) return;
  const ids = which === 'all' ? null : which.filter((news) => !news.read).map((news) => news.id);
  if (ids?.length === 0 || inbox.unread === 0) return;
  set({ unread: ids ? Math.max(0, inbox.unread - ids.length) : 0, notifications: inbox.notifications.map((news) => (!ids || ids.includes(news.id) ? { ...news, read: true } : news)) });
  api('POST', '/api/notifications/read', ids ? { ids } : {}).catch(notifyError);
}

// --- The comment that a page should show once it is open ---

let wanted: string | null = null;
export const useWantedThread = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => wanted);
export const setWantedThread = (id: string | null) => { wanted = id; listeners.forEach((listener) => listener()); };

export function openNews(news: News): void {
  markRead([news]);
  setWantedThread(news.threadId);
  navigate(placeOf(news));
}
