// What a database column can hold, agreed between the server, which checks values, and the web app, which edits them.

export const COLUMN_TYPES = ['text', 'number', 'select', 'multiselect', 'date', 'person', 'checkbox', 'link', 'file', 'reference'] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

export const OPTION_COLORS = ['gray', 'blue', 'green', 'yellow', 'orange', 'red', 'pink', 'purple'] as const;
export type Option = { id: string; name: string; color: (typeof OPTION_COLORS)[number] };

export type Column = {
  id: string; name: string; type: ColumnType;
  /** Choices, for select and multiselect. */
  options: Option[];
  /** The database that a reference points into. */
  targetId: string | null;
};

export type StoredFile = { url: string; name: string };
/** Empty cells are absent. References hold page ids, people hold user ids, dates look like 2027-01-05. */
export type Value = string | number | boolean | string[] | StoredFile[];
export type Values = Record<string, Value>;
export type Row = { id: string; title: string; icon: string; level: 'edit' | 'view'; values: Values; /** Not a row to show, but one that new rows can start as a copy of. */ template?: true };

export type Filter = { column: string; op: string; value?: string | number | boolean };
export type Sort = { column: string; direction: 'asc' | 'desc' };
/** `title` stands for the page title wherever a column id is expected. */
export const TITLE = 'title';
export type ViewConfig = {
  filters: Filter[]; match: 'all' | 'any'; sorts: Sort[]; hidden: string[]; widths: Record<string, number>;
  /** The select column that makes the columns of a board. */
  groupBy: string | null;
  /** The date column that places rows on a calendar. */
  dateBy: string | null;
  /** Where a gallery finds its pictures: a file column, or `page` for the first one on each page. Null for none. */
  cover: string | null;
};
export const VIEW_TYPES = ['table', 'board', 'list', 'gallery', 'calendar'] as const;
export type View = { id: string; name: string; type: (typeof VIEW_TYPES)[number]; config: ViewConfig };
export type Related = Record<string, { title: string; icon: string }>;
export type DatabaseData = { level: 'edit' | 'view'; columns: Column[]; views: View[]; rows: Row[]; related: Related; /** For visitors: the rows of each view, because they do not get to know what it filters on. */ shown?: Record<string, string[]> };

export const emptyConfig = (): ViewConfig => ({ filters: [], match: 'all', sorts: [], hidden: [], widths: {}, groupBy: null, dateBy: null, cover: 'page' });

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const short = (value: unknown): value is string => typeof value === 'string' && value.length <= 200;

/** Keeps what makes sense of a view's settings and drops the rest. */
export function cleanConfig(input: unknown): ViewConfig {
  const from = isObject(input) ? input : {};
  const list = (value: unknown) => (Array.isArray(value) ? value.slice(0, 200) : []);
  return {
    filters: list(from.filters).slice(0, 30).filter((f) => isObject(f) && short(f.column) && short(f.op) && (f.value === undefined || short(f.value) || typeof f.value === 'number' || typeof f.value === 'boolean'))
      .map(({ column, op, value }) => ({ column, op, ...(value !== undefined && { value }) })),
    match: from.match === 'any' ? 'any' : 'all',
    sorts: list(from.sorts).slice(0, 10).filter((s) => isObject(s) && short(s.column)).map((s) => ({ column: s.column, direction: s.direction === 'desc' ? 'desc' : 'asc' })),
    hidden: list(from.hidden).filter(short),
    widths: Object.fromEntries(Object.entries(isObject(from.widths) ? from.widths : {}).slice(0, 200).filter(([key, width]) => short(key) && typeof width === 'number' && width >= 60 && width <= 1200)) as Record<string, number>,
    groupBy: short(from.groupBy) ? from.groupBy : null,
    dateBy: short(from.dateBy) ? from.dateBy : null,
    cover: from.cover === null || short(from.cover) ? from.cover : 'page',
  };
}

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const unique = (values: string[]) => [...new Set(values)];

