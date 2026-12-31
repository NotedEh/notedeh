import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import { blocksToUpdate, docToBlocks } from '../shared/content.ts';
import { comparePieces, findBlock, joinText, mergeBlocks, mergeValue, type Block } from '../shared/merge.ts';
import { applyBlocks, blocksOf } from '../shared/patch.ts';
import { blocksToText } from '../shared/text.ts';

const styled = (text: string, styles = {}) => [{ type: 'text', text, styles }];
const p = (id: string, text = '', children: Block[] = [], props = {}): Block => ({ id, type: 'paragraph', props: { backgroundColor: 'default', textColor: 'default', textAlignment: 'left', ...props }, content: text ? styled(text) : [], children });
const image = (id: string, url: string, caption = ''): Block => ({ id, type: 'image', props: { url, caption }, content: undefined, children: [] });
const words = (content: unknown) => (content as { text?: string }[]).map((item) => item.text ?? '*').join('');
const lines = (blocks: Block[]): string[] => blocks.flatMap((block) => [`${block.id}:${Array.isArray(block.content) ? words(block.content) : ''}`, ...lines(block.children ?? [])]);
let made = 0;
const merge = (base: Block[], mine: Block[], theirs: Block[]) => mergeBlocks(base, mine, theirs, () => `new${made++}`);

test('different paragraphs come together without a question', () => {
  const base = [p('a', 'One'), p('b', 'Two'), p('c', 'Three')];
  const { blocks, clashes, taken } = merge(base, [p('a', 'One!'), p('b', 'Two'), p('x', 'Mine'), p('c', 'Three')], [p('a', 'One'), p('y', 'Theirs'), p('b', 'Two'), p('c', 'Three?')]);
  assert.deepEqual(lines(blocks), ['a:One!', 'y:Theirs', 'b:Two', 'x:Mine', 'c:Three?']);
  assert.deepEqual(clashes, []);
  assert.deepEqual(taken.sort(), ['a', 'x']);
});

test('the same paragraph takes a person, and until then theirs stays', () => {
  const { blocks, clashes } = merge([p('a', 'We meet on Monday.')], [p('a', 'We meet on Friday.')], [p('a', 'We all meet on Monday.')]);
  assert.deepEqual(lines(blocks), ['a:We all meet on Monday.']);
  assert.equal(clashes.length, 1);
  assert.equal(clashes[0].kind, 'both');
  assert.equal(words(clashes[0].mine!.content), 'We meet on Friday.');
  // The same change on both sides is no question.
  assert.deepEqual(merge([p('a', 'x')], [p('a', 'y')], [p('a', 'y')]).clashes, []);
});

test('words of a paragraph that both changed, for the review', () => {
  const [base, mine, theirs] = ['We meet on Monday in the hall.', 'We meet on Friday in the hall.', 'We all meet on Monday in the big hall.'].map((text) => styled(text));
  assert.equal(words(joinText(base, mine, theirs)), 'We all meet on Friday in the big hall.');
  assert.deepEqual(comparePieces(base, mine, theirs).map((piece) => piece.by), ['nobody', 'theirs', 'nobody', 'mine', 'nobody', 'theirs', 'nobody']);
  const tuesday = styled('We meet on Tuesday in the hall.');
  assert.equal(words(joinText(base, mine, tuesday)), 'We meet on Tuesday in the hall.');
  assert.equal(words(joinText(base, mine, tuesday, ['mine'])), 'We meet on Friday in the hall.');
  assert.equal(words(joinText(base, mine, tuesday, ['both'])), 'We meet on Tuesday Friday in the hall.');
  // Words at the very end have no space after them, and two additions there must not grow together.
  assert.equal(words(joinText(styled('Bring'), styled('Bring pens'), styled('Bring paper'), ['both'])), 'Bring paper pens');
  // Only the look changed on one side, only the words on the other.
  assert.deepEqual(joinText(styled('Very important thing'), [...styled('Very '), ...styled('important', { bold: true }), ...styled(' thing')], styled('Very important things')), [...styled('Very '), ...styled('important ', { bold: true }), ...styled('things')]);
  // Links and mentions are kept whole.
  const link = { type: 'link', href: 'https://example.com', content: styled('the plan') };
  const person = { type: 'person', props: { userId: 'u', name: 'Ann' } };
  assert.deepEqual(joinText([...styled('See '), link], [...styled('See '), link, ...styled(' '), person], [...styled('Please see '), link]), [...styled('Please see '), link, ...styled(' '), person]);
});

