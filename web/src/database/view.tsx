import { useState } from 'react';
import { TITLE, VIEW_TYPES, type Column, type Filter, type Row, type Values, type View, type ViewConfig } from '../../../shared/database.ts';
import { BoardIcon, CalendarIcon, ChevronIcon, CloseIcon, ColumnsIcon, DatabaseIcon, FilterIcon, GalleryIcon, LinkIcon, ListIcon, PageGlyph, PlusIcon, SortIcon, TrashIcon } from '../icons.tsx';
import { useMembers } from '../pages.ts';
import { navigate } from '../router.ts';
import { Confirm, Popover } from '../ui.tsx';
import { Board } from './board.tsx';
import { Calendar } from './calendar.tsx';
import { DeletedColumns, TypeIcon } from './columns.tsx';
import { Gallery } from './gallery.tsx';
import { List } from './list.tsx';
import { applyView, ME, OPS, TODAY, valuesFor } from '../../../shared/query.ts';
import { TITLE_COLUMN, useNames, type DatabaseStore } from './store.ts';
import { Table } from './table.tsx';
import { t } from '../i18n.ts';

const VIEWS = {
  table: { name: t('Table'), Icon: DatabaseIcon }, board: { name: t('Board'), Icon: BoardIcon }, list: { name: t('List'), Icon: ListIcon },
  gallery: { name: t('Gallery'), Icon: GalleryIcon }, calendar: { name: t('Calendar'), Icon: CalendarIcon },
};

/** What a new view starts with, as far as the columns there are allow. */
function startOf(type: View['type'], columns: Column[]): Partial<ViewConfig> {
  const first = (wanted: Column['type']) => columns.find((column) => column.type === wanted)?.id ?? null;
  switch (type) {
    case 'board': return { groupBy: first('select') };
    case 'gallery': return { cover: first('file') ?? 'page' };
    // The squares are small, so they start with names only.
    case 'calendar': return { dateBy: first('date'), hidden: columns.map((column) => column.id) };
    default: return {};
  }
}

type Change = (config: Partial<ViewConfig>) => void;

