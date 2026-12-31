import { useEffect, useState } from 'react';
import type { Row, StoredFile } from '../../../shared/database.ts';
import { api } from '../api.ts';
import { DotsIcon } from '../icons.tsx';
import { linkTo } from '../router.ts';
import { Popover } from '../ui.tsx';
import { AddByName, CardValues, RowTitle, useReorder, type ViewProps } from './cards.tsx';
import { isImage } from './cells.tsx';
import type { DatabaseStore } from './store.ts';
import { RowMenu } from './table.tsx';
import { useFileUrl } from '../vault/vault.ts';
import { t } from '../i18n.ts';

const STEP = 48;

/** The first picture on each row's own page. Rows do not carry these themselves, so only what is on screen is asked for. */
function usePagePictures(store: DatabaseStore, rows: Row[], wanted: boolean): Record<string, string> {
  const [pictures, setPictures] = useState<Record<string, string>>({});
  const ids = wanted ? rows.map((row) => row.id).join() : '';
  useEffect(() => {
    if (!ids) return;
    let active = true;
    const all = ids.split(',');
    for (let at = 0; at < all.length; at += 100) {
      api<{ pictures: Record<string, string> }>('GET', `/api/databases/${store.id}/pictures?ids=${all.slice(at, at + 100).join()}`)
        .then((found) => { if (active) setPictures((known) => ({ ...known, ...found.pictures })); }, () => { /* cards without pictures still work */ });
    }
    return () => { active = false; };
  }, [store, ids]);
  return pictures;
}

function Cover({ url }: { url: string }) {
  const shown = useFileUrl(url);
  return shown ? <img src={shown} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" /> : null;
}

export function Gallery({ store, rows, columns, config, onAdd }: ViewProps) {
  const [limit, setLimit] = useState(STEP);
  const editable = store.data?.level === 'edit';
  const drag = useReorder(store, rows, editable && config.sorts.length === 0, true);
  const { cover } = config;
  const fromColumn = store.data?.columns.find((column) => column.id === cover && column.type === 'file');
  // A picture column that was deleted leaves the pictures on the pages.
  const fromPage = cover !== null && !fromColumn;
  const shown = rows.slice(0, limit);
  const pictures = usePagePictures(store, shown, fromPage);
  const pictureOf = (row: Row) => (fromPage ? pictures[row.id] : fromColumn && (row.values[fromColumn.id] as StoredFile[] | undefined)?.find(isImage)?.url);
  return (
    <div className="gallery">
      {shown.map((row, index) => {
        const picture = pictureOf(row);
        return (
          <article key={row.id} className="card" {...drag(row, index)}>
            {cover !== null && <div className="cover">{picture && <Cover url={picture} />}</div>}
            <a {...linkTo(`/page/${row.id}`)} draggable={false}><RowTitle row={row} /></a>
            <CardValues row={row} columns={columns.filter((column) => column !== fromColumn)} store={store} />
            <Popover label={t('Card options')} placement="bottom-end" trigger={<button type="button" className="icon-button" aria-label={t('Options for {title}', { title: row.title || t('Untitled') })}><DotsIcon size={14} /></button>}>{(close) => <RowMenu row={row} store={store} close={close} />}</Popover>
          </article>
        );
      })}
      {rows.length > limit && <button type="button" className="quiet" onClick={() => setLimit(limit + STEP)}>{t('Show more ({rows} left)', { rows: (rows.length - limit) })}</button>}
      {editable && <div className="gallery-new"><AddByName onAdd={(title) => void onAdd({}, title)} /></div>}
    </div>
  );
}
