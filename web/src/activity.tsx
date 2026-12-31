import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CHATS, isChat } from '../../shared/news.ts';
import { isOpenRole, isPermission, PERMISSIONS, ROLES, type Choice } from '../../shared/permissions.ts';
import { api } from './api.ts';
import { colorOf } from './live.ts';
import { mayI, useMembers } from './pages.ts';
import { linkTo } from './router.ts';
import { dayOnly } from './trash.tsx';
import { notifyError } from './ui.tsx';
import { dayAndTime } from './vault/screens.tsx';
import { pagesOf, language, rich, t, tn } from './i18n.ts';

type Detail = {
  title?: string; database?: boolean; space?: 'workspace' | 'work'; to?: 'workspace' | 'work'; pages?: number; role?: string; note?: string; with?: string; off?: boolean; ended?: boolean; from?: string;
  inherit?: boolean; inside?: boolean; everyone?: 'edit' | 'view' | 'none'; people?: { id: string; level: string }[]; groups?: { name: string; level: string }[]; name?: string; added?: string[]; removed?: string[]; /** Names of groups that were put inside, or taken out. */ in?: string[]; out?: string[]; changes?: Record<string, unknown> | { who: string; permission: string; choice: Choice }[]; step?: string; until?: string; spaces?: number;
};
type Entry = { id: string; at: string; kind: string; actor: string | null; actorName: string | null; targetName: string | null; pageId: string | null; detail: Detail; ip: string | null; canOpen: boolean };

const GROUPS = { '': t('Everything'), opened: t('Opened pages'), pages: t('Sharing, moving and deleting'), copies: t('Exports and imports'), signin: t('Signing in'), people: t('People and accounts'), settings: t('Admin settings') };
const SETTINGS: Record<string, string> = {
  externalLinks: t('links for people outside'), workspace: t('name of the workspace'), color: t('color'), sidebar: t('color in the sidebar'), logo: t('logo'), logo_dark: t('logo for dark backgrounds'), language: t('language'),
  uploadMb: t('largest file'), importMb: t('largest import'), backupHours: t('hours between backups'), backupKeep: t('number of backups'), linkPreviews: t('link previews'), activityDays: t('days in the activity log'),
  personalSpaces: t('number of Personal spaces'), personalMb: t('size of a Personal space in MB'), address: t('address'), google: t('sign-in with Google'), mail: t('email'), slack: 'Slack', discord: 'Discord',
};
const LOOKS = ['color', 'logo', 'logo_dark'];
const way = (id: string | undefined) => (id === 'google' ? 'Google' : isChat(id) ? CHATS[id] : t('a password'));
const role = (name: string | undefined) => (name === 'super' ? t('a super admin') : name === 'admin' ? t('an admin') : name === 'external' ? t('someone from outside') : t('a member'));
const SAID: Record<Choice, string> = { allow: t('allowed'), none: t('not set'), block: t('blocked') };
/** What changed in the matrix, by who it is about. */
function permitted(changes: { who: string; permission: string; choice: Choice }[]): string {
  const by = new Map<string, string[]>();
  for (const { who, permission, choice } of changes) by.set(who, [...(by.get(who) ?? []), `“${isPermission(permission) ? t(PERMISSIONS[permission].label) : permission}” ${SAID[choice]}`]);
  return [...by].map(([who, said]) => `${isOpenRole(who) ? t(ROLES[who].many) : who}: ${said.join(', ')}`).join('; ');
}
/** What a setting is now. */
function setTo(key: string, value: unknown): string {
  const name = SETTINGS[key] ?? key;
  if (value === null) return key === 'mail' || isChat(key) ? t('{name} off', { name }) : LOOKS.includes(key) ? t('{name} back to the standard one', { name }) : t('{name} back to the value of .env', { name });
  if (value === true) return key.startsWith('logo') ? t('{name} to another picture', { name }) : t('{name} on', { name });
  return value === false ? t('{name} off', { name }) : t('{name} to {value}', { name, value: String(value) });
}
const bold = (text: ReactNode) => <b>{text}</b>;

