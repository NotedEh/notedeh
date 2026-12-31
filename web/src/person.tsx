import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { ROLES, type Role } from '../../shared/permissions.ts';
import { api, type FoundPage, type PageSummary } from './api.ts';
import { PageGlyph } from './icons.tsx';
import { colorOf } from './live.ts';
import { titleOf, useMembers } from './pages.ts';
import { linkTo } from './router.ts';
import { formatDate } from './trash.tsx';
import { notify, notifyError } from './ui.tsx';
import { language, rich, t, tn } from './i18n.ts';

/** Goes next to the name of someone from outside, wherever others could take them for a colleague. */
export function Outside({ id }: { id: string | null | undefined }) {
  return useMembers().some((person) => person.id === id && person.external) ? <span className="outside" title={t('From outside the team')}>{t('External')}</span> : null;
}
/** A name that leads to the profile. Without an id, the account no longer exists. */
export const PersonLink = ({ id, children, className }: { id: string | null | undefined; children: ReactNode; className?: string }) => (id ? <><a className={className ?? 'person-link'} {...linkTo(`/person/${id}`)}>{children}</a><Outside id={id} /></> : <span className={className}>{children}</span>);

type Profile = {
  person: { id: string; name: string; role: Role; bio: string; timezone: string; disabled: boolean; email: string };
  pages: (FoundPage & Pick<PageSummary, 'kind'> & { at: string })[]; more: number;
};

const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** How many minutes a time zone is ahead of UTC right now. */
function offset(timeZone: string): number {
  const now = new Date();
  const at = (zone: string) => Date.parse(`${now.toLocaleString('sv', { timeZone: zone }).replace(' ', 'T')}Z`);
  return Math.round((at(timeZone) - at('UTC')) / 60_000);
}
function localTime(timeZone: string, mine: boolean): string {
  const ahead = (offset(timeZone) - offset(here)) / 60;
  const time = new Date().toLocaleString(language(), { timeZone, weekday: 'long', hour: 'numeric', minute: '2-digit' });
  return mine && ahead !== 0 ? t('{time}, not the time zone of this device', { time }) : ahead === 0 ? time : ahead > 0 ? tn(Math.abs(ahead), '{time}, 1 hour ahead of you', '{time}, {count} hours ahead of you', { time }) : tn(Math.abs(ahead), '{time}, 1 hour behind you', '{time}, {count} hours behind you', { time });
}
const zoneName = (zone: string) => zone.replaceAll('_', ' ');

export function PersonPage({ id, myId }: { id: string; myId: string }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const mine = id === myId;
  const load = useCallback(() => api<Profile>('GET', `/api/people/${encodeURIComponent(id)}`).then(setProfile, (problem: Error) => setError(problem.message)), [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (profile) document.title = profile.person.name; }, [profile]);
  if (error) return <main className="panel"><h1>{t('Person not found')}</h1><p>{error}</p></main>;
  if (!profile) return null;
  const { person, pages, more } = profile;
  const { name, bio, timezone, email } = person;
  return (
    <main className="panel person-page">
      <header>
        <span className="avatar" style={{ background: colorOf(id) }} aria-hidden="true">{name[0]}</span>
        <div>
          <h1>{name}</h1>
          <p className="hint">{person.role === 'external' ? t('External, from outside the team') : t(ROLES[person.role].one)}{mine && t(', this is you')}{person.disabled && t(', account turned off')}</p>
        </div>
        {mine && !editing && <button type="button" className="button" onClick={() => setEditing(true)}>{t('Edit profile')}</button>}
      </header>
      {editing ? <EditProfile person={person} onDone={() => { setEditing(false); void load(); }} onCancel={() => setEditing(false)} /> : (
        <>
          {bio ? <p className="bio">{bio}</p> : mine && <p className="hint">{t('Say something about yourself, so that colleagues know what to ask you.')}</p>}
          <dl className="page-details system">
            {timezone && <><dt>{t('Local time')}</dt><dd>{localTime(timezone, mine)}<br /><small>{zoneName(timezone)}</small></dd></>}
            {email && <><dt>{t('Email')}</dt><dd><a href={`mailto:${email}`}>{email}</a></dd></>}
          </dl>
        </>
      )}
      <section>
        <h2>{t('Worked on')}</h2>
        {pages.length === 0 ? <p className="hint">{t('No pages in the workspace that you can open.')}</p> : (
          <ul className="list">
            {pages.map((page) => (
              <li key={page.id}><a {...linkTo(`/page/${page.id}`)}><PageGlyph icon={page.icon} kind={page.kind} /><span className="grow">{titleOf(page)}{page.parentTitle && <small>{t('in {parentTitle}', { parentTitle: page.parentTitle })}</small>}</span><small title={formatDate(page.at)}>{new Date(page.at).toLocaleDateString(language(), { dateStyle: 'medium' })}</small></a></li>
            ))}
          </ul>
        )}
        {more > 0 && <p className="hint">{t('And {more} more from before that.', { more })}</p>}
        <p className="hint">{mine ? t('Colleagues see the pages here that they can open themselves. My work and Personal are never in this list.') : t('Only pages in the workspace that you can open.')}</p>
      </section>
    </main>
  );
}

function EditProfile({ person, onDone, onCancel }: { person: Profile['person']; onDone: () => void; onCancel: () => void }) {
  const zones = useMemo(() => [...new Set([...Intl.supportedValuesOf('timeZone'), here, ...(person.timezone ? [person.timezone] : [])])].sort(), [person.timezone]);
  const [zone, setZone] = useState(person.timezone);
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    api('PUT', '/api/me/profile', Object.fromEntries(new FormData(event.currentTarget))).then(() => { notify(t('Profile saved')); onDone(); }, notifyError);
  };
  return (
    <form className="edit-profile" onSubmit={save}>
      <label><span>{t('About you')}</span><textarea name="bio" rows={3} maxLength={500} defaultValue={person.bio} placeholder={t('What you do, and what people can ask you')} autoFocus /></label>
      <label><span>{t('Time zone')}</span>
        <select name="timezone" value={zone} onChange={(event) => setZone(event.target.value)}><option value="">{t('Not shown')}</option>{zones.map((name) => <option key={name} value={name}>{zoneName(name)}</option>)}</select>
      </label>
      {zone !== here && <p><button type="button" className="button small" onClick={() => setZone(here)}>{t('Use the one of this device, {here}', { here: zoneName(here) })}</button></p>}
      <p className="hint">{rich('Everyone in this workspace can see both, and your email address. Your name is changed under <a>My account</a>.', { a: (text) => <a {...linkTo('/settings')}>{text}</a> })}</p>
      <div className="row"><button className="button primary">{t('Save')}</button><button type="button" className="button" onClick={onCancel}>{t('Cancel')}</button></div>
    </form>
  );
}
