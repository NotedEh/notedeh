import { dayOnly } from './trash.tsx';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, type Provider } from './api.ts';
import { WorkspaceLogo } from './look.tsx';
import googleLogo from './google-g.png';
import { linkTo } from './router.ts';
import { notify, notifyError } from './ui.tsx';
import { rich, t } from './i18n.ts';

function AuthCard({ title, workspace, intro, children }: { title: string; workspace?: string | null; intro?: ReactNode; children?: ReactNode }) {
  return (
    <main className="auth">
      <WorkspaceLogo name={workspace ?? 'NotedEh'} />
      <h1>{title}</h1>
      {intro && <p className="hint">{intro}</p>}
      {children}
      <p className="hint"><a {...linkTo('/about')}>{t('About NotedEh')}</a></p>
    </main>
  );
}

// The server only sends one of these words back, so nobody can make NotedEh show a message of their own.
const PROBLEMS: Record<string, string> = {
  expired: t('That took too long or was started in another tab. Try again.'),
  cancelled: t('You did not finish signing in. Try again when you are ready.'),
  failed: t('Signing in did not work. Try again. If it keeps failing, ask an admin to look at the NotedEh log.'),
  'no-account': t('Nobody here uses that account. Ask an admin for an invite link.'),
  'not-connected': t('Sign in with your password first. Then connect this account in the settings of your account.'),
  'turned-off': t('This account is turned off. Ask an admin to turn it back on.'),
  taken: t('That account is already connected to someone here. If it is you, sign in with it.'),
  'email-used': t('Someone here already uses that email address. If it is you, sign in instead.'),
  unverified: t('That account has no confirmed email address, so it cannot be used to join.'),
  'link-used': t('This invite link has expired or was already used. Ask an admin for a new one.'),
};

/** How coming back from Google or another provider went, taken out of the address so that a reload does not repeat it. */
export function useSignInResult(): string | null {
  const [result] = useState(() => new URLSearchParams(window.location.search).get('signin'));
  useEffect(() => { if (window.location.search) window.history.replaceState(null, '', window.location.pathname); }, []);
  return result;
}
export const signInProblem = (result: string | null) => (result && Object.hasOwn(PROBLEMS, result) ? PROBLEMS[result] : '');

/** Leaves for the provider. The way back is a fresh visit to NotedEh. */
export const goToProvider = async (provider: string, body: object) => { window.location.assign((await api<{ url: string }>('POST', `/api/sso/${provider}/start`, body)).url); };

// Taken unchanged from the files Google offers for this. Its rules only allow the logo on a button like this one, with the colors in
// styles.css: https://developers.google.com/identity/branding-guidelines
const LOGOS: Record<string, string> = { google: googleLogo };

function Providers({ providers, body }: { providers: Provider[]; body: object }) {
  const [busy, setBusy] = useState(false);
  // With the browser's back button this page can come back as it was left.
  useEffect(() => {
    const again = () => setBusy(false);
    window.addEventListener('pageshow', again);
    return () => window.removeEventListener('pageshow', again);
  }, []);
  if (providers.length === 0) return null;
  return (
    <>
      {providers.map(({ id, name: label }) => (
        <button key={id} type="button" className="button provider" disabled={busy} onClick={() => { setBusy(true); goToProvider(id, body).catch((problem) => { setBusy(false); notifyError(problem); }); }}>{LOGOS[id] && <img src={LOGOS[id]} width="20" height="20" alt="" />} {t('Continue with {label}', { label })}</button>
      ))}
      <div className="or">{t('or')}</div>
    </>
  );
}

/** In the settings: which accounts elsewhere can be used to sign in as this person. */
export function ConnectedAccounts({ providers, onChange }: { providers: Provider[]; onChange?: (hasPassword: boolean) => void }) {
  const [state, setState] = useState<{ password: boolean; connected: { id: string; label: string | null }[] } | null>(null);
  const [asking, setAsking] = useState<Provider | null>(null);
  const result = useSignInResult();
  const load = () => api<NonNullable<typeof state>>('GET', '/api/me/sign-in').then((next) => { setState(next); onChange?.(next.password); });
  useEffect(() => { load().catch(notifyError); }, []);
  useEffect(() => { if (result === 'connected') notify(t('Connected. You can sign in with it from now on.')); }, [result]);
  if (!state || (providers.length === 0 && state.connected.length === 0)) return null;
  const problem = signInProblem(result);
  // One that is no longer set up on the server can still be removed.
  const all = [...providers, ...state.connected.filter((one) => !providers.some(({ id }) => id === one.id)).map(({ id }) => ({ id, name: id }))];
  return (
    <>
      {problem && <p className="error" role="alert">{problem}</p>}
      <ul className="list">
        {all.map((provider) => {
          const connected = state.connected.find(({ id }) => id === provider.id);
          return (
            <li key={provider.id}>
              <div>{provider.name}<small>{!connected ? t('Not connected') : connected.label ? t('Connected as {label}', { label: connected.label }) : t('Connected')}</small></div>
              {connected ? <button type="button" className="button" onClick={() => api('DELETE', `/api/me/sign-in/${provider.id}`).then(load).catch(notifyError)}>{t('Disconnect')}</button>
                : asking?.id !== provider.id && <button type="button" className="button" onClick={() => setAsking(provider)}>{t('Connect')}</button>}
            </li>
          );
        })}
      </ul>
      {asking && (
        <form className="row" onSubmit={(event) => {
          event.preventDefault();
          goToProvider(asking.id, { connect: true, password: new FormData(event.currentTarget).get('password') }).catch(notifyError);
        }}>
          <label><span>{t('Your NotedEh password')}</span><input name="password" type="password" required autoFocus autoComplete="current-password" /></label>
          <button className="button primary">{t('Continue to {name}', { name: asking.name })}</button>
          <button type="button" className="button" onClick={() => setAsking(null)}>{t('Cancel')}</button>
        </form>
      )}
    </>
  );
}

