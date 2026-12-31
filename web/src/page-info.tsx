import { useEffect } from 'react';
import type { Page } from './api.ts';
import { calloutIcons, CloseIcon, ImportIcon } from './icons.tsx';
import { PersonLink } from './person.tsx';
import { formatDate } from './trash.tsx';
import { Popover } from './ui.tsx';
import { language, rich, say, t } from './i18n.ts';

type Who = { id?: string | null; name: string | null };
/** Who made a page, or changed it, and when. */
const Line = ({ id, name, at, by, alone }: Who & { at: string; /** With `{who}` and `{day}`. */ by: string; alone: string }) => (name ? rich(by, { who: <PersonLink id={id}>{name}</PersonLink>, day: day(at) }) : rich(alone, { day: day(at) }));
/** The time as well for today, because that is when it matters. */
function day(time: string): string {
  const date = new Date(time);
  return date.toDateString() === new Date().toDateString() ? t('today at {date}', { date: date.toLocaleTimeString(language(), { timeStyle: 'short' }) }) : date.toLocaleDateString(language(), { dateStyle: 'medium' });
}
const FILES: Record<string, string> = { Markdown: 'Markdown', CSV: t('a CSV file'), NotedEh: t('an export of NotedEh') };
const source = (from: string) => FILES[from] ?? from;
const InfoIcon = calloutIcons.info;
const wasEdited = ({ createdAt, updatedAt }: Page) => Date.parse(updatedAt) - Date.parse(createdAt) > 60_000;
const Row = ({ name, who, id, at }: { name: string; who: string | null; id?: string | null; at: string | null }) => <><dt>{name}</dt><dd>{who && <PersonLink id={id}>{who}</PersonLink>}{who && at && <br />}{at && <small>{formatDate(at)}</small>}</dd></>;

/** Who made a page and who changed it last. `onOpen` asks again, because others may have changed it since. */
export function PageInfo({ page, onOpen }: { page: Page; onOpen: () => void }) {
  const { origin } = page;
  return (
    <div className="page-info">
      <span>
        {origin ? <>{t('Imported from {from}', { from: source(origin.from) })}, {day(page.createdAt)}</> : <Line id={page.createdById} name={page.createdBy} at={page.createdAt} by={say('Created by {who}, {day}')} alone={say('Created {day}')} />}
        {wasEdited(page) && <> · <Line id={page.updatedById} name={page.updatedBy} at={page.updatedAt} by={say('Edited by {who}, {day}')} alone={say('Edited {day}')} /></>}
      </span>
      <Popover label={t('About this page')} trigger={<button type="button" className="icon-button" aria-label={t('About this page')} title={t('About this page')}><InfoIcon size={14} /></button>}>
        {() => <Details page={page} onOpen={onOpen} />}
      </Popover>
    </div>
  );
}

function Details({ page, onOpen }: { page: Page; onOpen: () => void }) {
  useEffect(onOpen, [onOpen]);
  const { origin } = page;
  return (
    <dl className="page-details">
      {origin && (origin.by || origin.at) && <Row name={t('Created in {from}', { from: origin.from })} who={origin.by} at={origin.at} />}
      {origin?.changed && <Row name={t('Last changed in {from}', { from: origin.from })} who={null} at={origin.changed} />}
      <Row name={origin ? t('Imported from {from}', { from: source(origin.from) }) : t('Created')} who={page.createdBy} id={page.createdById} at={page.createdAt} />
      <Row name={t('Last edited')} who={page.updatedBy} id={page.updatedById} at={page.updatedAt} />
    </dl>
  );
}

/** On top of an imported page, until someone who can edit it puts it away for everyone. The same stays under PageInfo. */
export function ImportNote({ page, onDismiss }: { page: Page; onDismiss?: () => void }) {
  const { origin } = page;
  if (!origin) return null;
  const there = [
    (origin.by || origin.at) && (origin.by && origin.at ? t('Created there by {by}, {day}.', { by: origin.by, day: day(origin.at) }) : origin.by ? t('Created there by {by}.', { by: origin.by }) : t('Created there {day}.', { day: day(origin.at!) })),
    origin.changed && (!origin.at || day(origin.changed) !== day(origin.at)) && t('Last changed there {changed}.', { changed: day(origin.changed) }),
  ].filter(Boolean);
  return (
    <aside className="import-note" aria-label={t('About the import')}>
      <ImportIcon />
      <div>
        <p><strong>{t('Imported from {from}', { from: source(origin.from) })}</strong>{page.createdBy && <> (<PersonLink id={page.createdById}>{page.createdBy}</PersonLink>)</>}, {day(page.createdAt)}</p>
        {there.length > 0 && <p>{there.join(' ')}</p>}
        {wasEdited(page) && <p><Line id={page.updatedById} name={page.updatedBy} at={page.updatedAt} by={say('Last edited here by {who}, {day}.')} alone={say('Last edited here {day}.')} /></p>}
      </div>
      {onDismiss && <button type="button" className="icon-button" aria-label={t('Put this note away for everyone')} title={t('Put this note away for everyone')} onClick={onDismiss}><CloseIcon size={16} /></button>}
    </aside>
  );
}
