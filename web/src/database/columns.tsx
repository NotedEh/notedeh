import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import { COLUMN_TYPES, CONVERTIBLE, TITLE, type Column, type ColumnType, type ViewConfig } from '../../../shared/database.ts';
import { PlusIcon, typeIcons } from '../icons.tsx';
import { findPage, getPages, titleOf, usePages } from '../pages.ts';
import { formatDate } from '../trash.tsx';
import { Confirm, Dialog, notify, notifyError, Popover } from '../ui.tsx';
import type { DatabaseStore } from './store.ts';
import { t } from '../i18n.ts';

export const TYPE_NAMES: Record<ColumnType, string> = {
  text: t('Text'), number: t('Number'), select: t('Select'), multiselect: t('Tags'), date: t('Date'), person: t('Person'), checkbox: t('Checkbox'), link: t('Link'), file: t('Files'), reference: t('Reference'),
};

export function TypeIcon({ column }: { column: Column }) {
  const Icon = typeIcons[column.id === TITLE ? 'title' : column.type];
  return <Icon size={14} />;
}

/** Asks what a new column holds, and for a reference, which database it points into. */
function NewColumn({ store, onAdded }: { store: DatabaseStore; onAdded: () => void }) {
  const [name, setName] = useState('');
  const [picking, setPicking] = useState(false);
  const { pages } = usePages();
  const here = findPage(store.id);
  const add = (type: ColumnType, targetId?: string, fallback = TYPE_NAMES[type]) => { onAdded(); void store.addColumn(name.trim() || fallback, type, targetId); };
  // Databases in different spaces cannot refer to each other.
  const databases = [...pages.values()].filter((page) => page.kind === 'database' && page.level === 'edit' && page.space === here?.space);
  return (
    <div className="picker">
      {picking ? (
        <>
          <p className="hint">{t('Which database should it link to? That one gets a column that links back.')}</p>
          <div className="menu">{databases.map((page) => <button key={page.id} type="button" onClick={() => add('reference', page.id, titleOf(page))}>{titleOf(page)}{page.id === store.id && ` ${t('(this one)')}`}</button>)}</div>
        </>
      ) : (
        <>
          <input autoFocus value={name} placeholder={t('Column name')} aria-label={t('Column name')} maxLength={100} onChange={(event) => setName(event.target.value)} />
          <div className="menu">
            {COLUMN_TYPES.map((type) => {
              const Icon = typeIcons[type];
              return <button key={type} type="button" onClick={() => { if (type === 'reference') setPicking(true); else add(type); }}><Icon /> {TYPE_NAMES[type]}</button>;
            })}
          </div>
        </>
      )}
    </div>
  );
}

export function AddColumn({ store, label }: { store: DatabaseStore; label?: string }) {
  return (
    <Popover label={t('New column')} trigger={<button type="button" className={label ? 'quiet' : 'icon-button'} aria-label={t('Add a column')} title={t('Add a column')}><PlusIcon /> {label}</button>}>
      {(close) => <NewColumn store={store} onAdded={close} />}
    </Popover>
  );
}

