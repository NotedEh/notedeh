// Filtering and sorting. No imports from the rest of the app, so tests can run it on its own.
import { say } from './i18n.ts';
import { checkValue, isDate, TITLE, valueToText, type Column, type Filter, type Related, type Row, type Value, type Values, type ViewConfig } from './database.ts';

export type Names = { related: Related; people: { id: string; name: string }[]; me: string; today: string; /** What a page without a title is called. */ untitled?: string };
type Input = 'text' | 'number' | 'option' | 'person' | 'page' | 'date' | null;
type Op = { op: string; label: string; input: Input };

const EMPTY: Op[] = [{ op: 'empty', label: say('is empty'), input: null }, { op: 'filled', label: say('is not empty'), input: null }];
const has = (input: Input): Op[] => [{ op: 'has', label: say('contains'), input }, { op: 'lacks', label: say('does not contain'), input }, ...EMPTY];
const TEXT: Op[] = [{ op: 'contains', label: say('contains'), input: 'text' }, { op: 'without', label: say('does not contain'), input: 'text' }, { op: 'is', label: say('is'), input: 'text' }, { op: 'not', label: say('is not'), input: 'text' }, ...EMPTY];
export const OPS: Record<Column['type'] | 'title', Op[]> = {
  title: TEXT, text: TEXT, link: TEXT,
  number: [['is', '='], ['not', '≠'], ['more', '>'], ['less', '<'], ['least', '≥'], ['most', '≤']].map(([op, label]): Op => ({ op, label, input: 'number' })).concat(EMPTY),
  select: [{ op: 'is', label: say('is'), input: 'option' }, { op: 'not', label: say('is not'), input: 'option' }, ...EMPTY],
  multiselect: has('option'), person: has('person'), reference: has('page'),
  date: [{ op: 'is', label: say('is'), input: 'date' }, { op: 'less', label: say('is before'), input: 'date' }, { op: 'more', label: say('is after'), input: 'date' }, { op: 'most', label: say('is on or before'), input: 'date' }, { op: 'least', label: say('is on or after'), input: 'date' }, ...EMPTY],
  checkbox: [{ op: 'yes', label: say('is checked'), input: null }, { op: 'no', label: say('is not checked'), input: null }],
  file: EMPTY,
};

/** Filter values that stand for whoever looks, or for the day they look. */
export const ME = 'me';
export const TODAY = 'today';

export function displayText(column: Column, value: Value | undefined, names: Names): string {
  if (value === undefined) return '';
  if (column.type === 'person') return (value as string[]).map((id) => names.people.find((person) => person.id === id)?.name ?? '').filter(Boolean).join(', ');
  if (column.type === 'reference') return (value as string[]).map((id) => names.related[id]?.title || names.untitled || 'Untitled').join(', ');
  return valueToText(column, value);
}

function passes(filter: Filter, row: Row, columns: Map<string, Column>, names: Names): boolean {
  const column = columns.get(filter.column);
  const type = filter.column === TITLE ? 'title' : column?.type;
  const op = type && OPS[type].find((known) => known.op === filter.op);
  // A filter on a column that is gone, or one still being filled in, lets everything through.
  if (!op || (op.input !== null && (filter.value === undefined || filter.value === ''))) return true;
  const value: Value | undefined = filter.column === TITLE ? row.title || undefined : row.values[filter.column];
  switch (op.op) {
    case 'empty': return value === undefined;
    case 'filled': return value !== undefined;
    case 'yes': return value === true;
    case 'no': return value !== true;
    case 'has': case 'lacks': {
      const wanted = type === 'person' && filter.value === ME ? names.me : filter.value;
      return ((value as string[] | undefined) ?? []).includes(String(wanted)) === (op.op === 'has');
    }
  }
  if (type === 'title' || type === 'text' || type === 'link') {
    const text = String(value ?? '').toLowerCase(), wanted = String(filter.value).toLowerCase();
    if (op.op === 'contains' || op.op === 'without') return text.includes(wanted) === (op.op === 'contains');
    return (text === wanted) === (op.op === 'is');
  }
  if (type === 'date' && filter.value !== TODAY && !isDate(filter.value)) return true;
  const wanted = type === 'date' && filter.value === TODAY ? names.today : filter.value!;
  if (op.op === 'is') return value === wanted;
  if (op.op === 'not') return value !== wanted;
  if (value === undefined) return false;
  if (op.op === 'more') return value > wanted;
  if (op.op === 'less') return value < wanted;
  return op.op === 'least' ? value >= wanted : value <= wanted;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function applyView(rows: Row[], config: ViewConfig, columns: Column[], names: Names): Row[] {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const { filters, match } = config;
  let result = filters.length === 0 ? rows : rows.filter((row) => (match === 'any' ? filters.some((filter) => passes(filter, row, byId, names)) : filters.every((filter) => passes(filter, row, byId, names))));
  const sorts = config.sorts.filter((sort) => sort.column === TITLE || byId.has(sort.column));
  if (sorts.length === 0) return result;
  const keyOf = (row: Row, id: string): string | number | undefined => {
    if (id === TITLE) return row.title || undefined;
    const column = byId.get(id)!;
    const value = row.values[id];
    if (value === undefined) return column.type === 'checkbox' ? 0 : undefined;
    if (column.type === 'checkbox') return 1;
    if (column.type === 'select') return column.options.findIndex((option) => option.id === value);
    return typeof value === 'number' ? value : displayText(column, value, names);
  };
  const keyed = result.map((row) => ({ row, keys: sorts.map((sort) => keyOf(row, sort.column)) }));
  keyed.sort((a, b) => {
    for (let i = 0; i < sorts.length; i++) {
      const x = a.keys[i], y = b.keys[i];
      if (x === y) continue;
      // Empty cells come last whichever way the column is sorted.
      if (x === undefined) return 1;
      if (y === undefined) return -1;
      const order = typeof x === 'number' && typeof y === 'number' ? x - y : collator.compare(String(x), String(y));
      if (order !== 0) return sorts[i].direction === 'desc' ? -order : order;
    }
    return 0;
  });
  result = keyed.map(({ row }) => row);
  return result;
}

/** Values that let a new row show up in a filtered view, where the filters leave no doubt about them. */
export function valuesFor(config: ViewConfig, columns: Column[], names: Names): Values {
  const values: Values = {};
  if (config.match === 'any' && config.filters.length > 1) return values;
  for (const { column: id, op, value } of config.filters) {
    const column = columns.find((candidate) => candidate.id === id);
    if (!column) continue;
    let wanted: unknown;
    if (op === 'yes') wanted = true;
    if (op === 'is') wanted = value === TODAY && column.type === 'date' ? names.today : value;
    if (op === 'has') wanted = [...((values[id] as string[] | undefined) ?? []), value === ME && column.type === 'person' ? names.me : value];
    const checked = wanted === undefined ? undefined : checkValue(column, wanted);
    if (checked !== null && checked !== undefined) values[id] = checked;
  }
  return values;
}
