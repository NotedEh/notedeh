import { useState, type FormEvent } from 'react';
import { Confirm } from './ui.tsx';
import { dayAndTime } from './vault/screens.tsx';
import { t, type Said } from './i18n.ts';

type Server = { host: string; port: number; security: 'tls' | 'starttls' | 'none'; user: string; from: string; words: boolean };
export type MailSettings = { server: Server | null; unreadable: boolean; ports: number[]; sentAt: string | null; error: Said | null; failedAt: string | null };

const PORT_OF = { tls: 465, starttls: 587, none: 25 };

export function MailSection({ data, onSave }: { data: MailSettings; onSave: (change: { mail: object | null }) => Promise<unknown> }) {
  const { server, unreadable, ports, sentAt, error, failedAt } = data;
  const [security, setSecurity] = useState<Server['security']>(server?.security ?? 'starttls');
  const [port, setPort] = useState(server?.port ?? PORT_OF[security]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [removing, setRemoving] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setProblem('');
    onSave({ mail: { ...Object.fromEntries(form), port, security, words: form.has('words') } }).catch((reason: Error) => setProblem(reason.message)).finally(() => setBusy(false));
  };
  return (
    <section>
      <h2>{t('Email')}</h2>
      <p>{!server ? t('Off. Nobody gets an email.') : unreadable ? t('Not working.') : t('On. People get an email when someone mentions them, answers or comments, and when something happens to their Personal.')}</p>
      {unreadable && <p className="error">{t('The password cannot be read any more, which happens after moving to another machine. Enter it again.')}</p>}
      {error && <p className="error">{failedAt ? t('An email could not be sent on {day}: {error}', { day: dayAndTime(failedAt), error: t(error.text, error.values) }) : t('An email could not be sent: {error}', { error: t(error.text, error.values) })}</p>}
      {!error && sentAt && <p className="hint">{t('Last one sent on {sentAt}.', { sentAt: dayAndTime(sentAt) })}</p>}
      <form className="fields" onSubmit={submit}>
        <label><span>{t('Mail server')}</span><input name="host" required maxLength={253} defaultValue={server?.host ?? ''} placeholder={t('smtp.example.com')} autoComplete="off" spellCheck={false} /></label>
        <label><span>{t('Encryption')}</span>
          <select value={security} onChange={(event) => { const next = event.target.value as Server['security']; setSecurity(next); setPort(PORT_OF[next]); }}>
            <option value="starttls">{t('STARTTLS')}</option><option value="tls">{t('TLS')}</option><option value="none">{t('None, only for a server in your own network')}</option>
          </select>
        </label>
        <label><span>{t('Port')}</span><select value={port} onChange={(event) => setPort(Number(event.target.value))}>{ports.map((one) => <option key={one}>{one}</option>)}</select></label>
        {security !== 'none' && <>
          <label><span>{t('User name')}</span><input name="user" maxLength={254} defaultValue={server?.user ?? ''} autoComplete="off" spellCheck={false} /><small>{t('Leave empty if the server takes mail without one.')}</small></label>
          <label><span>{t('Password')}</span><input name="password" type="password" maxLength={500} placeholder={server?.user && !unreadable ? t('Saved. Leave empty to keep it.') : ''} autoComplete="new-password" /><small>{t('Stored encrypted, and never shown again.')}</small></label>
        </>}
        <label><span>{t('Send from')}</span><input name="from" type="email" required maxLength={254} defaultValue={server?.from ?? ''} placeholder={t('notes@example.com')} autoComplete="off" /></label>
        <label className="check-line"><input name="words" type="checkbox" defaultChecked={server?.words ?? false} /><span>{t('Put the text of comments in the email')}</span></label>
        <small>{t("Without it, an email only has names, page titles and a link. With it, that text is also in everyone's mailbox.")}</small>
        {problem && <p className="error" role="alert">{problem}</p>}
        <div className="row">
          <button className="button primary" disabled={busy}>{busy ? t('Sending a test…') : t('Save and send me a test')}</button>
          {server && <button type="button" className="button danger" onClick={() => setRemoving(true)}>{t('Turn off')}</button>}
        </div>
      </form>
      <p className="hint">{t('It is only saved once the server takes a test message to your own address. Everyone chooses under their account what they get.')}</p>
      {removing && <Confirm title={t('Turn off email?')} action={t('Turn off')} onClose={() => setRemoving(false)} onConfirm={() => onSave({ mail: null })}>{t('The mail server and its password are removed from NotedEh. People still see everything in their inbox here.')}</Confirm>}
    </section>
  );
}