/** Everything that can be done with a column. `view` is missing where columns are shown outside of a view. */
export function ColumnMenu({ column, store, view, close }: { column: Column; store: DatabaseStore; view?: { config: ViewConfig; change: (config: Partial<ViewConfig>) => void }; close: () => void }) {
  const [name, setName] = useState(column.name);
  const [asking, setAsking] = useState<ColumnType | 'delete' | null>(null);
  const isTitle = column.id === TITLE;
  const canEdit = store.data?.level === 'edit';
  const columns = store.data?.columns ?? [];
  const index = columns.findIndex((other) => other.id === column.id);
  const rename = () => { if (name.trim() && name.trim() !== column.name) void store.changeColumn(column.id, { name: name.trim() }); };
  const sort = (direction: 'asc' | 'desc') => { view?.change({ sorts: [{ column: column.id, direction }] }); close(); };
  const target = column.targetId ? getPages().pages.get(column.targetId) : undefined;
  return (
    <div className="picker">
      {canEdit && !isTitle && <input value={name} aria-label={t('Column name')} maxLength={100} onChange={(event) => setName(event.target.value)} onBlur={rename} onKeyDown={(event) => { if (event.key === 'Enter') { rename(); close(); } }} />}
      {canEdit && CONVERTIBLE.includes(column.type) && !isTitle && (
        <label><span>{t('Type')}</span>
          <select value={column.type} onChange={(event) => setAsking(event.target.value as ColumnType)}>{CONVERTIBLE.map((type) => <option key={type} value={type}>{TYPE_NAMES[type]}</option>)}</select>
        </label>
      )}
      {column.type === 'reference' && <p className="hint">{t('Links to {target}, which has a column that links back.', { target: target ? `“${titleOf(target)}”` : t('another database') })}</p>}
      <div className="menu">
        {view && <><button type="button" onClick={() => sort('asc')}>{t('Sort ascending')}</button><button type="button" onClick={() => sort('desc')}>{t('Sort descending')}</button></>}
        {view && !isTitle && <button type="button" onClick={() => { view.change({ hidden: [...view.config.hidden, column.id] }); close(); }}>{t('Hide in this view')}</button>}
        {canEdit && !isTitle && index > 0 && <button type="button" onClick={() => { void store.changeColumn(column.id, { before: columns[index - 1].id }); close(); }}>{t('Move left')}</button>}
        {canEdit && !isTitle && index < columns.length - 1 && <button type="button" onClick={() => { void store.changeColumn(column.id, { before: columns[index + 2]?.id ?? null }); close(); }}>{t('Move right')}</button>}
        {canEdit && !isTitle && <button type="button" className="danger" onClick={() => setAsking('delete')}>{t('Delete column')}</button>}
      </div>
      {asking === 'delete' && (
        <Confirm title={t('Delete the column “{name}”?', { name: column.name })} action={t('Delete')} onClose={() => setAsking(null)} onConfirm={async () => { await store.removeColumn(column.id); close(); }}>
          {column.type === 'reference' ? t('It goes away for everyone, and so does the matching column in the other database. You can bring it back with its values from “Columns”, “Deleted columns”.') : t('It goes away for everyone. You can bring it back with its values from “Columns”, “Deleted columns”.')}
        </Confirm>
      )}
      {asking !== null && asking !== 'delete' && (
        <Confirm title={t('Change “{name}” to {type}?', { name: column.name, type: TYPE_NAMES[asking] })} action={t('Change')} onClose={() => setAsking(null)} onConfirm={async () => { await store.changeColumn(column.id, { type: asking }); close(); }}>
          {t('Values that do not fit the new type are cleared. The old column stays under “Columns”, “Deleted columns”, with everything it held.')}
        </Confirm>
      )}
    </div>
  );
}

type DeletedColumn = { id: string; name: string; type: ColumnType; convertedTo: ColumnType | null; deletedAt: string; deletedBy: string | null };

export function DeletedColumns({ store, onClose }: { store: DatabaseStore; onClose: () => void }) {
  const [columns, setColumns] = useState<DeletedColumn[] | null>(null);
  const [erasing, setErasing] = useState<DeletedColumn | null>(null);
  const load = useCallback(() => api<{ columns: DeletedColumn[] }>('GET', `/api/databases/${store.id}/deleted-columns`).then((data) => setColumns(data.columns)), [store.id]);
  useEffect(() => { load().catch(notifyError); }, [load]);
  return (
    <Dialog title={t('Deleted columns')} onClose={onClose}>
      {columns?.length === 0 && <p>{t('No columns have been deleted.')}</p>}
      {columns && columns.length > 0 && (
        <ul className="list">
          {columns.map((column) => (
            <li key={column.id}>
              <div>{column.name}<small>{TYPE_NAMES[column.type]}{column.convertedTo && `, ${t('before it became {type}', { type: TYPE_NAMES[column.convertedTo] })}`}. {column.deletedBy ? t('{day} by {name}', { day: formatDate(column.deletedAt), name: column.deletedBy }) : formatDate(column.deletedAt)}</small></div>
              <button type="button" className="button" onClick={() => { api('POST', `/api/deleted-columns/${column.id}/restore`).then(() => { notify(t('Restored “{name}”', { name: column.name })); return load(); }).catch(notifyError); }}>{t('Restore')}</button>
              <button type="button" className="button danger" onClick={() => setErasing(column)}>{t('Delete')}</button>
            </li>
          ))}
        </ul>
      )}
      {erasing && (
        <Confirm title={t('Delete “{name}” for good?', { name: erasing.name })} action={t('Delete for good')} onClose={() => setErasing(null)} onConfirm={async () => { await api('DELETE', `/api/deleted-columns/${erasing.id}`); await load(); }}>
          {erasing.type === 'reference' ? t('Everything it held and its history are erased, in both databases. This cannot be undone.') : t('Everything it held and its history are erased. This cannot be undone.')}
        </Confirm>
      )}
    </Dialog>
  );
}
