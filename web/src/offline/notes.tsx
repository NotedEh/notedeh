// What the app says about working without a connection, outside the page with things to look at.
import { useEffect, useState } from 'react';
import type { PageSummary } from '../api.ts';
import { CheckIcon, DownloadIcon, PageGlyph } from '../icons.tsx';
import { ancestors, mayI, usePage } from '../pages.ts';
import { linkTo } from '../router.ts';
import { formatDate } from '../trash.tsx';
import { notify, notifyError } from '../ui.tsx';
import { KEEP_DAYS, canKeep, copyPages, isOnline, keep, roomUsed, takeOff, unsent, useOffline } from './offline.ts';
import { isQuestion } from './reviews.tsx';
import { t, tn } from '../i18n.ts';


export function OfflineBanner() {
  const offline = useOffline();
  const count = unsent(offline);
  return (
    <div className="banner" role="status">
      <p>{t('You are offline.')} {offline.on ? `${t('You can open and change the pages that are on this device.')} ${count > 0 ? tn(count, '1 change waits here to be sent when the connection is back.', '{count} changes wait here to be sent when the connection is back.') : t('What you write is kept here and sent when the connection is back.')}` : t('You can keep writing in this tab, and your changes are sent when the connection is back.')}</p>
    </div>
  );
}

/** Only for what takes a decision. The rest can be read, but nobody has to. */
export function ReviewsBanner() {
  const { reviews, busy, waiting, drafts, stuck } = useOffline();
  const count = reviews.filter(isQuestion).length;
  if (busy === 'sending' && waiting.length + drafts.size > 0) return <div className="banner calm" role="status"><p>{t('Sending what you wrote offline…')}</p></div>;
  if (stuck !== null) {
    return (
      <div className="banner" role="alert">
        <p>{t('Some of what you wrote offline could not be sent. It is still on this device, and is tried again every minute.')} {stuck}</p>
        {count > 0 && <a className="button" {...linkTo('/review')}>{t('Look at them')}</a>}
      </div>
    );
  }
  if (count === 0) return null;
  return (
    <div className="banner" role="status">
      <p>{tn(count, 'You and someone else changed the same thing while you were offline.', 'You and others changed the same things while you were offline, in {count} places.')} {t('Nothing is lost.')}</p>
      <a className="button" {...linkTo('/review')}>{count === 1 ? t('Look at it') : t('Look at them')}</a>
    </div>
  );
}

const isKept = (id: string, kept: string[]) => (kept.includes(id) ? 'itself' : ancestors(id).some((page) => kept.includes(page.id)) ? 'inside' : null);

export function OfflineStatus({ id, sealed, connected, editable, saved, slow, local, edited }: { id: string; sealed?: boolean; connected: boolean; editable: boolean; saved: boolean; slow: boolean; local: boolean; edited: string }) {
  const { on, copies, drafts, waiting, busy } = useOffline();
  const here = copies.get(id);
  const unsent = local || drafts.has(id) || waiting.some((one) => one.pageId === id && one.kind !== 'read');
  const text = !connected ? (unsent ? (local && !saved ? t('Offline, not kept yet') : t('Offline, kept on this device')) : t('Offline')) : unsent && busy === 'sending' ? t('Sending…') : !editable ? t('Read only') : slow ? t('Saving…') : t('Saved');
  const more = !on || sealed ? '' : here ? `
${t('On this device, last copied {here}', { here: formatDate(here) })}` : `
${t('Not on this device yet')}`;
  return <small role="status" data-state={connected ? undefined : 'offline'} title={edited + more}>{text}</small>;
}

/** In the menu of a page. */
export function KeepItem({ page, close }: { page: PageSummary; close: () => void }) {
  const { on, kept } = useOffline();
  if (!on) return null;
  const how = isKept(page.id, kept);
  if (how === 'inside') return <p className="hint">{t('Kept offline with the page it is in.')}</p>;
  return (
    <button type="button" aria-pressed={how === 'itself'} onClick={() => {
      close();
      keep(page.id, how === null).then((partly) => notify(how === 'itself' ? t('No longer kept on this device') : !isOnline() ? t('It is copied to this device when the connection is back') : partly === 'room' ? t('Marked, but this device does not have room for everything inside') : partly === 'later' ? t('Marked. The rest is copied when the connection is better') : t('Kept on this device, with everything inside')), notifyError);
    }}>{how === 'itself' ? <CheckIcon /> : <DownloadIcon />} {t('Keep offline')}</button>
  );
}

const size = (bytes: number) => (bytes < 1024 * 1024 ? t('less than 1 MB') : t('{bytes} MB', { bytes: Math.round(bytes / 1024 / 1024) }));

function KeptPage({ id }: { id: string }) {
  const page = usePage(id);
  if (page === undefined) return null;
  return (
    <li>
      <div>{page ? <a {...linkTo(`/page/${id}`)}><PageGlyph icon={page.icon} kind={page.kind} /> {page.title || t('Untitled')}</a> : <span className="untitled">{t('A page that is not there anymore')}</span>}</div>
      <button type="button" className="button small" onClick={() => keep(id, false).catch(notifyError)}>{t('Stop keeping')}</button>
    </li>
  );
}

/** Under My account: what is on this device. */
export function OfflineSettings() {
  const { on, kept, copies, copiedAt, busy, partly } = useOffline();
  const [used, setUsed] = useState(0);
  useEffect(() => { void roomUsed().then(setUsed, () => {}); }, [copiedAt, copies]);
  if (!mayI('offline')) return null;
  return (
    <section>
      <h2>{t('Working offline')}</h2>
      {!canKeep() || !on ? <p className="hint">{t('Pages can be kept on this device to work without a connection. For that, NotedEh has to be opened over https, and not in a private window.')}</p> : <>
        <p className="hint">{t('The pages that you opened last are kept on this device, and those that you mark with “Keep offline” in their menu, with everything inside them. Without a connection for {keep_days} days, the copies are deleted. So are they when you log out.', { keep_days: KEEP_DAYS })}</p>
        {kept.length > 0 && (
          <ul className="list">
            {kept.map((id) => <KeptPage key={id} id={id} />)}
          </ul>
        )}
        <p>{[tn(copies.size, '1 page on this device', '{count} pages on this device'), used > 0 && size(used)].filter(Boolean).join(', ')}.{copiedAt && ` ${t('Last copied {day}.', { day: formatDate(copiedAt) })}`}</p>
        {partly && <p className="error" role="status">{partly === 'room' ? t('Not everything fits on this device. Some pages or files are missing here without a connection.') : t('Not everything is copied yet. It goes on by itself.')}</p>}
        <div className="row">
          <button type="button" className="button" disabled={busy !== '' || !isOnline()} onClick={() => copyPages({ now: true })}>{busy === 'copying' ? t('Copying…') : t('Copy again now')}</button>
          {copies.size > 0 && <button type="button" className="button danger" onClick={() => takeOff().then(() => notify(t('The copies are gone from this device')), notifyError)}>{t('Take the copies off this device')}</button>}
        </div>
      </>}
    </section>
  );
}
