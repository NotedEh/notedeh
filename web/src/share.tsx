import { useEffect, useState } from 'react';
import { api, type Access, type Group, type PageSummary, type Rule, type User } from './api.ts';
import { ExternalShare, isExternal, useExternal } from './external.tsx';
import { GlobeIcon, LockIcon, PeopleIcon } from './icons.tsx';
import { MoveDialog } from './move.tsx';
import { amOutside, mayI, titleOf, useMembers } from './pages.ts';
import { Outside } from './person.tsx';
import { linkTo } from './router.ts';
import { notifyError, Popover } from './ui.tsx';
import { rich, t } from './i18n.ts';

const RULES: { value: Rule; label: string }[] = [
  { value: 'edit', label: t('Everyone can edit') }, { value: 'view', label: t('Everyone can read') }, { value: 'none', label: t('Only the groups and people below') },
];

function ShareSettings({ page, me, external }: { page: PageSummary; me: User; external: ReturnType<typeof useExternal> }) {
  const { id: pageId } = page;
  const hasParent = page.parentId !== null;
  const [access, setAccess] = useState<Access | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const members = useMembers();
  const load = () => api<Access>('GET', `/api/pages/${pageId}/access`).then(setAccess, notifyError);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [pageId]);
  useEffect(() => { api<{ groups: Group[] }>('GET', '/api/groups').then((data) => setGroups(data.groups), notifyError); }, []);
  if (!access) return <div className="spinner" />;

  const save = (body: object) => api('PUT', `/api/pages/${pageId}/access`, body).catch(notifyError).finally(load);
  const update = (change: Partial<Pick<Access, 'everyone' | 'people' | 'groups'>>) => {
    const next = { ...access, ...change, own: true };
    setAccess(next);
    void save({ everyone: next.everyone, people: next.people, groups: next.groups });
  };
  const locked = !access.canManage;
  const hasOutside = members.some((member) => member.external && !member.disabled);
  const listed = (['groups', 'people'] as const).flatMap((kind) => access[kind].map((item) => ({ kind, ...item })));
  const free = {
    // Everyone on the team can do everything already, so then this is only for people from outside.
    groups: groups.filter((group) => !access.groups.some((other) => other.id === group.id) && (access.everyone !== 'edit' || (hasOutside && mayI('people.outside')))),
    people: members.filter((member) => !member.disabled && !access.people.some((other) => other.id === member.id) && (member.external ? mayI('people.outside') : access.everyone !== 'edit')),
  };

  return (
    <div className="share">
      <h2>{t('Who can open this page')}</h2>
      {!access.own && hasParent && <p className="hint">{access.from ? rich('Same as {page}.', { page: <a {...linkTo(`/page/${access.from.id}`)}>{titleOf(access.from)}</a> }) : t('Same as the page it is in.')} {!locked && t('A change here applies to this page and the pages inside it.')}</p>}
      <select value={access.everyone} disabled={locked} aria-label={t('Everyone in the workspace')} onChange={(event) => update({ everyone: event.target.value as Rule })}>
        {RULES.map((rule) => <option key={rule.value} value={rule.value}>{rule.label}</option>)}
      </select>
      <ul>
        <li><LockIcon size={13} /><span className="grow">{t('Admins and Super Admins')}</span><small>{t('Full access, always')}</small></li>
        {listed.map(({ kind, id, name, level }) => (
          <li key={id}>
            {kind === 'groups' && <PeopleIcon size={14} />}
            <span className="grow">{name}{id === me.id && ` (${t('you')})`}<Outside id={id} /></span>
            <select value={level} disabled={locked} aria-label={t('What {name} can do', { name })}
              onChange={(event) => update({ [kind]: event.target.value === 'remove' ? access[kind].filter((other) => other.id !== id) : access[kind].map((other) => (other.id === id ? { ...other, level: event.target.value } : other)) })}>
              <option value="edit">{t('Can edit')}</option><option value="view">{t('Can read')}</option><option value="remove">{t('Remove')}</option>
            </select>
          </li>
        ))}
      </ul>
      {hasOutside && access.everyone !== 'none' && <p className="hint">{t('“Everyone” is everyone on the team. People from outside only get in by name or through a group.')}</p>}
      {!locked && free.groups.length + free.people.length > 0 && (
        <select value="" aria-label={t('Add a group or person')} onChange={(event) => {
          const [kind, id] = event.target.value.split(' ') as ['groups' | 'people', string];
          const found = free[kind]?.find((item) => item.id === id);
          if (found) update({ [kind]: [...access[kind], { id, name: found.name, level: access.everyone === 'view' && !('external' in found && found.external) ? 'edit' : 'view' }] });
        }}>
          <option value="">{t('Add a group or person…')}</option>
          {free.groups.length > 0 && <optgroup label={t('Groups')}>{free.groups.map((group) => <option key={group.id} value={`groups ${group.id}`}>{group.name}</option>)}</optgroup>}
          {free.people.length > 0 && <optgroup label={t('People')}>{free.people.map((member) => <option key={member.id} value={`people ${member.id}`}>{member.external ? t('{name} (External)', { name: member.name }) : member.name}</option>)}</optgroup>}
        </select>
      )}
      {access.own && hasParent && !locked && <button type="button" className="button" onClick={() => void save({ inherit: true })}>{t('Follow the page above again')}</button>}
      {locked && <p className="hint">{access.closed ? t('The page that it is in is only open to some. Whoever made that page or an admin can change this.') : t('Only the person who made this page or an admin can change this.')}</p>}
      {external.external && <ExternalShare page={page} external={external.external} onChange={external.load} />}
    </div>
  );
}

export function ShareButton({ page, me }: { page: PageSummary; me: User }) {
  const [moving, setMoving] = useState(false);
  const external = useExternal(page.id, page.space === 'workspace' && !amOutside());
  const outside = isExternal(external.external);
  // Who else opens a page is not for them to see, and not for them to decide.
  if (page.space === 'workspace' && amOutside()) return null;
  if (page.space !== 'workspace') {
    return (
      <>
        <Popover label={t('Sharing')} placement="bottom-end" trigger={<button type="button" className="button small"><LockIcon size={13} /> {t('Only you')}</button>}>
          {(close) => (
            <div className="share">
              <h2>{t('Only you can open this page')}</h2>
              <p className="hint">{page.space === 'work' ? t('It is in My work, which nobody else can open. If your account is turned off, an admin can take these pages over.') : page.sealed ? t('It is in a Personal space and encrypted. Nobody else can read it, not even whoever runs the server.') : t('It is in Personal, which nobody else can open in NotedEh, admins included, also after your account is turned off.')} {page.space === 'personal' ? t('To share it, move it to the workspace and share it there.') : t('To share it, move it to the workspace.')}</p>
              {!amOutside() && <button type="button" className="button" onClick={() => { close(); setMoving(true); }}>{t('Move to the workspace')}</button>}
            </div>
          )}
        </Popover>
        {moving && <MoveDialog page={page} place={{ parentId: null, space: 'workspace' }} onClose={() => setMoving(false)} />}
      </>
    );
  }
  return (
    <Popover label={t('Sharing')} placement="bottom-end" trigger={<button type="button" className="button small" title={outside ? t('People outside can read this page with a link') : undefined}>{page.restricted && <LockIcon size={13} />}{outside && <GlobeIcon size={13} />} {t('Share')}</button>}>
      {() => <ShareSettings page={page} me={me} external={external} />}
    </Popover>
  );
}
