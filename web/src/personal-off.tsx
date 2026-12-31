// Where admins turn Personal off, see who still has something in it, and answer people who want to read a closed space again.
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import { mayI } from './pages.ts';
import { Confirm, notify, notifyError } from './ui.tsx';
import { dayAndTime } from './vault/screens.tsx';
import { useVault } from './vault/vault.ts';
import { pagesOf, rich, t, tn } from './i18n.ts';

type State = {
  stage: 'on' | 'notice' | 'off'; until: string | null; days: { standard: number; max: number; maxOpen: number };
  people: { id: string; name: string; disabled: boolean; pages: number; spaces: number }[];
  asked: { id: string; person: string; reason: string; at: string }[]; open: { id: string; person: string; until: string }[];
};
const DAYS = [1, 3, 7, 14, 30];

/** `onChange` fetches the number of requests that the sidebar shows. */
export function PersonalOff({ asking, onChange }: { asking: number; onChange: () => Promise<void> }) {
  const [state, setState] = useState<State | null>(null);
  const [days, setDays] = useState('');
  const [sure, setSure] = useState<'end' | 'keep' | null>(null);
  const [busy, setBusy] = useState(false);
  const { ends } = useVault();
  const load = useCallback(() => api<State>('GET', '/api/personal').then(setState), []);
  // Also when someone else changed it, or someone asks for something.
  useEffect(() => { load().catch(notifyError); }, [load, asking, ends?.until, ends?.off]);
  if (!state) return null;
  const { stage, until, people, asked, open } = state;
  const act = async (path: string, body: object, done: string) => {
    setBusy(true);
    try { await api('POST', path, body); notify(done); } finally { setBusy(false); await Promise.all([load(), onChange()]).catch(notifyError); }
  };
  const answer = (id: string, given: number | null, done: string) => { act(`/api/personal/access/${id}`, { days: given }, done).catch(notifyError); };
  const notice = days === '' ? state.days.standard : Number(days);
  return (
    <section>
      <h2>{t('Turn Personal off')}</h2>
      {!mayI('settings.personal') && stage === 'on' && <p>{t('Personal is on. You do not have permission to turn it off.')}</p>}
      {stage === 'on' && mayI('settings.personal') && <>
        <p>{t('For when all work has to stay with the workspace. Everyone gets notice first. Nothing new goes into Personal from then on.')}</p>
        <p>{t('When the notice is over, pages that are not encrypted move to the My work of their owner. NotedEh cannot read encrypted spaces, so those are closed: their owner can only move everything to My work, or delete it.')}</p>
        <form className="fields" onSubmit={(event) => { event.preventDefault(); setSure('end'); }}>
          <label><span>{t('Days of notice')}</span><input type="number" min={1} max={state.days.max} step={1} value={days} placeholder={String(state.days.standard)} onChange={(event) => setDays(event.target.value)} /><small>{t('This cannot be changed once the notice is out, only called off.')}</small></label>
          <div><button className="button danger" disabled={busy}>{t('Turn Personal off…')}</button></div>
        </form>
      </>}
      {stage === 'notice' && <>
        <p>{rich('<b>Personal ends on {until}.</b> Everyone sees this in the sidebar, and people with something in Personal also above their pages.', { until: dayAndTime(until!), b: (text) => <strong>{text}</strong> })}</p>
        <div><button type="button" className="button" disabled={busy || !mayI('settings.personal')} onClick={() => setSure('keep')}>{t('Keep Personal')}</button></div>
      </>}
      {stage === 'off' && <>
        <p>{rich('<b>Personal is off</b> since {until}.', { b: (text) => <strong>{text}</strong>, until: dayAndTime(until!) })}</p>
        <div><button type="button" className="button" disabled={busy || !mayI('settings.personal')} onClick={() => setSure('keep')}>{t('Turn Personal on again')}</button></div>
      </>}
      {asked.length > 0 && mayI('personal.access') && <>
        <h3>{t('They want to read their closed space again')}</h3>
        <ul className="list asks">
          {asked.map(({ id, person, reason, at }) => (
            <li key={id}>
              <form onSubmit={(event) => { event.preventDefault(); const given = Number(new FormData(event.currentTarget).get('days')); answer(id, given, tn(given, '{person} can read it for a day', '{person} can read it for {count} days', { person })); }}>
                <div><b>{person}</b><small>{dayAndTime(at)}</small>{reason && <p>{reason}</p>}</div>
                <select name="days" aria-label={t('For how long')} defaultValue={7}>{DAYS.map((one) => <option key={one} value={one}>{tn(one, '1 day', '{count} days')}</option>)}</select>
                <button className="button primary" disabled={busy}>{t('Allow')}</button>
                <button type="button" className="button" disabled={busy} onClick={() => answer(id, null, t('{person} cannot read it', { person }))}>{t('Refuse')}</button>
              </form>
            </li>
          ))}
        </ul>
        <p className="hint">{t('They can only read it, not change or export it. You do not get to see what is in it.')}</p>
      </>}
      {open.length > 0 && mayI('personal.access') && <>
        <h3>{t('They can read their closed space')}</h3>
        <ul className="list asks">{open.map(({ id, person, until: end }) => <li key={id}><div><b>{person}</b><small>{t('until {end}', { end: dayAndTime(end) })}</small></div><button type="button" className="button" disabled={busy} onClick={() => answer(id, null, t('{person} can no longer read it', { person }))}>{t('End now')}</button></li>)}</ul>
      </>}
      {people.length > 0 && <>
        <h3>{t('Who has something in Personal')}</h3>
        <ul className="list asks">{people.map((person) => <li key={person.id}><div><b>{person.name}</b>{person.disabled && <small>{t('account is turned off')}</small>}</div><span className="hint">{[person.pages > 0 && pagesOf(person.pages), person.spaces > 0 && tn(person.spaces, '1 encrypted space', '{count} encrypted spaces')].filter(Boolean).join(', ')}</span></li>)}</ul>
        <p className="hint">{t('You only see how much, never what.')}</p>
      </>}
      {sure === 'end' && (
        <Confirm title={t('Turn Personal off for everyone?')} action={t('Start the notice')} onClose={() => setSure(null)} onConfirm={() => act('/api/personal/end', { days: notice }, t('The notice is out'))}>
          {t('Personal ends on {until}. People were told that only they can open these pages, so give them time to go through what is there.', { until: dayAndTime(new Date(Date.now() + notice * 24 * 60 * 60_000).toISOString()) })} {people.some((person) => person.disabled) && t('Some of them have an account that is turned off and will not see the notice. Their pages that are not encrypted move as well, and then an admin can take them over.')}</Confirm>
      )}
      {sure === 'keep' && (
        <Confirm title={stage === 'off' ? t('Turn Personal on again?') : t('Keep Personal?')} action={stage === 'off' ? t('Turn on') : t('Keep it')} danger={false} onClose={() => setSure(null)} onConfirm={() => act('/api/personal/keep', {}, stage === 'off' ? t('Personal is on again') : t('Personal stays'))}>
          {stage === 'off' ? t('Everyone starts with an empty Personal. What moved to My work stays there, and spaces that were closed stay closed.') : t('The notice is taken back. Nothing was moved or closed yet.')}
        </Confirm>
      )}
    </section>
  );
}
