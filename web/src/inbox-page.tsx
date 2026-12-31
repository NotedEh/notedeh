import { useState } from 'react';
import { placeOf } from '../../shared/news.ts';
import { PageGlyph } from './icons.tsx';
import { detail, headline, markRead, openNews, useInbox } from './inbox.ts';
import { colorOf } from './live.ts';
import { useMembers } from './pages.ts';
import { linkTo } from './router.ts';
import { formatDate } from './trash.tsx';
import { notify } from './ui.tsx';
import { rich, t } from './i18n.ts';

export function InboxPage() {
  const inbox = useInbox();
  useMembers(); // names in the text
  const [permission, setPermission] = useState(() => ('Notification' in window && window.isSecureContext ? Notification.permission : 'denied'));
  if (!inbox) return null;
  return (
    <main className="panel inbox">
      <h1>{t('Inbox')}</h1>
      <p className="hint">{rich('When someone mentions you, answers you, comments on a page you made or puts your name in a database. What you also get outside the app is under <a>My account</a>.', { a: (text) => <a {...linkTo('/settings')}>{text}</a> })}</p>
      <div className="row">
        {inbox.unread > 0 && <button type="button" className="button" onClick={() => markRead('all')}>{t('Mark all as read')}</button>}
        {permission === 'default' && <button type="button" className="button" onClick={() => {
          void Notification.requestPermission().then((answer) => { setPermission(answer); if (answer === 'granted') notify(t('You will also hear about it while NotedEh is open in another tab.')); });
        }}>{t('Also show on this device')}</button>}
      </div>
      {inbox.notifications.length === 0 ? <p>{t('Nothing yet.')}</p> : (
        <ul className="list">
          {inbox.notifications.map((news) => (
            <li key={news.id} data-unread={!news.read || undefined}>
              <a href={placeOf(news)} onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) { markRead([news]); return; }
                event.preventDefault();
                openNews(news);
              }}>
                {news.actorId ? <span className="avatar" style={{ background: colorOf(news.actorId) }}>{news.actor?.[0]}</span> : <PageGlyph icon={news.pageIcon ?? ''} />}
                <span className="grow"><b>{headline(news)}</b>{detail(news) && <span className="excerpt">{detail(news)}</span>}<small>{formatDate(news.createdAt)}</small></span>
                {!news.read && <span className="dot" aria-label={t('Unread')} />}
              </a>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
