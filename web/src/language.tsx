import { useId, useState } from 'react';
import { api, type User } from './api.ts';
import { rich, t, ofBrowser, LANGUAGES, type Language } from './i18n.ts';
import { linkTo } from './router.ts';
import { notifyError } from './ui.tsx';

/** Every language is called what it calls itself, so that people find theirs whatever is on the screen. */
const names = Object.entries(LANGUAGES).sort(([, a], [, b]) => a.localeCompare(b)).map(([id, name]) => <option key={id} value={id} lang={id}>{name}</option>);

/** The language that someone reads the app in. */
export function OwnLanguage({ user, workspace, onChange }: { user: User; /** What the workspace speaks, if someone chose that. */ workspace: Language | null; onChange: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const hint = useId();
  // The page loads again by itself when that makes a difference.
  const choose = (language: Language | null) => { setBusy(true); api('PATCH', '/api/me', { language }).then(onChange).catch(notifyError).finally(() => setBusy(false)); };
  const browser = ofBrowser();
  return (
    <section>
      <h2>{t('Language')}</h2>
      <div className="row">
        <select value={user.language ?? ''} disabled={busy} aria-label={t('Language')} aria-describedby={hint} onChange={(event) => choose((event.target.value || null) as Language | null)}>
          <option value="">{workspace ? t('Same as the workspace: {language}', { language: LANGUAGES[workspace] }) : browser ? t('Same as the browser: {language}', { language: LANGUAGES[browser] }) : t('Same as the workspace')}</option>
          {names}
        </select>
      </div>
      <p className="hint" id={hint}>{t('For menus, messages and emails, and for how dates and numbers are written. Pages stay in the language they were written in.')}</p>
    </section>
  );
}

/** For everyone who did not choose one. `own` is what whoever looks at this chose for themselves. */
export function WorkspaceLanguage({ language, own, onSave }: { language: Language | null; own: Language | null; onSave: (change: { language: Language | null }) => Promise<unknown> }) {
  const [next, setNext] = useState<Language | '' | null>(null);
  const shown = next ?? language ?? '';
  const hint = useId();
  return (
    <section>
      <h2>{t('Language')}</h2>
      <div className="row">
        <select value={shown} aria-label={t('Language of the workspace')} aria-describedby={hint} onChange={(event) => {
          const chosen = event.target.value as Language | '';
          setNext(chosen);
          onSave({ language: chosen || null }).catch(notifyError).finally(() => setNext(null));
        }}>
          <option value="">{t('Same as the browser of each person')}</option>
          {names}
        </select>
      </div>
      <p className="hint" id={hint}>{t('Everyone sees NotedEh in this language, also on the sign-in page and in emails, unless they chose another one under “My account”. Without one, it follows the browser of each person, and emails are in English.')}</p>
      {own && own !== shown && <p className="hint">{rich('You chose {language} for yourself, so this does not change what you see. You can change that under <a>My account</a>.', { language: LANGUAGES[own], a: (inside) => <a {...linkTo('/settings')}>{inside}</a> })}</p>}
    </section>
  );
}
