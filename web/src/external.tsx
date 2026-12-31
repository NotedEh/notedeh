import { useEffect, useState, type FormEvent } from 'react';
import { api, type PageSummary } from './api.ts';
import { GlobeIcon, PageGlyph } from './icons.tsx';
import { titleOf } from './pages.ts';
import { linkTo } from './router.ts';
import { formatDate } from './trash.tsx';
import { Confirm, notify, notifyError } from './ui.tsx';
import { language, rich, t } from './i18n.ts';

type Link = { token: string | null; inside: boolean; createdAt: string; createdBy: string | null; expiresAt: string | null; openedAt: string | null; works: boolean };
export type External = { /** May turn it off. */ manages: boolean; /** May make and change it. */ mayMake: boolean; off: boolean; link: Link | null; /** A page around it whose link takes this one along. */ from: { id: string | null; title: string | null } | null };

const PERIODS = { 7: t('7 days'), 30: t('30 days'), 90: t('90 days'), 365: t('A year'), '': t('Until it is turned off') };
const addressOfLink = (token: string) => `${window.location.origin}/shared/${token}`;
const day = (at: string) => new Date(at).toLocaleDateString(language(), { dateStyle: 'long' });

/** Whether people outside can read a page. */
export function useExternal(pageId: string, wanted: boolean): { external: External | null; load: () => Promise<void> } {
  const [external, setExternal] = useState<External | null>(null);
  const load = () => api<External>('GET', `/api/pages/${pageId}/link`).then(setExternal, () => setExternal(null));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setExternal(null); if (wanted) void load(); }, [pageId, wanted]);
  return { external, load };
}
export const isExternal = (external: External | null) => Boolean(external && !external.off && (external.link?.works || external.from));

/** Part of the sharing window: reading without an account. */
export function ExternalShare({ page, external, onChange }: { page: PageSummary; external: External; onChange: () => Promise<void> }) {
  const [making, setMaking] = useState(false);
  const [ending, setEnding] = useState(false);
  const { link, from, manages, mayMake, off } = external;
  const isDatabase = page.kind === 'database';
  if (!link && !from && !mayMake) return null;
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const days = form.get('days');
    api('PUT', `/api/pages/${page.id}/link`, { inside: form.get('inside') === 'on', ...(days !== 'keep' && { days: days ? Number(days) : null }) }).then(async () => { await onChange(); setMaking(false); }, notifyError);
  };
  return (
    <section className="external">
      <h2>{t('People outside')}</h2>
      {from && !off && <p className="hint">{from.id ? rich('Anyone with the link of {page} can read this page too.', { page: <a {...linkTo(`/page/${from.id}`)}>{titleOf({ title: from.title ?? '' })}</a> }) : t('Anyone with the link of a page around this one can read this page too.')}</p>}
      {link && !making && (
        <>
          {off ? <p className="hint">{t('This page has a link for people outside, but an admin turned off all of these links.')}</p>
            : !link.works ? <p className="hint">{t('The link for people outside has expired.')}</p>
            : <p className="hint">{!link.inside ? t('Anyone with the link can read this page, without an account.') : isDatabase ? t('Anyone with the link can read this page and the pages of its rows, without an account.') : t('Anyone with the link can read this page and the pages inside it, without an account.')} {link.expiresAt ? t('It works until {expiresAt}.', { expiresAt: day(link.expiresAt) }) : t('It works until it is turned off.')}</p>}
          {link.token && link.works && !off && (
            <div className="row link-address">
              <input readOnly value={addressOfLink(link.token)} aria-label={t('Link for people outside')} onFocus={(event) => event.target.select()} />
              <button type="button" className="button" onClick={() => navigator.clipboard?.writeText(addressOfLink(link.token!)).then(() => notify(t('Link copied')), notifyError)}>{t('Copy')}</button>
            </div>
          )}
          {manages && <p className="hint">{link.openedAt ? t('Last opened {openedAt}.', { openedAt: formatDate(link.openedAt) }) : t('Nobody opened it yet.')}{link.token && link.works && !off && <> <a href={addressOfLink(link.token)} target="_blank" rel="noopener">{t('See what they see')}</a></>}</p>}
          {manages && <div className="row">{mayMake && <button type="button" className="button small" onClick={() => setMaking(true)}>{t('Change')}</button>}<button type="button" className="button small danger" onClick={() => setEnding(true)}>{t('Turn off')}</button></div>}
        </>
      )}
      {!link && !making && mayMake && <button type="button" className="button" onClick={() => setMaking(true)}><GlobeIcon size={14} /> {t('Make a link for people outside')}</button>}
      {making && (
        <form className="link-form" onSubmit={save}>
          <label><span>{t('Works for')}</span>
            <select name="days" defaultValue={link ? 'keep' : '30'}>{link && <option value="keep">{link.expiresAt ? t('As now, until {expiresAt}', { expiresAt: day(link.expiresAt) }) : t('As now, until it is turned off')}</option>}{(['7', '30', '90', '365', ''] as const).map((days) => (link && !link.expiresAt && !days ? null : <option key={days} value={days}>{PERIODS[days as '7']}{link && days && ` ${t('from now')}`}</option>))}</select>
          </label>
          <label className="check-line"><input type="checkbox" name="inside" defaultChecked={link ? link.inside : isDatabase} /><span>{isDatabase ? t('Also the pages of its rows') : t('Also the pages inside it, and those added later')}</span></label>
          <p className="hint">{t('They can read, not change anything, and do not see comments, older versions or who worked on it.')} {isDatabase ? t('They get the rows that at least one of its views shows. A column that is hidden in one view is hidden from them in all.') : t('Of databases on this page, they get the rows that at least one view shows. A column that is hidden in one view is hidden from them in all.')} {t('Pages inside that are only open to some stay closed.')}</p>
          <div className="row"><button className="button primary">{link ? t('Save') : t('Make the link')}</button><button type="button" className="button" onClick={() => setMaking(false)}>{t('Cancel')}</button></div>
        </form>
      )}
      {ending && <Confirm title={t('Turn off this link?')} action={t('Turn off')} onClose={() => setEnding(false)} onConfirm={() => api('DELETE', `/api/pages/${page.id}/link`).then(async () => { await onChange(); notify(t('The link no longer works')); })}>{t('Whoever has it can no longer open the page. A new link gets another address.')}</Confirm>}
    </section>
  );
}

