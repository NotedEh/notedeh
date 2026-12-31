// The parts that work without a database.
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { test } from 'node:test';
import { allowsEmbedding, isPassingOn, isPublicAddress, readPreview, refreshTarget, writtenTarget } from '../server/link-preview.ts';
import { licenseOf, ours, packageOf, projectPage, projectsOf } from '../scripts/licenses.ts';
import { describe, programs } from '../scripts/system.ts';
import { isDiagram } from '../server/import/blocks.ts';
import { clientIp, network } from '../server/http.ts';
import { ZipWriter } from '../server/zip.ts';
import { calloutLook } from '../shared/callout.ts';
import { contrast, lookCss, pageColors, READABLE, sidebarColors } from '../shared/look.ts';
import { toMarkdown, type MarkdownLinks } from '../shared/markdown.ts';
import { blocksToText } from '../shared/text.ts';
import { fileName } from '../shared/export.ts';
import { firstDayOfWeek, monthWeeks, suggestDates } from '../web/src/dates.ts';
import { embedAddress } from '../web/src/editor/embeds.ts';
import { Slow } from '../web/src/slow.ts';

const words = (text: string, styles = {}) => [{ type: 'text', text, styles }];
const block = (type: string, text = '', more: object = {}) => ({ type, props: {}, content: words(text), children: [], ...more });

test('only what Mermaid can draw becomes a diagram', () => {
  for (const code of ['graph TD; A-->B', '\n  flowchart LR\nA-->B', 'sequenceDiagram', 'stateDiagram-v2', 'pie title Pets', 'xychart-beta', 'C4Context', '---\ntitle: Pets\n---\npie', '%% A note\n%%{init: {}}%%\ngantt']) assert.ok(isDiagram(code), code);
  for (const code of ['', ' \n', 'sudo ls', 'Graph TD', '---', '---\ntitle: Pets\n---\n', '%% Only a note', '%%\n'.repeat(20_000)]) assert.ok(!isDiagram(code), code.slice(0, 40));
});

test('link previews stay away from private networks', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '2002:7f00:1::', 'ff02::1', 'nonsense']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['1.1.1.1', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111']) assert.equal(isPublicAddress(address), true, address);
});

test('link previews read what the page says about itself', () => {
  const url = new URL('https://site.example/blog/post');
  const found = readPreview(`<html><head><title>Plain</title><meta content="A &amp; B" property="og:title"><meta name="description" content='Short "text"'><meta property="og:image" content="/pic.png"><link rel="icon" href="fav.ico"></head>`, url);
  assert.equal(found.title, 'A & B');
  assert.equal(found.description, 'Short "text"');
  assert.equal(found.image, 'https://site.example/pic.png');
  assert.equal(found.icon, 'https://site.example/blog/fav.ico');
  const bad = readPreview('<title>Only &lt;b&gt;</title><meta property="og:image" content="javascript:alert(1)">', url);
  assert.deepEqual([bad.title, bad.image], ['Only <b>', '']);
});