test('two clashes with a word between them are one', () => {
  const [base, mine, theirs] = ['We drive along the river.', 'We drive through the mountains, so bring snacks.', 'We drive over the old bridge.'].map((text) => styled(text));
  assert.deepEqual(comparePieces(base, mine, theirs).map((piece) => piece.by), ['nobody', 'clash']);
  assert.equal(words(joinText(base, mine, theirs, ['mine'])), 'We drive through the mountains, so bring snacks.');
  assert.equal(words(joinText(base, mine, theirs, ['theirs'])), 'We drive over the old bridge.');
});

test('what one side deleted and the other changed takes a person', () => {
  const base = [p('a', 'One'), p('b', 'Two', [p('b1', 'Inside')]), p('c', 'Three')];
  const gone = merge(base, [p('a', 'One'), p('b', 'Two', [p('b1', 'Inside and more')]), p('c', 'Three')], [p('a', 'One'), p('c', 'Three')]);
  assert.deepEqual(lines(gone.blocks), ['a:One', 'c:Three']);
  assert.deepEqual(gone.clashes.map(({ kind, id, after }) => [kind, id, after]), [['they-deleted', 'b', 'a']]);
  assert.equal(words(gone.clashes[0].mine!.children![0].content), 'Inside and more');
  const mine = merge(base, [p('a', 'One'), p('c', 'Three')], [p('a', 'One'), p('b', 'Two', [p('b1', 'Changed')]), p('c', 'Three')]);
  assert.deepEqual(lines(mine.blocks), ['a:One', 'b:Two', 'b1:Changed', 'c:Three']);
  assert.deepEqual(mine.clashes.map(({ kind, id }) => [kind, id]), [['i-deleted', 'b']]);
  // Nobody else touched it, so it simply goes, on either side.
  assert.deepEqual(lines(merge(base, [p('a', 'One'), p('c', 'Three')], base).blocks), ['a:One', 'c:Three']);
  assert.deepEqual(lines(merge(base, base, [p('a', 'One'), p('c', 'Three')]).blocks), ['a:One', 'c:Three']);
});

test('a block that someone moved takes along what was written in it', () => {
  const base = [p('a', 'One'), p('b', 'Two'), p('c', 'Three')];
  const { blocks, clashes } = merge(base, [p('a', 'One'), p('b', 'Two'), p('c', 'Three, longer')], [p('c', 'Three'), p('a', 'One', [p('b', 'Two')])]);
  assert.deepEqual(blocks.map((block) => block.id), ['c', 'a']);
  assert.equal(words(blocks[0].content), 'Three, longer');
  assert.deepEqual(clashes, []);
  // The other way around, and into each other, which cannot both happen.
  assert.deepEqual(lines(merge(base, [p('c', 'Three'), p('a', 'One'), p('b', 'Two')], [p('a', 'One'), p('b', 'Two!'), p('c', 'Three')]).blocks), ['c:Three', 'a:One', 'b:Two!']);
  assert.deepEqual(lines(merge([p('a'), p('b')], [p('a', '', [p('b')])], [p('b', '', [p('a')])]).blocks).sort(), ['a:', 'b:']);
});

test('pictures: a new caption goes with a new picture, two new pictures are a question', () => {
  const base = [image('i', '/files/1/a.png', 'Old')];
  assert.deepEqual(merge(base, [image('i', '/files/1/a.png', 'New')], [image('i', '/files/2/b.png', 'Old')]).blocks[0].props, { url: '/files/2/b.png', caption: 'New' });
  assert.equal(merge(base, [image('i', '/files/3/c.png', 'Old')], [image('i', '/files/2/b.png', 'Old')]).clashes.length, 1);
});

test('a heading made from a paragraph keeps the words that someone else changed', () => {
  const heading: Block = { ...p('a', 'Plan'), type: 'heading', props: { backgroundColor: 'default', textColor: 'default', textAlignment: 'left', level: 2 } };
  const { blocks, clashes } = merge([p('a', 'Plan')], [p('a', 'The plan')], [heading]);
  assert.deepEqual([blocks[0].type, blocks[0].props!.level, words(blocks[0].content), clashes.length], ['heading', 2, 'The plan', 0]);
});