/** Said before a page moves to where people outside can read along. */
export function ExternalNote({ parentId }: { parentId: string | null }) {
  const { external } = useExternal(parentId ?? '', parentId !== null);
  const read = external && !external.off && ((external.link?.works && external.link.inside) || external.from);
  return read ? <strong className="external-note"><GlobeIcon size={14} /> {t('People outside will be able to read it too, because there is a link for them to the pages there.')}</strong> : null;
}

type Listed = Link & { id: string; title: string; icon: string; kind: PageSummary['kind']; trashed: boolean };

/** In the admin settings: whether there can be such links, and all that there are. */
export function ExternalLinks({ value, onSave }: { value: 'none' | 'on'; onSave: (change: { externalLinks: string }) => Promise<unknown> }) {
  const [links, setLinks] = useState<Listed[] | null>(null);
  const [ending, setEnding] = useState<Listed | null>(null);
  const load = () => api<{ links: Listed[] }>('GET', '/api/external-links').then((found) => setLinks(found.links), notifyError);
  useEffect(() => { void load(); }, []);
  return (
    <section>
      <h2>{t('Links for people outside')}</h2>
      <p>{rich('With such a link, anyone can read a page of the workspace without an account. They are made under <b>Share</b> on the page.', { b: (text) => <strong>{text}</strong> })}</p>
      <label className="check-line"><input type="checkbox" checked={value === 'on'} onChange={(event) => { onSave({ externalLinks: event.target.checked ? 'on' : 'none' }).catch(notifyError); }} /><span>{t('Allow these links')}</span></label>
      <p className="hint">{rich('Without this, nobody can make one and those that are there stop. Who can make them is under <a>People, Permissions</a>.', { a: (text) => <a {...linkTo('/people/permissions')}>{text}</a> })}</p>
      {links && links.length > 0 && (
        <ul className="list">
          {links.map((link) => (
            <li key={link.id}>
              <div><a {...linkTo(`/page/${link.id}`)}><PageGlyph icon={link.icon} kind={link.kind} /> {titleOf(link)}</a>
                <small>{[link.inside && t('with the pages inside'), t('by {createdBy}', { createdBy: link.createdBy ?? t('someone who left') }), value === 'none' ? t('stopped') : link.trashed ? t('in the trash, so it does not work') : !link.works ? t('expired') : link.expiresAt ? t('until {expiresAt}', { expiresAt: day(link.expiresAt) }) : t('until it is turned off'), link.openedAt ? t('last opened {openedAt}', { openedAt: formatDate(link.openedAt) }) : t('not opened yet')].filter(Boolean).join(', ')}</small></div>
              <button type="button" className="button small" onClick={() => setEnding(link)}>{t('Turn off')}</button>
            </li>
          ))}
        </ul>
      )}
      {links?.length === 0 && <p className="hint">{t('There are none.')}</p>}
      {ending && <Confirm title={t('Turn off the link of “{title}”?', { title: titleOf(ending) })} action={t('Turn off')} onClose={() => setEnding(null)} onConfirm={() => api('DELETE', `/api/pages/${ending.id}/link`).then(load)}>{t('Whoever has it can no longer open the page. A new link gets another address.')}</Confirm>}
    </section>
  );
}