test('embeds use the address made for it', () => {
  const at = (url: string) => embedAddress(new URL(url));
  assert.equal(at('https://youtu.be/dQw4w9WgXcQ?t=90'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90');
  for (const link of ['www.youtube.com/watch?app=desktop&v=ID', 'music.youtube.com/watch?v=ID&list=x', 'youtube.com/watch/?v=ID', 'youtube.com/watch/ID', 'm.youtube.com/shorts/ID?feature=share', 'www.youtube.com/live/ID?si=x', 'youtube.com/v/ID', 'youtu.be/ID?si=x', 'www.youtube.com/embed/ID', 'www.youtube.com/attribution_link?a=b&u=/watch%3Fv%3DID%26feature%3Dshare']) {
    assert.equal(at(`https://${link.replaceAll('ID', 'dQw4w9WgXcQ')}`), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', link);
  }
  assert.equal(at('https://www.youtube.com/embed/videoseries?list=PL1'), 'https://www.youtube-nocookie.com/embed/videoseries?list=PL1');
  assert.equal(at('https://www.youtube.com/@someone'), 'https://www.youtube.com/@someone');
  assert.equal(at('https://vimeo.com/123/abc'), 'https://player.vimeo.com/video/123?h=abc');
  assert.equal(at('https://docs.google.com/spreadsheets/d/abc/edit#gid=0'), 'https://docs.google.com/spreadsheets/d/abc/preview');
  assert.equal(at('https://notyoutube.com/watch?v=dQw4w9WgXcQ'), 'https://notyoutube.com/watch?v=dQw4w9WgXcQ');
});

test('sites that refuse to be embedded are recognized', () => {
  const own = new URL('https://notes.example.com');
  const allowed = (csp?: string, frame?: string) => allowsEmbedding({ 'content-security-policy': csp, 'x-frame-options': frame }, own);
  assert.equal(allowed(), true);
  assert.equal(allowed("default-src 'self'"), true);
  assert.equal(allowed(undefined, 'SAMEORIGIN'), false);
  assert.equal(allowed(undefined, 'deny'), false);
  for (const good of ['*', 'https:', 'https://notes.example.com', '*.example.com', "'self' notes.example.com"]) assert.equal(allowed(`frame-ancestors ${good}`, 'DENY'), true, good);
  for (const bad of ["'none'", "'self'", '', 'https://other.example', 'http://notes.example.com', '*.notes.example.com', '*, frame-ancestors \'none\'']) assert.equal(allowed(`frame-ancestors ${bad}`), false, bad);
});

test('links that only pass people on are followed', () => {
  const at = (url: string) => new URL(url);
  assert.equal(writtenTarget(at('https://www.google.com/url?sa=t&url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ&ved=1')), 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(writtenTarget(at('https://www.youtube.com/redirect?q=https%3A%2F%2Fx.example')), 'https://x.example');
  assert.equal(writtenTarget(at('https://www.google.com/goto?url=CAESZwHE')), null);
  assert.equal(writtenTarget(at('https://www.google.com/url?q=javascript:alert(1)')), null);
  assert.equal(writtenTarget(at('https://www.google.com/search?q=https://x.example')), null);
  for (const url of ['https://www.google.com/goto?url=CAESZwHE', 'https://www.google.co.uk/url?q=x', 'https://t.co/abc', 'https://eur01.safelinks.protection.outlook.com/?url=x']) assert.equal(isPassingOn(at(url)), true, url);
  for (const url of ['https://www.youtube.com/watch?v=x', 'https://notgoogle.com/url?q=x', 'https://google.evil.example/url?q=x', 'https://nott.co/x']) assert.equal(isPassingOn(at(url)), false, url);
  assert.equal(refreshTarget(`<noscript><META content="0;URL='https://youtu.be/x?a=1&amp;b=2'" http-equiv="refresh"></noscript>`), 'https://youtu.be/x?a=1&b=2');
  assert.equal(refreshTarget('<meta http-equiv="refresh" content="0; url=/next">'), '/next');
  assert.equal(refreshTarget('<meta http-equiv="refresh" content="30; url=/later">'), null);
  assert.equal(refreshTarget('<meta http-equiv="refresh" content="5">'), null);
});

test('the words of a page can be searched, whatever block they are in', () => {
  const text = blocksToText([
    block('columns', '', { content: undefined, children: [block('column', '', { content: undefined, children: [block('paragraph', 'left')] })] }),
    { type: 'table', content: { rows: [{ cells: [words('one'), { content: words('two') }] }] } },
    { type: 'file', props: { url: '/files/123/secret', name: 'plan.pdf' } }, { type: 'bookmark', props: { url: 'https://x.example', title: 'Site' } },
  ]);
  assert.equal(text, 'left\none two\nplan.pdf\nSite\nhttps://x.example');
});

test('pages become readable Markdown', () => {
  const links: MarkdownLinks = {
    page: (id) => (id === 'p' ? { title: 'Plan [b]', href: 'Plan.md' } : null), person: () => undefined,
    file: (_url, name) => `files/${name}`, synced: () => [block('paragraph', 'shared')],
  };
  const cases: [string, object[], string][] = [
    ['marks sit next to the words', [{ ...block('paragraph'), content: [...words('a '), ...words(' b ', { bold: true }), ...words('*c*')] }], 'a  **b** \\*c\\*'],
    ['plain text is not taken for a heading or list', [block('paragraph', '# no\n1. no\n- no')], '\\# no  \n1\\. no  \n\\- no'],
    ['lists keep their depth', [block('bulletListItem', 'a', { children: [block('numberedListItem', 'b'), block('numberedListItem', 'c')] }), block('checkListItem', 'd', { props: { checked: true } })], '- a\n  1. b\n  2. c\n- [x] d'],
    ['code with a fence inside', [block('codeBlock', '```\nx', { props: { language: 'ts' } })], '````ts\n```\nx\n````'],
    ['tables', [{ type: 'table', content: { rows: [{ cells: [words('a|b'), words('c')] }, { cells: [words('x\ny'), words('')] }] } }], '| a\\|b | c |\n| --- | --- |\n| x<br>y |  |'],
    ['diagrams', [block('diagram', 'graph TD\nA-->B')], '```mermaid\ngraph TD\nA-->B\n```'],
    ['equations', [block('equation', 'a_b'), { type: 'paragraph', content: [{ type: 'math', content: words('x^2') }] }], '$$\na_b\n$$\n\n$x^2$'],
    ['links and files', [{ type: 'pageLink', props: { pageId: 'p' } }, { type: 'pageLink', props: { pageId: 'hidden' } }, { type: 'image', props: { url: '/files/1/a.png', name: 'a.png' } }], '[Plan \\[b\\]](Plan.md)\n\n![a.png](files/a.png)'],
    ['columns, tabs and synced blocks', [{ type: 'tabs', children: [{ type: 'tab', props: { title: 'One' }, children: [block('paragraph', 'in')] }] }, { type: 'synced', props: { pageId: 's' } }], '**One**\n\nin\n\nshared'],
    ['quotes', [block('quote', 'a\nb')], '> a  \n> b'],
    ['callouts', [{ ...block('callout', 'Hot'), props: { kind: 'warning' } }], '> [!WARNING]\n> Hot'],
    ['everything inside a callout', [{ ...block('callout', 'Hot', { children: [block('paragraph', 'b'), block('codeBlock', 'x\n\n  y')] }), props: {} }, block('paragraph', 'after')], '> [!NOTE]\n> Hot\n>\n> b\n>\n> ```\n> x\n>\n>   y\n> ```\n\nafter'],
    ['merged and aligned cells', [{ type: 'table', content: { rows: [{ cells: [{ content: words('a'), props: { rowspan: 2 } }, { content: words('b'), props: { colspan: 2, textAlignment: 'right' } }] }, { cells: [words('c'), words('d')] }] } }], '| a | b |  |\n| --- | ---: | --- |\n|  | c | d |'],
    ['callouts with an emoji of their own', [{ ...block('callout', 'Hot'), props: { icon: '🔥' } }], '> [!NOTE]\n> 🔥 Hot'],
  ];
  for (const [name, blocks, expected] of cases) assert.equal(toMarkdown(blocks, links), expected, name);
});

test('a ZIP can be opened', async () => {
  const out = new PassThrough();
  const whole = buffer(out);
  const zip = new ZipWriter(out);
  await zip.add('Übersicht/a.md', 'hello '.repeat(100));
  await zip.add('b.bin', Buffer.from([1, 2, 3]), { store: true });
  await zip.finish();
  const data = await whole;
  assert.equal(data.readUInt32LE(0), 0x04034b50);
  assert.equal(data.readUInt16LE(data.length - 12), 2);
  assert.equal(data.readUInt32LE(data.length - 6), data.length - 22 - data.readUInt32LE(data.length - 10));
});

test('a month on a calendar', () => {
  const february = monthWeeks('2027-02', 1); // starts on a Monday and has 28 days
  assert.deepEqual([february.length, february[0][0], february[3][6]], [4, '2027-02-01', '2027-02-28']);
  const december = monthWeeks('2026-12', 0);
  assert.deepEqual([december.length, december[0][0], december[4][6]], [5, '2026-11-29', '2027-01-02']);
  assert.equal(monthWeeks('2027-08', 1).length, 6);
  // Every day once, also where the clocks change.
  for (let month = 1; month <= 12; month++) { const days = monthWeeks(`2027-${String(month).padStart(2, '0')}`, 0).flat(); assert.equal(new Set(days).size, days.length); }
  assert.deepEqual([firstDayOfWeek('en-CA'), firstDayOfWeek('de-DE')], [0, 1]);
});

test('a page made to be slow does not hold up the server', () => {
  const size = 512 * 1024;
  const fill = (part: string) => part.repeat(Math.ceil(size / part.length));
  const start = performance.now();
  for (const html of [fill('<title'), fill('<meta '), fill('<meta http-equiv=refresh '), fill(`<meta ${'a'.repeat(3900)}>`), fill(`<meta a="${'x'.repeat(3900)}>`), fill('<title>')]) {
    readPreview(html, new URL('https://example.com'));
    refreshTarget(html);
  }
  assert.ok(performance.now() - start < 2000);
});

test('an IPv4 address is told the way people write it', () => {
  const from = (remoteAddress: string, proxies = 0, forwarded = '') => clientIp({ socket: { remoteAddress }, headers: { 'x-forwarded-for': forwarded } } as never, proxies);
  assert.equal(from('::ffff:10.50.0.10'), '10.50.0.10');
  assert.equal(from('10.50.0.10'), '10.50.0.10');
  assert.equal(from('2001:db8::1'), '2001:db8::1');
  assert.equal(from('::ffff:172.18.0.1', 1, '198.51.100.9, ::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(from('::ffff:172.18.0.1', 1), '172.18.0.1');
});

test('attempts are counted per connection, also over IPv6', () => {
  assert.equal(network('203.0.113.7'), '203.0.113.7');
  assert.equal(network('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(network('2001:db8:1:2:aaaa::1'), network('2001:0DB8:0001:0002:bbbb:cccc:dddd:eeee'));
  assert.notEqual(network('2001:db8:1:2::1'), network('2001:db8:1:3::1'));
  assert.equal(network('2001:db8::1'), '2001:db8:0:0');
  assert.equal(network('::1'), '0:0:0:0');
});

test('callouts from before there were kinds get the kind that their emoji stood for', () => {
  const look = (props?: object) => { const { kind, emoji } = calloutLook(props as Record<string, unknown>); return `${kind} ${emoji}`.trim(); };
  assert.deepEqual([undefined, { icon: '💡' }, { icon: '⚠️' }, { icon: '⚠' }, { icon: '🚨' }, { icon: '🔥' }, { kind: 'warning', icon: '' }, { kind: 'warning', icon: '🔥' }, { kind: 'constructor' }].map(look),
    ['info', 'info', 'warning', 'warning', 'important', 'info 🔥', 'warning', 'warning 🔥', 'info']);
});

test('licenses are found where packages keep them', () => {
  assert.equal(packageOf('/app/node_modules/@tiptap/pm/node_modules/yjs/dist/yjs.mjs'), '/app/node_modules/@tiptap/pm/node_modules/yjs');
  assert.equal(packageOf('/app/node_modules/@tiptap/pm/state/index.js'), '/app/node_modules/@tiptap/pm');
  assert.equal(packageOf('/app/web/src/main.tsx'), null);
  const at = (name: string) => licenseOf(new URL(`../node_modules/${name}`, import.meta.url).pathname);
  assert.match(at('ws').text, /Copyright/);
  // This one only has it at the end of its description.
  assert.match(at('pg-types').text, /^The MIT License[^]*Brian M\. Carlson/);
  // Its notices name what it contains itself.
  assert.match(at('@blocknote/core').text, /Mozilla Public License[^]*Emojibase/);
});

test('the app offers its own source code and license', () => {
  const { url, license, text } = ours();
  assert.match(url, /^https:\/\/.+[^/]$/);
  assert.equal(license, 'AGPL-3.0-only');
  assert.match(text, /^GNU AFFERO GENERAL PUBLIC LICENSE\n +Version 3, 19 November 2007/);
});

test('each project is linked once', () => {
  const page = 'https://github.com/owner/name.js';
  for (const written of ['owner/name.js', 'github:owner/name.js', 'git://github.com/owner/name.js.git', 'git+https://github.com/owner/name.js.git', 'git+ssh://git@github.com/owner/name.js.git', `${page}/tree/main/packages/one#readme`]) assert.equal(projectPage(written), page, written);
  assert.equal(projectPage(undefined), null);
  const one = (name: string, license: string, url = page) => ({ name, license, url, text: '' });
  assert.deepEqual(projectsOf([one('z', 'MIT', 'https://z.example'), one('@name/a', 'MIT'), one('@name/b', 'MIT'), one('@name/c', 'ISC')]), [
    { name: 'name.js', license: 'MIT, ISC', url: page }, { name: 'z', license: 'MIT', url: 'https://z.example' },
  ]);
});

test('text can be read in any color that someone picks', () => {
  const steps = ['00', '40', '80', 'c0', 'ff'];
  const colors = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
  for (const color of colors) {
    for (const [theme, paper, ink] of [['light', '#ffffff', '#1d2624'], ['dark', '#161b1a', '#e4eae8']] as const) {
      const page = pageColors(color, theme);
      for (const [text, behind] of [['--accent', paper], ['--accent', page['--selected']], ['--on-accent', page['--accent']], [ink, page['--selected']], [ink, page['--side']]]) {
        const front = text.startsWith('#') ? text : page[text as keyof typeof page];
        assert.ok(contrast(front, behind.startsWith('#') ? behind : page[behind as keyof typeof page]) >= READABLE, `${color} ${theme}: ${text} on ${behind}`);
      }
    }
    const side = sidebarColors(color);
    for (const [text, behind] of [['--ink', '--side'], ['--ink', '--selected'], ['--ink', '--hover'], ['--soft', '--side'], ['--on-accent', '--accent']] as const) assert.ok(contrast(side[text], side[behind]) >= READABLE, `${color}: ${text} on ${behind} in the sidebar, ${contrast(side[text], side[behind]).toFixed(2)}`);
  }
  // One that is dark enough already stays as it is.
  assert.equal(pageColors('#1f5c56', 'light')['--accent'], '#1f5c56');
  assert.equal(lookCss({ color: null, sidebar: false }), '');
  assert.equal(lookCss({ color: 'red; } body { display: none', sidebar: true }), '');
});

test('a name for a file is never cut through the middle of an emoji', () => {
  for (const title of [`${'a'.repeat(79)}😀 plan`, `${'a'.repeat(78)}😀 plan`, `lost \ud83d half`, '\ud83d']) assert.doesNotThrow(() => encodeURIComponent(fileName(title)), title);
  assert.equal(fileName(`${'a'.repeat(79)}😀`), 'a'.repeat(79));
  assert.equal(fileName('Plan 😀'), 'Plan 😀');
});

test('a slow download does not collect listeners', async () => {
  const slow = new Writable({ highWaterMark: 1, write: (_chunk, _encoding, done) => { setImmediate(done); } });
  const file = new ZipWriter(slow);
  for (let n = 0; n < 30; n++) await file.add(`${n}`, 'x');
  for (const event of ['close', 'error', 'drain']) assert.ok(slow.listenerCount(event) <= 1, `${slow.listenerCount(event)} for ${event}`);
});

test('only days that exist are offered', () => {
  assert.deepEqual(suggestDates('2027-02-29'), []);
  assert.deepEqual(suggestDates('2028-02-29').map((one) => one.date), ['2028-02-29']);
  assert.deepEqual(suggestDates('2027-13-01'), []);
});

test('saving is only worth a word when it takes long', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const told: boolean[] = [];
  const slow = new Slow((now) => told.push(now));
  const wait = (ms: number) => context.mock.timers.tick(ms);
  // Someone types for a minute, and each letter arrives a moment later.
  for (let n = 0; n < 300; n++) { slow.note(false); wait(100); slow.note(true); wait(100); }
  // The next letter is there before the last one has arrived.
  for (let n = 0; n < 300; n++) { slow.note(false); wait(200); slow.note(false, true); }
  slow.note(true);
  assert.deepEqual(told, []);

  // Typing on does not hide that nothing arrives.
  for (let n = 0; n < 29; n++) { slow.note(false); wait(100); }
  assert.deepEqual(told, []);
  wait(100);
  assert.deepEqual(told, [true]);
  // It is over when everything has been there for a moment.
  slow.note(true); wait(900); slow.note(false, true); wait(900); slow.note(true); wait(900);
  assert.deepEqual(told, [true]);
  wait(100);
  assert.deepEqual(told, [true, false]);

  slow.note(false); slow.end(); wait(60_000);
  assert.deepEqual(told, [true, false]);
});

test('the programs in the image come with their licenses and an offer of the source code', () => {
  const list = programs('C:Q1x=\nP:busybox\nV:1.38.0-r9\nL:GPL-2.0-only\no:busybox\nc:670c\nF:bin\n\nP:libgcc\nV:15\nL:GPL-2.0-or-later\no:gcc\nc:2153\n');
  assert.deepEqual(list.map(({ name, origin, commit }) => [name, origin, commit]), [['busybox', 'busybox', '670c'], ['libgcc', 'gcc', '2153']]);
  const text = describe(list, 'me@example.com');
  assert.match(text, /busybox 1\.38\.0-r9 \(GPL-2\.0-only\)\n {2}https:\S+\/670c\/main\/busybox/);
  assert.match(text, /Write to me@example\.com/);
});