test('two people who both start on the empty last line both keep their paragraph', () => {
  const { blocks, clashes } = merge([p('a', 'One'), p('z')], [p('a', 'One'), p('z', 'Mine')], [p('a', 'One'), p('z', 'Theirs')]);
  assert.deepEqual(blocks.map((block) => words(block.content)), ['One', 'Theirs', 'Mine']);
  assert.deepEqual(clashes, []);
  // The same on a page that was empty, where each side has an empty line of its own.
  assert.deepEqual(merge([], [p('q', 'Mine')], [p('r')]).blocks.map((block) => block.id), ['q']);
  assert.deepEqual(merge([], [p('q')], [p('r', 'Theirs')]).blocks.map((block) => block.id), ['r']);
});

test('tables: rows and cells of both come together, one cell with two answers is a question', () => {
  const table = (...rows: string[][]): Block => ({ id: 't', type: 'table', props: {}, children: [], content: { type: 'tableContent', columnWidths: rows[0].map(() => undefined), rows: rows.map((cells) => ({ cells: cells.map((text) => ({ type: 'tableCell', props: { colspan: 1, rowspan: 1 }, content: styled(text) })) })) } });
  const cellsOf = (block: Block) => (block.content as { rows: { cells: { content: unknown }[] }[] }).rows.map((row) => row.cells.map((cell) => words(cell.content)));
  const base = [table(['a', 'b'], ['c', 'd'])];
  assert.deepEqual(cellsOf(merge(base, [table(['a', 'B'], ['c', 'd'])], [table(['A', 'b'], ['c', 'd'], ['e', 'f'])]).blocks[0]), [['A', 'B'], ['c', 'd'], ['e', 'f']]);
  assert.equal(merge(base, [table(['a', 'x'], ['c', 'd'])], [table(['a', 'y'], ['c', 'd'])]).clashes.length, 1);
  assert.equal(merge(base, [table(['a', 'b', '1'], ['c', 'd', '2'])], [table(['a', 'b'], ['c', 'd'], ['e', 'f'])]).clashes.length, 1);
});

test('columns that lost their neighbour become normal text', () => {
  const columns = (...ids: string[]): Block => ({ id: 'cs', type: 'columns', props: {}, children: ids.map((id) => ({ id, type: 'column', props: { width: 1 }, children: [p(`${id}p`, id)] })) });
  const { blocks } = merge([columns('l', 'm', 'r')], [columns('l', 'm')], [columns('m', 'r')]);
  assert.deepEqual(lines(blocks), ['mp:m']);
});

test('cells', () => {
  assert.deepEqual(mergeValue('text', 'a', 'b', 'a'), { value: 'b' });
  assert.deepEqual(mergeValue('text', 'a', 'a', null), { value: null });
  assert.equal(mergeValue('text', 'a', 'b', 'c'), null);
  assert.equal(mergeValue('number', 1, null, 2), null);
  assert.deepEqual(mergeValue('multiselect', ['x', 'y'], ['x', 'z'], ['x', 'y', 'w']), { value: ['x', 'w', 'z'] });
  assert.deepEqual(mergeValue('person', ['x'], null, ['x']), { value: null });
  assert.deepEqual(mergeValue('file', null, [{ url: '/files/1/a', name: 'a' }], [{ url: '/files/2/b', name: 'b' }]), { value: [{ url: '/files/2/b', name: 'b' }, { url: '/files/1/a', name: 'a' }] });
});

/** The same numbers each time, so that a failure can be looked at. */
function dice(seed: number) { return (sides: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * sides); }; }

