import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Chat } from '../../shared/news.ts';
import type { Permission } from '../../shared/permissions.ts';
import { api } from './api.ts';
import type { ChatSettings } from './chat-settings.tsx';
import { DemoHint } from './demo.tsx';
import { ExternalLinks } from './external.tsx';
import { WorkspaceLanguage } from './language.tsx';
import { LookSettings } from './look-settings.tsx';
import type { MailSettings } from './mail-settings.tsx';
import { NotificationSettings } from './notification-settings.tsx';
import { PersonalOff } from './personal-off.tsx';
import { mayI } from './pages.ts';
import { linkTo } from './router.ts';
import { Confirm, notify, notifyError } from './ui.tsx';
import { language, rich, t, tn, type Language } from './i18n.ts';

type NumberKey = 'uploadMb' | 'importMb' | 'backupHours' | 'backupKeep' | 'activityDays' | 'personalSpaces' | 'personalMb';
type Values = Record<NumberKey, number> & { language: Language; linkPreviews: boolean; externalLinks: 'none' | 'on' };
type AdminSettings = {
  workspace: string;
  values: Partial<Values>; defaults: Values; ranges: Record<NumberKey, { min: number; max: number }>; changed: { at: string; by: string | null } | null;
  /** What this person may not change is null. */
  address: { url: string; /** What .env says, when an admin chose another one here. */ fromEnv: string | null } | null;
  google: { clientId: string | null; unreadable: boolean; fromEnv: string | null; redirectUri: string; withoutPassword: number } | null;
  mail: MailSettings | null;
  chats: Record<Chat, ChatSettings> | null;
};

type Backups = { encrypting: boolean; folder: string; last: { createdAt: string; bytes: number; files: number; missingFiles: number } | null; error: string | null };

function BackupStatus({ hours }: { /** Asked again when it changes. */ hours: number }) {
  const [status, setStatus] = useState<Backups | null>(null);
  useEffect(() => { api<Backups>('GET', '/api/backups').then(setStatus, notifyError); }, [hours]);
  if (!status) return null;
  const { last, error } = status;
  const size = last && (last.bytes >= 1e9 ? t('{size} GB', { size: Math.round(last.bytes / 1e8) / 10 }) : t('{size} MB', { size: Math.max(0.1, Math.round(last.bytes / 1e5) / 10) }));
  return (
    <>
      {error && <p className="error">{t('The last backup failed: {error}', { error })}</p>}
      <p>{last ? t('Last backup: {day}, {size} with {files}.', { day: new Date(last.createdAt).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' }), size: size!, files: tn(last.files, '1 uploaded file', '{count} uploaded files') }) : hours ? t('The first backup is made about a minute after NotedEh starts.') : t('There is no backup yet.')}</p>
      {last && last.missingFiles > 0 && <p className="error">{t('{missingFiles} uploaded files could not be found and are not in it.', { missingFiles: last.missingFiles })}</p>}
      <p className="hint">{!hours && `${t('Automatic backups are turned off.')} `}{t("Backups are on the server in {folder}. They hold everyone's private pages, so they cannot be downloaded here.", { folder: status.folder })}</p>
      <p className="hint">{status.encrypting ? t('They are encrypted. Putting one back needs the restore key, which is not on the server.') : t('They are not encrypted, so whoever gets a copy of that folder can read them. The README explains how to turn that on.')}</p>
    </>
  );
}

/** Numbers with an empty field for "as in .env", where the value from there shows through. */
function NumberForm({ data, fields, onSave }: { data: AdminSettings; fields: { key: NumberKey; label: string; hint?: string }[]; onSave: (change: Partial<Record<NumberKey, number | null>>) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <form className="fields" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      setBusy(true);
      onSave(Object.fromEntries(fields.map(({ key }) => [key, form.get(key) === '' ? null : Number(form.get(key))]))).catch(notifyError).finally(() => setBusy(false));
    }}>
      {fields.map(({ key, label, hint }) => (
        <label key={key}>
          <span>{label}</span>
          <input name={key} type="number" min={data.ranges[key].min} max={data.ranges[key].max} step={1} defaultValue={data.values[key] ?? ''} placeholder={String(data.defaults[key])} />
          {hint && <small>{hint}</small>}
        </label>
      ))}
      <div><button className="button" disabled={busy}>{t('Save')}</button></div>
    </form>
  );
}

function NameSection({ name, onSave }: { name: string; onSave: (change: { workspace: string }) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <section>
      <h2>{t('Name')}</h2>
      <form className="fields" onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        onSave({ workspace: String(new FormData(event.currentTarget).get('workspace')) }).catch(notifyError).finally(() => setBusy(false));
      }}>
        <label>
          <span>{t('Workspace name')}</span>
          <input name="workspace" required maxLength={100} defaultValue={name} autoComplete="organization" />
          <small>{t('Shown at the top of the sidebar, on the sign-in page and in the browser tab.')}</small>
        </label>
        <div><button className="button" disabled={busy}>{t('Save')}</button></div>
      </form>
    </section>
  );
}

