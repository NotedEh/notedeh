// How the app looks while changes wait for a connection, and what becomes of them. No browser and no server needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseData } from '../shared/database.ts';
import type { PageSummary } from '../web/src/api.ts';
import { answerTo, commentsWith, databaseWith, describe, joined, named, pageWith, treeWith, type Change } from '../web/src/offline/changes.ts';

const [A, B, C, D, ROW, COLUMN] = ['a', 'b', 'c', 'd', 'e', 'f'].map((letter) => `${letter.repeat(8)}-0000-4000-8000-000000000000`);
const page = (id: string, title: string, parentId: string | null = null, more: Partial<PageSummary> = {}): PageSummary => ({ id, parentId, title, icon: '', kind: 'page', level: 'edit', restricted: false, landed: null, wide: false, template: false, space: 'workspace', ...more });
const pages = [page(A, 'First'), page(B, 'Inside', A), page(C, 'Deeper', B), page(D, 'Mine', null, { space: 'work' })];
const find = (id: string) => pages.find((one) => one.id === id);
const change = (...of: Parameters<typeof describe>): Change => describe(...of) ?? assert.fail(`${of[0]} ${of[1]} cannot wait`);
const titles = (list: PageSummary[]) => list.map((one) => one.title);

test('what can wait, and what needs the server', () => {
  for (const [method, url, body, kind] of [
    ['POST', '/api/pages', { title: 'New', parentId: A }, 'make-page'], ['PATCH', `/api/pages/${A}`, { title: 'x' }, 'title'], ['PATCH', `/api/pages/${A}`, { icon: 'x' }, 'icon'], ['PATCH', `/api/pages/${A}`, { wide: true }, 'look'],
    ['DELETE', `/api/pages/${A}`, undefined, 'trash'], ['POST', `/api/pages/${A}/move`, { parentId: null }, 'move'], ['PATCH', `/api/rows/${ROW}`, { values: { [COLUMN]: 1 } }, 'cell'], ['POST', `/api/databases/${A}/rows`, { title: '' }, 'make-row'],
    ['POST', `/api/pages/${A}/comments`, { body: 'x' }, 'comment'], ['POST', `/api/threads/${A}/comments`, { body: 'x' }, 'reply'], ['POST', `/api/files?page=${A}&name=a.png`, {}, 'file'],
  ] as const) assert.equal(change(method, url, body).kind, kind);
  for (const [method, url, body] of [
    ['POST', '/api/pages', { kind: 'database' }], ['POST', `/api/databases/${A}/rows`, { template: true }], ['PATCH', `/api/pages/${A}`, { template: true }], ['PUT', `/api/pages/${A}/access`, {}], ['POST', '/api/invites', {}],
    ['DELETE', `/api/trash/${A}`, undefined], ['POST', `/api/pages/${A}/copy`, {}], ['PATCH', '/api/settings', {}], ['POST', `/api/databases/${A}/columns`, {}],
  ] as const) assert.equal(describe(method, url, body), null, `${method} ${url} must not wait`);
});

test('what is made has its id before the first try, and keeps it when it waits after that', () => {
  for (const [url, body] of [['/api/pages', { title: 'New' }], [`/api/databases/${A}/rows`, { title: '' }], [`/api/pages/${A}/comments`, { body: 'x' }], [`/api/threads/${A}/comments`, { body: 'x' }]] as const) {
    const first = named('POST', url, body);
    assert.match(String((first.body as { id: string }).id), /^[0-9a-f-]{36}$/, url);
    assert.deepEqual(change('POST', first.url, first.body).body, first.body, url);
    assert.deepEqual(named('POST', first.url, first.body), first, url);
  }
  const file = new Blob(['x']);
  const upload = named('POST', `/api/files?page=${A}&name=a.png`, file);
  assert.match(upload.url, /[?&]id=[0-9a-f-]{36}/);
  assert.equal(upload.body, file);
  assert.equal(change('POST', upload.url, {}).url, upload.url);
  assert.deepEqual(named('POST', '/api/invites', { role: 'member' }), { url: '/api/invites', body: { role: 'member' } });
});

