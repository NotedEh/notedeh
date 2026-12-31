// The matrix: what each role and group may do. Which one wins is in shared/permissions.ts, which the server uses too.
import { useCallback, useEffect, useState } from 'react';
import { canAllow, decide, isOpenRole, OPEN_ROLES, PERMISSIONS, reach, roleChoice, ROLES, SECTIONS, type Choice, type Choices, type OpenRole, type Permission, type Role } from '../../shared/permissions.ts';
import { api, type FullGroup, type Member } from './api.ts';
import { BlockIcon, CheckIcon, LockIcon } from './icons.tsx';
import { mayI } from './pages.ts';
import { notify, notifyError } from './ui.tsx';
import { listOf, t, tn } from './i18n.ts';

type Roles = Record<OpenRole, Choices>;
type Column = { id: string; name: string; who: Role | 'group' };

const NAMES: Record<Choice, string> = { allow: t('Allowed'), none: t('Not set'), block: t('Blocked') };
const NEXT: Record<Choice, Choice> = { allow: 'none', none: 'block', block: 'allow' };
const Mark = ({ choice }: { choice: Choice }) => <span className="mark" data-choice={choice} aria-hidden="true">{choice === 'allow' ? <CheckIcon size={15} /> : choice === 'block' ? <BlockIcon size={15} /> : '–'}</span>;

/** Every group that someone is in, also through a group inside it. */
export const groupsOf = (id: string, groups: FullGroup[]): FullGroup[] => {
  const found = reach(groups.filter((group) => group.people.includes(id)).map((group) => group.id), (inner) => groups.filter((group) => group.groups.includes(inner)).map((group) => group.id));
  return groups.filter((group) => found.has(group.id));
};

