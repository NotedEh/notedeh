import { useEffect, useState, type FormEvent } from 'react';
import { ADMIN_NEWS, CHATS, PAGE_NEWS, type Chat, type PageNews } from '../../shared/news.ts';
import { api } from './api.ts';
import { notify, notifyError } from './ui.tsx';
import { t } from './i18n.ts';

type Connection = { service: Chat; name: string; label: string | null; failed: boolean };
type News = { email: string | null; quiet: string[]; chats: Connection[] };

/** What someone gets outside the app, and where. Says nothing as long as no admin set anything up. */
export function NewsSettings({ email: own, admin }: { email: string; admin: boolean }) {
  const [data, setData] = useState<News | null>(null);
  const load = () => api<News>('GET', '/api/me/news').then(setData, notifyError);
  useEffect(() => { load(); }, []);
  if (!data || (!data.email && data.chats.length === 0)) return null;
  const { email, quiet, chats } = data;
  const line = (id: string, label: string) => (
    <label key={id} className="check-line"><input type="checkbox" checked={!quiet.includes(id)} onChange={(event) => {
      const next = event.target.checked ? quiet.filter((one) => one !== id) : [...quiet, id];
      // Shown at once, and put back if saving fails.
      setData({ ...data, quiet: next });
      api('PUT', '/api/me/news', { quiet: next }).catch((error) => { setData(data); notifyError(error); });
    }} /><span>{label}</span></label>
  );
  return (
    <section aria-label={t('Notifications outside the app')}>
      <h2>{t('Notifications outside the app')}</h2>
      {email && line('email', t('Email to {email}', { email }))}
      {chats.map((one) => <ChatLine key={one.service} chat={one} email={own} onChange={load} />)}
      <p>{t('Tell me when:')}</p>
      <div className="under">{Object.entries(PAGE_NEWS).filter(([id]) => admin || !ADMIN_NEWS.includes(id as PageNews)).map(([id, label]) => line(id, label))}</div>
      <p className="hint">{t('What you read here within two minutes is not sent, and you get one message in ten minutes at most. News about your Personal spaces, such as one that is being closed, is always sent.')}</p>
    </section>
  );
}

function ChatLine({ chat: { service, name, label, failed }, email, onChange }: { chat: Connection; email: string; onChange: () => Promise<void> }) {
  const title = CHATS[service];
  /** Asking for a name, or for the code that was sent. */
  const [step, setStep] = useState<'name' | 'code' | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setProblem('');
    const sending = step === 'code' ? api('POST', `/api/me/chats/${service}/code`, typed).then(onChange).then(() => { setStep(null); notify(t('{title} connected', { title })); }) : api('POST', `/api/me/chats/${service}`, typed).then(() => setStep('code'));
    sending.catch((error: Error) => setProblem(error.message)).finally(() => setBusy(false));
  };
  return (
    <div className="chat-line">
      <div className="row">
        <span>{label ? t('{title} to {label}', { title, label }) : t('{title}: not connected', { title })}</span>
        {step === null && (!label || failed) && <button type="button" className="button" onClick={() => setStep('name')}>{failed ? t('Connect again') : t('Connect {title}', { title })}</button>}
        {step === null && label && <button type="button" className="button" onClick={() => api('DELETE', `/api/me/chats/${service}`).then(onChange, notifyError)}>{t('Disconnect')}</button>}
      </div>
      {failed && step === null && <p className="error">{t('{title} does not let {name} write to you any more, so nothing is sent there.', { title, name })}</p>}
      {step && (
        <form className="fields" onSubmit={submit}>
          {step === 'name'
            ? <label key="name"><span>{service === 'slack' ? t('Your email address in Slack') : t('Your Discord user name')}</span><input name="who" required autoFocus maxLength={254} defaultValue={service === 'slack' ? email : ''} type={service === 'slack' ? 'email' : 'text'} autoComplete="off" spellCheck={false} /><small>{service === 'slack' ? t('In the workspace {name}.', { name }) : t('Not the name that is shown, but the one in small letters under it. You have to be in the same server as the bot {name}.', { name })} {t('You get a private message with a code.')}</small></label>
            : <label key="code"><span>{t('Code from the message in {title}', { title })}</span><input name="code" required autoFocus inputMode="numeric" maxLength={20} autoComplete="one-time-code" /></label>}
          {problem && <p className="error" role="alert">{problem}</p>}
          <div className="row">
            <button className="button primary" disabled={busy}>{step === 'name' ? t('Send me a code') : t('Connect')}</button>
            <button type="button" className="button" onClick={() => { setStep(null); setProblem(''); }}>{t('Cancel')}</button>
          </div>
        </form>
      )}
    </div>
  );
}
