import { useEffect, useState } from 'react';
import { ROLES, type Role } from '../../shared/permissions.ts';
import { api, setDemoEndedHandler, type User } from './api.ts';
import { colorOf } from './live.ts';
import { forget } from './offline/offline.ts';
import { language, t } from './i18n.ts';
import { Confirm, Dialog, notify, notifyError } from './ui.tsx';
import { settle } from './vault/vault.ts';

type Person = { id: string; name: string; role: Role };
export type Demo = { id: string; until: string | null; link: string | null; people: Person[] };
let demo: Demo | undefined;

/** Copies of the demo share one address, so what this browser kept of an earlier one has to go before anything reads it. */
export async function enterDemo(now: Demo | undefined): Promise<void> {
  demo = now;
  if (!now || localStorage.getItem('demo') === now.id) return;
  await forget({ all: true });
  const theme = localStorage.getItem('theme');
  localStorage.clear();
  if (theme) localStorage.setItem('theme', theme);
  localStorage.setItem('demo', now.id);
}

/** Where some of what is on the screen does nothing. */
export const DemoHint = () => (demo ? <p className="demo-hint">{t('In the demo, everything that would send something out or contact another computer is switched off. You can look at it, but not save it.')}</p> : null);

const goOnAs = async (id: string) => {
  try {
    // What was written last is saved first.
    await settle();
    await api('POST', '/api/demo/person', { id });
    await forget({ all: true });
    window.location.reload();
  } catch (error) { notifyError(error); }
};

export function DemoBar({ demo: { until, link, people }, me }: { demo: Demo; me: User }) {
  const [open, setOpen] = useState<'link' | 'again' | null>(null);
  useEffect(() => {
    if (!until) return;
    const timer = setTimeout(() => window.location.replace('/demo/ended'), Math.min(2 ** 31 - 1, Math.max(5000, Date.parse(until) - Date.now() + 40_000)));
    return () => clearTimeout(timer);
  }, [until]);
  return (
    <div className="demo-bar" role="region" aria-label={t('Demo')}>
      <p><strong>{t('Demo')}</strong> <span>{until ? t('Everything in it is deleted at {time}. Do not enter anything real.', { time: new Date(until).toLocaleTimeString(language(), { timeStyle: 'short' }) }) : t('Do not enter anything real.')}</span></p>
      <label>{t('You are')} <select value={me.id} onChange={(event) => void goOnAs(event.target.value)}>{people.map((person) => <option key={person.id} value={person.id}>{person.name}, {t(ROLES[person.role].one)}</option>)}</select></label>
      {link && <button type="button" className="button" onClick={() => setOpen('link')}>{t('Second window')}</button>}
      <button type="button" className="button" onClick={() => setOpen('again')}>{t('Start over')}</button>
      {open === 'link' && link && (
        <Dialog title={t('Write together')} onClose={() => setOpen(null)}>
          <p>{t('Open this link in a private window, in another browser or on your phone, or send it to someone. They come in as another person who works here, and you see each other write.')}</p>
          <div className="row">
            <input readOnly value={link} aria-label={t('Link')} onFocus={(event) => event.target.select()} />
            <button type="button" className="button primary" onClick={() => { if (navigator.clipboard) navigator.clipboard.writeText(link).then(() => notify(t('Link copied')), notifyError); else notify(t('Select the link and copy it with your keyboard.')); }}>{t('Copy')}</button>
          </div>
        </Dialog>
      )}
      {open === 'again' && (
        <Confirm title={t('Start over?')} action={t('Start over')} onClose={() => setOpen(null)} onConfirm={async () => {
          // A form, because the answer leads to the new demo and brings its cookies.
          const form = Object.assign(document.createElement('form'), { method: 'post', action: '/demo/again' });
          document.body.append(form);
          // The old one ends before the new one is there, and that must not lead away from here.
          setDemoEndedHandler(() => {});
          form.submit();
          await new Promise(() => {});
        }}>{t('Everything that was changed in this demo is deleted, and you get a new one.')}</Confirm>
      )}
    </div>
  );
}

/** Instead of signing in, because nobody in the demo has a password. */
export function WhoAreYou({ people }: { people: Person[] }) {
  return (
    <main className="auth">
      <h1>{t('Who do you want to be?')}</h1>
      <p className="hint">{t('In the demo, you go on as one of the people of the sample workspace.')}</p>
      <ul className="demo-people">
        {people.map((person) => <li key={person.id}><button type="button" onClick={() => void goOnAs(person.id)}><span className="avatar" style={{ background: colorOf(person.id) }}>{person.name[0]}</span> <span>{person.name}<small>{t(ROLES[person.role].one)}</small></span></button></li>)}
      </ul>
    </main>
  );
}
