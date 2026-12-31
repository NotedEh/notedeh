import { DemoHint } from './demo.tsx';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, type Invite, type Member, type User } from './api.ts';
import { ROLES, type Permission, type Role } from '../../shared/permissions.ts';
import { Groups, useGroups } from './groups.tsx';
import { groupsOf, PermissionMatrix } from './permissions.tsx';
import { loadPages, mayI } from './pages.ts';
import { PersonLink } from './person.tsx';
import { linkTo, navigate } from './router.ts';
import { dayOnly, formatDate } from './trash.tsx';
import { Confirm, Dialog, notify, notifyError } from './ui.tsx';
import { pagesOf, t } from './i18n.ts';

/** A one-time link. It is only shown once, because the server keeps just a hash of it. */
function LinkBox({ link, onClose }: { link: { url: string; text: string }; onClose: () => void }) {
  return (
    <div className="link-box">
      <p>{link.text}</p>
      <div className="row">
        <input readOnly value={link.url} aria-label={t('Link')} onFocus={(event) => event.target.select()} />
        <button type="button" className="button primary" onClick={() => {
          // The clipboard is only available over HTTPS or on localhost; the field can still be copied by hand.
          if (navigator.clipboard) navigator.clipboard.writeText(link.url).then(() => notify(t('Link copied')), notifyError);
          else notify(t('Select the link and copy it with your keyboard.'));
        }}>{t('Copy')}</button>
        <button type="button" className="button" onClick={onClose}>{t('Done')}</button>
      </div>
    </div>
  );
}


/** Turning off an account is the only moment an admin is offered someone's work pages. */
function TurnOff({ member, onClose, onDone }: { member: Member; onClose: () => void; onDone: (take: boolean) => Promise<unknown> }) {
  const count = member.workPages ?? 0;
  const [take, setTake] = useState(count > 0);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={t('Turn off the account of {name}?', { name: member.name })} onClose={onClose}
      action={<button type="button" className="button danger" disabled={busy} onClick={() => { setBusy(true); onDone(take).finally(onClose); }}>{t('Turn off')}</button>}>
      <p>{t('{name} is signed out everywhere and cannot sign in until an admin turns the account on again.', { name: member.name })}</p>
      {count > 0
        ? <label className="toggle"><input type="checkbox" checked={take} onChange={(event) => setTake(event.target.checked)} /><span>{t('Move {count} from their My work to mine', { count: pagesOf(count) })}</span></label>
        : <p>{t('There is nothing in their My work.')}</p>}
      <p className="hint">{count > 0 && `${t('If you leave them, you can still take them over later.')} `}{t('Nobody can open or take over their Personal pages.')}</p>
    </Dialog>
  );
}

const DAY = 24 * 60 * 60_000;
/** A day from now on, as a date field writes it. */
const dayIn = (days: number) => new Date(Date.now() + days * DAY).toLocaleDateString('sv');
/** Until the end of that day, where the person who chooses it is. */
const endOf = (day: string) => new Date(`${day}T23:59:59`).toISOString();
/** What "Extend" adds, but never more than an account can last. */
const longer = (endsAt: string) => new Date(Math.min(Math.max(Date.parse(endsAt), Date.now()) + 90 * DAY, Date.now() + 365 * DAY)).toISOString();

const TABS = { people: t('People'), groups: t('Groups'), permissions: t('Permissions') };
type Tab = keyof typeof TABS;
const NEEDS: Record<Tab, Permission[]> = { people: ['people.manage', 'people.invite', 'people.outside'], groups: ['groups'], permissions: ['permissions', 'groups', 'people.manage'] };
export const peopleTabs = () => (Object.keys(TABS) as Tab[]).filter((tab) => mayI(...NEEDS[tab]));

