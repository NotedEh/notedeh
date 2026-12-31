// A small Outline export, written the way Outline writes its JSON: a file for each collection, and uploaded files in folders.
import { PIXEL, zip } from './notion.ts';

export const id = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
const short = (n: number) => `short${String(n).padStart(5, '0')}`;
const HANDBOOK = 1, WELCOME = 2, RULES = 3, LEAVE = 4, HR = 5, PAY = 6, STRAY = 7, PICTURE = 20, REPORT = 21, LOST = 22;
const file = (n: number) => `/api/attachments.redirect?id=${id(n)}`;

export type Node = { type: string; text?: string; attrs?: object; marks?: object[]; content?: Node[] };
export const text = (words: string, ...marks: (string | object)[]): Node => ({ type: 'text', text: words, ...(marks.length > 0 && { marks: marks.map((mark) => (typeof mark === 'string' ? { type: mark } : mark)) }) });
const link = (href: string) => ({ type: 'link', attrs: { href, title: null } });
const node = (type: string, attrs: object, ...content: Node[]): Node => ({ type, attrs, ...(content.length > 0 && { content }) });
export const p = (...content: Node[]): Node => node('paragraph', {}, ...content);
const mention = (type: string, label: string, modelId: string, more = {}) => node('mention', { type, label, modelId, actorId: id(90), id: id(91), ...more });
const cell = (type: 'th' | 'td', words: string, attrs = {}) => node(type, { colspan: 1, rowspan: 1, alignment: null, ...attrs }, p(text(words)));
export const doc = (...content: Node[]): Node => ({ type: 'doc', content: [...content, p()] });

export const document = (n: number, title: string, data: Node, more = {}) => ({
  [id(n)]: { id: id(n), urlId: short(n), title, icon: null, color: null, data, createdById: id(90), createdByName: 'Ada', createdByEmail: null, createdAt: '2026-01-05T10:00:00.000Z', updatedAt: '2026-01-05T10:00:00.000Z', publishedAt: '2026-01-05T10:00:00.000Z', fullWidth: false, parentDocumentId: null, ...more },
});
export const tree = (n: number, title: string, ...children: object[]) => ({ id: id(n), title, url: `/doc/x-${short(n)}`, children });
export const collection = (n: number, name: string, documentStructure: object[] | null, documents: object, { attachments = {}, ...more }: Record<string, unknown> = {}) => JSON.stringify({
  collection: { id: id(n), urlId: short(n), name, data: null, sort: { field: 'index', direction: 'asc' }, icon: null, color: '#FF0000', permission: 'read_write', index: 'a', documentStructure, ...more }, documents, attachments,
});
const attachment = (n: number, name: string, contentType: string, size: number) => ({ [id(n)]: { id: id(n), documentId: id(WELCOME), contentType, name, size, key: `uploads/${id(90)}/${id(n)}/${name}` } });

