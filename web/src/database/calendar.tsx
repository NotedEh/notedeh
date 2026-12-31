import { useState, type DragEvent } from 'react';
import type { Row } from '../../../shared/database.ts';
import { firstDayOfWeek, monthOf, monthWeeks, today } from '../dates.ts';
import { ChevronIcon, DotsIcon, PlusIcon } from '../icons.tsx';
import { linkTo } from '../router.ts';
import { Popover } from '../ui.tsx';
import { AddByName, CardValues, NameInput, NeedsColumn, RowTitle, type ViewProps } from './cards.tsx';
import { RowMenu } from './table.tsx';
import { language, rich, t, tn } from '../i18n.ts';

/** How many rows a day shows before the rest is folded away. */
const PER_DAY = 4;
const UNDATED = 50;
const format = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00`).toLocaleDateString(language(), options);
const fullDate = (date: string) => format(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

export function Calendar({ store, rows, columns, config, change, onAdd }: ViewProps) {
  const now = today();
  const [month, setMonth] = useState(() => monthOf(now));
  // The day whose rows are all shown, in its square or, on a narrow screen, below the month.
  const [selected, setSelected] = useState(now);
  const [adding, setAdding] = useState<string | null>(null);
  const [dragged, setDragged] = useState<Row | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  const editable = store.data?.level === 'edit';
  const by = store.data?.columns.find((column) => column.id === config.dateBy && column.type === 'date');
  if (!by) return <NeedsColumn store={store} type="date" name="Date" onPick={(dateBy) => change({ dateBy })}>{t('A calendar needs a Date column. It decides on which day a row shows up.')}</NeedsColumn>;

  const weeks = monthWeeks(month, firstDayOfWeek());
  const byDay = new Map<string, Row[]>();
  for (const row of rows) {
    const day = String(row.values[by.id] ?? '');
    const list = byDay.get(day);
    if (list) list.push(row); else byDay.set(day, [row]);
  }
  const undated = byDay.get('') ?? [];
  const shown = columns.filter((column) => column.id !== by.id);
  const setDate = (row: Row, date: string) => { if ((row.values[by.id] ?? '') !== date) store.setValue(row.id, by.id, date || null); };
  const goTo = (next: string) => { setMonth(next); setSelected(next === monthOf(now) ? now : `${next}-01`); };
  const step = (by: number) => { const [year, index] = month.split('-').map(Number); const date = new Date(Date.UTC(year, index - 1 + by, 1)); goTo(date.toISOString().slice(0, 7)); };
  const add = (date: string) => (title: string) => void onAdd({ [by.id]: date }, title);

  /** Where a row can be dropped to get this date, or none. */
  const target = (date: string) => ({
    'data-drop': drop === date || undefined,
    onDragOver: (event: DragEvent) => { if (!dragged) return; event.preventDefault(); if (drop !== date) setDrop(date); },
    onDrop: (event: DragEvent) => { event.preventDefault(); if (dragged) setDate(dragged, date); setDragged(null); setDrop(null); },
  });
  const item = (row: Row) => {
    const canMove = editable && row.level === 'edit';
    return (
      <article key={row.id} className="card" draggable={canMove} data-dragged={dragged?.id === row.id || undefined}
        onDragStart={(event) => { setDragged(row); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', row.title); }} onDragEnd={() => { setDragged(null); setDrop(null); }}>
        <a {...linkTo(`/page/${row.id}`)} draggable={false}><RowTitle row={row} /></a>
        <CardValues row={row} columns={shown} store={store} />
        <Popover label={t('Options')} trigger={<button type="button" className="icon-button" aria-label={t('Options for {title}', { title: row.title || t('Untitled') })}><DotsIcon size={14} /></button>}>
          {(close) => (
            <>
              {canMove && <div className="menu"><label><span>{by.name}</span><input type="date" value={String(row.values[by.id] ?? '')} onChange={(event) => { if (event.target.value) setDate(row, event.target.value); }} /></label><hr /></div>}
              <RowMenu row={row} store={store} close={close} />
            </>
          )}
        </Popover>
      </article>
    );
  };

  return (
    <div className="calendar">
      <div className="calendar-bar">
        <h3 aria-live="polite">{format(`${month}-01`, { month: 'long', year: 'numeric' })}</h3>
        <button type="button" className="button small" onClick={() => goTo(monthOf(now))}>{t('Today')}</button>
        <button type="button" className="icon-button back" aria-label={t('Previous month')} onClick={() => step(-1)}><ChevronIcon /></button>
        <button type="button" className="icon-button" aria-label={t('Next month')} onClick={() => step(1)}><ChevronIcon /></button>
      </div>
      <div className="month">
        <div className="weekdays" aria-hidden="true">{weeks[0].map((date) => <span key={date}>{format(date, { weekday: 'short' })}</span>)}</div>
        {weeks.flat().map((date) => {
          const list = byDay.get(date) ?? [];
          const all = date === selected || list.length <= PER_DAY;
          return (
            <section key={date} className="day" aria-label={fullDate(date)} data-today={date === now || undefined} data-other={monthOf(date) !== month || undefined} data-selected={date === selected || undefined} {...target(date)}>
              <header>
                <button type="button" className="day-number" aria-label={`${fullDate(date)}, ${tn(list.length, '1 row', '{count} rows')}`} aria-pressed={date === selected} onClick={() => setSelected(date)}>{Number(date.slice(8))}</button>
                {editable && <button type="button" className="icon-button" aria-label={t('Add on {date}', { date: fullDate(date) })} title={t('Add')} onClick={() => setAdding(date)}><PlusIcon size={14} /></button>}
              </header>
              {(all ? list : list.slice(0, PER_DAY - 1)).map(item)}
              {!all && <button type="button" className="quiet" onClick={() => setSelected(date)}>{t('{count} more', { count: list.length - PER_DAY + 1 })}</button>}
              {adding === date && <NameInput onAdd={add(date)} onClose={() => setAdding(null)} />}
              {list.length > 0 && <span className="dots" aria-hidden="true">{list.slice(0, 3).map((row) => <i key={row.id} />)}</span>}
            </section>
          );
        })}
      </div>
      <section className="day-rows" aria-label={fullDate(selected)}>
        <h4>{fullDate(selected)}</h4>
        {(byDay.get(selected) ?? []).map(item)}
        {editable && <AddByName key={selected} onAdd={add(selected)} />}
      </section>
      {(undated.length > 0 || dragged) && (
        <section className="undated" aria-label={t('Without {name}', { name: by.name })} {...target('')}>
          <h4>{rich('No {name} <small>{undated}</small>', { name: by.name, undated: undated.length, small: (text) => <small>{text}</small> })}</h4>
          <div>{undated.slice(0, UNDATED).map(item)}</div>
          {undated.length > UNDATED && <p className="hint">{t('And {undated} more. A table shows them all.', { undated: (undated.length - UNDATED) })}</p>}
        </section>
      )}
    </div>
  );
}
