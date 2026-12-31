// Importing Markdown and CSV, and exports of NotedEh itself. Runs against a throwaway database, like api.test.ts.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { PIXEL, zip } from './fixtures/notion.ts';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_md_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-md-'));
Object.assign(process.env, { DATA_DIR: dataDir, MAX_IMPORT_MB: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { inEnglish } = await import('../shared/i18n.ts');
const { createApp } = await import('../server/app.ts');
const { blocksToUpdate } = await import('../shared/content.ts');
const { readCsv, makeColumn } = await import('../server/import/csv.ts');
const { DateReader } = await import('../server/import/dates.ts');
const { MarkdownReader } = await import('../server/import/markdown-reader.ts');
const { splitTop } = await import('../server/import/markdown.ts');
const { cut, readMarkdown, wrapMath } = await import('../server/import/markdown-worker.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '', adaId = '';

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const raw = Buffer.isBuffer(json);
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': raw ? 'application/octet-stream' : 'application/json' }) }, body: json === undefined ? undefined : raw ? new Uint8Array(json) : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };

async function importing(file: Buffer | string, name = 'notes.zip', cookie = ada, space = 'workspace'): Promise<any> {
  await ok('POST', `/api/import?space=${space}&name=${encodeURIComponent(name)}`, cookie, Buffer.from(file as string));
  for (;;) {
    const { job } = await ok('GET', '/api/import', cookie);
    if (job.step === 'done' || job.step === 'failed') return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
type Page = { id: string; parent_id: string | null; title: string; kind: string; icon: string; content: any[]; position: number };
const words = (block: any): string => (block?.content ?? []).map((item: any) => item.text ?? (item.content?.map((part: any) => part.text).join('') || `<${item.type}>`)).join('');
const shape = (blocks: any[]): any[] => blocks.map((block) => [block.type, Array.isArray(block.content) ? words(block) : '', ...(block.children?.length ? [shape(block.children)] : [])]);
/** Everything that an import made, by title. */
async function made(job: any) {
  assert.equal(job.step, 'done', job.error);
  const all = (await pool.query<Page>(`WITH RECURSIVE down AS (SELECT * FROM pages WHERE id = $1 UNION ALL SELECT p.* FROM pages p JOIN down ON p.parent_id = down.id) SELECT * FROM down ORDER BY position`, [job.result.pageId])).rows;
  for (const page of all) blocksToUpdate(page.content);
  const by = (title: string) => all.find((page) => page.title === title) ?? assert.fail(`No page called ${title}: ${all.map((page) => page.title)}`);
  const inside = (title: string) => all.filter((page) => page.parent_id === by(title).id).map((page) => page.title);
  const report = JSON.stringify(all.find((page) => page.id === job.result.pageId)!.content);
  const table = async (title: string) => {
    const data = await ok('GET', `/api/databases/${by(title).id}`, ada);
    const columns = data.columns.map((column: any) => `${column.name}: ${column.type}`);
    const rows = data.rows.map((row: any) => [row.title, ...data.columns.map(({ id, type, options }: any) => {
      const value = row.values[id];
      const named = (option: string) => options.find((one: any) => one.id === option)?.name;
      return type === 'select' ? named(value) : type === 'multiselect' ? value?.map(named) : value;
    })]);
    return { columns, rows };
  };
  return { all, by, inside, report, table };
}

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

const GARDEN = `---
title: Something else
tags: [green, beds]
---

# 🌱 Garden

Plain **bold *both*** ~~gone~~ \`code()\` <u>under</u> and [a link](https://example.com/?a=1).
The same line, $E=mc^2$ for $5 or $10.${'  '}
A new line with @Ada and @adam.

## Beds

- one
  - nested

    more
- ![](img/dot.png)

3. third
4. fourth

- [x] done
- [ ] open

> Quoted
> twice

> [!WARNING]
> Frost
>
> - cover them

> [!tip] A title
> with text

---

\`\`\`c++
if (a < b) $x$;
\`\`\`

\`\`\`mermaid
flowchart LR
  A --> B
\`\`\`

$$
\\frac{a}{b}
$$

| Left | Right |
|---|--:|
| a<br>b | **c** \\| d |

![A dot](img/dot.png)

[plan.pdf](img/plan.pdf)

[Tomatoes](Garden/Tomatoes.md)

See [Tomatoes](Garden/Tomatoes.md#water), [[Deep note|that one]], [[Nowhere]], ==marked== and [gone](gone.md).[^1]

![[dot.png|120]]

<!-- not shown -->
<div>Old <b>HTML</b></div>

[bad](javascript:alert(1)) ![far](https://example.com/far.png)

[^1]: The note
`;

test('a folder of Markdown files becomes pages', async () => {
  const job = await importing(await zip({
    'vault/Garden.md': GARDEN, 'vault/Garden/Tomatoes.md': 'Water them. Back to [the garden](../Garden.md).\n', 'vault/img/dot.png': PIXEL, 'vault/img/plan.pdf': 'pdf', 'vault/img/unused.txt': 'x',
    'vault/Notes 10.md': 'ten', 'vault/Notes 2.md': 'Two\n===\n\ntwo', 'vault/Work/Deep/Deep note.md': '# Deep note\n', 'vault/Work/README.md': 'About work', 'vault/.obsidian/app.md': 'no', 'vault/.DS_Store': 'no', '__MACOSX/vault/._Garden.md': 'no',
  }));
  const { all, by, inside, report } = await made(job);
  assert.deepEqual({ ...job.result, pageId: 0, notes: 0 }, { from: 'Markdown', pageId: 0, pages: 7, databases: 0, rows: 0, files: 2, notes: 0 });
  assert.deepEqual(inside('Imported from Markdown'), ['Garden', 'Two', 'Notes 10', 'Work']);
  assert.deepEqual([inside('Garden'), inside('Work'), inside('Deep')], [['Tomatoes'], ['Deep'], ['Deep note']]);
  assert.equal(words(by('Work').content[0]), 'About work');
  assert.equal(by('Garden').icon, '🌱');

  const { content } = by('Garden');
  assert.deepEqual(shape(content), [
    ['codeBlock', 'tags: [green, beds]'],
    ['paragraph', 'Plain bold both gone code() under and a link. The same line, E=mc^2 for $5 or $10.\nA new line with <person> and @adam.'],
    ['heading', 'Beds'],
    ['bulletListItem', 'one', [['bulletListItem', 'nested', [['paragraph', 'more']]]]],
    ['bulletListItem', '', [['image', '']]],
    ['numberedListItem', 'third'], ['numberedListItem', 'fourth'],
    ['checkListItem', 'done'], ['checkListItem', 'open'],
    ['quote', 'Quoted twice'],
    ['callout', 'Frost', [['bulletListItem', 'cover them']]],
    ['callout', 'A title\nwith text'],
    ['divider', ''], ['codeBlock', 'if (a < b) $x$;'], ['diagram', 'flowchart LR\n  A --> B'], ['equation', '\\frac{a}{b}'],
    ['table', ''], ['image', ''], ['pdf', ''], ['pageLink', ''],
    ['paragraph', 'See Tomatoes, that one, Nowhere, marked and gone.[1]'],
    ['image', ''],
    ['paragraph', 'Old HTML'],
    ['paragraph', 'bad'], ['image', ''],
    ['paragraph', '[1] The note'],
  ].map((line) => (line[1] === 'See Tomatoes, that one, Nowhere, marked and gone.[1]' ? ['paragraph', 'See <pageMention>, that one, Nowhere, marked and gone.[1]'] : line)));
  const of = (type: string, nth = 0) => content.filter((block) => block.type === type)[nth];
  assert.deepEqual(content[1].content.slice(1, 3), [{ type: 'text', text: 'bold ', styles: { bold: true } }, { type: 'text', text: 'both', styles: { bold: true, italic: true } }]);
  assert.deepEqual([of('callout').props.kind, of('callout', 1).props.kind, of('numberedListItem').props.start, of('codeBlock', 1).props.language], ['warning', 'info', 3, 'cpp']);
  assert.deepEqual(of('table').content.rows.map((row: any) => row.cells.map(words)), [['Left', 'Right'], ['a\nb', 'c | d']]);
  assert.equal(of('table').content.rows[1].cells[1].props.textAlignment, 'right');
  assert.deepEqual([of('image').props.caption, of('image').props.name, of('image', 1).props.previewWidth, of('image', 2).props.url], ['A dot', 'dot.png', 120, 'https://example.com/far.png']);
  assert.deepEqual(Buffer.from(await (await fetch(base + of('image').props.url, { headers: { cookie: ada } })).arrayBuffer()), PIXEL);
  assert.equal(of('pageLink').props.pageId, by('Tomatoes').id);
  assert.equal(content[1].content.find((item: any) => item.type === 'person').props.userId, adaId);
  assert.equal(by('Tomatoes').content[0].content[1].href, `/page/${by('Garden').id}`);
  assert.ok(!JSON.stringify(all).includes('javascript:'));
  for (const part of ['which were left out: vault/img/unused.txt', 'Links to pages that are not in the import', 'Links to files that are not in the import', 'load from another website', 'Properties above', 'HTML in the text']) assert.ok(report.includes(part), part);
});

test('a CSV file becomes a database', async () => {
  const csv = `\ufeffPlant,Bed,Sown,Count,Price,Organic,Tags,Who,Site,Code,Remark\r
Tomato,North,2026-05-01,12,"$1,200.50",Yes,"red, tall",Ada,https://example.com/a,007,"Said ""hi""
twice"\r
Basil,South,2026-05-03,3,$2,no,green,"Ada, Bo",https://example.com/b,12,'=SUM(A1)\r
Kale,North,,4,$3,yes,"green, tall",,,13,\r
,,,,,,,,,,\r
Leek,South,2026-06-01,-5,$4,,red,Bo,,14,x,extra\r
`;
  const job = await importing(csv, 'Plants.csv');
  const { inside, table } = await made(job);
  assert.deepEqual({ ...job.result, pageId: 0, notes: 0 }, { from: 'CSV', pageId: 0, pages: 0, databases: 1, rows: 4, files: 0, notes: 0 });
  assert.deepEqual(inside('Imported from CSV'), ['Plants']);
  const { columns, rows } = await table('Plants');
  assert.deepEqual(columns, ['Bed: select', 'Sown: date', 'Count: number', 'Price ($): number', 'Organic: checkbox', 'Tags: multiselect', 'Who: person', 'Site: link', 'Code: text', 'Remark: text', 'Column 12: text']);
  const boId = rows[3][7][0];
  assert.deepEqual(rows.map((row: any[]) => row.map((value) => value ?? null)), [
    ['Tomato', 'North', '2026-05-01', 12, 1200.5, true, ['red', 'tall'], [adaId], 'https://example.com/a', '007', 'Said "hi"\ntwice', null],
    ['Basil', 'South', '2026-05-03', 3, 2, null, ['green'], [adaId, boId], 'https://example.com/b', '12', '=SUM(A1)', null],
    ['Kale', 'North', null, 4, 3, true, ['green', 'tall'], null, null, '13', null, null],
    ['Leek', 'South', '2026-06-01', -5, 4, null, ['red'], [boId], null, '14', 'x', 'extra'],
  ]);
});

test('CSV files of all kinds can be read', () => {
  assert.deepEqual(readCsv('a;b\n1,5;"x;y"\n').rows, [['a', 'b'], ['1,5', 'x;y']]);
  assert.deepEqual(readCsv('sep=|\r\na|b\r1|2').rows, [['a', 'b'], ['1', '2']]);
  assert.deepEqual(readCsv('a\tb\n"open\t1').rows, [['a', 'b'], ['open\t1']]);
  assert.deepEqual(readCsv('a,b,\n"1"2,,').rows, [['a', 'b', ''], ['12', '', '']]);
  assert.deepEqual([readCsv('').rows, readCsv('\n\n').rows], [[], []]);
  assert.throws(() => readCsv('a\n'.repeat(60_000)), /at most 50,000 rows/);
  const kind = (values: string[], decimalComma = false) => { const { column, cells } = makeColumn('X', values, { person: () => undefined, dates: new DateReader(), decimalComma }); return [column.type, column.type === 'select' || column.type === 'multiselect' ? column.options.map((one) => one.name) : cells]; };
  assert.deepEqual(kind(['1.234,5', '2'], true), ['number', [1234.5, 2]]);
  assert.deepEqual(kind(['0171 555', '12']), ['text', ['0171 555', '12']]);
  assert.deepEqual(kind(['1/2/2024', '3/4/2024']), ['text', ['1/2/2024', '3/4/2024']]);
  assert.deepEqual(kind(['Calgary, AB', 'Calgary, AB', 'Regina, SK', 'Regina, SK']), ['select', ['Calgary, AB', 'Regina, SK']]);
  assert.deepEqual(kind(['one', 'two', 'three', 'four']), ['text', ['one', 'two', 'three', 'four']]);
});

test('text that is not UTF-8 is read as what it is', async () => {
  const latin = await made(await importing(Buffer.from('Name,Où\nCrème,été\n', 'latin1'), 'a.csv'));
  assert.deepEqual((await latin.table('a')).rows, [['Crème', 'été']]);
  const wide = await made(await importing(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Name\tÉté\nCrème\tà\n', 'utf16le')]), 'b.csv'));
  assert.deepEqual((await wide.table('b')).columns, ['Été: text']);
});

test('what is above the text of a page is taken apart', () => {
  assert.deepEqual(splitTop('---\r\na: 1\r\n---\r\n# T #\r\nx'), { front: 'a: 1', title: 'T', text: 'x' });
  assert.deepEqual(splitTop('---\n\nNo properties\n\n---\n'), { front: '', title: null, text: '---\n\nNo properties\n\n---\n' });
  assert.deepEqual(splitTop('#tag\ntext').title, null);
  assert.deepEqual(splitTop('## Two\n').title, null);
  assert.equal(wrapMath('$$\na\n$$\n$$'), '```math\na\n```\n$$');
  assert.equal(wrapMath('```\n$a$\n```\n\\$a$ b$c$ $ d $'), '```\n$a$\n```\n\\$a$ b$c$ $ d $');
});

test('a long text is read in parts, and comes out the same', () => {
  const text = '# Head\n\nSome **words** here.\n\n- a\n\n  under a\n- b\n\n1. one\n\n2. two\n\n```\ncode\n\nmore code\n```\n\n> quote\n\n'.repeat(700);
  const parts = cut(text);
  assert.ok(parts.length > 2);
  assert.equal(parts.join(''), text);
  const started = performance.now();
  const long = readMarkdown(text);
  assert.ok(performance.now() - started < 10_000);
  assert.deepEqual(long, Array.from({ length: 700 }, () => readMarkdown(text.slice(0, text.length / 700))).flat());
  assert.equal(cut(`${text}[a]: https://example.com`).length, 1);
});

test('an export of ours can come back', async () => {
  const text = (words: string, styles = {}) => [{ type: 'text', text: words, styles }];
  const make = async (title: string, more: object, content?: unknown[]) => {
    const { id } = (await ok('POST', '/api/pages', ada, { title, ...more })).page;
    if (content) await pool.query('UPDATE pages SET content = $2 WHERE id = $1', [id, JSON.stringify(content)]);
    return id as string;
  };
  const top = await make('Yard', {});
  const file = await fetch(`${base}/api/files?page=${top}&name=${encodeURIComponent('notes.md')}`, { method: 'POST', headers: { cookie: ada, 'content-type': 'application/octet-stream' }, body: '# An attached file' }).then((reply) => reply.json());
  const db = await make('Tools', { parentId: top, kind: 'database' });
  const later = await make('A later page', { parentId: top }, [{ type: 'paragraph', content: text('[[not a link]] and *stars* and _more_ and ==this==') }]);
  await pool.query('UPDATE pages SET icon = $2 WHERE id = $1', [top, '🏡']);
  const column = async (name: string, type: string) => (await ok('POST', `/api/databases/${db}/columns`, ada, { name, type })).id as string;
  const amount = await column('Amount', 'number'), day = await column('Day', 'date');
  const row = async (title: string, values: object, content?: unknown[]) => {
    const id = await make(title, { parentId: db }, content);
    await ok('PATCH', `/api/rows/${id}`, ada, { values });
  };
  await row('Spade', { [amount]: 2, [day]: '2026-05-01' });
  await row('Rake', { [amount]: 1 });
  await row('Rake', { [amount]: 7 }, [{ type: 'paragraph', content: text('The second rake') }]);
  const content = [
    { type: 'heading', props: { level: 2 }, content: text('Head # one') },
    { type: 'paragraph', content: [...text('1. not a list '), ...text('bold', { bold: true }), ...text('\nsecond line '), { type: 'person', props: { userId: adaId, name: 'Ada' } }, ...text(' '), { type: 'math', content: text('a_1^2') }, ...text(' costs $5')] },
    { type: 'bulletListItem', content: text('a'), children: [{ type: 'numberedListItem', content: text('b'), children: [{ type: 'paragraph', content: text('under b') }] }] },
    { type: 'checkListItem', props: { checked: true }, content: text('done') },
    { type: 'callout', props: { kind: 'important' }, content: text('Look'), children: [{ type: 'bulletListItem', content: text('here') }] },
    { type: 'callout', props: { kind: 'info', icon: '🍀' }, content: text('Luck') },
    { type: 'codeBlock', props: { language: 'python' }, content: text('a = """\n```\n"""') },
    { type: 'equation', content: text('x < y') }, { type: 'diagram', content: text('flowchart LR\n A-->B') }, { type: 'divider' },
    { type: 'table', content: { type: 'tableContent', columnWidths: [null, null], headerRows: 1, rows: [{ cells: [text('h'), text('i|j')] }, { cells: [text('one\ntwo'), text('3')] }] } },
    { type: 'file', props: { url: file.url, name: 'notes.md' } },
    { type: 'database', props: { databaseId: db } }, { type: 'pageLink', props: { pageId: later } },
  ];
  await pool.query('UPDATE pages SET content = $2 WHERE id = $1', [top, JSON.stringify(content)]);

  const out = Buffer.from(await (await fetch(`${base}/api/export?page=${top}`, { headers: { cookie: ada } })).arrayBuffer());
  const job = await importing(out, 'Yard.zip', bo, 'work');
  const { by, inside, report } = await made(job);
  assert.deepEqual({ ...job.result, pageId: 0, notes: 0 }, { from: 'NotedEh', pageId: 0, pages: 2, databases: 1, rows: 3, files: 1, notes: 0 });
  assert.deepEqual([inside('Imported from NotedEh'), inside('Yard'), inside('Tools')], [['Yard'], ['Tools', 'A later page'], ['Spade', 'Rake', 'Rake']]);
  assert.equal(by('Yard').icon, '🏡');
  assert.deepEqual(shape(by('Yard').content), shape(content));
  assert.deepEqual(by('Yard').content.filter((block) => block.type === 'callout').map((block) => block.props), [{ kind: 'important' }, { kind: 'info', icon: '🍀' }]);
  assert.equal(by('Yard').content.find((block) => block.type === 'database').props.databaseId, by('Tools').id);
  assert.equal(by('Yard').content.find((block) => block.type === 'file').props.name, 'notes.md');
  assert.equal(words(by('A later page').content[0]), '[[not a link]] and *stars* and _more_ and ==this==');
  const { columns: [status, ...columns], rows } = await ok('GET', `/api/databases/${by('Tools').id}`, bo);
  // Nobody filled in the column that every new database has.
  assert.equal(status.name, 'Status');
  assert.deepEqual(columns.map((column: any) => [column.name, column.type]), [['Amount', 'number'], ['Day', 'date']]);
  assert.deepEqual(rows.map((row: any) => [row.title, row.values[columns[0].id], row.values[columns[1].id] ?? null]), [['Spade', 2, '2026-05-01'], ['Rake', 1, null], ['Rake', 7, null]]);
  const [, , second] = rows;
  assert.deepEqual(shape((await pool.query('SELECT content FROM pages WHERE id = $1', [second.id])).rows[0].content), [['paragraph', 'The second rake']]);
  assert.ok(report.includes('An export has no colours'));
});

test('files that cannot be imported say why', async () => {
  const fails = async (file: Buffer | string, name: string) => { const job = await importing(file, name); assert.equal(job.step, 'failed'); return inEnglish(job.error.text, job.error.values); };
  assert.match(await fails(await zip({ [`Page ${'a1'.repeat(16)}.md`]: '# Page' }), 'n.zip'), /Markdown export from Notion/);
  assert.match(await fails(await zip({ 'a.png': PIXEL }), 'n.zip'), /no pages in this file/);
  assert.match(await fails('# Not a ZIP', 'n.zip'), /not a ZIP/);
  assert.equal((await call('POST', '/api/import?name=a.docx', ada, Buffer.from('x'))).status, 400);
  // The rules about who may import where are the same for every kind of file.
  assert.equal((await call('POST', '/api/import?name=a.md', bo, Buffer.from('x'))).status, 403);
  assert.equal((await call('POST', '/api/import?name=a.md&space=personal', bo, Buffer.from('x'))).status, 403);
  const { by } = await made(await importing('Just text', 'My note.md', bo, 'work'));
  assert.equal(words(by('My note').content[0]), 'Just text');
});

// Two seconds, because the thread that takes over after the slow one has to start within them, also on a busy machine.
test('text made to be slow does not hold up the server', async () => {
  const reader = new MarkdownReader({ each: 2000 });
  try {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    assert.equal(await reader.read('>'.repeat(60_000)), null);
    clearInterval(timer);
    assert.ok(ticks > 8, `${ticks}`);
    assert.equal((await reader.read('still *works*'))?.length, 1);
  } finally { await reader.close(); }
  const spent = new MarkdownReader({ total: 0 });
  await assert.rejects(spent.read('x'), /take too long/);
});
