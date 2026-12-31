import { useState, type DragEvent } from 'react';
import type { Option, Row } from '../../../shared/database.ts';
import { DotsIcon } from '../icons.tsx';
import { linkTo } from '../router.ts';
import { Popover } from '../ui.tsx';
import { AddByName, CardValues, NeedsColumn, RowTitle, type ViewProps } from './cards.tsx';
import { Chip } from './cells.tsx';
import { RowMenu } from './table.tsx';
import { t } from '../i18n.ts';

const STEP = 50;

export function Board({ store, rows, columns, config, change, onAdd }: ViewProps) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ group: string; before: string | null } | null>(null);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const editable = store.data?.level === 'edit';
  const by = store.data?.columns.find((column) => column.id === config.groupBy && column.type === 'select');

  if (!by) {
    return <NeedsColumn store={store} type="select" name="Status" onPick={(groupBy) => change({ groupBy })}>{t('A board needs a Select column. Each option becomes a column of the board.')}</NeedsColumn>;
  }

  const groups: { id: string; option: Option | null; rows: Row[] }[] = [{ id: '', option: null, rows: [] }, ...by.options.map((option) => ({ id: option.id, option, rows: [] as Row[] }))];
  const groupOf = new Map(groups.map((group) => [group.id, group]));
  for (const row of rows) (groupOf.get(String(row.values[by.id] ?? '')) ?? groups[0]).rows.push(row);
  const shown = columns.filter((column) => column.id !== by.id);

  const moveTo = (row: Row, group: string, before: string | null) => {
    if ((row.values[by.id] ?? '') !== group) store.setValue(row.id, by.id, group || null);
    if (config.sorts.length > 0) return;
    // Dropped below the last card: put it after that card, wherever the other groups' rows are.
    const last = groupOf.get(group)!.rows.filter((other) => other.id !== row.id).at(-1);
    const all = store.data!.rows.filter((other) => other.id !== row.id);
    store.moveRow(row.id, before ?? (last ? all[all.indexOf(last) + 1]?.id ?? null : null));
  };
  const finishDrop = (event: DragEvent) => {
    event.preventDefault();
    const row = rows.find((candidate) => candidate.id === dragged);
    if (row && drop) moveTo(row, drop.group, drop.before);
    setDragged(null);
    setDrop(null);
  };
  const over = (event: DragEvent, group: string, before: string | null) => {
    if (!dragged) return;
    event.preventDefault();
    event.stopPropagation();
    if (drop?.group !== group || drop.before !== before) setDrop({ group, before });
  };

  return (
    <div className="board">
      {groups.map((group) => (
        (group.option || group.rows.length > 0 || editable) && (
          <section key={group.id} aria-label={group.option?.name ?? t('No {name}', { name: by.name })} data-drop={(drop?.group === group.id && drop.before === null) || undefined} onDragOver={(event) => over(event, group.id, null)} onDrop={finishDrop}>
            <h3>{group.option ? <Chip option={group.option} /> : <span className="hint">{t('No {name}', { name: by.name })}</span>}<small>{group.rows.length}</small></h3>
            {group.rows.slice(0, limits[group.id] ?? STEP).map((row, index) => {
              const next = group.rows[index + 1];
              return (
                <article key={row.id} className="card" draggable={editable && row.level === 'edit'} data-dragged={dragged === row.id || undefined} data-drop={drop?.before === row.id || undefined}
                  onDragStart={(event) => { setDragged(row.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', row.title); }} onDragEnd={() => { setDragged(null); setDrop(null); }}
                  onDragOver={(event) => { const box = event.currentTarget.getBoundingClientRect(); over(event, group.id, event.clientY < box.top + box.height / 2 ? row.id : next?.id ?? null); }}>
                  <a {...linkTo(`/page/${row.id}`)} draggable={false}><RowTitle row={row} /></a>
                  <CardValues row={row} columns={shown} store={store} />
                  <Popover label={t('Card options')} trigger={<button type="button" className="icon-button" aria-label={t('Options for {title}', { title: row.title || t('Untitled') })}><DotsIcon size={14} /></button>}>
                    {(close) => (
                      <>
                        {row.level === 'edit' && editable && (
                          <div className="menu"><p className="hint">{t('Move to')}</p>
                            {groups.filter((other) => other.id !== group.id).map((other) => <button key={other.id} type="button" onClick={() => { close(); moveTo(row, other.id, null); }}>{other.option ? <Chip option={other.option} /> : t('No {name}', { name: by.name })}</button>)}<hr /></div>
                        )}
                        <RowMenu row={row} store={store} close={close} />
                      </>
                    )}
                  </Popover>
                </article>
              );
            })}
            {group.rows.length > (limits[group.id] ?? STEP) && <button type="button" className="quiet" onClick={() => setLimits({ ...limits, [group.id]: (limits[group.id] ?? STEP) + STEP })}>{t('Show more')}</button>}
            {editable && <AddByName onAdd={(title) => void onAdd(group.id ? { [by.id]: group.id } : {}, title)} />}
          </section>
        )
      ))}
    </div>
  );
}