/** What someone did, after their name. Every sentence starts with what they did, and languages put the rest where it belongs. */
function sentence(entry: Entry, nameOf: (id: string) => string): ReactNode {
  const { kind, detail, targetName, pageId, canOpen } = entry;
  const who = <b>{targetName ?? t('someone')}</b>;
  const title = detail.title || t('Untitled');
  const page = detail.title === undefined ? t('a page in My work') : canOpen ? <a {...linkTo(`/page/${pageId}`)}>{title}</a> : <b>{title}</b>;
  const inside = (detail.pages ?? 1) > 1 && ` ${tn(detail.pages! - 1, 'with 1 page inside', 'with {count} pages inside')}`;
  const pages = pagesOf(detail.pages);
  const until = detail.until ? t('until {day}', { day: dayAndTime(detail.until) }) : t('without an end date');
  const work = detail.to === 'work' || detail.space === 'work';
  const names = (ids: string[]) => ids.map(nameOf).join(', ');
  switch (kind) {
    case 'signed-in': return t('signed in with {way}', { way: way(detail.with) });
    case 'sign-in-failed': return !targetName ? t('tried to sign in with an email address that nobody uses') : detail.off ? rich('tried to sign in as {who}, whose account is turned off', { who }) : rich('tried to sign in as {who} with a wrong password', { who });
    case 'joined': return t('joined as {role}', { role: role(detail.role) });
    case 'password-changed': return t('changed their password');
    case 'reset-link': return rich('made a password reset link for {who}', { who });
    case 'reset-used': return t('chose a new password with a reset link');
    case 'renamed': return rich('changed their name from <b>{from}</b> to <b>{to}</b>', { from: detail.from, to: detail.to, b: bold });
    case 'connected': return t('connected an account of {way}', { way: way(detail.with) });
    case 'disconnected': return t('disconnected their account of {way}', { way: way(detail.with) });
    case 'invited': return !detail.note ? t('made an invite link for {role}', { role: role(detail.role) }) : detail.role === 'member' ? rich('made an invite link for <b>{note}</b>', { note: detail.note, b: bold }) : rich('made an invite link for <b>{note}</b>, as {role}', { note: detail.note, role: role(detail.role), b: bold });
    case 'invite-cancelled': return detail.note ? rich('cancelled the invite for <b>{note}</b>', { note: detail.note, b: bold }) : t('cancelled an invite');
    case 'role-changed': return rich('made {who} {role}', { who, role: role(detail.role) });
    case 'end-changed': return rich('made the account of {who} end on {day}', { who, day: dayOnly(detail.until!) });
    case 'turned-off': return detail.ended ? rich('The account of {who} ended and was turned off', { who }) : rich('turned off the account of {who}', { who });
    case 'turned-on': return rich('turned on the account of {who}', { who });
    case 'work-taken': return rich('took over {pages} from the My work of {who}', { pages, who });
    case 'group-added': return <>{rich('added the group <b>{name}</b>', { name: detail.name, b: bold })}{[detail.added?.length && t('with {names}', { names: names(detail.added) }), detail.in?.length && t('with {names} inside it', { names: detail.in.join(', ') })].filter(Boolean).map((part) => `, ${part}`)}</>;
    case 'permissions-changed': return t('changed permissions. {changes}', { changes: permitted(Array.isArray(detail.changes) ? detail.changes : []) });
    case 'group-removed': return rich('deleted the group <b>{name}</b>', { name: detail.name, b: bold });
    case 'group-changed': return <>{rich('changed the group <b>{name}</b>', { name: detail.name, b: bold })}: {[
      detail.from !== undefined && t('was called {name}', { name: detail.from }), detail.added?.length && t('added {names}', { names: names(detail.added) }), detail.removed?.length && t('removed {names}', { names: names(detail.removed) }),
      detail.in?.length && t('put {names} inside it', { names: detail.in.join(', ') }), detail.out?.length && t('took {names} out of it', { names: detail.out.join(', ') })].filter(Boolean).join('; ')}</>;
    case 'page-opened': return rich('opened {page}', { page });
    case 'page-shared': {
      if (detail.inherit) return rich('set {page} to follow the page it is in', { page });
      const people = [...(detail.groups ?? []).map((group) => ({ name: t('the group {name}', { name: group.name }), level: group.level })), ...(detail.people ?? []).map((person) => ({ name: nameOf(person.id), level: person.level }))]
        .map(({ name, level }) => (level === 'edit' ? t('{name} (can edit)', { name }) : t('{name} (can view)', { name })));
      const everyone = detail.everyone === 'edit' ? [t('everyone can edit')] : detail.everyone === 'view' ? [t('everyone can view')] : people.length === 0 ? [t('only admins')] : [];
      return rich('shared {page}: {who}', { page, who: detail.everyone === 'none' && people.length > 0 ? t('only {names}', { names: people.join(', ') }) : [...everyone, ...people].join(', ') });
    }
    case 'link-made': return detail.inside ? rich('made a link for people outside to {page} and the pages inside, {until}', { page, until }) : rich('made a link for people outside to {page}, {until}', { page, until });
    case 'link-changed': return detail.inside ? rich('changed the link for people outside to {page}: with the pages inside, {until}', { page, until }) : rich('changed the link for people outside to {page}: without the pages inside, {until}', { page, until });
    case 'link-removed': return rich('turned off the link for people outside to {page}', { page });
    case 'page-moved': return work ? rich('moved {page} to their My work', { page }) : rich('moved {page} to the workspace', { page });
    case 'page-trashed': return rich('moved {page}{inside} to the trash', { page, inside });
    case 'page-restored': return rich('brought back {page} from the trash', { page });
    case 'page-deleted': return rich('deleted {page}{inside} forever', { page, inside });
    case 'page-copied': return rich('made a copy of {page}{inside}', { page, inside });
    case 'page-kept': return rich('keeps a copy of {page} on a device', { page });
    case 'exported': return pageId ? rich('exported {page}{inside}', { page, inside }) : work ? t('exported their My work, {pages}', { pages }) : t('exported the workspace, {pages}', { pages });
    case 'imported': return work ? t('imported {pages} into their My work', { pages }) : t('imported {pages} into the workspace', { pages });
    case 'settings-changed': return t('changed the settings: {changes}', { changes: Object.entries(detail.changes ?? {}).map(([key, value]) => setTo(key, value)).join(', ') });
    case 'personal-off': return detail.step === 'planned' ? t('started to turn off Personal. It ends on {day}', { day: dayAndTime(detail.until!) }) : detail.step === 'kept' ? t('kept Personal after all') : detail.step === 'on' ? t('turned Personal on again')
      : t('turned off Personal: {pages} moved to My work, {spaces} closed', { pages, spaces: tn(detail.spaces ?? 0, '1 encrypted space', '{count} encrypted spaces') });
    case 'personal-access': return detail.step === 'asked' ? t('asked to read their closed Personal again') : detail.step === 'allowed' ? rich('allowed {who} to read their closed Personal until {day}', { who, day: dayAndTime(detail.until!) })
      : detail.step === 'refused' ? rich('refused to let {who} read their closed Personal', { who }) : rich('no longer lets {who} read their closed Personal', { who });
    default: return kind;
  }
}