function AddressSection({ data, onSave }: { data: NonNullable<AdminSettings['address']>; onSave: (change: { address: string | null }) => Promise<unknown> }) {
  const [asking, setAsking] = useState<'use' | 'back' | null>(null);
  const here = window.location.origin;
  const next = (asking === 'back' && data.fromEnv) || here;
  return (
    <section>
      <h2>{t('Address')}</h2>
      <p>{data.url === here ? rich('NotedEh is at <b>{url}</b>, where you are now.', { url: data.url, b: (text) => <strong>{text}</strong> }) : rich('NotedEh is at <b>{url}</b>.', { url: data.url, b: (text) => <strong>{text}</strong> })}</p>
      {data.url !== here && <p className="error">{t('You opened NotedEh at {here}. Sign-in with Google only works when this is right.', { here })}</p>}
      <div className="row">
        {data.url !== here && <button type="button" className="button primary" onClick={() => setAsking('use')}>{t('Use {here}', { here })}</button>}
        {data.fromEnv && data.fromEnv !== data.url && <button type="button" className="button" onClick={() => setAsking('back')}>{t('Go back to {fromEnv}', { fromEnv: data.fromEnv })}</button>}
      </div>
      <p className="hint">{t('To change it, open NotedEh at the new address and come back to this page. That way it is sure to work.')} {data.fromEnv ? t('If PUBLIC_URL in .env is changed after this, that one counts again.') : t('It comes from PUBLIC_URL in .env.')}</p>
      {asking && (
        <Confirm title={t('Use {next}?', { next })} action={t('Use it')} danger={false} onClose={() => setAsking(null)} onConfirm={() => onSave({ address: asking === 'back' ? null : here })}>{next.startsWith('https:') !== data.url.startsWith('https:') && `${t('Everyone else has to sign in again.')} `}{next.startsWith('https:') ? `${t('From then on, people can only sign in over https://.')} ` : `${t('Without https://, others on the network can read what is sent.')} `}
          {t('If you use sign-in with Google, add the new redirect URI in the Google Cloud console as well.')}
        </Confirm>
      )}
    </section>
  );
}

