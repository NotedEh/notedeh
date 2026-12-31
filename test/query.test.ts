import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanConfig, emptyConfig, type Column, type Row, type ViewConfig } from '../shared/database.ts';
import { applyView, valuesFor, type Names } from '../shared/query.ts';

const col = (id: string, type: Column['type'], options: string[] = []): Column => ({ id, name: id, type, targetId: null, options: options.map((name) => ({ id: name, name, color: 'gray' })) });
const columns = [col('n', 'number'), col('s', 'select', ['Low', 'High']), col('d', 'date'), col('p', 'person'), col('c', 'checkbox'), col('t', 'multiselect', ['x', 'y']), col('txt', 'text')];
const ID = '00000000-0000-4000-8000-000000000001';
const names: Names = { related: {}, people: [{ id: 'u1', name: 'Zoe' }, { id: 'u2', name: 'Al' }], me: 'u1', today: '2027-01-05' };
const row = (id: string, values: Row['values'], title = id): Row => ({ id, title, icon: '', level: 'edit', values });
const rows = [row('a', { n: 10, s: 'High', d: '2027-01-05', p: ['u1'], c: true }), row('b', { n: 9, s: 'Low', d: '2027-01-04', p: ['u2'], t: ['x', 'y'] }), row('c', { txt: 'Hello World' }, 'item 10'), row('d', { n: 0 }, 'item 2')];
const run = (config: Partial<ViewConfig>) => applyView(rows, { ...emptyConfig(), ...config }, columns, names).map((r) => r.id).join('');
const where = (column: string, op: string, value?: string | number) => run({ filters: [{ column, op, value }] });

test('filters', () => {
  assert.equal(where('n', 'more', 0), 'ab');
  assert.equal(where('n', 'is', 0), 'd');
  assert.equal(where('n', 'empty'), 'c');
  assert.equal(where('s', 'not', 'High'), 'bcd');
  assert.equal(where('d', 'is', 'today'), 'a');
  assert.equal(where('d', 'less', 'today'), 'b');
  assert.equal(where('p', 'has', 'me'), 'a');
  assert.equal(where('p', 'lacks', 'me'), 'bcd');
  assert.equal(where('c', 'no'), 'bcd');
  assert.equal(where('t', 'has', 'y'), 'b');
  assert.equal(where('txt', 'contains', 'WORLD'), 'c');
  assert.equal(where('title', 'contains', 'item'), 'cd');
  // Still being filled in, or about a column that is gone.
  assert.equal(where('n', 'more'), 'abcd');
  assert.equal(where('d', 'is', 'date'), 'abcd');
  assert.equal(where('gone', 'is', 'x'), 'abcd');
  const two = [{ column: 'n', op: 'is', value: 10 }, { column: 'n', op: 'is', value: 9 }];
  assert.equal(run({ filters: two }), '');
  assert.equal(run({ filters: two, match: 'any' }), 'ab');
});

test('sorting puts empty cells last both ways', () => {
  assert.equal(run({ sorts: [{ column: 'n', direction: 'asc' }] }), 'dbac');
  assert.equal(run({ sorts: [{ column: 'n', direction: 'desc' }] }), 'abdc');
  assert.equal(run({ sorts: [{ column: 's', direction: 'asc' }] }), 'bacd');
  assert.equal(run({ sorts: [{ column: 'p', direction: 'asc' }] }), 'bacd');
  assert.equal(run({ sorts: [{ column: 'title', direction: 'asc' }] }), 'abdc');
  assert.equal(run({ sorts: [{ column: 'c', direction: 'desc' }, { column: 'title', direction: 'desc' }] }), 'acdb');
});

test('a new row takes its values from the filters', () => {
  const config = { ...emptyConfig(), filters: [{ column: 's', op: 'is', value: 'Low' }, { column: 'p', op: 'has', value: ID }, { column: 'd', op: 'is', value: 'today' }, { column: 'c', op: 'yes' }, { column: 'n', op: 'more', value: 3 }] };
  assert.deepEqual(valuesFor(config, columns, names), { s: 'Low', p: [ID], d: '2027-01-05', c: true });
});

test('view settings are cleaned', () => {
  assert.deepEqual(cleanConfig('nonsense'), emptyConfig());
  assert.deepEqual(cleanConfig({ filters: [1, { column: 'a', op: 'is', value: {} }, { column: 'a', op: 'is' }], widths: { a: 5, b: 200 }, evil: 1 }), { ...emptyConfig(), filters: [{ column: 'a', op: 'is' }], widths: { b: 200 } });
});