export function PermissionMatrix({ groups, members, reload }: { groups: FullGroup[]; members: Member[]; reload: () => Promise<void> }) {
  const [roles, setRoles] = useState<Roles | null>(null);
  /** What is not saved yet, by column and permission. */
  const [draft, setDraft] = useState<Record<string, Choices>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => Promise.all([api<{ roles: Roles }>('GET', '/api/permissions').then((data) => setRoles(data.roles)), reload()]), [reload]);
  useEffect(() => { load().catch(notifyError); }, [load]);
  if (!roles) return null;

  const mayChange = mayI('permissions');
  const columns: Column[] = [
    ...(['super', ...OPEN_ROLES] as Role[]).map((role) => ({ id: role, name: t(ROLES[role].many), who: role })),
    ...groups.map(({ id, name }) => ({ id, name, who: 'group' as const })),
  ];
  const saved = ({ id, who }: Column, permission: Permission): Choice => (who === 'super' ? 'allow' : who === 'group' ? groups.find((group) => group.id === id)?.choices[permission] ?? 'none' : roleChoice(who, permission, roles[who]));
  const current = (column: Column, permission: Permission): Choice => draft[column.id]?.[permission] ?? saved(column, permission);
  const changes = columns.flatMap((column) => Object.keys(draft[column.id] ?? {}));
  const set = (column: Column, permission: Permission, choice: Choice) => setDraft((before) => {
    const { [permission]: _, ...rest } = before[column.id] ?? {};
    return { ...before, [column.id]: choice === saved(column, permission) ? rest : { ...rest, [permission]: choice } };
  });
  const save = () => {
    const changed = Object.entries(draft).filter(([, choices]) => Object.keys(choices).length > 0);
    setBusy(true);
    api('PATCH', '/api/permissions', { roles: Object.fromEntries(changed.filter(([id]) => isOpenRole(id))), groups: Object.fromEntries(changed.filter(([id]) => !isOpenRole(id))) })
      .then(async () => { await load(); setDraft({}); notify(t('Permissions saved')); }).catch(notifyError).finally(() => setBusy(false));
  };

  const cell = (column: Column, permission: Permission) => {
    const choice = current(column, permission);
    const { label, fixed } = PERMISSIONS[permission];
    if (column.who === 'super') return <span title={t('Super Admins can always do everything')}><Mark choice="allow" /><span className="unseen">{t('Always allowed')}</span></span>;
    if (fixed || ((column.who === 'member' || column.who === 'external') && !canAllow(column.who, permission))) return <span title={fixed ? t('Only for Super Admins') : column.who === 'external' ? t('Not for people from outside') : t('Not for members')} className="never"><LockIcon size={12} /><span className="unseen">{t('Never')}</span></span>;
    if (!mayChange) return <span title={NAMES[choice]}><Mark choice={choice} /><span className="unseen">{NAMES[choice]}</span></span>;
    return (
      <button type="button" data-changed={draft[column.id]?.[permission] !== undefined || undefined} title={t('{now}. Click for: {next}.', { now: NAMES[choice], next: NAMES[NEXT[choice]] })} aria-label={`${t(label)}, ${column.name}: ${NAMES[choice]}`} onClick={() => set(column, permission, NEXT[choice])}>
        <Mark choice={choice} />
      </button>
    );
  };

  return (
    <>
      <section>
        <p>{t('Everyone gets what their role and all of their groups allow. If one of them blocks something, that wins, whatever the others say.')}</p>
        <ul className="legend">
          <li><Mark choice="allow" /> {t('Allowed')}</li><li><Mark choice="none" /> {t('Not set: only if another group allows it')}</li><li><Mark choice="block" /> {t('Blocked, also if another group allows it')}</li><li><span className="mark" aria-hidden="true"><LockIcon size={12} /></span> {t('Never for this role, also not through a group.')}</li>
        </ul>
        <div className="matrix" tabIndex={0} role="region" aria-label={t('Permissions of each role and group')}>
          <table>
            <thead><tr><th scope="col"><span className="unseen">{t('Permission')}</span></th>{columns.map((column) => <th key={column.id} scope="col">{column.name}</th>)}</tr></thead>
            {SECTIONS.map(({ title, permissions }) => (
              <tbody key={title}>
                <tr><th scope="rowgroup" colSpan={columns.length + 1}><span>{t(title)}</span></th></tr>
                {permissions.map((permission) => {
                  const { label, hint } = PERMISSIONS[permission];
                  return (
                    <tr key={permission}>
                      <th scope="row">{t(label)}{hint && <small>{t(hint)}</small>}</th>
                      {columns.map((column) => <td key={column.id}>{cell(column, permission)}</td>)}
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
        {!mayChange && <p className="hint">{t('Only Super Admins can change this.')}</p>}
        {changes.length > 0 && (
          <div className="unsaved" role="status">
            <span className="grow">{tn(changes.length, '1 change, not saved yet', '{count} changes, not saved yet')}</span>
            <button type="button" className="button" disabled={busy} onClick={() => setDraft({})}>{t('Discard')}</button>
            <button type="button" className="button primary" disabled={busy} onClick={save}>{t('Save changes')}</button>
          </div>
        )}
      </section>
      <Check members={members} groups={groups.map((group) => ({ ...group, choices: { ...group.choices, ...draft[group.id] } }))} roles={Object.fromEntries(OPEN_ROLES.map((role) => [role, { ...roles[role], ...draft[role] }])) as Roles} unsaved={changes.length > 0} />
    </>
  );
}


/** The basic groups have a name in every language, and nobody can call another group that. */
const named = (group: string) => (Object.values(ROLES).some(({ many }) => many === group) ? t(group) : group);

/** What it all comes to for one person, and why. */
function Check({ members, groups, roles, unsaved }: { members: Member[]; groups: FullGroup[]; roles: Roles; unsaved: boolean }) {
  const [chosen, setChosen] = useState('');
  const person = members.find((member) => member.id === chosen);
  const theirs = person ? groupsOf(person.id, groups) : [];
  const why = (permission: Permission) => {
    const { may, allowedBy, blockedBy } = decide(person!.role, person!.role === 'super' ? {} : roles[person!.role], theirs, permission);
    return { may, blocked: blockedBy.length > 0, reason: may ? t('Allowed by {allowedBy}', { allowedBy: listOf(allowedBy.map(named)) }) : blockedBy.length > 0 ? t('Blocked by {blockedBy}', { blockedBy: listOf(blockedBy.map(named)) }) : allowedBy.length > 0 ? (person!.role === 'external' ? t('Not for people from outside') : t('Only for admins')) : t('Not allowed by any role or group') };
  };
  return (
    <section>
      <h2>{t('What someone can do')}</h2>
      <select value={chosen} aria-label={t('Person')} onChange={(event) => setChosen(event.target.value)}><option value="">{t('Choose a person')}</option>{members.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
      {person && (
        <>
          <p>{person.role === 'super' ? t('{name} is a super admin', { name: person.name }) : person.role === 'admin' ? t('{name} is an admin', { name: person.name }) : person.role === 'external' ? t('{name} is from outside', { name: person.name }) : t('{name} is a member', { name: person.name })}{theirs.length > 0 ? ` ${t('and in {groups}.', { groups: listOf(theirs.map((group) => group.name)) })}` : ` ${t('and in no group.')}`}{unsaved && ` ${t('This already counts the changes that are not saved yet.')}`}</p>
          <div className="can">
            {SECTIONS.map(({ title, permissions }) => (
              <div key={title}>
                <h3>{t(title)}</h3>
                <ul>{permissions.map((permission) => { const { may, blocked, reason } = why(permission); return <li key={permission} data-may={may || undefined}><Mark choice={may ? 'allow' : blocked ? 'block' : 'none'} /><div><span className="unseen">{may ? t('Can:') : t('Cannot:')} </span>{t(PERMISSIONS[permission].label)}<small>{reason}</small></div></li>; })}</ul>
              </div>
            ))}
          </div>
          <p className="hint">{t('Which pages someone can open is set on each page, under Share.')}{person.role === 'external' && ` ${t('People from outside only open pages with their own name or a group of theirs on them.')}`}{(person.role === 'super' || person.role === 'admin') && ` ${t('Admins and Super Admins can open every page in the workspace.')}`}</p>
        </>
      )}
    </section>
  );
}
