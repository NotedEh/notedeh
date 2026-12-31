// A small Notion export, written the way Notion writes them: a ZIP inside a ZIP, one HTML file for each page.
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { ZipWriter } from '../../server/zip.ts';

export async function zip(files: Record<string, string | Buffer>): Promise<Buffer> {
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'noteit-zip-')), 'x.zip');
  const out = createWriteStream(file);
  const writer = new ZipWriter(out);
  for (const [name, content] of Object.entries(files)) await writer.add(name, content);
  await writer.finish();
  await finished(out);
  return readFile(file);
}

const id = (n: number) => n.toString(16).padStart(32, 'a');
const dashed = (n: number) => id(n).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
const HOME = 1, SUB = 2, TASKS = 3, WRITE = 4, REVIEW = 5, HIDDEN = 6, PEOPLE = 7, ANN = 8, BEN = 9;

type Prop = [type: string, name: string, html: string];
const page = (n: number, title: string, body: string, { icon = '', props = [] as Prop[], cover = false, description = '' } = {}) => `<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"/><title>${title}</title><style>
/* cspell:disable-file */ body > p { color: red }</style></head><body><article id="${dashed(n)}" class="page sans"><header>${cover ? '<img class="page-cover-image" src="https://www.notion.so/images/page-cover/woodcuts_1.jpg" style="object-position:center 50%"/>' : ''}${icon ? `<div class="page-header-icon undefined"><span class="icon">${icon}</span></div>` : ''}<h1 class="page-title" dir="auto">${title}</h1><p class="page-description" dir="auto">${description}</p>${props.length ? `<table class="properties"><tbody>${props.map(([type, name, html]) => `<tr class="property-row property-row-${type}"><th><span class="icon property-icon"><svg class="types"></svg></span>${name}</th><td>${html}</td></tr>`).join('')}</tbody></table>` : ''}</header><div class="page-body">${body}</div></article><span class="sans" style="font-size:14px;padding-top:2em"></span></body></html>`;
const option = (name: string, color: string) => `<span class="selected-value select-value-color-${color}">${name}</span>`;
const status = (name: string, color: string) => `<span class="status-value select-value-color-${color}"><div class="status-dot status-dot-color-${color}"></div>${name}</span>`;
const user = (name: string) => `<span class="user"><span class="icon user-icon user-icon-inner">${name[0]}</span>${name}</span>`.replace(/<span class="icon.*?<\/span>/, '<img src="https://example.com/a.png" class="icon user-icon"/>');
const tex = (code: string) => `<style>@import url('https://cdnjs.cloudflare.com/katex.min.css')</style><span data-token-index="0" contenteditable="false" class="notion-text-equation-token" style="user-select:all"><span></span><span><span class="katex"><span class="katex-mathml"><math><semantics><mi>E</mi><annotation encoding="application/x-tex">${code}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">E=mc</span></span></span><span>\ufeff</span></span>`;
const table = (title: string, heads: [string, string][], rows: [number, ...string[]][], n: number) => `<div id="${dashed(n)}" class="collection-content">${title ? `<h4 class="collection-title">${title}</h4>` : ''}<div></div><table class="collection-content"><thead><tr>${heads.map(([type, name]) => `<th><span class="icon property-icon"><svg class="types${type}"></svg></span>${name}</th>`).join('')}</tr></thead><tbody>${rows.map(([row, ...cells]) => `<tr id="${dashed(row)}">${cells.map((cell, index) => `<td class="${index ? `cell-x${index}` : 'cell-title'}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table><br/><br/></div>`;

const home = `Export-11111111-2222/Home ${id(HOME)}`;
const tasks = `${home}/Tasks ${id(TASKS)}`;
const people = `Export-11111111-2222/People ${id(PEOPLE)}`;
const encode = (to: string) => to.split('/').map(encodeURIComponent).join('/');
/** Links are relative to the folder of the page they are on. */
const link = (from: string, to: string) => encode(path.posix.relative(path.posix.dirname(from), to));
const file = { home: `${home}.html`, sub: `${home}/Notes &amp; ideas ${id(SUB)}.html`.replace('&amp;', '&'), write: `${tasks}/Write plan ${id(WRITE)}.html`, review: `${tasks}/Review ${id(REVIEW)}.html`, hidden: `${tasks}/Hidden ${id(HIDDEN)}.html`, people: `${people}.html`, ann: `${people}/Ann ${id(ANN)}.html`, ben: `${people}/Ben ${id(BEN)}.html` };
const a = (from: string, to: string, text: string) => `<a href="${link(from, to)}">${text}</a>`;

export const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const homeBody = `<h1 id="x1" class="">First heading</h1><p id="x2" class="">Plain <strong>bold <em>both</em></strong> <del>gone</del> <code>code()</code> <mark class="highlight-red">red</mark> <mark class="highlight-teal_background">marked</mark> <span style="border-bottom:0.05em solid">under</span> and <a href="https://example.com/?a=1&amp;b=2">a link</a>.<br/>Second line &lt;tag&gt;</p><p id="x3" class="block-color-blue">Parent<div class="indented"><p id="x4" class="">Child</p></div></p><ul id="x5" class="bulleted-list"><li style="list-style-type:disc">one<ul id="x6" class="bulleted-list"><li style="list-style-type:circle">nested</li></ul></li></ul><ol type="1" id="x7" class="numbered-list" start="3"><li>third</li></ol><ol type="1" id="x7b" class="numbered-list" start="4"><li>fourth</li></ol><ul id="x8" class="to-do-list"><li><div class="checkbox checkbox-on"></div> <span class="to-do-children-checked">done</span><div class="indented"></div></li></ul><ul class="to-do-list"><li><input type="checkbox"/><span class="to-do-children-unchecked">open<ul class="to-do-list"><li><input type="checkbox" checked=""/><span class="to-do-children-checked">inner</span></li></ul></span></li></ul><ul id="x9" class="toggle"><li><details open=""><summary>Toggle</summary><p id="xa" class="">Inside the toggle</p></details></li></ul><details open=""><summary style="font-weight:600;font-size:1.5em;line-height:1.3;margin:0">Toggle heading</summary><div class="indented"><p id="xb" class="">Under it</p></div></details><blockquote id="xc" class="">Quoted</blockquote><figure class="block-color-gray_background callout" style="white-space:pre-wrap;display:flex" id="xd"><div style="font-size:1.5em"><span class="icon">🔥</span></div><div style="width:100%"><p id="xe" class="">Hot</p><p id="xf" class="">Second</p></div></figure><hr id="xg"/><pre id="xh" class="code"><code class="language-C++" style="white-space:pre-wrap;word-break:break-all">if (a &lt; b) {
  run();
}</code></pre><p id="xi" class="">Inline ${tex('E=mc^2')} here</p><figure id="xj" class="equation"><style>x</style><div class="equation-container"><span class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics><mi>a</mi><annotation encoding="application/x-tex">\\frac{a}{b} &lt; 1</annotation></semantics></math></span></span></span></div></figure><div id="xk" class="column-list"><div id="xl" style="width:25%" class="column"><p id="xm" class="">Left</p></div><div id="xn" style="width:75%" class="column"><p id="xo" class="">Right</p></div></div><table id="xp" class="simple-table"><thead class="simple-table-header"><tr id="xq"><th id="a" class="simple-table-header-color simple-table-header">Head</th><th id="b">Two</th></tr></thead><tbody><tr id="xr"><td id="a">1</td><td id="b"><strong>2</strong></td></tr></tbody></table><nav id="xs" class="block-color-gray table_of_contents"><div class="table_of_contents-item table_of_contents-indent-0"><a class="table_of_contents-link" href="#x1">First heading</a></div></nav><figure id="xt" class="image"><a href="${link(file.home, `${home}/my picture.png`)}"><img style="width:240px" src="${link(file.home, `${home}/my picture.png`)}"/></a><figcaption>A dot</figcaption></figure><figure id="xu"><div class="source"><a href="${link(file.home, `${home}/report.pdf`)}">report.pdf</a></div></figure><figure id="xv"><div class="source"><a href="gone.zip">gone.zip</a></div></figure><figure id="xw"><div class="source"><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">https://www.youtube.com/watch?v=dQw4w9WgXcQ</a></div></figure><figure id="xx"><a href="https://example.com/" class="bookmark source"><div class="bookmark-info"><div class="bookmark-text"><div class="bookmark-title">Example</div><div class="bookmark-description">A site</div></div><div class="bookmark-href"><img src="https://example.com/i.png" class="icon bookmark-icon"/>https://example.com/</div></div></a></figure><figure id="xy" class="link-to-page">${a(file.home, file.sub, '<span class="icon">📄</span>Notes &amp; ideas')}</figure><p id="xz" class="">See ${a(file.home, file.write, 'Write plan')} by ${user('@Ada')} and ${user('@Zed')} on <time>@January 5, 2026</time>, at <time>@January 5, 2026 3:00 PM (GMT+1)</time>. <a href="https://www.notion.so/Elsewhere-${id(99)}?pvs=21">Elsewhere</a> <a href="javascript:alert(1)">bad</a></p>`;

const taskHeads: [string, string][] = [['Title', 'Name'], ['Status', 'State'], ['MultipleSelect', 'Tags'], ['Date', 'Due'], ['Relation', 'Owner']];
const ann = (from: string) => a(from, file.ann, '<span class="icon">🙂</span>Ann'), ben = (from: string) => a(from, file.ben, 'Ben');
const taskRow = (from: string, n: number): [number, ...string[]] => (n === WRITE
  ? [WRITE, a(from, file.write, 'Write plan'), status('In progress', 'blue'), option('Big', 'brown') + option('New', 'green'), '<time>@January 7, 2026 → January 9, 2026</time>', `${ann(from)}, ${ben(from)}`]
  : [REVIEW, a(from, file.review, 'Review'), status('Done', 'green'), '', '<time>@January 8, 2026</time>', ben(from)]);
const row = (state: string, tags: string, due: string, owner: string, more: Prop[] = []): Prop[] => [['status', 'State', state], ['multi_select', 'Tags', tags], ['date', 'Due', due], ['relation', 'Owner', owner], ...more];

export const pages: Record<string, string | Buffer> = {
  [file.home]: page(HOME, 'Home', homeBody + table('Tasks', taskHeads, [taskRow(file.home, WRITE), taskRow(file.home, REVIEW)], TASKS), { icon: '🏠', cover: true }),
  [file.sub]: page(SUB, 'Notes &amp; ideas', `<p id="y1" class="">The needle is here.</p>${table('Only done', taskHeads, [taskRow(file.sub, REVIEW)], 50)}`),
  [file.write]: page(WRITE, 'Write plan', '<p id="z1" class="">Write it down.</p>', { icon: '✏️', props: row(status('In progress', 'blue'), option('Big', 'brown') + option('New', 'green'), '<time>@January 7, 2026 → January 9, 2026</time>', `${ann(file.write)}, ${ben(file.write)}`, [
    ['number', 'Cost', '$1,250.50'], ['checkbox', 'Paid', '<div class="checkbox checkbox-on"></div>'], ['url', 'Site', '<a href="https://example.com/long/path" class="url-value">example.com/long/path</a>'], ['person', 'Doer', `${user('Ada')}, ${user('Zed')}`],
    ['file', 'Papers', `<span style="margin-right:6px">${a(file.write, `${tasks}/Write plan ${id(WRITE)}/spec sheet.txt`, 'spec sheet.txt')}</span>`], ['formula', 'Double', '2501'], ['created_time', 'Made', '<time>@December 1, 2025 9:12 AM</time>'], ['text', 'Remark', 'Some <strong>text</strong>'],
  ]) }),
  [file.review]: page(REVIEW, 'Review', '', { props: row(status('Done', 'green'), '', '<time>@January 8, 2026</time>', ben(file.review), [['number', 'Cost', '$80'], ['checkbox', 'Paid', '<div class="checkbox checkbox-off"></div>'], ['formula', 'Double', '160'], ['person', 'Doer', user('Ada')]]) }),
  [file.hidden]: page(HIDDEN, 'Hidden', '', { props: row(status('To do', 'default'), '', '', '') }),
  [file.people]: page(PEOPLE, 'People', table('', [['Title', 'Name'], ['Email', 'Mail'], ['Relation', 'Tasks']], [
    [ANN, ann(file.people), 'ann@example.com', a(file.people, file.write, 'Write plan')], [BEN, ben(file.people), '', `${a(file.people, file.write, 'Write plan')}, ${a(file.people, file.review, 'Review')}`],
  ], PEOPLE).replace(/^<div[^>]*>/, '').replace(/<br\/><br\/><\/div>$/, '')),
  [file.ann]: page(ANN, 'Ann', '', { icon: '🙂', props: [['email', 'Mail', '<a href="mailto:ann@example.com">ann@example.com</a>'], ['relation', 'Tasks', a(file.ann, file.write, 'Write plan')]] }),
  [file.ben]: page(BEN, 'Ben', '', { props: [['relation', 'Tasks', `${a(file.ben, file.write, 'Write plan')}, ${a(file.ben, file.review, 'Review')}`]] }),
  [`${home}/my picture.png`]: PIXEL,
  [`${home}/report.pdf`]: '%PDF-1.4 not really',
  [`${tasks}/Write plan ${id(WRITE)}/spec sheet.txt`]: 'Specs',
  [`${people}.csv`]: 'Name,Mail\n',
};

export const notionExport = async (files: Record<string, string | Buffer> = pages) => zip({ 'Export-Part-1.zip': await zip(files) });
