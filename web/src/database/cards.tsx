import { useState, type DragEvent, type ReactNode } from 'react';
import type { Column, ColumnType, Row, Values, ViewConfig } from '../../../shared/database.ts';
import { PageGlyph, PlusIcon } from '../icons.tsx';
import { CellValue } from './cells.tsx';
import type { DatabaseStore } from './store.ts';
import { t } from '../i18n.ts';

/** What every kind of view gets. `columns` are the ones to show, without the title. */
export type ViewProps = {
  store: DatabaseStore; rows: Row[]; columns: Column[]; config: ViewConfig; change: (config: Partial<ViewConfig>) => void;
  onAdd: (values?: Values, title?: string) => Promise<Row | undefined>;
};

export const RowTitle = ({ row }: { row: Row }) => <>{row.icon && <PageGlyph icon={row.icon} />}{row.title || <span className="untitled">{t('Untitled')}</span>}</>;

/** The filled-in values of a row, outside a table. A checked box is shown by its name. */
export const CardValues = ({ row, columns, store }: { row: Row; columns: Column[]; store: DatabaseStore }) => columns.map((column) => row.values[column.id] !== undefined && (
  <div key={column.id} className="card-value" title={column.name}>{column.type === 'checkbox' ? column.name : <CellValue column={column} value={row.values[column.id]} store={store} links={false} />}</div>
));

/** A place to type names, one new row for each. */
export function NameInput({ onAdd, onClose }: { onAdd: (title: string) => void; onClose: () => void }) {
  return (
    <input autoFocus className="card-new" placeholder={t('Name, then Enter')} aria-label={t('Name of the new row')} maxLength={500}
      onBlur={(event) => { if (event.target.value.trim()) onAdd(event.target.value); onClose(); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.currentTarget.value = ''; event.currentTarget.blur(); }
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || !event.currentTarget.value.trim()) return;
        onAdd(event.currentTarget.value);
        event.currentTarget.value = '';
      }} />
  );
}

export function AddByName({ onAdd }: { onAdd: (title: string) => void }) {
  const [open, setOpen] = useState(false);
  return open ? <NameInput onAdd={onAdd} onClose={() => setOpen(false)} /> : <button type="button" className="quiet" onClick={() => setOpen(true)}><PlusIcon size={14} /> {t('New')}</button>;
}

/** Shown when a view cannot work without a certain kind of column. */
export function NeedsColumn({ store, type, name, onPick, children }: { store: DatabaseStore; type: ColumnType; name: string; onPick: (id: string) => void; children: ReactNode }) {
  const kind = type === 'select' ? t('Select') : t('Date');
  return (
    <div className="board-setup">
      <p>{children}</p>
      {store.data?.level === 'edit' && (
        <>
          {store.data.columns.filter((column) => column.type === type).map((column) => <button key={column.id} type="button" className="button" onClick={() => onPick(column.id)}>{t('Use “{name}”', { name: column.name })}</button>)}
          <button type="button" className="button" onClick={async () => { const added = await store.addColumn(name, type); if (added) onPick(added.id); }}>{t('Add a {kind} column', { kind })}</button>
        </>
      )}
    </div>
  );
}

/** Dragging rows into another order, for views that show them one after the other. */
export function useReorder(store: DatabaseStore, rows: Row[], enabled: boolean, across = false) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  const stop = () => { setDragged(null); setDrop(null); };
  return (row: Row, index: number) => ({
    draggable: enabled,
    'data-dragged': dragged === row.id || undefined,
    'data-drop': drop === row.id || undefined,
    // Behind the last row there is no other one to put it before.
    'data-drop-after': (drop === 'end' && index === rows.length - 1) || undefined,
    onDragStart: (event: DragEvent) => { setDragged(row.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', row.title); },
    onDragEnd: stop,
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!dragged) return;
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      const first = across ? event.clientX < box.left + box.width / 2 : event.clientY < box.top + box.height / 2;
      setDrop(first ? row.id : rows[index + 1]?.id ?? 'end');
    },
    onDrop: (event: DragEvent) => {
      if (!dragged) return;
      event.preventDefault();
      if (drop && drop !== dragged) {
        // Rows that the filters hide may follow the last one shown, so it goes right behind that one.
        const all = store.data!.rows.filter((other) => other.id !== dragged);
        const last = rows.filter((other) => other.id !== dragged).at(-1);
        store.moveRow(dragged, drop !== 'end' ? drop : last ? all[all.indexOf(last) + 1]?.id ?? null : null);
      }
      stop();
    },
  });
}