type Field = { name: string; label: string; type?: string; autoComplete: string; hint?: string; minLength?: number };

function AuthForm({ fields, action, submit, onDone, }: { fields: Field[]; action: string; submit: (values: Record<string, string>) => Promise<unknown>; onDone: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await submit(Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>);
      onDone();
    } catch (problem) {
      setError((problem as Error).message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={send}>
      {fields.map(({ name, label, hint, ...input }, index) => (
        <label key={name}>
          <span>{label}</span>
          <input name={name} required autoFocus={index === 0} {...input} />
          {hint && <small>{hint}</small>}
        </label>
      ))}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary" disabled={busy}>{action}</button>
    </form>
  );
}

const newPassword: Field = { name: 'password', label: t('Password'), type: 'password', autoComplete: 'new-password', hint: t('At least 10 characters'), minLength: 10 };
const email: Field = { name: 'email', label: t('Email'), type: 'email', autoComplete: 'username' };
const name: Field = { name: 'name', label: t('Your name'), autoComplete: 'name' };

export function SignIn({ workspace, providers, onDone }: { workspace: string | null; providers: Provider[]; onDone: () => void }) {
  const problem = signInProblem(useSignInResult());
  return (
    <AuthCard workspace={workspace} title={t('Sign in to {workspace}', { workspace: workspace ?? 'NotedEh' })}>
      {problem && <p className="error" role="alert">{problem}</p>}
      <Providers providers={providers} body={{ returnTo: window.location.pathname }} />
      <AuthForm action={t('Sign in')} fields={[email, { name: 'password', label: t('Password'), type: 'password', autoComplete: 'current-password' }]}
        submit={(values) => api('POST', '/api/login', values)} onDone={onDone} />
      <p className="hint">{t('Forgot your password? Ask an admin for a reset link.')}</p>
    </AuthCard>
  );
}

export function Setup({ code, onDone }: { code: string | null; onDone: () => void }) {
  if (!code) return <AuthCard title={t('NotedEh is ready to set up')} intro={<>{rich('Open the setup link from the app logs to create the first account. With Docker, run <code>docker compose logs app</code> to see it.', { code: (text) => <code>{text}</code> })}</>} />;
  return (
    <AuthCard title={t('Set up NotedEh')} intro={t('This creates your workspace and its first admin account.')}>
      <AuthForm action={t('Create workspace')} fields={[{ name: 'workspace', label: t('Workspace name'), autoComplete: 'organization' }, name, email, newPassword]}
        submit={(values) => api('POST', '/api/setup', { ...values, code })} onDone={onDone} />
    </AuthCard>
  );
}

export function Join({ token, workspace, providers, onDone }: { token: string; workspace: string | null; providers: Provider[]; onDone: () => void }) {
  const problem = signInProblem(useSignInResult());
  const [link, setLink] = useState<{ kind: 'invite' | 'reset'; email: string | null; name: string | null; endsAt: string | null } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<typeof link>('GET', `/api/links/${encodeURIComponent(token)}`).then(setLink, (problem: ApiError) => setError(problem.message));
  }, [token]);
  if (error) return <AuthCard title={t('This link does not work')} intro={error}><a className="button" href="/">{t('Go to sign in')}</a></AuthCard>;
  if (!link) return null;
  const submit = (values: Record<string, string>) => api('POST', `/api/links/${encodeURIComponent(token)}`, values);
  if (link.kind === 'reset') {
    return (
      <AuthCard title={t('Choose a new password')} intro={t('For {name} ({email}). You will be signed out everywhere else, and accounts you connected to sign in with, such as Google, are disconnected.', { name: link.name ?? '', email: link.email ?? '' })}>
        <AuthForm action={t('Save and sign in')} fields={[newPassword]} submit={submit} onDone={onDone} />
      </AuthCard>
    );
  }
  return (
    <AuthCard workspace={workspace} title={t('Join {workspace}', { workspace: workspace ?? 'NotedEh' })}>
      {problem && <p className="error" role="alert">{problem}</p>}
      {link.endsAt && <p className="hint">{t('This account is for working together from outside the team. You see the pages that are shared with you, until {day}.', { day: dayOnly(link.endsAt) })}</p>}
      <Providers providers={providers} body={{ link: token }} />
      <AuthForm action={t('Create account')} fields={[name, email, newPassword]} submit={submit} onDone={onDone} />
    </AuthCard>
  );
}