function GoogleSection({ data, onSave }: { data: NonNullable<AdminSettings['google']>; onSave: (change: { google: { clientId: string; clientSecret: string } | null }) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(false);
  const { clientId, fromEnv, redirectUri, unreadable, withoutPassword } = data;
  const address = new URL(redirectUri);
  const works = address.hostname === 'localhost' || (address.protocol === 'https:' && !/^[\d.]+$|^\[/.test(address.hostname));
  const on = (clientId !== null && !unreadable) || fromEnv !== null;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError('');
    onSave({ google: Object.fromEntries(new FormData(form)) as { clientId: string; clientSecret: string } })
      .then(() => { (form.elements.namedItem('clientSecret') as HTMLInputElement).value = ''; }, (problem: Error) => setError(problem.message)).finally(() => setBusy(false));
  };
  return (
    <section>
      <h2>{t('Sign in with Google')}</h2>
      <p>{on ? t('On. People can use Google next to their email and password.') : t('Off. People sign in with their email and password.')}</p>
      {unreadable && <p className="error">{t('The client secret cannot be read any more, which happens after moving to another machine. Enter it again.')}</p>}
      {!works && <p className="error">{rich('Google only sends people back to an https:// address with a real domain name. NotedEh is at {origin}. Open it at such an address and choose that one under <a>General</a>; the README explains how to set one up.', { origin: address.origin, a: (text) => <a {...linkTo('/admin')}>{text}</a> })}</p>}
      <ol className="steps">
        <li>{rich('In the <a>Google Cloud console</a>, create a client of the type “Web application”.', { a: (text) => <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">{text}</a> })}</li>
        <li>{t('Add this as an authorized redirect URI:')}
          <div className="row">
            <input readOnly className="grow" value={redirectUri} aria-label={t('Redirect URI')} onFocus={(event) => event.target.select()} />
            {'clipboard' in navigator && <button type="button" className="button" onClick={() => navigator.clipboard.writeText(redirectUri).then(() => notify(t('Copied')), notifyError)}>{t('Copy')}</button>}
          </div></li>
        <li>{t('Enter the client ID and secret that Google gives you here.')}</li>
      </ol>
      <form className="fields" onSubmit={submit}>
        <label><span>{t('Client ID')}</span><input name="clientId" required maxLength={200} defaultValue={clientId ?? ''} placeholder={fromEnv ?? t('….apps.googleusercontent.com')} autoComplete="off" spellCheck={false} /></label>
        <label>
          <span>{t('Client secret')}</span>
          <input name="clientSecret" type="password" maxLength={200} required={clientId === null || unreadable} placeholder={clientId !== null && !unreadable ? t('Saved. Leave empty to keep it.') : ''} autoComplete="new-password" />
          <small>{t('Stored encrypted, and never shown again.')}</small>
        </label>
        {fromEnv && <small>{clientId ? t('There is a client in .env as well. The one here counts.') : t('The client in .env is used now. One that you enter here takes its place.')}</small>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button className="button primary" disabled={busy}>{busy ? t('Checking with Google…') : t('Save')}</button>
          {clientId !== null && <button type="button" className="button danger" onClick={() => setRemoving(true)}>{fromEnv ? t('Use the one in .env') : t('Turn off')}</button>}
        </div>
      </form>
      {removing && (
        <Confirm title={fromEnv ? t('Use the client in .env?') : t('Turn off sign-in with Google?')} action={fromEnv ? t('Use it') : t('Turn off')} onClose={() => setRemoving(false)} onConfirm={() => onSave({ google: null })}>
          {t('The client ID and secret are removed from NotedEh.')}{!fromEnv && withoutPassword > 0 && ` ${tn(withoutPassword, '1 person has no password and will need a reset link from you to sign in.', '{count} people have no password and will need a reset link from you to sign in.')}`}</Confirm>
      )}
    </section>
  );
}

const TABS = { general: t('General'), look: t('Look'), 'sign-in': t('Sign-in'), notifications: t('Notifications'), personal: t('Personal spaces'), outside: t('People outside'), files: t('Files and links'), backups: t('Backups'), activity: t('Activity') };
type Tab = keyof typeof TABS;
/** One of these is enough to see the tab. */
const NEEDS: Record<Tab, Permission[]> = {
  general: ['settings.general'], look: ['look'], 'sign-in': ['settings.sign-in'], notifications: ['settings.notifications'], personal: ['settings.personal', 'personal.access'],
  outside: ['links.all'], files: ['settings.files'], backups: ['settings.backups', 'system'], activity: ['settings.backups'],
};
export const adminTabs = () => (Object.keys(TABS) as Tab[]).filter((tab) => mayI(...NEEDS[tab]));

/** `path` is the address of the page, which says what is shown. `onChange` fetches what the sign-in screens and the account page show again. */
export function Admin({ path, own, asking, onChange }: { path: string; /** The language they chose for themselves. */ own: Language | null; /** How many people want to read a closed Personal space again. */ asking: number; onChange: () => Promise<void> }) {
  const [data, setData] = useState<AdminSettings | null>(null);
  const [previews, setPreviews] = useState<boolean | null>(null);
  const load = useCallback(() => api<AdminSettings>('GET', '/api/settings').then(setData), []);
  useEffect(() => { load().catch(notifyError); }, [load]);
  if (!data) return null;
  const save = async (change: object) => {
    await api('PATCH', '/api/settings', change);
    notify(t('Saved'));
    await Promise.all([load(), onChange()]);
  };
  const { values, defaults, changed } = data;
  const asked = path.split('/')[2] ?? '';
  const tabs = adminTabs();
  const tab = tabs.find((one) => one === asked) ?? tabs[0];
  const shown: Record<Tab, () => ReactNode> = {
    general: () => (
      <>
        <NameSection key={data.workspace} name={data.workspace} onSave={save} />
        <WorkspaceLanguage language={values.language ?? null} own={own} onSave={save} />
        {data.address && <AddressSection data={data.address} onSave={save} />}
        <section>
          <h2>{t('Only on the server')}</h2>
          <p>{t('The database password, the backup key and where backups go are in .env, so that nobody can change them with an admin account alone.')}</p>
        </section>
      </>
    ),
    outside: () => <ExternalLinks value={values.externalLinks ?? defaults.externalLinks} onSave={save} />,
    look: () => <LookSettings onChange={onChange} />,
    'sign-in': () => data.google && <GoogleSection key={data.google.clientId} data={data.google} onSave={save} />,
    notifications: () => data.mail && data.chats && <NotificationSettings mail={data.mail} chats={data.chats} asked={path.split('/')[3] ?? ''} onSave={save} />,
    personal: () => (
      <>{mayI('settings.personal') && <section>
        <h2>{t('Personal spaces')}</h2>
        <NumberForm data={data} onSave={save} fields={[
          { key: 'personalSpaces', label: t('How many each person can have'), hint: t('From 1 to 5. With a lower number, nobody loses one that they have.') },
          { key: 'personalMb', label: t('Largest size of each, in MB'), hint: t('Text, history and files together. A space that is full takes no new pages and files. Nothing in it is deleted.') },
        ]} />
        <p className="hint">{t('Every added one is encrypted with a passphrase of its own. Someone who lost theirs can start again without deleting the old one.')}</p>
      </section>}
      <PersonalOff asking={asking} onChange={onChange} /></>
    ),
    files: () => (
      <>
        <section>
          <h2>{t('Files and imports')}</h2>
          <NumberForm data={data} onSave={save} fields={[{ key: 'uploadMb', label: t('Largest file, in MB') }, { key: 'importMb', label: t('Largest import, in MB') }]} />
          <p className="hint">{t('A proxy in front of NotedEh can have a lower limit of its own.')}</p>
        </section>
        <section>
          <h2>{t('Link previews')}</h2>
          <label className="check-line"><input type="checkbox" checked={previews ?? values.linkPreviews ?? defaults.linkPreviews} onChange={(event) => {
            // Shown at once, and put back if saving fails.
            setPreviews(event.target.checked);
            save({ linkPreviews: event.target.checked }).catch(notifyError).finally(() => setPreviews(null));
          }} /><span>{t('Fetch the title and picture of bookmarked sites')}</span></label>
          <p className="hint">{t('The server visits the site for this. Turned off, bookmarks show only the address.')}</p>
        </section>
      </>
    ),
    backups: () => (
      <section>
        <h2>{t('Backups')}</h2>
        {mayI('system', 'settings.backups') && <BackupStatus hours={values.backupHours ?? defaults.backupHours} />}
        {mayI('settings.backups') && <NumberForm data={data} onSave={save} fields={[{ key: 'backupHours', label: t('Hours between backups') }, { key: 'backupKeep', label: t('How many to keep'), hint: t('With a lower number, the oldest ones are deleted after the next backup.') }]} />}
      </section>
    ),
    activity: () => (
      <section>
        <h2>{t('Activity')}</h2>
        <p>{rich('What people did, and who opened which workspace page, is under <a>Activity</a>. Everyone can see what they did themselves.', { a: (text) => <a {...linkTo('/activity')}>{text}</a> })}</p>
        <NumberForm data={data} onSave={save} fields={[{ key: 'activityDays', label: t('Days to keep it'), hint: t('With a lower number, what is older disappears.') }]} />
      </section>
    ),
  };
  return (
    <main className="panel">
      <h1>{t('Admin settings')}</h1>
      <DemoHint />
      <nav className="admin-tabs" aria-label={t('Admin settings')}>
        {tabs.map((id) => <a key={id} {...linkTo(id === tabs[0] ? '/admin' : `/admin/${id}`)} aria-current={id === tab ? 'page' : undefined}>{TABS[id]}{id === 'personal' && asking > 0 && <> <span className="count" aria-label={t('{asking} waiting', { asking })}>{asking}</span></>}</a>)}
      </nav>
      {shown[tab]()}
      {tab === 'notifications' ? null : tab === 'look'
        ? <p className="hint">{t('This is how NotedEh looks for everyone here. People choose light or dark for themselves.')}</p>
        : <p className="hint">{t('Changes take effect right away, for everyone. An empty field uses the value from .env, or the standard one.')}{changed && ` ${changed.by ? t('Last changed {day} by {by}.', { day: new Date(changed.at).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' }), by: changed.by }) : t('Last changed {day}.', { day: new Date(changed.at).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' }) })}`}</p>}
    </main>
  );
}
