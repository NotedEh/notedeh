import { useState, type FormEvent } from 'react';
import { CHATS, type Chat } from '../../shared/news.ts';
import { Confirm, notify, notifyError } from './ui.tsx';
import { dayAndTime } from './vault/screens.tsx';
import { rich, t, tn, type Said } from './i18n.ts';

export type ChatSettings = { bot: { id: string; name: string; words: boolean } | null; unreadable: boolean; people: number; sentAt: string | null; error: Said | null; failedAt: string | null };

/** Everything that Slack asks for when making an app, in one piece to paste. */
const MANIFEST = JSON.stringify({
  display_information: { name: 'NotedEh', description: t('Tells people about what concerns them in NotedEh.') },
  features: { app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: true }, bot_user: { display_name: 'NotedEh', always_online: false } },
  oauth_config: { scopes: { bot: ['chat:write', 'users:read', 'users:read.email'] } },
  settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
});

export function ChatSection({ service, data, onSave }: { service: Chat; data: ChatSettings; onSave: (change: Partial<Record<Chat, object | null>>) => Promise<unknown> }) {
  const { bot, unreadable, people, sentAt, error, failedAt } = data;
  const title = CHATS[service];
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [removing, setRemoving] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setProblem('');
    onSave({ [service]: { token: form.get('token'), words: form.has('words') } }).catch((reason: Error) => setProblem(reason.message)).finally(() => setBusy(false));
  };
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      <p>{!bot ? t('Off.') : unreadable ? t('Not working.') : `${service === 'slack' ? t('On, with the workspace {name}.', { name: bot.name }) : t('On, with the bot {name}.', { name: bot.name })} ${people === 0 ? t('Nobody has connected their account yet.') : tn(people, '1 person has connected their account.', '{count} people have connected their account.')}`}</p>
      {unreadable && <p className="error">{t('The token cannot be read any more, which happens after moving to another machine. Enter it again.')}</p>}
      {error && <p className="error">{failedAt ? t('A message could not be sent on {day}: {error}', { day: dayAndTime(failedAt), error: t(error.text, error.values) }) : t('A message could not be sent: {error}', { error: t(error.text, error.values) })}</p>}
      {!error && sentAt && <p className="hint">{t('Last one sent on {sentAt}.', { sentAt: dayAndTime(sentAt) })}</p>}
      {service === 'discord' && bot && <p>{rich('The bot can only write to people in the same server as itself. <a>Invite it to your server</a>, if it is not there yet.', { a: (text) => <a href={`https://discord.com/oauth2/authorize?client_id=${bot.id}&scope=bot&permissions=0`} target="_blank" rel="noreferrer">{text}</a> })}</p>}
      <details open={!bot}>
        <summary>{t('How to get a token')}</summary>
        {service === 'slack' ? (
          <ol className="steps">
            <li>{rich('Open <a>your apps in Slack</a>, choose “Create New App”, then “From a manifest”, and pick your workspace.', { a: (text) => <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">{text}</a> })}</li>
            <li>{t('Paste this as JSON:')}
              <div className="row">
                <input readOnly className="grow" value={MANIFEST} aria-label={t('Manifest')} onFocus={(event) => event.target.select()} />
                {'clipboard' in navigator && <button type="button" className="button" onClick={() => navigator.clipboard.writeText(MANIFEST).then(() => notify(t('Copied')), notifyError)}>{t('Copy')}</button>}
              </div></li>
            <li>{t('Install the app in your workspace. Then copy the “Bot User OAuth Token” from “OAuth & Permissions”.')}</li>
          </ol>
        ) : (
          <ol className="steps">
            <li>{rich('In the <a>Discord Developer Portal</a>, create a new application.', { a: (text) => <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">{text}</a> })}</li>
            <li>{t('Under “Bot”, reset the token and copy it. The bot needs none of the options on that page.')}</li>
            <li>{t('Save it here. After that you get a link to invite the bot to your server.')}</li>
          </ol>
        )}
      </details>
      <form className="fields" onSubmit={submit}>
        <label><span>{t('Token of the bot')}</span><input name="token" type="password" maxLength={300} required={!bot || unreadable} placeholder={bot && !unreadable ? t('Saved. Leave empty to keep it.') : ''} autoComplete="new-password" /><small>{t('Stored encrypted, and never shown again.')}</small></label>
        <label className="check-line"><input name="words" type="checkbox" defaultChecked={bot?.words ?? false} /><span>{t('Put the text of comments in the message')}</span></label>
        <small>{t('Without it, a message only has names, page titles and a link. {title} keeps what is in a message.', { title })}</small>
        {problem && <p className="error" role="alert">{problem}</p>}
        <div className="row">
          <button className="button primary" disabled={busy}>{busy ? t('Checking with {title}…', { title }) : t('Save')}</button>
          {bot && <button type="button" className="button danger" onClick={() => setRemoving(true)}>{t('Turn off')}</button>}
        </div>
      </form>
      <p className="hint">{t('Everyone connects their own {title} under “My account”, and gets private messages. Nothing goes to a channel.', { title })}</p>
      {removing && <Confirm title={t('Turn off {title}?', { title })} action={t('Turn off')} onClose={() => setRemoving(false)} onConfirm={() => onSave({ [service]: null })}>{t('The token is removed from NotedEh, and so are the accounts that people connected. They would have to connect them again.')}</Confirm>}
    </section>
  );
}
