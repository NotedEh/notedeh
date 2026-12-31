// Reads CSV files, and works out what kind of column fits what is in them.
import { randomUUID } from 'node:crypto';
import { MAX_OPTIONS, OPTION_COLORS, type ColumnType, type Value } from '../../shared/database.ts';
import { HttpError } from '../http.ts';
import { DateReader } from './dates.ts';
import { readNumbers, withUnit } from './numbers.ts';
import type { Member, PlannedColumn } from './plan.ts';

export const MAX_ROWS = 50_000;
/** Far more than NotedEh can show. A file of nothing but commas would fill the memory. */
const MAX_CELLS = 5_000_000;

/** Programs disagree on the comma: where numbers have one, files have semicolons, and others use tabs. */
function separatorOf(source: string): { separator: string; start: number } {
  const said = /^sep=(.)\r?\n/i.exec(source);
  if (said) return { separator: said[1], start: said[0].length };
  const counts = new Map([[',', 0], [';', 0], ['\t', 0]]);
  let quoted = false;
  for (let at = 0; at < source.length && (quoted || (source[at] !== '\n' && source[at] !== '\r')); at++) {
    if (source[at] === '"') quoted = !quoted;
    else if (!quoted && counts.has(source[at])) counts.set(source[at], counts.get(source[at])! + 1);
  }
  return { separator: [...counts].sort((a, b) => b[1] - a[1])[0][0], start: 0 };
}

export function readCsv(source: string): { rows: string[][]; separator: string } {
  const text = source.replace(/^\ufeff/, '');
  const { separator, start } = separatorOf(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cells = 0;
  const add = (value: string) => {
    // Exports put a quote mark in front of what a spreadsheet would run as a formula.
    row.push((/^'[=+@\t\r-]/.test(value) ? value.slice(1) : value).replaceAll('\0', '').replaceAll('\r\n', '\n').trim());
    if (++cells > MAX_CELLS) throw new HttpError(400, 'A CSV file has more cells than an import can hold.');
  };
  const end = () => {
    if (row.some(Boolean)) rows.push(row);
    if (rows.length > MAX_ROWS + 1) throw new HttpError(400, 'A CSV file can have at most {max} rows.', { values: { max: MAX_ROWS } });
    row = [];
  };
  let at = start;
  while (at < text.length) {
    if (text[at] === '"') {
      let value = '';
      for (at++; at < text.length;) {
        const next = text.indexOf('"', at);
        if (next === -1) { value += text.slice(at); at = text.length; break; }
        value += text.slice(at, next);
        at = next + 1;
        if (text[at] !== '"') break;
        value += '"';
        at++;
      }
      // Whatever stands behind the closing mark belongs to the cell as well.
      const from = at;
      while (at < text.length && text[at] !== separator && text[at] !== '\n' && text[at] !== '\r') at++;
      add(value + text.slice(from, at));
    } else {
      const from = at;
      while (at < text.length && text[at] !== separator && text[at] !== '\n' && text[at] !== '\r') at++;
      add(text.slice(from, at));
    }
    if (text[at] === separator) { at++; if (at === text.length) add(''); continue; }
    if (text[at] === '\r' && text[at + 1] === '\n') at++;
    at++;
    end();
  }
  end();
  return { rows, separator };
}

/** Works out one column. `values` has an empty text where a row says nothing. */
export function makeColumn(name: string, values: string[], { person, dates, decimalComma }: { person: (name: string) => Member | undefined; dates: DateReader; decimalComma: boolean }): { column: PlannedColumn; cells: (Value | undefined)[]; cut: boolean } {
  const filled = values.filter(Boolean);
  let cut = false;
  const make = (type: ColumnType, read: (value: string, index: number) => Value | undefined, label = name) => {
    const column: PlannedColumn = { id: randomUUID(), name: label, type, options: [], target: null, relationId: null, side: null };
    return { column, cells: values.map((value, index) => (value ? read(value, index) : undefined)), cut };
  };
  const asText = () => { cut = filled.some((value) => value.length > 5000); return make('text', (value) => value.slice(0, 5000).trim()); };
  if (filled.length === 0) return asText();

  if (filled.every((value) => /^(yes|no|true|false)$/i.test(value))) return make('checkbox', (value) => (/^(yes|true)$/i.test(value) ? true : undefined));
  // A zero in front, or very many digits, means that it is a phone number, a code or the like.
  if (!filled.some((value) => /^\D{0,5}0\d/.test(value) || value.replace(/\D/g, '').length > 15 || value.startsWith('+'))) {
    const read = readNumbers(decimalComma ? filled.map((value) => value.replaceAll('.', '').replace(',', '.')) : filled);
    if (read) { let at = 0; return make('number', () => read.numbers[at++], withUnit(name, read.unit)); }
  }
  const days = filled.map((value) => dates.read(value));
  if (days.every(({ date, more }) => date && !more)) return make('date', (value) => dates.read(value).date!);
  if (filled.every((value) => /^https?:\/\/\S+$/i.test(value) && value.length <= 2000 && URL.canParse(value))) return make('link', (value) => value);
  const split = (value: string) => [...new Set(value.split(',').map((part) => part.trim()).filter(Boolean))];
  if (filled.every((value) => split(value).every(person))) return make('person', (value) => [...new Set(split(value).map((one) => person(one)!.id))]);

  // The same few words again and again are choices.
  const choices = (parts: string[]) => {
    const names = new Set(parts);
    return parts.length >= 4 && names.size <= Math.min(20, MAX_OPTIONS, parts.length / 2) && [...names].every((one) => one.length <= 40 && !one.includes('\n')) ? [...names] : null;
  };
  const options = (names: string[]) => names.map((one, index) => ({ id: randomUUID(), name: one, color: OPTION_COLORS[index % OPTION_COLORS.length] }));
  const several = filled.some((value) => value.includes(',')) && filled.some((value) => !value.includes(',')) ? choices(filled.flatMap(split)) : null;
  if (several) {
    const made = options(several);
    const found = make('multiselect', (value) => split(value).map((one) => made.find((option) => option.name === one)!.id));
    found.column.options = made;
    return found;
  }
  const single = choices(filled);
  if (single) {
    const made = options(single);
    const found = make('select', (value) => made.find((option) => option.name === value)!.id);
    found.column.options = made;
    return found;
  }
  return asText();
}