function FilterValue({ column, filter, store, onChange }: { column: Column; filter: Filter; store: DatabaseStore; onChange: (value: Filter['value']) => void }) {
  const people = useMembers();
  const input = OPS[column.id === TITLE ? 'title' : column.type].find((op) => op.op === filter.op)?.input ?? null;
  const [text, setText] = useState(String(filter.value ?? ''));
  const pick = (label: string, choices: [string, string][]) => (
    <select value={String(filter.value ?? '')} aria-label={label} onChange={(event) => onChange(event.target.value || undefined)}><option value="">{t('Choose…')}</option>{choices.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select>
  );
  switch (input) {
    case null: return null;
    case 'option': return pick(t('Option'), column.options.map((option) => [option.id, option.name]));
    case 'person': return pick(t('Person'), [[ME, t('Me')], ...people.map((person): [string, string] => [person.id, person.name])]);
    case 'page': return pick(t('Page'), Object.entries(store.data?.related ?? {}).filter(([id]) => store.data!.rows.some((row) => (row.values[column.id] as string[] | undefined)?.includes(id))).map(([id, page]) => [id, page.title || t('Untitled')]));
    case 'date': return (
      <span className="date-value">
        {pick(t('Day'), [[TODAY, t('Today')], ['date', filter.value && filter.value !== TODAY ? String(filter.value) : t('A date…')]])}
        {filter.value !== undefined && filter.value !== TODAY && <input type="date" aria-label={t('Date')} value={filter.value === 'date' ? '' : String(filter.value)} onChange={(event) => onChange(event.target.value || undefined)} />}
      </span>
    );
    default: return (
      <input value={text} aria-label={t('Value')} inputMode={input === 'number' ? 'decimal' : undefined} placeholder={t('Value')} onChange={(event) => {
        setText(event.target.value);
        const value = event.target.value.trim();
        onChange(!value ? undefined : input === 'number' ? (Number.isFinite(Number(value)) ? Number(value) : undefined) : value);
      }} />
    );
  }
}

function Filters({ store, config, change, columns }: { store: DatabaseStore; config: ViewConfig; change: Change; columns: Column[] }) {
  const set = (index: number, filter: Filter) => change({ filters: config.filters.map((other, at) => (at === index ? filter : other)) });
  const typeOf = (id: string) => (id === TITLE ? 'title' : columns.find((column) => column.id === id)!.type);
  return (
    <div className="rules">
      {config.filters.length > 1 && <label className="match"><select value={config.match} aria-label={t('Match')} onChange={(event) => change({ match: event.target.value as 'all' | 'any' })}><option value="all">{t('All of these are true')}</option><option value="any">{t('Any of these is true')}</option></select></label>}
      {config.filters.map((filter, index) => {
        const column = columns.find((candidate) => candidate.id === filter.column);
        if (!column) return null;
        return (
          <div key={index} className="rule">
            <select value={filter.column} aria-label={t('Column')} onChange={(event) => set(index, { column: event.target.value, op: OPS[typeOf(event.target.value)][0].op })}>{columns.map((other) => <option key={other.id} value={other.id}>{other.name}</option>)}</select>
            <select value={filter.op} aria-label={t('Condition')} onChange={(event) => {
              const ops = OPS[typeOf(filter.column)];
              const keeps = ops.find((op) => op.op === filter.op)?.input === ops.find((op) => op.op === event.target.value)?.input;
              set(index, { column: filter.column, op: event.target.value, ...(keeps && filter.value !== undefined && { value: filter.value }) });
            }}>{OPS[typeOf(filter.column)].map((op) => <option key={op.op} value={op.op}>{t(op.label)}</option>)}</select>
            <FilterValue key={`${filter.column} ${filter.op}`} column={column} filter={filter} store={store} onChange={(value) => set(index, { column: filter.column, op: filter.op, ...(value !== undefined && { value }) })} />
            <button type="button" className="icon-button" aria-label={t('Remove this filter')} onClick={() => change({ filters: config.filters.filter((_, at) => at !== index) })}><CloseIcon size={14} /></button>
          </div>
        );
      })}
      <button type="button" className="quiet" onClick={() => { const first = columns[1] ?? columns[0]; change({ filters: [...config.filters, { column: first.id, op: OPS[typeOf(first.id)][0].op }] }); }}><PlusIcon size={14} /> {t('Add a filter')}</button>
    </div>
  );
}

function Sorts({ config, change, columns }: { config: ViewConfig; change: Change; columns: Column[] }) {
  const unused = columns.filter((column) => !config.sorts.some((sort) => sort.column === column.id));
  return (
    <div className="rules">
      {config.sorts.map((sort, index) => columns.some((column) => column.id === sort.column) && (
        <div key={sort.column} className="rule">
          <select value={sort.column} aria-label={t('Column')} onChange={(event) => change({ sorts: config.sorts.map((other, at) => (at === index ? { ...other, column: event.target.value } : other)) })}>
            {columns.filter((column) => column.id === sort.column || unused.includes(column)).map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}
          </select>
          <select value={sort.direction} aria-label={t('Direction')} onChange={(event) => change({ sorts: config.sorts.map((other, at) => (at === index ? { ...other, direction: event.target.value as 'asc' | 'desc' } : other)) })}><option value="asc">{t('Ascending')}</option><option value="desc">{t('Descending')}</option></select>
          <button type="button" className="icon-button" aria-label={t('Remove this sort')} onClick={() => change({ sorts: config.sorts.filter((_, at) => at !== index) })}><CloseIcon size={14} /></button>
        </div>
      ))}
      {unused.length > 0 && <button type="button" className="quiet" onClick={() => change({ sorts: [...config.sorts, { column: unused[0].id, direction: 'asc' }] })}><PlusIcon size={14} /> {t('Add a sort')}</button>}
    </div>
  );
}

function ShownColumns({ view, change, columns, onDeleted }: { view: View; change: Change; columns: Column[]; onDeleted: () => void }) {
  const { hidden, groupBy, dateBy, cover } = view.config;
  const files = columns.filter((column) => column.type === 'file');
  const options = (type: Column['type']) => columns.filter((column) => column.type === type && column.id !== TITLE).map((column) => <option key={column.id} value={column.id}>{column.name}</option>);
  return (
    <div className="menu">
      {view.type === 'board' && <label><span>{t('Group by')}</span><select value={groupBy ?? ''} onChange={(event) => change({ groupBy: event.target.value })}>{options('select')}</select></label>}
      {view.type === 'calendar' && <label><span>{t('Place by')}</span><select value={dateBy ?? ''} onChange={(event) => change({ dateBy: event.target.value })}>{options('date')}</select></label>}
      {view.type === 'gallery' && (
        <label><span>{t('Pictures')}</span><select value={cover === null ? 'none' : files.some((column) => column.id === cover) ? cover : 'page'} onChange={(event) => change({ cover: event.target.value === 'none' ? null : event.target.value })}>
          <option value="page">{t('First on the page')}</option>{options('file')}<option value="none">{t('None')}</option>
        </select></label>
      )}
      <p className="hint">{t('Show in this view')}</p>
      {columns.filter((column) => column.id !== TITLE).map((column) => (
        <label key={column.id} className="toggle"><input type="checkbox" checked={!hidden.includes(column.id)} onChange={(event) => change({ hidden: event.target.checked ? hidden.filter((id) => id !== column.id) : [...hidden, column.id] })} /><TypeIcon column={column} />{column.name}</label>
      ))}
      <hr />
      <button type="button" onClick={onDeleted}><TrashIcon size={14} /> {t('Deleted columns')}</button>
    </div>
  );
}

function ViewMenu({ view, store, last, onPin, close }: { view: View; store: DatabaseStore; last: boolean; onPin?: () => void; close: () => void }) {
  const [name, setName] = useState(view.name);
  const [deleting, setDeleting] = useState(false);
  const rename = () => { if (name.trim() && name.trim() !== view.name) store.changeView(view.id, { name: name.trim() }); };
  return (
    <div className="picker">
      <input value={name} aria-label={t('View name')} maxLength={100} onChange={(event) => setName(event.target.value)} onBlur={rename} onKeyDown={(event) => { if (event.key === 'Enter') { rename(); close(); } }} />
      <div className="menu">
        {onPin && <button type="button" onClick={() => { onPin(); close(); }}>{t('Show this view first here')}</button>}
        {!last && <button type="button" className="danger" onClick={() => setDeleting(true)}>{t('Delete view')}</button>}
      </div>
      {deleting && <Confirm title={t('Delete the view “{name}”?', { name: view.name })} action={t('Delete')} onClose={() => setDeleting(false)} onConfirm={async () => { await store.removeView(view.id); close(); }}>{t('The rows stay. Only this way of looking at them goes away, for everyone.')}</Confirm>}
    </div>
  );
}

/** Rows that new ones can start as a copy of. Making one from a template opens it, because there is usually more to fill in. */
function RowTemplates({ store, templates, close }: { store: DatabaseStore; templates: Row[]; close: () => void }) {
  const open = (id: string | undefined) => { close(); if (id) navigate(`/page/${id}`); };
  return (
    <div className="menu">
      {templates.length === 0 && <p className="hint">{t('A template is a row that new rows can start as a copy of, with its values and what is on its page.')}</p>}
      {templates.map((template) => (
        <div key={template.id} className="menu-row">
          <button type="button" onClick={() => void store.copyRow(template.id, { use: true }).then(open)}><PageGlyph icon={template.icon} /> <span>{template.title || t('Untitled')}</span></button>
          <button type="button" className="icon-button" aria-label={t('Open the template {title}', { title: template.title || t('Untitled') })} title={t('Open the template')} onClick={() => open(template.id)}><LinkIcon size={14} /></button>
        </div>
      ))}
      <button type="button" onClick={() => void store.addTemplate().then(open)}><PlusIcon size={14} /> {t('New template')}</button>
    </div>
  );
}

/** A database with its views, on its own page or inside another. `inPage` comes from the block that shows it there. */
export function DatabaseView({ store, inPage }: { store: DatabaseStore; inPage?: { firstView: string; onPin?: (viewId: string) => void } }) {
  const key = `view:${store.id}`;
  const [chosen, setChosen] = useState(() => (inPage ? inPage.firstView : localStorage.getItem(key)));
  const [showDeleted, setShowDeleted] = useState(false);
  const names = useNames(store);
  if (store.error) return <p className="hint database-note">{store.error}</p>;
  if (!store.data) return <p className="hint database-note">{t('Loading…')}</p>;
  const { views, columns, level } = store.data;
  const view = views.find((candidate) => candidate.id === chosen) ?? views[0];
  const { config } = view;
  const editable = level === 'edit';
  const choose = (id: string) => { setChosen(id); if (!inPage) localStorage.setItem(key, id); };
  const change: Change = (next) => store.changeView(view.id, { config: next });
  const all = [TITLE_COLUMN, ...columns];
  const known = (id: string) => all.some((column) => column.id === id);
  const templates = store.data.rows.filter((row) => row.template);
  const real = store.data.rows.filter((row) => !row.template);
  const order = store.data.shown?.[view.id];
  const rows = order ? order.flatMap((id) => real.find((row) => row.id === id) ?? []) : applyView(real, config, columns, names);
  const add = (values: Values = {}, title = '') => store.addRow({ ...valuesFor(config, columns, names), ...values }, title);
  const counts = { filters: config.filters.filter((filter) => known(filter.column)).length, sorts: config.sorts.filter((sort) => known(sort.column)).length };
  const shared = { store, rows, columns: columns.filter((column) => !config.hidden.includes(column.id)), config, change, onAdd: add };
  const Shown = { table: Table, board: Board, list: List, gallery: Gallery, calendar: Calendar }[view.type];

  return (
    <div className="database">
      <div className="database-bar">
        <div className="tabs" role="tablist" aria-label={t('Views')}>
          {views.map((other) => {
            const { Icon } = VIEWS[other.type];
            const active = other === view;
            return (
              <span key={other.id} className="tab" data-active={active || undefined}>
                <button type="button" role="tab" aria-selected={active} onClick={() => choose(other.id)}><Icon size={14} /> {other.name}</button>
                {active && editable && <Popover label={t('View')} trigger={<button type="button" className="icon-button more" aria-label={t('Options for the view {name}', { name: other.name })}><ChevronIcon size={12} /></button>}>{(close) => <ViewMenu view={other} store={store} last={views.length === 1} onPin={inPage?.onPin && (() => inPage.onPin!(other.id))} close={close} />}</Popover>}
              </span>
            );
          })}
          {editable && (
            <Popover label={t('New view')} trigger={<button type="button" className="icon-button" aria-label={t('Add a view')} title={t('Add a view')}><PlusIcon size={14} /></button>}>
              {(close) => (
                <div className="menu">
                  {VIEW_TYPES.map((type) => {
                    const { name, Icon } = VIEWS[type];
                    return <button key={type} type="button" onClick={() => { close(); void store.addView(name, type, startOf(type, columns)).then((added) => { if (added) choose(added.id); }); }}><Icon /> {name}</button>;
                  })}
                </div>
              )}
            </Popover>
          )}
        </div>
        {editable && (
          <>
            <Popover label={t('Filters')} placement="bottom-end" trigger={<button type="button" className="tool" data-on={counts.filters > 0 || undefined} title={t('Filter')}><FilterIcon /><span>{t('Filter')}{counts.filters > 0 && ` ${counts.filters}`}</span></button>}>{() => <Filters store={store} config={config} change={change} columns={all} />}</Popover>
            <Popover label={t('Sorting')} placement="bottom-end" trigger={<button type="button" className="tool" data-on={counts.sorts > 0 || undefined} title={t('Sort')}><SortIcon /><span>{t('Sort')}{counts.sorts > 0 && ` ${counts.sorts}`}</span></button>}>{() => <Sorts config={config} change={change} columns={all} />}</Popover>
            <Popover label={t('Columns')} placement="bottom-end" trigger={<button type="button" className="tool" title={t('Columns')}><ColumnsIcon /><span>{t('Columns')}</span></button>}>{(close) => <ShownColumns view={view} change={change} columns={all} onDeleted={() => { close(); setShowDeleted(true); }} />}</Popover>
            <Popover label={t('Templates')} placement="bottom-end" trigger={<button type="button" className="tool" title={t('Add a row from a template')}><PlusIcon /><span>{t('From template')}</span></button>}>{(close) => <RowTemplates store={store} templates={templates} close={close} />}</Popover>
          </>
        )}
      </div>
      {showDeleted && <DeletedColumns store={store} onClose={() => setShowDeleted(false)} />}
      <Shown key={view.id} {...shared} />
      {rows.length === 0 && view.type !== 'calendar' && real.length > 0 && <p className="hint database-note">{t('No rows match the filters.')}</p>}
    </div>
  );
}