test('the same thing changed twice is sent once, compared with what was there before the first', () => {
  const [first, second] = [change('PATCH', `/api/pages/${A}`, { title: 'One' }, { title: 'First' }), change('PATCH', `/api/pages/${A}`, { title: 'Two' }, { title: 'One' })];
  assert.deepEqual([joined(first, second)?.body, joined(first, second)?.was], [{ title: 'Two' }, { title: 'First' }]);
  assert.equal(joined(first, change('PATCH', `/api/pages/${B}`, { title: 'Two' })), null);
  assert.equal(joined(change('PATCH', `/api/rows/${ROW}`, { values: { [COLUMN]: 1 } }), change('PATCH', `/api/rows/${ROW}`, { values: { [A]: 1 } })), null, 'another column');
});

test('the tree shows new, moved, renamed and deleted pages', () => {
  const made = change('POST', '/api/pages', { title: 'Made here', parentId: D });
  const { page: answer } = answerTo(made, find) as { page: PageSummary };
  assert.deepEqual([answer.title, answer.parentId, answer.space, answer.id], ['Made here', D, 'work', made.body.id], 'in the space of the page around it');
  const tree = treeWith(pages, [made, change('POST', `/api/pages/${made.body.id}/move`, { parentId: A, before: B }), change('PATCH', `/api/pages/${D}`, { title: 'Renamed' })]);
  assert.deepEqual(titles(tree), ['First', 'Made here', 'Inside', 'Deeper', 'Renamed']);
  assert.equal(tree[1].space, 'workspace');
  assert.deepEqual(titles(treeWith(pages, [change('DELETE', `/api/pages/${A}`, undefined)])), ['Mine'], 'with everything inside');
  assert.equal(pageWith(pages[0], [change('DELETE', `/api/pages/${A}`, undefined)]), null);
  assert.equal(treeWith(treeWith(pages, [made]), [made]).length, pages.length + 1, 'once, also when the server knows it by now');
});

test('a database shows its cells and rows, and what references are called', () => {
  const data = { level: 'edit', columns: [], views: [], rows: [{ id: ROW, title: 'Tent', icon: '', level: 'edit', values: { [COLUMN]: 'old', [A]: 'stays' } }], related: {} } as unknown as DatabaseData;
  const made = change('POST', `/api/databases/${D}/rows`, { title: 'Lantern', values: { [COLUMN]: [B] } });
  const shown = databaseWith(D, data, [change('PATCH', `/api/rows/${ROW}`, { values: { [COLUMN]: null } }), made, change('POST', `/api/pages/${made.body.id}/move`, { parentId: D, before: ROW })], find);
  assert.deepEqual(shown.rows.map((row) => [row.title, row.values]), [['Lantern', { [COLUMN]: [B] }], ['Tent', { [A]: 'stays' }]]);
  assert.deepEqual(shown.related[B], { title: 'Inside', icon: '' });
  assert.equal(databaseWith(D, data, [change('DELETE', `/api/pages/${ROW}`, undefined)], find).rows.length, 0);
});

test('comments show at once', () => {
  const me = { id: A, name: 'Ada' };
  const first = change('POST', `/api/pages/${A}/comments`, { body: 'On the plane' });
  const { threads } = commentsWith(A, { threads: [] as { id: string; comments: { body?: string }[] }[] }, [first, change('POST', `/api/threads/${first.body.threadId}/comments`, { body: 'Landed' })], me);
  assert.deepEqual(threads.map((thread) => thread.comments.map((comment) => comment.body)), [['On the plane', 'Landed']]);
  assert.equal(commentsWith(B, { threads: [] }, [first], me).threads.length, 0);
});