test('hundreds of random edits: nothing written is ever lost, and the live page says the same', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const roll = dice(seed * 7919);
    let next = 0;
    const word = (who: string) => `${who}${seed}x${next++}`;
    const line = (who: string, id: string): Block => (roll(6) === 0 ? { ...p(id, `${word(who)} ${word(who)}`), type: 'bulletListItem' } : p(id, Array.from({ length: 1 + roll(5) }, () => word(who)).join(' ')));
    const base: Block[] = Array.from({ length: 2 + roll(6) }, (_, i) => ({ ...line('b', `b${i}`), children: roll(3) === 0 ? [line('b', `b${i}c`)] : [] }));
    const written = { m: [] as string[], t: [] as string[] };
    const edit = (who: 'm' | 't') => {
      const blocks = structuredClone(base);
      const lists = () => { const all: Block[][] = [blocks]; const walk = (list: Block[]) => list.forEach((block) => { all.push(block.children!); walk(block.children!); }); walk(blocks); return all.filter((list) => list.length > 0); };
      const gone = new Set<string>();
      for (let i = 1 + roll(5); i > 0; i--) {
        const all = lists();
        if (all.length === 0) break;
        const list = all[roll(all.length)];
        const at = roll(list.length);
        const kind = roll(5);
        if (kind === 0) list.splice(at, 0, line(who, `${who}${i}`));
        else if (kind === 1) { const [out] = list.splice(at, 1); gone.add(out.id); } else if (kind === 2) {
          const [out] = list.splice(at, 1);
          const others = lists();
          const to = others.length > 0 ? others[roll(others.length)] : blocks;
          to.splice(roll(to.length + 1), 0, out);
        } else {
          const text = words(list[at].content).split(' ');
          text.splice(roll(text.length), roll(2), word(who));
          list[at] = { ...list[at], content: styled(text.join(' ')) };
        }
      }
      written[who] = words(lists().flat().flatMap((block) => [...(block.content as []), { text: ' ' }])).split(' ').filter((one) => one.startsWith(`${who}${seed}x`));
      return blocks;
    };
    const [mine, theirs] = [edit('m'), edit('t')];
    const { blocks, clashes } = merge(base, mine, theirs);
    const flat = (list: Block[]): Block[] => list.flatMap((block) => [block, ...flat(block.children ?? [])]);
    const ids = flat(blocks).map((block) => block.id);
    assert.equal(new Set(ids).size, ids.length, `seed ${seed}: a block is there twice`);
    const said = JSON.stringify(blocks);
    const asked = JSON.stringify(clashes);
    for (const one of written.t) assert.ok(new RegExp(`\\b${one}\\b`).test(said), `seed ${seed}: ${one} of the others is lost`);
    for (const one of written.m) assert.ok(new RegExp(`\\b${one}\\b`).test(said + asked), `seed ${seed}: ${one} of mine is lost`);
    assert.deepEqual(lines(merge(base, mine, base).blocks), lines(mine), `seed ${seed}: only one side changed something`);
    assert.deepEqual(lines(merge(base, base, theirs).blocks), lines(theirs));
    assert.deepEqual(merge(base, mine, mine).clashes, []);

    if (seed > 120) continue;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, blocksToUpdate(theirs.length > 0 ? theirs : base));
    applyBlocks(doc, blocks);
    assert.deepEqual(lines(docToBlocks(doc) as Block[]).filter((one) => !one.endsWith(':')), lines(blocks).filter((one) => !one.endsWith(':')), `seed ${seed}: the live page differs`);
  }
});

test('changing a live page leaves alone what stays, also while someone types', () => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, blocksToUpdate([p('a', 'One'), p('b', 'Two 😀 words'), p('c', 'Three')]));
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  const before = Y.encodeStateVector(doc);
  const now = blocksOf(doc);
  applyBlocks(doc, [now[0], { ...findBlock(now, 'b')!, content: [...styled('Two 😁 '), ...styled('new', { bold: true }), ...styled(' words')] }, now[2]]);
  // Someone types in the first and the third line at the same moment.
  applyBlocks(other, [{ ...now[0], content: styled('One and only') }, now[1], { ...now[2], content: styled('Three!') }]);
  const [change, change2] = [Y.encodeStateAsUpdate(doc, before), Y.encodeStateAsUpdate(other, before)];
  assert.ok(change.length < 300, `a small change stays small (${change.length} bytes)`);
  Y.applyUpdate(doc, change2);
  Y.applyUpdate(other, change);
  assert.deepEqual(blocksOf(doc), blocksOf(other));
  assert.equal(blocksToText(blocksOf(doc)), 'One and only\nTwo 😁 new words\nThree!');
});