/** Who can sign in here, the groups they are in, and what these can do. `path` says what is shown. */
export function People({ path, user, onUserChange }: { path: string; user: User; onUserChange: () => Promise<void> }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [invited, setInvited] = useState<Role | null>(null);
  /** Whose side is about to change, from the team to outside or back. */
  const [changing, setChanging] = useState<{ member: Member; role: Role } | null>(null);
  const [link, setLink] = useState<{ url: string; text: string } | null>(null);
  const [turningOff, setTurningOff] = useState<Member | null>(null);
  /** What this person is about to make of themselves. */
  const [steppingDown, setSteppingDown] = useState<Role | null>(null);
  const { groups, reload: loadGroups } = useGroups();
  const groupNames = (id: string) => groupsOf(id, groups).map((group) => group.name).join(', ');
  const manages = mayI('people.manage');
  const load = useCallback(async () => {
    const data = await api<{ members: Member[]; invites: Invite[] }>('GET', '/api/members');
    setMembers(data.members);
    setInvites(data.invites);
  }, []);
  const tabs = peopleTabs();
  const tab = tabs.find((one) => one === path.split('/')[2]) ?? tabs[0];
  useEffect(() => { load().catch(notifyError); if (manages) loadGroups().catch(notifyError); }, [load, loadGroups, manages]);
  if (!members) return null;
  /** What someone can be made. Only a super admin makes another one. */
  const roles = (Object.keys(ROLES) as Role[]).reverse().filter((role) => role !== 'super' || user.role === 'super');
  /** Members first, because that is what most people are. */
  const invitable = (['member', 'external', 'admin', 'super'] as Role[]).filter((role) => (role === 'member' ? mayI('people.invite') : role === 'external' ? mayI('people.outside') : manages && roles.includes(role)));

  /** Somebody has to be able to change everything. */
  const supers = members.filter((member) => member.role === 'super' && !member.disabled);
  const isLast = (member: Member) => supers.length === 1 && supers[0].id === member.id;
  const lessThan = (role: Role) => Object.keys(ROLES).indexOf(role) > Object.keys(ROLES).indexOf(user.role);

  const invite = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const { until, ...values } = Object.fromEntries(new FormData(form)) as Record<string, string>;
    api<{ path: string }>('POST', '/api/invites', { ...values, role, ...(role === 'external' && { endsAt: endOf(until) }) }).then(({ path }) => {
      setLink({ url: window.location.origin + path, text: t('Send this link to {note}. It works once and expires in 7 days.', { note: String(values.note || '') || t('the person you are inviting') }) });
      form.reset();
      return load();
    }).catch(notifyError);
  };
  const role = invited && invitable.includes(invited) ? invited : invitable[0];
  const change = (member: Member, body: object) => api('PATCH', `/api/members/${member.id}`, body).then(() => (member.id === user.id ? onUserChange() : undefined)).catch(notifyError).finally(() => load().catch(notifyError));
  const extend = (member: Member) => {
    const endsAt = longer(member.endsAt!);
    api('PATCH', `/api/members/${member.id}`, { endsAt }).then(() => { notify(t('The account of {name} now ends on {day}', { name: member.name, day: dayOnly(endsAt) })); return load(); }).catch(notifyError);
  };
  const takeWork = async (member: Member) => {
    const { pageId } = await api<{ pageId: string }>('POST', `/api/members/${member.id}/take-work`);
    await loadPages();
    notify(t('The work pages of {name} are now in your My work', { name: member.name }));
    navigate(`/page/${pageId}`);
  };
  const turnOff = async (member: Member, take: boolean) => {
    try {
      await api('PATCH', `/api/members/${member.id}`, { disabled: true });
      if (take) await takeWork(member);
    } catch (error) { notifyError(error); }
    await load().catch(notifyError);
  };
  const reset = (member: Member) => api<{ path: string }>('POST', `/api/members/${member.id}/reset`)
    .then(({ path }) => setLink({ url: window.location.origin + path, text: t('Send this link to {name} to choose a new password. It works once and expires in 24 hours.', { name: member.name }) })).catch(notifyError);

  return (
    <main className="panel" data-wide={tab === 'permissions' || undefined}>
      <h1>{t('People')}</h1>
      {tabs.length > 1 && (
        <nav className="admin-tabs" aria-label={t('People')}>
          {tabs.map((id) => <a key={id} {...linkTo(id === tabs[0] ? '/people' : `/people/${id}`)} aria-current={id === tab ? 'page' : undefined}>{TABS[id]}</a>)}
        </nav>
      )}
      {tab === 'people' && <DemoHint />}
      {tab === 'people' && <section>
        <form className="row" onSubmit={invite}>
          <input name="note" placeholder={t('Who is it for?')} aria-label={t('Who is it for?')} maxLength={100} />
          {invitable.length > 1 && <select value={role} aria-label={t('Role')} onChange={(event) => setInvited(event.target.value as Role)}>{invitable.map((one) => <option key={one} value={one}>{t(ROLES[one].one)}</option>)}</select>}
          {role === 'external' && <label className="until"><span>{t('Account ends on')}</span><input name="until" type="date" required defaultValue={dayIn(90)} min={dayIn(1)} max={dayIn(365)} /></label>}
          <button className="button primary">{t('Create invite link')}</button>
        </form>
        {role === 'external' && <p className="hint">{t('For people from outside the team. They only open pages that are shared with them by name or through a group, only see the people they work with there, and have no Personal space. Their account is turned off by itself on that day.')}</p>}
        {link && <LinkBox link={link} onClose={() => setLink(null)} />}
        <ul className="list">
          {manages && members.map((member) => {
            const above = member.role === 'super' && user.role !== 'super';
            return (
            <li key={member.id} data-off={member.disabled || undefined}>
              <div><PersonLink id={member.id}>{member.name}</PersonLink>{member.id === user.id && ` (${t('you')})`}<small>{member.email}{member.disabled && t(', account turned off')}{isLast(member) && ` · ${t('the only Super Admin')}`}{member.endsAt && !member.disabled && ` · ${t('ends on {day}', { day: dayOnly(member.endsAt) })}`}{groupNames(member.id) && ` · ${groupNames(member.id)}`}</small></div>
              <select value={member.role} disabled={above || isLast(member)} title={above ? t('Only a super admin can change this account') : isLast(member) ? t('NotedEh always needs a Super Admin. Make someone else one first.') : undefined} aria-label={t('Role of {name}', { name: member.name })} onChange={(event) => { const role = event.target.value as Role; if (member.id === user.id && lessThan(role)) setSteppingDown(role); else if ((role === 'external') !== (member.role === 'external')) setChanging({ member, role }); else change(member, { role }); }}>{(above ? ['super' as const] : roles).map((role) => <option key={role} value={role}>{t(ROLES[role].one)}</option>)}</select>
              {member.endsAt && !member.disabled && !above && Date.parse(longer(member.endsAt)) - Date.parse(member.endsAt) > DAY && <button type="button" className="button" title={t('Until {day}', { day: dayOnly(longer(member.endsAt)) })} onClick={() => extend(member)}>{t('Extend')}</button>}
              {member.id !== user.id && !above && <button type="button" className="button" disabled={member.disabled} onClick={() => reset(member)}>{t('Reset password')}</button>}
              {member.id !== user.id && !above && <button type="button" className="button" onClick={() => (member.disabled ? change(member, { disabled: false }) : setTurningOff(member))}>{member.disabled ? t('Turn on') : t('Turn off')}</button>}
              {member.disabled && Boolean(member.workPages) && <button type="button" className="button" onClick={() => takeWork(member).catch((error) => { notifyError(error); return load(); }).catch(notifyError)}>{t('Take over {workPages}', { workPages: pagesOf(member.workPages!) })}</button>}
            </li>
            );
          })}
          {invites.map((item) => (
            <li key={item.id}>
              <div>{item.note || t('Unnamed invite')}<small>{t('Invited as {one}, expires {expiresAt}', { one: t(ROLES[item.role].one), expiresAt: formatDate(item.expiresAt) })}{item.endsAt && ` · ${t('the account ends on {day}', { day: dayOnly(item.endsAt) })}`}</small></div>
              <button type="button" className="button" onClick={() => api('DELETE', `/api/invites/${item.id}`).then(load).catch(notifyError)}>{t('Cancel invite')}</button>
            </li>
          ))}
        </ul>
        {!manages && invites.length === 0 && <p className="hint">{t('Invites that you make are listed here until someone uses them.')}</p>}
      </section>}
      {tab === 'groups' && <Groups groups={groups} members={members} onChange={loadGroups} />}
      {tab === 'permissions' && <PermissionMatrix groups={groups} members={members} reload={loadGroups} />}
      {changing && (
        <Confirm title={changing.role === 'external' ? t('Make {name} someone from outside?', { name: changing.member.name }) : t('Make {name} part of the team?', { name: changing.member.name })} action={t('Change role')} onConfirm={() => change(changing.member, { role: changing.role })} onClose={() => setChanging(null)}>
          {changing.role === 'external'
            ? t('They lose every page that is open to everyone, and keep the ones with their own name or a group of theirs on them. They keep My work. Their account ends in 90 days, unless you extend it.')
            : t('They can open every page that is open to everyone on the team, and see the names of all people. Their account no longer ends by itself.')}
        </Confirm>
      )}
      {steppingDown && (
        <Confirm title={t('Give up your own role?')} action={t('Give it up')} onConfirm={() => change(members.find((member) => member.id === user.id)!, { role: steppingDown })} onClose={() => setSteppingDown(null)}>
          {t('You become: {role}. You cannot undo this yourself. Someone with your current role has to give it back.', { role: t(ROLES[steppingDown].one) })}
        </Confirm>
      )}
      {turningOff && <TurnOff member={turningOff} onClose={() => setTurningOff(null)} onDone={(take) => turnOff(turningOff, take)} />}
    </main>
  );
}
