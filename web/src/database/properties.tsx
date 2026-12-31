import { Popover } from '../ui.tsx';
import { Cell } from './cells.tsx';
import { AddColumn, ColumnMenu, TypeIcon } from './columns.tsx';
import type { DatabaseStore } from './store.ts';
import { t } from '../i18n.ts';

/** The columns of a row, at the top of its own page. */
export function RowProperties({ store, rowId }: { store: DatabaseStore; rowId: string }) {
  const row = store.data?.rows.find((candidate) => candidate.id === rowId);
  if (!store.data || !row) return null;
  const editable = store.data.level === 'edit';
  return (
    <div className="properties">
      {store.data.columns.map((column) => (
        <div key={column.id} className="property">
          {editable ? (
            <Popover label={t('Column {name}', { name: column.name })} trigger={<button type="button" className="property-name"><TypeIcon column={column} /><span>{column.name}</span></button>}>
              {(close) => <ColumnMenu column={column} store={store} close={close} />}
            </Popover>
          ) : <span className="property-name"><TypeIcon column={column} /><span>{column.name}</span></span>}
          <Cell column={column} row={row} store={store} editable={row.level === 'edit'} />
        </div>
      ))}
      {editable && <AddColumn store={store} label={t('Add a column')} />}
    </div>
  );
}