const welcome = doc(
  node('heading', { level: 2 }, text('Hello '), node('emoji', { 'data-name': 'tada' })),
  p(text('Bold', 'strong'), text(' and '), text('marked', { type: 'highlight', attrs: { color: '#BFF0C7' } }), text(' and '), text('red', { type: 'text_color', attrs: { color: '#A52A2B' } }), text(' '), text('commented', { type: 'comment', attrs: { id: id(80), userId: id(90) } }), node('br', {}), text('x = 1', 'code_inline')),
  p(text('A '), text('site', link('https://example.com/a')), text(' with one ', link('https://example.com/b')), text('link', 'em', link('https://example.com/b')), text(', a '), text('bad one', link('javascript:alert(1)')), text(', the '), text('House rules', link(`/doc/house-rules-${short(RULES)}`)), text(', '), text('these rules', link(`https://wiki.example.com/doc/house-rules-${short(RULES)}#h-one`)), text(' and '), text('nowhere', link('/doc/gone-short99999'))),
  p(mention('user', 'Ada', id(90)), text(' '), mention('user', 'Zed', id(92)), text(' '), mention('document', 'House rules', id(RULES)), text(' '), mention('collection', 'HR', id(HR)), text(' '), mention('document', 'Elsewhere', id(99)), text(' '), mention('date', 'Jan 5', '2026-01-05'), text(' '), mention('date', 'Jan 5', '2026-01-05T15:30:00.000Z'), text(' '), mention('issue', 'Bug 1', id(93), { href: 'https://example.com/issues/1' })),
  node('bullet_list', {}, node('list_item', {}, p(text('One')), node('ordered_list', { order: 3, listStyle: 'number' }, node('list_item', {}, p(text('Three'))), node('list_item', {}, p(text('Four'))))), node('list_item', {}, p(text('Two')))),
  node('checkbox_list', {}, node('checkbox_item', { checked: true }, p(text('Done'))), node('checkbox_item', { checked: false }, p(text('Open')))),
  node('blockquote', {}, p(text('Said')), p(text('twice'))),
  node('container_notice', { style: 'warning' }, p(text('Careful'))), node('container_notice', { style: 'success' }, p(text('Worked'))), node('container_notice', { style: 'tip' }, p(text('Try')), p(text('and again'))),
  node('container_toggle', { id: id(70) }, node('heading', { level: 3 }, text('More')), p(text('inside'))), node('container_toggle', { id: id(71) }, p(text('Fold')), p(text('hidden'))),
  node('code_fence', { language: 'typescript', wrap: false }, text('const a = 1;\nconst b = 2;')), node('code_block', { language: 'mermaidjs' }, text('graph TD; A-->B')), node('code_fence', { language: 'mermaidjs' }, text('ls <folder>\n')), node('code_fence', { language: 'mermaidjs' }), node('code_fence', { language: 'powershell' }, text('Get-Item $HOME')),
  p(text('Inline '), node('math_inline', {}, text('E=mc^2'))), node('math_block', {}, text('\\frac{a}{b}')), node('hr', { markup: '---' }),
  node('table', {}, node('tr', {}, cell('th', 'Name', { colwidth: [180] }), cell('th', 'Size', { alignment: 'right' })), node('tr', {}, cell('td', 'Both', { colspan: 2 })), node('tr', {}, cell('td', 'a'), node('td', { colspan: 1, rowspan: 1 }, node('bullet_list', {}, node('list_item', {}, p(text('b'))), node('list_item', {}, p(text('c')))), p(node('image', { src: file(PICTURE), alt: null }))))),
  p(text('Before '), node('image', { src: file(PICTURE), alt: 'A dot', width: 240, height: 100 }), text(' after')),
  p(node('image', { src: file(PICTURE), layoutClass: 'right-50' })), p(node('image', { src: 'https://wiki.example.com/uploads/old.png' }), node('image', { src: 'file:///C:/me.png' })),
  node('table', {}, node('tr', {}, cell('td', 'Tall', { rowspan: 2 }), cell('td', '1')), node('tr', {}, cell('td', '2', { colspan: 5 })), node('tr', {}, cell('td', 'Short'))),
  node('attachment', { id: id(REPORT), href: file(REPORT), title: 'report.pdf', size: 5 }), node('attachment', { id: id(REPORT), href: `https://wiki.example.com${file(REPORT)}`, title: 'report.pdf', size: 5, preview: true }), node('attachment', { id: id(LOST), href: file(LOST), title: 'lost.zip', size: 5 }),
  node('embed', { href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }), node('hologram', {}, p(text('From the future'))),
);

export const pages: Record<string, string | Buffer> = {
  'Handbook.json': collection(HANDBOOK, 'Handbook', [tree(WELCOME, 'Welcome', tree(RULES, 'House rules')), tree(LEAVE, 'Leave')], {
    ...document(LEAVE, 'Leave', doc(p(text('25 days'), node('image', { src: file(PICTURE) }))), { icon: 'academicCap', createdByName: 'Bo', createdByEmail: 'someone.else@example.com' }),
    ...document(RULES, 'House rules', doc(p(text('Be kind'))), { parentDocumentId: id(WELCOME), fullWidth: true, createdByName: 'Bo from before', createdByEmail: 'BO@example.com', updatedAt: '2026-02-01T10:00:00.000Z' }),
    ...document(WELCOME, 'Welcome', welcome, { icon: '👋' }),
    ...document(STRAY, 'Stray', doc(p(text('Not in the tree'))), { parentDocumentId: id(RULES), icon: 'no-such-drawing', createdByName: null, createdAt: 'never' }),
  }, { icon: '📚', index: 'b', data: doc(p(text('How we work'))), attachments: { ...attachment(PICTURE, 'dot', 'image/png', PIXEL.length), ...attachment(REPORT, 'report.pdf', 'application/pdf', 5), ...attachment(LOST, 'lost.zip', 'application/zip', 5) } }),
  'HR.json': collection(HR, 'HR', [tree(PAY, 'Pay')], document(PAY, 'Pay', doc(p(text('Secret numbers'), node('image', { src: file(PICTURE) })))), { permission: null, index: 'a' }),
  [`uploads/${id(90)}/${id(PICTURE)}/dot`]: PIXEL,
  [`uploads/${id(90)}/${id(REPORT)}/report.pdf`]: '%PDF-',
  [`uploads/${id(90)}/${id(LOST)}/lost.zip`]: '',
  'metadata.json': JSON.stringify({ exportVersion: 1, version: '1.14.1', createdAt: '2026-12-27T00:00:00.000Z', createdById: id(90), createdByEmail: null }),
};
export const outlineExport = async (files: Record<string, string | Buffer> = pages) => zip(files);
