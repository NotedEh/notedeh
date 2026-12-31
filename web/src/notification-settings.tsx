import { CHATS, type Chat, type Way } from '../../shared/news.ts';
import { ChatSection, type ChatSettings } from './chat-settings.tsx';
import { MailSection, type MailSettings } from './mail-settings.tsx';
import { linkTo } from './router.ts';
import { t } from './i18n.ts';

const WAYS: Record<Way, string> = { email: t('Email'), ...CHATS };

/** One tab for each way that news leaves the app. */
export function NotificationSettings({ mail, chats, asked, onSave }: { mail: MailSettings; chats: Record<Chat, ChatSettings>; /** From the address. */ asked: string; onSave: (change: Partial<Record<'mail' | Chat, object | null>>) => Promise<unknown> }) {
  const way = Object.hasOwn(WAYS, asked) ? asked as Way : 'email';
  const state = (id: Way) => {
    const { on, unreadable, error } = id === 'email' ? { ...mail, on: mail.server } : { ...chats[id], on: chats[id].bot };
    return !on ? t('Off') : unreadable || error ? t('Problem') : t('On');
  };
  return (
    <>
      <nav className="sub-tabs" aria-label={t('Notifications')}>
        {(Object.keys(WAYS) as Way[]).map((id) => <a key={id} {...linkTo(id === 'email' ? '/admin/notifications' : `/admin/notifications/${id}`)} aria-current={id === way ? 'page' : undefined}>{WAYS[id]} <small className={state(id) === 'Problem' ? 'problem' : undefined}>{state(id)}</small></a>)}
      </nav>
      {way === 'email'
        ? <MailSection key={JSON.stringify(mail.server)} data={mail} onSave={onSave} />
        : <ChatSection key={`${way} ${JSON.stringify(chats[way].bot)}`} service={way} data={chats[way]} onSave={onSave} />}
    </>
  );
}