const dayOf = (at: string) => new Date(at).toLocaleDateString(language(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/** With the permission for it, people see everyone. Others see only themselves. The server decides which. */
export function Activity() {
  const all = mayI('activity');
  const people = useMembers();
  const [filter, setFilter] = useState<{ group: string; person: string; page: { id: string; title: string } | null }>({ group: '', person: '', page: null });
  const [found, setFound] = useState<{ entries: Entry[]; more: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);
  const load = useCallback(async (before?: string) => {
    const number = ++asked.current;
    setBusy(true);
    try {
      const query = new URLSearchParams({ group: filter.group, person: filter.person, page: filter.page?.id ?? '', before: before ?? '' });
      const next = await api<{ entries: Entry[]; more: boolean }>('GET', `/api/activity?${query}`);
      // Someone who chooses quickly only wants the last answer.
      if (number === asked.current) setFound((old) => ({ entries: [...(before && old ? old.entries : []), ...next.entries], more: next.more }));
    } finally { if (number === asked.current) setBusy(false); }
  }, [filter]);
  useEffect(() => { load().catch(notifyError); }, [load]);
  const nameOf = (id: string) => people.find((person) => person.id === id)?.name ?? 'someone';
  const days = new Map<string, Entry[]>();
  for (const entry of found?.entries ?? []) days.set(dayOf(entry.at), [...(days.get(dayOf(entry.at)) ?? []), entry]);
  return (
    <main className="panel activity">
      <h1>{all ? t('Activity') : t('My activity')}</h1>
      {all
        ? <p className="hint">{t('What people did in the workspace and with accounts. What is in Personal is never in here. My work is only in here without titles. Opening the same page again within an hour counts once.')} {mayI('settings.backups') && <>{rich('<a>Admin settings</a> has how long it is kept.', { a: (text) => <a {...linkTo('/admin/activity')}>{text}</a> })}</>}</p>
        : <p className="hint">{t('What NotedEh keeps about what you did, and who tried to get into your account. Admins can see this too. What is in Personal is never in here. My work is only in here without titles. Opening the same page again within an hour counts once.')}</p>}
      <div className="row">
        <select aria-label={t('Kind')} value={filter.group} onChange={(event) => setFilter({ ...filter, group: event.target.value })}>{Object.entries(GROUPS).filter(([id]) => all || id !== 'settings').map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        {all && <select aria-label={t('Person')} value={filter.person} onChange={(event) => setFilter({ ...filter, person: event.target.value })}><option value="">{t('Everyone')}</option>{people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>}
        {filter.page && <button type="button" className="button" onClick={() => setFilter({ ...filter, page: null })}>{t('Only “{title}” ✕', { title: filter.page.title })}</button>}
      </div>
      {found && found.entries.length === 0 && <p>{t('Nothing here yet.')}</p>}
      {[...days].map(([day, entries]) => (
        <section key={day}>
          <h2>{day}</h2>
          <ul className="list">
            {entries.map((entry) => (
              <li key={entry.id}>
                <span className="avatar" style={entry.actor ? { background: colorOf(entry.actor) } : undefined}>{entry.actorName?.[0] ?? '?'}</span>
                <div>{!entry.detail.ended && <b>{entry.actorName ?? t('Someone')}</b>} {sentence(entry, nameOf)}{entry.ip && <small>{t('from {ip}', { ip: entry.ip })}</small>}</div>
                {entry.pageId && entry.detail.title !== undefined && !filter.page && <button type="button" className="button small" onClick={() => setFilter({ ...filter, page: { id: entry.pageId!, title: entry.detail.title || t('Untitled') } })}>{t('Only this page')}</button>}
                <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString(language(), { timeStyle: 'short' })}</time>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {found?.more && <button type="button" className="button" disabled={busy} onClick={() => load(found.entries.at(-1)!.id).catch(notifyError)}>{busy ? t('One moment…') : t('Show more')}</button>}
    </main>
  );
}
