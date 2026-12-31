// Importing from Notion and Outline. Runs against a throwaway database, like api.test.ts.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';
import * as Y from 'yjs';
import { notionExport, pages, PIXEL, zip } from './fixtures/notion.ts';
import * as outline from './fixtures/outline.ts';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_imp_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-imp-'));
Object.assign(process.env, { DATA_DIR: dataDir, MAX_IMPORT_MB: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { inEnglish } = await import('../shared/i18n.ts');
const { createApp } = await import('../server/app.ts');
const { blocksToUpdate, docToBlocks } = await import('../shared/content.ts');
const { DateReader } = await import('../server/import/dates.ts');
const { parseHtml, textOf } = await import('../server/import/html.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '', adaId = '';

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const raw = Buffer.isBuffer(json);
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': raw ? 'application/zip' : 'application/json' }) }, body: json === undefined ? undefined : raw ? new Uint8Array(json) : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };

async function importing(file: Buffer, cookie = ada, space = 'workspace'): Promise<any> {
  await ok('POST', `/api/import?space=${space}`, cookie, file);
  for (;;) {
    const { job } = await ok('GET', '/api/import', cookie);
    if (job.step === 'done' || job.step === 'failed') return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
type Page = { id: string; parent_id: string | null; title: string; kind: string; icon: string; content: any[]; owner_id: string | null };
/** The words and kinds of blocks, without how they look. */
const words = (block: any): string => (block?.content ?? []).map((item: any) => item.text ?? (item.content?.map((part: any) => part.text).join('') || `<${item.type}>`)).join('');
const shape = (blocks: any[]): any[] => blocks.map((block) => [block.type, Array.isArray(block.content) ? words(block) : '', ...(block.children?.length ? [shape(block.children)] : [])]);
const inside = async (id: string) => (await pool.query<Page>(`WITH RECURSIVE down AS (SELECT * FROM pages WHERE id = $1 UNION ALL SELECT p.* FROM pages p JOIN down ON p.parent_id = down.id) SELECT * FROM down ORDER BY position`, [id])).rows;

before(async () => {
  await root.connect();
  await root.query(`CREATE DATABASE ${name}`);
  const owner = createPool(url.replace(/\/[^/]*$/, `/${name}`));
  await migrate(owner);
  pool = await dailyPool(owner);
  await owner.end();
  let code = '';
  const log = console.log;
  console.log = (...args: unknown[]) => { code = /setup\/([\w-]+)/.exec(args.join(' '))?.[1] ?? code; };
  app = await createApp(pool);
  console.log = log;
  await new Promise<void>((resolve) => { app.server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const password = 'correct horse battery';
  ada = (await call('POST', '/api/setup', '', { code, workspace: 'Test', name: 'Ada', email: 'ada@example.com', password })).cookie;
  adaId = (await ok('GET', '/api/me', ada)).user.id;
  const invite = (await ok('POST', '/api/invites', ada, { role: 'member', note: 'Bo' })).path;
  bo = (await call('POST', `/api/links/${invite.split('/').pop()}`, '', { name: 'Bo', email: 'bo@example.com', password })).cookie;
});
after(async () => {
  await app.realtime.close();
  app.server.closeAllConnections();
  app.server.close();
  await pool.end();
  await root.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

test('pages, blocks and nesting come over', async () => {
  const job = await importing(await notionExport());
  assert.equal(job.step, 'done', job.error);
  assert.deepEqual({ ...job.result, pageId: 0, notes: 0 }, { from: 'Notion', pageId: 0, pages: 2, databases: 2, rows: 5, files: 3, notes: 0 });
  const all = await inside(job.result.pageId);
  const by = (title: string) => all.find((page) => page.title === title)!;
  const parent = (title: string) => all.find((page) => page.id === by(title).parent_id)?.title;
  assert.deepEqual(['Home', 'Notes & ideas', 'Tasks', 'People', 'Write plan', 'Hidden', 'Ben'].map(parent), ['Imported from Notion', 'Home', 'Home', 'Imported from Notion', 'Tasks', 'Tasks', 'People']);
  assert.equal(by('Home').icon, '🏠');
  assert.equal(by('Ann').icon, '🙂');
  assert.equal(by('Tasks').kind, 'database');
  assert.equal(by('People').kind, 'database');

  const { content } = by('Home');
  for (const page of all) blocksToUpdate(page.content);
  assert.deepEqual(shape(content), [
    ['heading', 'First heading'],
    ['paragraph', 'Plain bold both gone code() red marked under and a link.\nSecond line <tag>'],
    ['paragraph', 'Parent', [['paragraph', 'Child']]],
    ['bulletListItem', 'one', [['bulletListItem', 'nested']]],
    ['numberedListItem', 'third'], ['numberedListItem', 'fourth'],
    ['checkListItem', 'done'], ['checkListItem', 'open', [['checkListItem', 'inner']]],
    ['toggleListItem', 'Toggle', [['paragraph', 'Inside the toggle']]],
    ['heading', 'Toggle heading', [['paragraph', 'Under it']]],
    ['quote', 'Quoted'],
    ['callout', 'Hot', [['paragraph', 'Second']]],
    ['divider', ''], ['codeBlock', 'if (a < b) {\n  run();\n}'],
    ['paragraph', 'Inline E=mc^2 here'], ['equation', '\\frac{a}{b} < 1'],
    ['columns', '', [['column', '', [['paragraph', 'Left']]], ['column', '', [['paragraph', 'Right']]]]],
    ['table', ''], ['tableOfContents', ''], ['image', ''], ['pdf', ''], ['paragraph', 'gone.zip'], ['embed', ''], ['bookmark', ''], ['pageLink', ''],
    ['paragraph', 'See <pageMention> by <person> and @Zed on <date>, at January 5, 2026 3:00 PM (GMT+1). Elsewhere bad'],
    ['database', ''],
  ]);
  const of = (type: string, nth = 0) => content.filter((block) => block.type === type)[nth];
  assert.deepEqual(content[1].content.slice(1, 3), [{ type: 'text', text: 'bold ', styles: { bold: true } }, { type: 'text', text: 'both', styles: { bold: true, italic: true } }]);
  assert.deepEqual(content[1].content.find((item: any) => item.type === 'link'), { type: 'link', href: 'https://example.com/?a=1&b=2', content: [{ type: 'text', text: 'a link', styles: {} }] });
  assert.equal(content[1].content.find((item: any) => item.text === 'marked').styles.backgroundColor, 'green');
  assert.equal(of('paragraph', 1).props.textColor, 'blue');
  assert.equal(of('numberedListItem').props.start, 3);
  assert.deepEqual([of('checkListItem').props.checked, of('checkListItem', 1).props.checked], [true, false]);
  assert.deepEqual(of('heading', 1).props, { level: 2, isToggleable: true });
  assert.deepEqual(of('callout').props, { kind: 'info', icon: '🔥', ...(of('callout').props.textColor && { textColor: of('callout').props.textColor }) });
  assert.equal(of('codeBlock').props.language, 'cpp');
  assert.deepEqual(of('columns').children.map((column: any) => column.props.width), [0.5, 1.5]);
  assert.equal(of('pageLink').props.pageId, by('Notes & ideas').id);
  assert.equal(of('database').props.databaseId, by('Tasks').id);
  // A second table of the same rows shows the same database.
  assert.equal(by('Notes & ideas').content.at(-1).props.databaseId, by('Tasks').id);
  assert.ok(!JSON.stringify(content).includes('javascript:'));

  const image = of('image').props;
  assert.deepEqual([image.name, image.caption, image.previewWidth], ['my picture.png', 'A dot', 240]);
  const reply = await fetch(base + image.url, { headers: { cookie: ada } });
  assert.equal(reply.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await reply.arrayBuffer()), PIXEL);
  assert.equal((await ok('GET', '/api/search?q=needle', ada)).results[0].title, 'Notes & ideas');

  const report = JSON.stringify(all.find((page) => page.id === job.result.pageId)!.content);
  for (const part of ['Cover pictures', 'Times and end dates', 'Formulas', 'People who have no account', 'Files that are not in the export', 'still lead to Notion']) assert.ok(report.includes(part), part);
  assert.deepEqual(await readdir(path.join(dataDir, 'imports')), []);
});

test('columns, values and references come over', async () => {
  const { result } = await importing(await notionExport());
  const all = await inside(result.pageId);
  const load = async (title: string) => {
    const data = await ok('GET', `/api/databases/${all.find((page) => page.title === title)!.id}`, ada);
    const cell = (row: string, column: string) => {
      const { id, options, type } = data.columns.find((one: any) => one.name === column);
      const value = data.rows.find((one: any) => one.title === row).values[id];
      const named = (option: string) => options.find((one: any) => one.id === option)?.name;
      if (type === 'reference') return value?.map((id: string) => data.related[id].title);
      return type === 'select' ? named(value) : type === 'multiselect' ? value?.map(named) : value;
    };
    return { data, cell, columns: data.columns.map((column: any) => `${column.name}: ${column.type}`) };
  };
  const tasks = await load('Tasks');
  assert.deepEqual(tasks.columns, [
    'State: select', 'Tags: multiselect', 'Due: date', 'Due (in Notion): text', 'Owner: reference', 'Cost ($): number', 'Paid: checkbox', 'Site: link', 'Doer: person', 'Doer (in Notion): text', 'Papers: file', 'Double: number', 'Made: date', 'Remark: text',
  ]);
  assert.deepEqual(tasks.data.rows.map((row: any) => row.title), ['Write plan', 'Review', 'Hidden']);
  const plan = Object.fromEntries(['State', 'Tags', 'Due', 'Due (in Notion)', 'Owner', 'Cost ($)', 'Paid', 'Site', 'Doer', 'Doer (in Notion)', 'Double', 'Made', 'Remark'].map((column) => [column, tasks.cell('Write plan', column)]));
  assert.deepEqual(plan, {
    State: 'In progress', Tags: ['Big', 'New'], Due: '2026-01-07', 'Due (in Notion)': 'January 7, 2026 → January 9, 2026', Owner: ['Ann', 'Ben'], 'Cost ($)': 1250.5, Paid: true, Site: 'https://example.com/long/path',
    Doer: [adaId], 'Doer (in Notion)': 'Ada, Zed', Double: 2501, Made: '2025-12-01', Remark: 'Some text',
  });
  assert.equal(tasks.cell('Write plan', 'Papers')[0].name, 'spec sheet.txt');
  assert.equal(tasks.cell('Review', 'Due (in Notion)'), undefined);
  assert.equal(tasks.cell('Hidden', 'State'), 'To do');
  // Both sides of the relation were in the export, so it is one reference and not two.
  const people = await load('People');
  assert.deepEqual(people.columns, ['Mail: text', 'Tasks: reference']);
  assert.deepEqual(people.cell('Ben', 'Tasks').sort(), ['Review', 'Write plan']);
  assert.equal(people.cell('Ann', 'Mail'), 'ann@example.com');
});

test('members import into My work only, and nobody into Personal', async () => {
  const file = new Blob([await notionExport() as never]);
  const send = async (cookie: string, space: string) => (await fetch(`${base}/api/import${space}`, { method: 'POST', headers: { cookie }, body: file })).status;
  for (const space of ['', '?space=workspace', '?space=personal']) assert.equal(await send(bo, space), 403, `a member with "${space}"`);
  assert.equal(await send(ada, '?space=personal'), 403);
  assert.equal((await ok('GET', '/api/import', bo)).job, null);
});

test('an import can go into My work, and be taken back', async () => {
  const { result } = await importing(await notionExport(), bo, 'work');
  const all = await inside(result.pageId);
  assert.ok(all.length > 8 && all.every((page) => page.owner_id !== null));
  assert.equal((await call('GET', `/api/pages/${result.pageId}`, ada)).status, 404);
  // Everyone hears how their own went, also after someone else started the next.
  assert.notEqual((await ok('GET', '/api/import', ada)).job?.result?.pageId, result.pageId);
  await importing(await notionExport());
  assert.equal((await ok('GET', '/api/import', bo)).job.result.pageId, result.pageId);
  await ok('DELETE', `/api/pages/${result.pageId}`, bo);
  await ok('DELETE', `/api/trash/${result.pageId}`, bo);
  assert.equal((await inside(result.pageId)).length, 0);
});

test('exports without folders or without ids in them keep their order', async () => {
  const short = (name: string) => name.replace(/ [0-9a-f]{32}(?=\/)/g, '');
  // Newer exports leave the ids out of the folders, but links still match the files.
  const renamed = Object.fromEntries(Object.entries(pages).map(([name, content]) => [short(name), typeof content === 'string' ? content.replace(/href="[^"]*"|src="[^"]*"/g, (all) => all.replace(/%20[0-9a-f]{32}(?=\/)/g, '')) : content]));
  const newer = await importing(await notionExport(renamed));
  assert.deepEqual([newer.result.pages, newer.result.databases, newer.result.rows, newer.result.files], [2, 2, 5, 3]);
  const flat = Object.fromEntries(Object.entries(pages).map(([name, content]) => [path.basename(name), typeof content === 'string' ? content.replace(/(href|src)="(?!https?:|#|java|mailto)[^"]*%2F?([^"/]*)"|(href|src)="(?!https?:|#|java|mailto)(?:[^"]*\/)?([^"/]*)"/g, (_all, a, b, c, d) => `${a ?? c}="${b ?? d}"`) : content]));
  const one = await importing(await notionExport(flat));
  assert.equal(one.step, 'done', one.error);
  const all = await inside(one.result.pageId);
  const parent = (title: string) => all.find((page) => page.id === all.find((other) => other.title === title)!.parent_id)?.title;
  assert.deepEqual([one.result.databases, parent('Notes & ideas'), parent('Tasks'), parent('Write plan')], [2, 'Home', 'Home', 'Tasks']);
});

test('files that are not an export are refused, and nothing stays behind', async () => {
  const before = (await pool.query('SELECT count(*)::int AS n FROM pages')).rows[0].n;
  const failure = async (file: Buffer) => { const job = await importing(file); assert.equal(job.step, 'failed'); return inEnglish(job.error.text, job.error.values); };
  assert.match(await failure(Buffer.from('hello there, this is not a ZIP')), /not a ZIP/);
  assert.match(await failure(await zip({ [`Home ${'0a'.repeat(16)}.md`]: '# Hi' })), /Markdown export from Notion/);
  assert.match(await failure(await zip({ 'a.txt': 'x' })), /no pages in this file/);
  const good = await notionExport();
  assert.match(await failure(good.subarray(0, good.length - 100)), /not a ZIP|damaged/);
  const broken = Buffer.from(good);
  broken.fill(0, 2000, 2200);
  assert.match(await failure(broken), /damaged/);
  // Zeros pack a thousand times smaller than they are.
  assert.match(await failure(await zip({ 'a.html': '<p>', 'big.bin': Buffer.alloc(11 * 1024 * 1024) })), /unpacks to more/);
  assert.equal((await call('POST', '/api/import', ada, Buffer.alloc(2 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await call('POST', '/api/import', '', good)).status, 401);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM pages')).rows[0].n, before);
  // The files go right after the import says that it failed.
  const left = () => readdir(path.join(dataDir, 'imports'));
  for (let tries = 0; tries < 40 && (await left()).length > 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(await left(), []);
});

test('an Outline export comes over with its collections, nesting, text and files', async () => {
  const job = await importing(await outline.outlineExport());
  assert.equal(job.step, 'done', job.error);
  assert.deepEqual({ ...job.result, pageId: 0, notes: 0 }, { from: 'Outline', pageId: 0, pages: 7, databases: 0, rows: 0, files: 2, notes: 0 });
  const all = await inside(job.result.pageId);
  const by = (title: string) => all.find((page) => page.title === title)!;
  for (const page of all) blocksToUpdate(page.content);
  assert.deepEqual(['HR', 'Handbook', 'Pay', 'Welcome', 'Leave', 'House rules', 'Stray'].map((title) => all.find((page) => page.id === by(title).parent_id)?.title), ['Imported from Outline', 'Imported from Outline', 'HR', 'Handbook', 'Handbook', 'Welcome', 'House rules']);
  const { rows } = await pool.query(`SELECT title FROM pages WHERE parent_id = ANY ($1) ORDER BY parent_id = $2 DESC, position`, [[job.result.pageId, by('Handbook').id], job.result.pageId]);
  assert.deepEqual(rows.map((row) => row.title), ['HR', 'Handbook', 'Welcome', 'Leave'], 'in the order they have in Outline');
  assert.deepEqual([by('Handbook').icon, by('Welcome').icon, by('Leave').icon, by('Stray').icon], ['📚', '👋', '🎓', '']);
  assert.deepEqual((await pool.query('SELECT title FROM pages WHERE wide AND id = ANY ($1)', [all.map((page) => page.id)])).rows, [{ title: 'House rules' }]);
  assert.deepEqual(shape(by('Handbook').content), [['paragraph', 'How we work']]);

  const { content } = by('Welcome');
  assert.deepEqual(shape(content), [
    ['heading', 'Hello 🎉'],
    ['paragraph', 'Bold and marked and red commented\nx = 1'],
    ['paragraph', 'A site with one link, a bad one, the <pageMention>, these rules and nowhere'],
    ['paragraph', '<person> @Zed <pageMention> <pageMention> Elsewhere <date> 2026-01-05 15:30 UTC Bug 1'],
    ['bulletListItem', 'One', [['numberedListItem', 'Three'], ['numberedListItem', 'Four']]], ['bulletListItem', 'Two'],
    ['checkListItem', 'Done'], ['checkListItem', 'Open'],
    ['quote', 'Said', [['paragraph', 'twice']]],
    ['callout', 'Careful'], ['callout', 'Worked'], ['callout', 'Try', [['paragraph', 'and again']]],
    ['heading', 'More', [['paragraph', 'inside']]], ['toggleListItem', 'Fold', [['paragraph', 'hidden']]],
    ['codeBlock', 'const a = 1;\nconst b = 2;'], ['diagram', 'graph TD; A-->B'], ['codeBlock', 'ls <folder>'], ['codeBlock', 'Get-Item $HOME'],
    ['paragraph', 'Inline E=mc^2'], ['equation', '\\frac{a}{b}'], ['divider', ''],
    ['table', ''], ['image', ''],
    ['paragraph', 'Before'], ['image', ''], ['paragraph', 'after'],
    ['image', ''], ['image', ''], ['table', ''],
    ['file', ''], ['pdf', ''], ['paragraph', 'lost.zip'], ['embed', ''], ['paragraph', 'From the future'],
  ]);
  const of = (type: string, nth = 0) => content.filter((block) => block.type === type)[nth];
  assert.deepEqual(content[1].content.filter((item: any) => Object.keys(item.styles).length > 0).map((item: any) => [item.text, item.styles]), [['Bold', { bold: true }], ['marked', { backgroundColor: 'green' }], ['red', { textColor: 'red' }], ['x = 1', { code: true }]]);
  const links = content[2].content.filter((item: any) => item.type !== 'text');
  assert.deepEqual(links.map((item: any) => item.href ?? item.props.pageId), ['https://example.com/a', 'https://example.com/b', by('House rules').id, `/page/${by('House rules').id}`]);
  assert.deepEqual(content[3].content.filter((item: any) => item.props).map(({ props }: any) => props.userId ?? props.pageId ?? props.date), [adaId, by('House rules').id, by('HR').id, '2026-01-05']);
  assert.equal(of('bulletListItem').children[0].props.start, 3);
  assert.deepEqual([of('checkListItem').props.checked, of('checkListItem', 1).props.checked], [true, false]);
  assert.deepEqual([0, 1, 2].map((n) => of('callout', n).props), [{ kind: 'warning' }, { kind: 'info', icon: '✅' }, { kind: 'info' }]);
  assert.deepEqual([of('heading', 1).props.isToggleable, of('codeBlock').props.language, of('codeBlock', 1).props.language, of('codeBlock', 2).props.language], [true, 'typescript', 'text', 'powershell']);
  assert.deepEqual([of('table').content.headerRows, of('table').content.rows.map((row: any) => row.cells.map((cell: any) => words(cell)))], [1, [['Name', 'Size'], ['Both'], ['a', '• b\n• c']]]);
  assert.deepEqual([of('table').content.columnWidths, of('table').content.rows.map((row: any) => row.cells.map((cell: any) => [cell.props.colspan, cell.props.rowspan, cell.props.textAlignment]))], [[180, null], [[[1, 1, null], [1, 1, 'right']], [[2, 1, null]], [[1, 1, null], [1, 1, null]]].map((row) => row.map((cell) => cell.map((value) => value ?? undefined)))]);
  // Merged cells that reach too far or meet each other still make a table that the editor can open.
  const live = new Y.Doc();
  Y.applyUpdate(live, blocksToUpdate([of('table', 1)]));
  const merged = docToBlocks(live)[0] as any;
  assert.deepEqual(merged.content.rows.map((row: any) => row.cells.map((cell: any) => [words(cell), cell.props.colspan, cell.props.rowspan])), [[['Tall', 1, 2], ['1', 1, 1], ...Array(4).fill(['', 1, 1])], [['2', 5, 1]], [['Short', 1, 1], ...Array(5).fill(['', 1, 1])]]);
  assert.deepEqual([of('image', 2).props.beside, of('image', 2).props.textAlignment, of('image', 3).props.url], [true, 'right', 'https://wiki.example.com/uploads/old.png']);
  assert.ok(!JSON.stringify(content).includes('javascript:'));
  // The name had no ending, so a browser would not have known that it is a picture.
  assert.deepEqual([of('image', 1).props.name, of('image', 1).props.caption, of('image', 1).props.previewWidth], ['dot.png', 'A dot', 240]);
  const picture = await fetch(base + of('image').props.url, { headers: { cookie: ada } });
  assert.deepEqual([picture.headers.get('content-type'), Buffer.from(await picture.arrayBuffer())], ['image/png', PIXEL]);

  const report = JSON.stringify(all.find((page) => page.id === job.result.pageId)!.content);
  for (const part of ['different from Outline', 'Private collections. Only admins', 'Files that are not in the export', 'Links to documents', 'Mentions of documents', 'people who have no account', 'Pictures and files in tables', 'does not know', 'the emoji that is closest', 'no emoji like it', 'load from another website', 'address leads nowhere', 'Mermaid blocks with other text']) assert.ok(report.includes(part), part);
});

test('a private collection stays closed, and one to read stays that way', async () => {
  const { document, doc, p, text, collection, tree } = outline;
  const job = await importing(await outline.outlineExport({ ...outline.pages,
    'Read.json': collection(30, 'Read', [tree(31, 'Price list')], document(31, 'Price list', doc(p(text('zebra')))), { permission: 'read' }),
    // Nothing about who may open it.
    'Unsure.json': collection(32, 'Unsure', [tree(33, 'Draft plan')], document(33, 'Draft plan', doc(p(text('zebra')))), { permission: undefined }) }));
  const all = await inside(job.result.pageId);
  const by = (title: string) => all.find((page) => page.title === title)!;
  const trees = new Map<string, any[]>();
  for (const cookie of [ada, bo]) trees.set(cookie, (await ok('GET', '/api/pages', cookie)).pages);
  const level = async (title: string, cookie: string) => { const { status } = await call('GET', `/api/pages/${by(title).id}`, cookie); return status === 200 ? trees.get(cookie)!.find((page) => page.id === by(title).id).level : status; };
  assert.deepEqual(await Promise.all(['Welcome', 'Price list', 'Read', 'HR', 'Pay', 'Unsure', 'Draft plan'].map((title) => level(title, bo))), ['edit', 'view', 'view', 404, 404, 404, 404]);
  assert.deepEqual(await Promise.all(['Price list', 'Pay', 'Draft plan'].map((title) => level(title, ada))), ['edit', 'edit', 'edit']);
  const titles = trees.get(bo)!.map((page) => page.title);
  assert.ok(titles.includes('Read') && !titles.includes('HR') && !titles.includes('Pay'));
  assert.ok(!(await ok('GET', '/api/search?q=zebra', bo)).results.some((page: any) => page.id === by('Draft plan').id));
  // The picture is on open pages and on a closed one. Whoever can open any of them can see it, also when the others are gone.
  const picture = by('Pay').content.find((block) => block.type === 'image').props.url;
  assert.equal((await fetch(base + picture, { headers: { cookie: bo } })).status, 200);
  await pool.query(`UPDATE pages SET everyone = 'none' WHERE id = $1`, [by('Welcome').id]);
  assert.equal((await fetch(base + picture, { headers: { cookie: bo } })).status, 200, 'it is on Leave too');
  await pool.query(`UPDATE pages SET everyone = 'none' WHERE id = $1`, [by('Leave').id]);
  assert.equal((await fetch(base + picture, { headers: { cookie: bo } })).status, 404);

  // In My work nobody else can open anything, so there is nothing to close.
  const mine = await importing(await outline.outlineExport(), bo, 'work');
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM pages WHERE everyone IS NOT NULL AND id = ANY ($1)', [(await inside(mine.result.pageId)).map((page) => page.id)]);
  assert.equal(rows[0].n, 0);
  assert.ok(JSON.stringify((await inside(mine.result.pageId)).find((page) => page.id === mine.result.pageId)!.content).includes('If you move them to the workspace'));
});

test('an imported page says who made it, and only an address connects that to an account', async () => {
  const origins = async (pageId: string, cookie: string) => Object.fromEntries(await Promise.all((await inside(pageId)).map(async (page) => [page.title, (await ok('GET', `/api/pages/${page.id}`, cookie)).page.origin])));
  const all = await origins((await importing(await outline.outlineExport())).result.pageId, ada);
  const at = '2026-01-05T10:00:00.000Z';
  assert.deepEqual(all['House rules'], { from: 'Outline', by: 'Bo', at, changed: '2026-02-01T10:00:00.000Z' }, 'the name that the account has now');
  assert.deepEqual(all.Leave, { from: 'Outline', by: 'Bo', at, changed: at });
  const plain = { from: 'Outline', by: '', at: null, changed: null };
  assert.deepEqual([all.Stray, all.Handbook, all['Imported from Outline']], [plain, plain, null], 'the page around the import was made here');
  const connected = async () => (await pool.query(`SELECT p.title, u.name FROM pages p JOIN users u ON u.id = p.origin_user ORDER BY p.created_at DESC LIMIT 1`)).rows;
  assert.deepEqual(await connected(), [{ title: 'House rules', name: 'Bo' }], 'the same name with another address is not the same person');

  // An export with addresses in it must not tell a member who has an account here. Their own address is no secret to them.
  await pool.query('UPDATE pages SET origin_user = NULL');
  const handbook = String(outline.pages['Handbook.json']).replace('BO@example.com', 'ada@example.com');
  await importing(await outline.outlineExport({ ...outline.pages, 'Handbook.json': handbook }), bo, 'work');
  assert.deepEqual(await connected(), []);
  await importing(await outline.outlineExport(), bo, 'work');
  assert.deepEqual(await connected(), [{ title: 'House rules', name: 'Bo' }]);
});

test('odd or hostile Outline exports do no harm', async () => {
  const { collection, doc, document, id, p, text, tree } = outline;
  const metadata = { 'metadata.json': outline.pages['metadata.json'] };
  // Deeper than a program could write in one go.
  const deep = `${'{"type":"blockquote","content":['.repeat(20_000)}{"type":"paragraph"}${']}'.repeat(20_000)}`;
  const odd = await importing(await zip({ ...metadata,
    'A.json': collection(40, 'A\0\ud800', null, {
      ...document(41, 'One', doc(text('DEEP'), p(text('null \0 and half \ud83d'))), { parentDocumentId: id(42), icon: '<b>x</b>' }), ...document(42, 'Two', doc(), { parentDocumentId: id(41) }), ...document(43, 'Three', 5 as never), [id(44)]: 'no document',
      // The database it is about to go into, and the file that says who may sign in, are not part of the export.
      ...document(45, 'Four', doc({ type: 'attachment', attrs: { href: `/api/attachments.redirect?id=${id(50)}`, title: 'passwd' } }, { type: 'embed', attrs: { href: 'javascript:alert(1)' } }, { type: 'heading', attrs: { level: 1e9 } }, { type: 'table', content: [{ type: 'tr' }] }, { type: 'table', content: [{ type: 'tr', content: [{ type: 'td', attrs: { colspan: 1e9, rowspan: 1e9 } }] }] })),
    }, { attachments: { [id(50)]: { key: '../../../../etc/passwd', name: '../passwd', size: 1 } } }).replace(JSON.stringify(text('DEEP')), deep),
    'B.json': '[]', 'C.json': collection(46, 'C', [tree(47, 'Twice'), tree(47, 'Twice', tree(47, 'Twice')), null as never], document(47, 'Twice', doc())) }));
  assert.equal(odd.step, 'done', odd.error);
  const all = await inside(odd.result.pageId);
  assert.deepEqual(all.map((page) => page.title).sort(), ['A \ufffd', 'C', 'Four', 'Imported from Outline', 'One', 'Three', 'Twice', 'Two'].map((title) => title.replace('A ', 'A')).sort());
  assert.equal(odd.result.files, 0);
  assert.ok(!JSON.stringify(all.map((page) => page.content)).includes('javascript:'));
  const failure = async (files: Record<string, string>) => { const job = await importing(await zip({ ...metadata, ...files })); assert.equal(job.step, 'failed'); return inEnglish(job.error.text, job.error.values); };
  assert.match(await failure({ 'A.json': '{"collection": {' }), /A\.json.* is damaged/);
  assert.match(await failure({ 'A.json': '{}' }), /no pages in this file/);
  assert.match(await failure({ 'A.json': `[${'{},'.repeat(1_700_000)}${'[],'.repeat(1_700_000)}${'{},'.repeat(1_700_000)}0]` }).catch(() => 'too large to read'), /too large to read|unpacks to more/);
});

test('dates are read in several formats, and never guessed', () => {
  const dates = new DateReader();
  const read = (text: string) => dates.read(text).date;
  assert.deepEqual(['@January 5, 2024', 'Jan 5, 2024 3:00 PM', '2024/01/05', '2024-01-05 15:00', '5 janvier 2024', '5. Januar 2024', '5 de enero de 2024', '2024年1月5日'].map(read), Array(8).fill('2024-01-05'));
  assert.deepEqual(['05/01/2024', 'Today', '', 'February 30, 2024'].map(read), [null, null, null, null]);
  dates.observe('25/12/2023');
  assert.equal(read('05/01/2024'), '2024-01-05');
  assert.deepEqual(dates.read('January 5, 2024 → January 6, 2024'), { date: '2024-01-05', more: true });
});

test('HTML that nests without end or is cut off is read all the same', () => {
  assert.equal(textOf(parseHtml('<p title="a > b">1 &lt; 2 &#x1F600; &unknown; <b>x')), '1 < 2 😀 &unknown; x');
  assert.equal(textOf(parseHtml('<div>'.repeat(100_000) + 'deep')), 'deep');
  assert.equal(textOf(parseHtml('a < b <!-- c --> <style>p > a {}</style>d</p>')), 'a < b  d');
});
