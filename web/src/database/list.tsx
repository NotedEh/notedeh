import { useState } from 'react';
import { DotsIcon } from '../icons.tsx';
import { linkTo } from '../router.ts';
import { Popover } from '../ui.tsx';
import { AddByName, CardValues, RowTitle, useReorder, type ViewProps } from './cards.tsx';
import { RowMenu } from './table.tsx';
import { t } from '../i18n.ts';

const STEP = 100;

export function List({ store, rows, columns, config, onAdd }: ViewProps) {
  const [limit, setLimit] = useState(STEP);
  const editable = store.data?.level === 'edit';
  const drag = useReorder(store, rows, editable && config.sorts.length === 0);
  return (
    <div className="row-list">
      {rows.slice(0, limit).map((row, index) => (
        <article key={row.id} className="row-line" {...drag(row, index)}>
          <a {...linkTo(`/page/${row.id}`)} draggable={false}><RowTitle row={row} /></a>
          <CardValues row={row} columns={columns} store={store} />
          <Popover label={t('Row options')} placement="bottom-end" trigger={<button type="button" className="icon-button" aria-label={t('Options for {title}', { title: row.title || t('Untitled') })}><DotsIcon size={14} /></button>}>{(close) => <RowMenu row={row} store={store} close={close} />}</Popover>
        </article>
      ))}
      {rows.length > limit && <button type="button" className="quiet" onClick={() => setLimit(limit + STEP)}>{t('Show more ({rows} left)', { rows: (rows.length - limit) })}</button>}
      {editable && <AddByName onAdd={(title) => void onAdd({}, title)} />}
    </div>
  );
}
