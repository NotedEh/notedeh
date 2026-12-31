import { useState, type FormEvent } from 'react';
import { api, type Provider, type User } from './api.ts';
import { ConnectedAccounts } from './auth.tsx';
import { OwnLanguage } from './language.tsx';
import { NewsSettings } from './news-settings.tsx';
import { OfflineSettings } from './offline/notes.tsx';
import { amOutside, mayI } from './pages.ts';
import { linkTo } from './router.ts';
import { notify, notifyError } from './ui.tsx';
import { PersonalSettings } from './vault/screens.tsx';
import { modelOf, useVault } from './vault/vault.ts';
import { exportPersonal } from './vault/zip.ts';
import { dayOnly } from './trash.tsx';
import { rich, t, type Language } from './i18n.ts';

export function Settings({ user, workspaceLanguage, providers, onUserChange }: { user: User; workspaceLanguage: Language | null; providers: Provider[]; onUserChange: () => Promise<void> }) {
  const [hasPassword, setHasPassword] = useState(true);
  const { spaces } = useVault();
  const exportable = spaces.filter((space) => !space.closed && (space.status === 'off' || space.status === 'open'));
  const mayExport = mayI('export');

  const rename = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    api('PATCH', '/api/me', Object.fromEntries(new FormData(event.currentTarget))).then(() => { notify(t('Name saved')); return onUserChange(); }).catch(notifyError);
  };
  const changePassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    api('POST', '/api/me/password', Object.fromEntries(new FormData(form))).then(() => { form.reset(); setHasPassword(true); notify(t('Password saved. You were signed out on other devices.')); }).catch(notifyError);
  };

  return (
    <main className="panel">
      <h1>{t('My account')}</h1>
      {user.endsAt && <p className="hint">{t('You have an account for people from outside. It ends on {day}, unless an admin extends it.', { day: dayOnly(user.endsAt) })}</p>}
      <section>
        <h2>{t('Name and password')}</h2>
        <form className="row" onSubmit={rename}>
          <label><span>{t('Name')}</span><input name="name" defaultValue={user.name} required maxLength={100} autoComplete="name" /></label>
          <button className="button">{t('Save name')}</button>
        </form>
        <form className="row" onSubmit={changePassword}>
          <input type="hidden" autoComplete="username" value={user.email} readOnly />
          {hasPassword && <label><span>{t('Current password')}</span><input name="current" type="password" required autoComplete="current-password" /></label>}
          <label><span>{t('New password')}</span><input name="password" type="password" required minLength={10} autoComplete="new-password" /></label>
          <button className="button">{hasPassword ? t('Change password') : t('Set a password')}</button>
        </form>
        <ConnectedAccounts providers={providers} onChange={setHasPassword} />
      </section>
      <OwnLanguage user={user} workspace={workspaceLanguage} onChange={onUserChange} />
      <NewsSettings email={user.email} admin={user.role === 'super' || user.role === 'admin'} />
      {!amOutside() && <PersonalSettings hasPassword={hasPassword} />}
      <OfflineSettings />
      {(mayExport || exportable.length > 0) && (
        <section>
          <h2>{t('Export')}</h2>
          <p className="hint">{t('A ZIP with a Markdown file for each page, a CSV file for each database, and the uploaded files.')}{mayExport ? ` ${t('It holds what you can open.')}` : ` ${t('You do not have permission to export the workspace and My work.')}`}</p>
          <div className="row">
            {mayExport && <a className="button" href="/api/export?space=workspace" download>{t('Export the workspace')}</a>}
            {mayExport && <a className="button" href="/api/export?space=work" download>{t('Export My work')}</a>}
            {exportable.map(({ id, name, status }) => (status === 'off'
              ? <a key={id} className="button" href="/api/export?space=personal" download>{t('Export {name}', { name })}</a>
              : <button key={id} type="button" className="button" onClick={() => exportPersonal(modelOf(id), name).catch(notifyError)}>{t('Export {name}', { name })}</button>))}
          </div>
        </section>
      )}
      <section>
        <h2>{t('What admins can see')}</h2>
        <p className="hint">{rich('Admins have a list of who signed in, which workspace pages people opened, and what they shared, moved, deleted, imported or exported. For My work it says that something happened, without titles. What is in Personal is never in it. What it has about you is under {link}.', { link: <a {...linkTo('/activity')}>{mayI('activity') ? t('Activity') : t('My activity')}</a> })}</p>
      </section>
    </main>
  );
}