/** The value as it should be stored, null for an empty cell, or undefined when it does not fit the column. */
export function checkValue(column: Pick<Column, 'type' | 'options'>, value: unknown): Value | null | undefined {
  if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) return null;
  const isOption = (id: unknown): id is string => column.options.some((option) => option.id === id);
  switch (column.type) {
    case 'text': case 'link': {
      if (typeof value !== 'string' || value.length > 5000) return undefined;
      return value.replaceAll('\0', '').trim() || null;
    }
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    case 'checkbox': return typeof value === 'boolean' ? value || null : undefined;
    case 'date': return isDate(value) ? value : undefined;
    case 'select': return isOption(value) ? value : undefined;
    case 'multiselect': return Array.isArray(value) && value.every(isOption) ? unique(value) : undefined;
    case 'person': case 'reference': return Array.isArray(value) && value.length <= 500 && value.every(isId) ? unique(value) : undefined;
    case 'file': {
      if (!Array.isArray(value) || value.length > 100) return undefined;
      const files = value.filter((file) => isObject(file) && short(file.name) && typeof file.url === 'string' && file.url.length <= 2000 && /^\/files\/[0-9a-f-]{36}\/[^/]+$/.test(file.url));
      return files.length === value.length ? files.map(({ url, name }) => ({ url, name })) : undefined;
    }
  }
}

/** Types that a column can be switched between while keeping what makes sense of its values. */
export const CONVERTIBLE: readonly ColumnType[] = ['text', 'number', 'select', 'multiselect', 'date', 'checkbox', 'link'];

/** A value as plain text, which is also how values travel when a column changes its type. */
export function valueToText(column: Pick<Column, 'type' | 'options'>, value: Value | undefined): string {
  if (value === undefined) return '';
  const nameOf = (id: unknown) => column.options.find((option) => option.id === id)?.name ?? '';
  if (column.type === 'select') return nameOf(value);
  if (column.type === 'multiselect') return (value as string[]).map(nameOf).filter(Boolean).join(', ');
  if (column.type === 'checkbox') return value ? 'Yes' : '';
  if (column.type === 'file') return (value as StoredFile[]).map((file) => file.name).join(', ');
  return String(value);
}

export const MAX_COLUMNS = 100;
export const MAX_OPTIONS = 200;

export const freeName = (name: string, columns: Column[]) => {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name} ${n}`;
    if (!columns.some((column) => column.name === candidate)) return candidate;
  }
};

/** The next color in turn, so that new options are easy to tell apart. */
export const nextColor = (options: Option[]) => OPTION_COLORS[options.length % OPTION_COLORS.length];

/** Carries the values of a column over to another type, as text where that makes sense. A choice that is not there yet is added. */
export function convertValues(column: Column, type: ColumnType, rows: { id: string; value: Value }[], newId: () => string): { options: Option[]; values: Record<string, Value> } {
  const next: Column = { ...column, type, options: type === 'select' || type === 'multiselect' ? column.options : [] };
  const values: Record<string, Value> = {};
  const optionFor = (name: string) => {
    const known = next.options.find((option) => option.name.toLowerCase() === name.toLowerCase());
    if (known || !name || next.options.length >= MAX_OPTIONS || name.length > 100) return known?.id;
    const added: Option = { id: newId(), name, color: nextColor(next.options) };
    next.options = [...next.options, added];
    return added.id;
  };
  for (const row of rows) {
    const plain = valueToText(column, row.value);
    let value: unknown = plain;
    if (type === 'number') value = plain.trim() === '' ? null : Number(plain.replace(/[\s,]/g, ''));
    if (type === 'checkbox') value = /^(yes|true|x|1|done)$/i.test(plain.trim());
    if (type === 'select') value = optionFor(plain.split(',')[0].trim()) ?? null;
    if (type === 'multiselect') value = plain.split(',').map((name) => name.trim()).filter(Boolean).map(optionFor).filter(Boolean);
    const checked = checkValue(next, value);
    if (checked !== null && checked !== undefined) values[row.id] = checked;
  }
  return { options: next.options, values };
}
