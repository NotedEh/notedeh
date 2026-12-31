import { addressOf } from '../address.ts';
import { useState, type DragEvent, type KeyboardEvent, type PointerEvent } from 'react';
import type { Column, Row, ViewConfig } from '../../../shared/database.ts';
import { GripIcon, PageGlyph, PlusIcon } from '../icons.tsx';
import { linkTo, navigate } from '../router.ts';
import { notify, Popover } from '../ui.tsx';
import { Cell } from './cells.tsx';
import { AddColumn, ColumnMenu, TypeIcon } from './columns.tsx';
import { TITLE_COLUMN, type DatabaseStore } from './store.ts';
import { t } from '../i18n.ts';

const STEP = 200;
const DEFAULT_WIDTH = 170;
const TITLE_WIDTH = 280;

export function RowMenu({ row, store, close }: { row: Row; store: DatabaseStore; close: () => void }) {
  return (
    <div className="menu">
      <button type="button" onClick={() => navigate(`/page/${row.id}`)}>{t('Open page')}</button>
      <button type="button" onClick={() => { close(); navigator.clipboard?.writeText(window.location.origin + addressOf(row.id)).then(() => notify(t('Link copied')), () => {}); }}>{t('Copy link')}</button>
      {row.level === 'edit' && store.data?.level === 'edit' && <button type="button" onClick={() => { close(); void store.copyRow(row.id); }}>{t('Duplicate')}</button>}
      {row.level === 'edit' && <button type="button" className="danger" onClick={() => { close(); store.trashRow(row.id); notify(t('Moved to the trash')); }}>{t('Move to trash')}</button>}
    </div>
  );
}

export function Table({ store, rows, columns, config, change, onAdd }: {
  store: DatabaseStore; rows: Row[]; columns: Column[]; config: ViewConfig; change: (config: Partial<ViewConfig>) => void; onAdd: () => Promise<Row | undefined>;
}) {
  const [limit, setLimit] = useState(STEP);
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  const editable = store.data?.level === 'edit';
  const all = [TITLE_COLUMN, ...columns];
  const widthOf = (column: Column) => (resizing?.id === column.id ? resizing.width : config.widths[column.id] ?? (column === TITLE_COLUMN ? TITLE_WIDTH : DEFAULT_WIDTH));
  const template = { gridTemplateColumns: `26px ${all.map((column) => `${widthOf(column)}px`).join(' ')} minmax(40px, 1fr)` };
  const canOrder = editable && config.sorts.length === 0;

  const startResize = (event: PointerEvent<HTMLElement>, column: Column) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const from = event.clientX, before = widthOf(column);
    const widthAt = (x: number) => Math.round(Math.min(1200, Math.max(60, before + x - from)));
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove = (move) => setResizing({ id: column.id, width: widthAt(move.clientX) });
    handle.onpointerup = (up) => {
      handle.onpointermove = handle.onpointerup = null;
      setResizing(null);
      change({ widths: { ...config.widths, [column.id]: widthAt(up.clientX) } });
    };
  };

  /** Arrow keys move between cells, as in a spreadsheet. */
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    const cell = event.target as HTMLElement;
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
    if (!step || cell.dataset.column === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    const next = event.currentTarget.querySelector<HTMLElement>(`[data-row="${Number(cell.dataset.row) + step[0]}"][data-column="${Number(cell.dataset.column) + step[1]}"]`);
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  const add = async () => {
    const row = await onAdd();
    // The new row is on screen by now, unless the view filters it out.
    if (row) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-row-id="${row.id}"] [data-type="title"]`)?.click());
  };

  const dropOn = (event: DragEvent, before: string | null) => {
    event.preventDefault();
    if (dragged) store.moveRow(dragged, before);
    setDragged(null);
    setDrop(null);
  };

  return (
    <div className="table-scroll">
      <div className="table" role="grid" aria-rowcount={rows.length + 1} onKeyDown={onKey}>
        <div className="table-row head" role="row" style={template}>
          <span />
          {all.map((column) => (
            <div key={column.id} className="table-head" role="columnheader">
              {editable ? (
                <Popover label={t('Column {name}', { name: column.name })} trigger={<button type="button"><TypeIcon column={column} /><span>{column.name}</span></button>}>
                  {(close) => <ColumnMenu column={column} store={store} view={{ config, change }} close={close} />}
                </Popover>
              ) : <span className="still"><TypeIcon column={column} /><span>{column.name}</span></span>}
              {editable && <span className="resize" onPointerDown={(event) => startResize(event, column)} onDoubleClick={() => { const { [column.id]: _, ...widths } = config.widths; change({ widths }); }} />}
            </div>
          ))}
          <div className="table-head">{editable && <AddColumn store={store} />}</div>
        </div>
        {rows.slice(0, limit).map((row, index) => (
          <div key={row.id} className="table-row" role="row" style={template} data-row-id={row.id} data-drop={drop === row.id || undefined} data-dragged={dragged === row.id || undefined}
            onDragOver={(event) => { if (dragged) { event.preventDefault(); setDrop(row.id); } }} onDrop={(event) => dropOn(event, row.id)}>
            <Popover label={t('Row options')} trigger={(
              <button type="button" className="grip" aria-label={t('Options for {title}', { title: row.title || t('Untitled') })} draggable={canOrder}
                onDragStart={(event) => { setDragged(row.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', row.title); }} onDragEnd={() => { setDragged(null); setDrop(null); }}><GripIcon size={14} /></button>
            )}>{(close) => <RowMenu row={row} store={store} close={close} />}</Popover>
            {all.map((column, at) => (
              <Cell key={column.id} column={column} row={row} store={store} editable={editable && row.level === 'edit'} role="gridcell" data-row={index} data-column={at}>
                {column === TITLE_COLUMN && <a className="open-row" {...linkTo(`/page/${row.id}`, (event) => event.stopPropagation())}>{row.icon ? <PageGlyph icon={row.icon} /> : null}{t('Open')}</a>}
              </Cell>
            ))}
            <span />
          </div>
        ))}
        {editable && <button type="button" className="table-add" data-drop={drop === 'end' || undefined} onClick={add} onDragOver={(event) => { if (dragged) { event.preventDefault(); setDrop('end'); } }} onDrop={(event) => dropOn(event, null)}><PlusIcon size={14} /> {t('New row')}</button>}
      </div>
      {rows.length > limit && <button type="button" className="quiet" onClick={() => setLimit(limit + STEP)}>{t('Show more ({rows} left)', { rows: (rows.length - limit) })}</button>}
    </div>
  );
}
