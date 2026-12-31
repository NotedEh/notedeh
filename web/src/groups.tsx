import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { reach, ROLES } from '../../shared/permissions.ts';
import { api, type FullGroup, type Member } from './api.ts';
import { LockIcon } from './icons.tsx';
import { mayI, titleOf } from './pages.ts';
import { Outside } from './person.tsx';
import { linkTo } from './router.ts';
import { Confirm, Dialog, notify, notifyError } from './ui.tsx';
import { pagesOf, t, tn } from './i18n.ts';


export function useGroups(): { groups: FullGroup[]; reload: () => Promise<void> } {
  const [groups, setGroups] = useState<FullGroup[]>([]);
  const reload = useCallback(() => api<{ groups: FullGroup[] }>('GET', '/api/groups').then((data) => setGroups(data.groups)), []);
  return { groups, reload };
}

const withOrWithout = (id: string, add: boolean) => (before: Set<string>) => { const next = new Set(before); if (add) next.add(id); else next.delete(id); return next; };
/** Everyone in a group, also through the groups inside it. */
const everyoneIn = (group: FullGroup, groups: FullGroup[]) => new Set([...reach([group.id], (id) => groups.find((one) => one.id === id)?.groups ?? [])].flatMap((id) => groups.find((one) => one.id === id)?.people ?? []));

/** Makes a group, or changes one. */
function GroupDialog({ group, groups, members, onDone, onClose }: { group: FullGroup | null; groups: FullGroup[]; members: Member[]; onDone: () => Promise<void>; onClose: () => void }) {
  const [people, setPeople] = useState(() => new Set(group?.people));
  const [inner, setInner] = useState(() => new Set(group?.groups));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name'));
    setBusy(true);
    api(group ? 'PATCH' : 'POST', group ? `/api/groups/${group.id}` : '/api/groups', { name, people: [...people], groups: [...inner] })
      .then(async () => { notify(t('Group saved')); await onDone(); onClose(); }, (problem: Error) => setError(problem.message)).finally(() => setBusy(false));
  };
  const others = groups.filter((one) => one.id !== group?.id);
  /** With this one inside, the group would be inside itself. */
  const circles = (id: string) => group !== null && reach([id], (outer) => groups.find((one) => one.id === outer)?.groups ?? []).has(group.id);
  const said = Object.values(group?.choices ?? {}).filter((choice) => choice !== 'none').length;
  return (
    <Dialog title={group ? group.name : t('New group')} onClose={onClose}>
      <form className="vault-form" onSubmit={submit}>
        <label><span>{t('Name')}</span><input name="name" required maxLength={100} defaultValue={group?.name} autoFocus={!group} autoComplete="off" /></label>
        <fieldset className="checks">
          <legend>{t('People in it')}</legend>
          {members.filter((member) => people.has(member.id) || (!member.disabled && (!member.external || mayI('people.outside')))).map(({ id, name, role, disabled }) => (
            <label key={id} className="check-line">
              <input type="checkbox" checked={people.has(id)} onChange={(event) => setPeople(withOrWithout(id, event.target.checked))} />
              <span>{name}{disabled && t(', account turned off')}{role === 'external' ? <Outside id={id} /> : role !== 'member' && <small><LockIcon size={11} />{t('{one}, can open every workspace page anyway', { one: t(ROLES[role].one) })}</small>}</span>
            </label>
          ))}
        </fieldset>
        {others.length > 0 && (
          <fieldset className="checks">
            <legend>{t('Groups in it')}</legend>
            {others.map(({ id, name }) => (
              <label key={id} className="check-line">
                <input type="checkbox" checked={inner.has(id)} disabled={circles(id)} onChange={(event) => setInner(withOrWithout(id, event.target.checked))} />
                <span>{name}{circles(id) && <small>{t('{name} is inside it already', { name: group!.name })}</small>}</span>
              </label>
            ))}
          </fieldset>
        )}
        {others.length > 0 && <p className="hint">{t('Everyone in a group that is inside this one is in this one too, with what it can open and do.')}</p>}
        {group && (
          <div>
            <h3>{t('What this group can open')}</h3>
            {group.pages.length === 0
              ? <p className="hint">{t('No page is shared with it yet. Open a page and choose this group under Share.')}</p>
              : <ul className="list">{group.pages.map((page) => <li key={page.id}><div><a {...linkTo(`/page/${page.id}`)}>{titleOf(page)}</a></div><small>{page.level === 'edit' ? t('Can edit') : t('Can read')}</small></li>)}</ul>}
            <p className="hint">{t('Pages inside these come along. So do pages that are open to everyone.')}</p>
            <h3>{t('What it can do')}</h3>
            <p>{said === 0 ? t('It allows and blocks nothing itself.') : tn(said, 'It allows or blocks 1 thing.', 'It allows or blocks {count} things.')} <a {...linkTo('/people/permissions')}>{t('See the permissions')}</a></p>
          </div>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button className="button primary" disabled={busy}>{t('Save group')}</button>
          {group && <button type="button" className="button danger" onClick={() => setDeleting(true)}>{t('Delete group')}</button>}
        </div>
      </form>
      {deleting && group && (
        <Confirm title={t('Delete the group {name}?', { name: group.name })} action={t('Delete group')} onClose={() => setDeleting(false)} onConfirm={async () => { await api('DELETE', `/api/groups/${group.id}`); notify(t('Group deleted')); await onDone(); onClose(); }}>
          {group.pages.length > 0
            ? t('Its people lose what they could do through it on {pages}. No page is deleted, and none becomes open to more people.', { pages: pagesOf(group.pages.length) })
            : t('No page is shared with it. The people stay.')}
          {said > 0 && ` ${t('What it allowed or blocked no longer counts.')}`}
        </Confirm>
      )}
    </Dialog>
  );
}

export function Groups({ groups, members, onChange }: { groups: FullGroup[]; members: Member[]; onChange: () => Promise<void> }) {
  /** The id of a group, or empty for a new one. */
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { onChange().catch(notifyError); }, [onChange]);
  const group = groups.find((one) => one.id === open) ?? null;
  return (
    <section>
      <p>{t('Share a page with a group, or lock it to one, under Share at the top of the page. The pages inside follow. Someone who gets a page through several groups can do the least that one of them allows, unless their own name is on it. Admins can always open and change every page in the workspace.')}</p>
      {groups.length > 0 && (
        <ul className="list">
          {groups.map((one) => ({ ...one, all: everyoneIn(one, groups).size })).map(({ id, name, all, groups: inside, pages }) => (
            <li key={id}><div>{name}<small>{[tn(all, '1 person', '{count} people'), inside.length > 0 && t('with {names} inside it', { names: groups.filter((one) => inside.includes(one.id)).map((one) => one.name).join(', ') }), tn(pages.length, 'shared 1 page', 'shared {count} pages')].filter(Boolean).join(', ')}</small></div><button type="button" className="button" aria-label={t('Change the group {name}', { name })} onClick={() => setOpen(id)}>{t('Change')}</button></li>
          ))}
        </ul>
      )}
      <div><button type="button" className="button" onClick={() => setOpen('')}>{t('New group')}</button></div>
      {open !== null && (open === '' || group) && <GroupDialog key={open} group={group} groups={groups} members={members} onDone={onChange} onClose={() => setOpen(null)} />}
    </section>
  );
}
