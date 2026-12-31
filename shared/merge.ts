// Puts together what two sides changed since they last had the same thing. Used after someone worked offline. Whatever only one side
// changed is taken over. What both changed differently is not decided here, but handed back as a clash for a person to look at.
import type { StoredFile, Value } from './database.ts';

export type Block = { id: string; type: string; props?: Record<string, unknown>; content?: unknown; children?: Block[] };

/** The same text for the same thing, whatever order its parts were written in. */
export function same(a: unknown, b: unknown): boolean { return a === b || print(a) === print(b); }
const print = (value: unknown): string => JSON.stringify(value, (_key, part) => (
  part && typeof part === 'object' && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).filter(([, inner]) => inner !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))) : part
)) ?? '';

// --- Lists ---

/** For each item of `a`, where it is in `b`, or -1. The longest run of items that both have in the same order. */
export function align(a: string[], b: string[]): number[] {
  const found = new Array<number>(a.length).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) { found[start] = start; start++; }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) found[--endA] = --endB;
  const rows = endA - start;
  const width = endB - start;
  // Two texts that have next to nothing in common would take long to compare, and nobody would read the result.
  if (rows === 0 || width === 0 || rows * width > 16_000_000) return found;
  const best = Array.from({ length: rows + 1 }, () => new Uint32Array(width + 1));
  for (let i = rows - 1; i >= 0; i--) for (let j = width - 1; j >= 0; j--) best[i][j] = a[start + i] === b[start + j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  for (let i = 0, j = 0; i < rows && j < width;) {
    if (a[start + i] === b[start + j]) { found[start + i] = start + j; i++; j++; } else if (best[i + 1][j] >= best[i][j + 1]) i++; else j++;
  }
  return found;
}

/** A part that nobody changed, or one that at least one side did. */
type Chunk<T> = { stable: true; base: T; mine: T; theirs: T } | { stable: false; base: T[]; mine: T[]; theirs: T[] };
function chunks<T>(base: T[], mine: T[], theirs: T[], key: (item: T) => string): Chunk<T>[] {
  const keys = base.map(key);
  const inMine = align(keys, mine.map(key));
  const inTheirs = align(keys, theirs.map(key));
  const list: Chunk<T>[] = [];
  let [b, m, t] = [0, 0, 0];
  const upTo = (nextB: number, nextM: number, nextT: number) => {
    if (nextB > b || nextM > m || nextT > t) list.push({ stable: false, base: base.slice(b, nextB), mine: mine.slice(m, nextM), theirs: theirs.slice(t, nextT) });
  };
  for (let i = 0; i < base.length; i++) {
    if (inMine[i] === -1 || inTheirs[i] === -1) continue;
    upTo(i, inMine[i], inTheirs[i]);
    list.push({ stable: true, base: base[i], mine: mine[inMine[i]], theirs: theirs[inTheirs[i]] });
    [b, m, t] = [i + 1, inMine[i] + 1, inTheirs[i] + 1];
  }
  upTo(base.length, mine.length, theirs.length);
  return list;
}

// --- Words ---

/** One word with the space after it, or one thing inside the text, such as a mention. */
type Word = { text: string; item: Inline };
type Inline = { type: string; text?: string; styles?: Record<string, unknown>; href?: string; content?: unknown; props?: unknown };

function wordsOf(content: unknown): Word[] {
  const items: Inline[] = typeof content === 'string' ? [{ type: 'text', text: content, styles: {} }] : Array.isArray(content) ? (content as Inline[]) : [];
  return items.flatMap((item): Word[] => {
    if (item.type === 'link') return wordsOf(item.content).map((word) => ({ text: word.text, item: { type: 'link', href: item.href, content: [word.item] } }));
    if (item.type !== 'text') return [{ text: '', item }];
    return (item.text?.match(/\s*\S+\s*|\s+/g) ?? []).map((text) => ({ text, item: { ...item, text } }));
  });
}
const keyOf = ({ text, item }: Word) => print(text ? { word: text.trim(), as: item.type === 'link' ? { href: item.href, styles: (item.content as Inline[])[0]?.styles } : item.styles } : item);

/** Words as the editor has them, with neighbours that look alike joined up. */
function toContent(words: Word[]): Inline[] {
  const joined: Inline[] = [];
  for (const { item } of words) {
    const last = joined.at(-1);
    if (last && last.type === 'text' && item.type === 'text' && same(last.styles, item.styles)) last.text += item.text ?? '';
    else if (last && last.type === 'link' && item.type === 'link' && last.href === item.href) last.content = toContent([...wordsOf(last.content), ...wordsOf(item.content)]);
    else joined.push({ ...item });
  }
  return joined;
}
const spaced = (words: Word[], next: Word | undefined): Word[] => {
  // Words from two places can end up next to each other without a space in between.
  const last = words.at(-1);
  if (!last?.text || !next?.text || /\s$/.test(last.text) || /^\s/.test(next.text)) return words;
  const wider = (item: Inline): Inline => (item.type === 'link' ? { ...item, content: (item.content as Inline[]).map(wider) } : { ...item, text: `${item.text} ` });
  return [...words.slice(0, -1), { text: `${last.text} `, item: wider(last.item) }];
};

/** A piece of a text that two sides changed. `gone` is what that side took out. A clash is left to whoever reads it. */
export type Piece = { by: 'nobody' | 'mine' | 'theirs' | 'both'; text: Inline[]; gone: Inline[] } | { by: 'clash'; base: Inline[]; mine: Inline[]; theirs: Inline[] };
export type Pick = 'mine' | 'theirs' | 'both';

type RawPiece = { by: 'nobody' | 'mine' | 'theirs' | 'both'; words: Word[]; gone: Word[] } | { by: 'clash'; base: Word[]; mine: Word[]; theirs: Word[] };
function compare(base: unknown, mine: unknown, theirs: unknown): RawPiece[] {
  const list: RawPiece[] = [];
  for (const chunk of chunks(wordsOf(base), wordsOf(mine), wordsOf(theirs), keyOf)) {
    if (chunk.stable) {
      const word = chunk.mine.text === chunk.base.text ? chunk.theirs : chunk.mine;
      const last = list.at(-1);
      if (last?.by === 'nobody') last.words.push(word); else list.push({ by: 'nobody', words: [word], gone: [] });
      continue;
    }
    // Word for word where that is possible, so that two changes next to each other are not one big clash.
    const pairs = chunk.mine.length === chunk.base.length && chunk.theirs.length === chunk.base.length
      ? chunk.base.map((word, at) => ({ base: [word], mine: [chunk.mine[at]], theirs: [chunk.theirs[at]] })) : [chunk];
    for (const { base, mine, theirs } of pairs) {
      const [b, m, t] = [base, mine, theirs].map((words) => words.map(keyOf).join('\n'));
      const by = m === t ? (m === b ? 'nobody' : 'both') : m === b ? 'theirs' : t === b ? 'mine' : 'clash';
      const last = list.at(-1);
      if (by === 'clash') {
        if (last?.by === 'clash') { last.base.push(...base); last.mine.push(...mine); last.theirs.push(...theirs); } else list.push({ by, base: [...base], mine: [...mine], theirs: [...theirs] });
        continue;
      }
      const [words, gone] = [by === 'mine' ? mine : theirs, by === 'nobody' ? [] : base];
      if (last?.by === by) { last.words.push(...words); last.gone.push(...gone); } else list.push({ by, words: [...words], gone: [...gone] });
    }
  }
  // With only a word or two that stayed between them, two clashes are one: "through the mountains" or "over the bridge".
  return list.reduce<RawPiece[]>((joined, piece) => {
    const [first, between] = [joined.at(-2), joined.at(-1)];
    if (piece.by === 'clash' && between?.by === 'nobody' && between.words.length <= 2 && first?.by === 'clash') {
      joined.pop();
      for (const side of ['base', 'mine', 'theirs'] as const) first[side].push(...between.words, ...piece[side]);
    } else joined.push(piece);
    return joined;
  }, []);
}

/** Compares three versions of a line of text word by word, for someone to read. */
export const comparePieces = (base: unknown, mine: unknown, theirs: unknown): Piece[] => compare(base, mine, theirs).map((piece) => (
  piece.by === 'clash' ? { by: 'clash', base: toContent(piece.base), mine: toContent(piece.mine), theirs: toContent(piece.theirs) } : { by: piece.by, text: toContent(piece.words), gone: toContent(piece.gone) }
));

/** The text that comes out of it. `picks` says for each clash, in order, whose words to take. */
export function joinText(base: unknown, mine: unknown, theirs: unknown, picks: Pick[] = []): Inline[] {
  let clash = 0;
  let words: Word[] = [];
  const add = (more: Word[]) => { words = [...spaced(words, more[0]), ...more]; };
  for (const piece of compare(base, mine, theirs)) {
    if (piece.by !== 'clash') { add(piece.words); continue; }
    const pick = picks[clash++] ?? 'theirs';
    if (pick !== 'mine') add(piece.theirs);
    if (pick !== 'theirs') add(piece.mine);
  }
  return toContent(words);
}

/** Whether this is a line of text that can be compared word by word. */
export const isText = (content: unknown): boolean => typeof content === 'string' || Array.isArray(content);

// --- Blocks ---

export type Clash = {
  /** Both changed it, or one side changed what the other deleted. */
  kind: 'both' | 'they-deleted' | 'i-deleted';
  id: string;
  base: Block | null; mine: Block | null; theirs: Block | null;
  /** The block it comes after, for when it is put back. Null for the first. */
  after: string | null;
};
export type Merged = {
  blocks: Block[]; clashes: Clash[];
  /** Blocks that only one side changed: which of them came from here, and how many from here were deleted. */
  taken: string[]; removed: number;
};

type Node = { own: Omit<Block, 'children'>; parent: string | null; children: string[] };
type Tree = { nodes: Map<string, Node>; top: string[] };
function treeOf(blocks: Block[]): Tree {
  const tree: Tree = { nodes: new Map(), top: [] };
  const add = (list: Block[], parent: string | null): string[] => list.map(({ children, ...own }) => {
    const node: Node = { own, parent, children: [] };
    tree.nodes.set(own.id, node);
    node.children = add(children ?? [], own.id);
    return own.id;
  });
  tree.top = add(blocks, null);
  return tree;
}
const listIn = (tree: Tree, parent: string | null) => (parent === null ? tree.top : tree.nodes.get(parent)!.children);
const toBlocks = (tree: Tree, ids = tree.top): Block[] => ids.map((id) => { const { own, children } = tree.nodes.get(id)!; return { ...own, children: toBlocks(tree, children) }; });

/** Blocks that one side put somewhere else: in another block, or in another order. */
function movedIn(base: Tree, now: Tree): Set<string> {
  const moved = new Set<string>();
  const byParent = new Map<string | null, string[]>();
  for (const [id, { parent }] of now.nodes) {
    const before = base.nodes.get(id);
    if (!before) continue;
    if (before.parent !== parent) moved.add(id); else byParent.set(parent, []);
  }
  for (const parent of byParent.keys()) {
    const stayed = (list: string[], other: Tree) => list.filter((id) => other.nodes.get(id)?.parent === parent);
    const now_ = stayed(listIn(now, parent), base);
    align(now_, stayed(listIn(base, parent), now)).forEach((at, index) => { if (at === -1) moved.add(now_[index]); });
  }
  return moved;
}

type Three<T> = { base: T; mine: T; theirs: T };
/** What only one side changed, or null when both did. */
function either<T>({ base, mine, theirs }: Three<T>): { value: T } | null {
  if (same(mine, theirs) || same(mine, base)) return { value: theirs };
  return same(theirs, base) ? { value: mine } : null;
}

type Table = { type: 'tableContent'; rows: { cells: unknown[] }[]; columnWidths?: unknown };
const isTable = (content: unknown): content is Table => typeof content === 'object' && content !== null && (content as Table).type === 'tableContent' && Array.isArray((content as Table).rows);
/** Rows and cells that only one side changed come together. */
function mergeTables({ base, mine, theirs }: Three<Table>): Table | null {
  const rows: Table['rows'] = [];
  for (const chunk of chunks(base.rows, mine.rows, theirs.rows, print)) {
    if (chunk.stable) { rows.push(chunk.theirs); continue; }
    const whole = either(chunk);
    if (whole) { rows.push(...whole.value); continue; }
    if (chunk.mine.length !== chunk.base.length || chunk.theirs.length !== chunk.base.length) return null;
    for (const [index, row] of chunk.base.entries()) {
      const [mineRow, theirRow] = [chunk.mine[index], chunk.theirs[index]];
      if (mineRow.cells.length !== row.cells.length || theirRow.cells.length !== row.cells.length) return null;
      const cells = row.cells.map((cell, at) => either({ base: cell, mine: mineRow.cells[at], theirs: theirRow.cells[at] }));
      if (cells.some((cell) => cell === null)) return null;
      rows.push({ ...theirRow, cells: cells.map((cell) => cell!.value) });
    }
  }
  const rest = (table: Table) => ({ ...table, rows: [] });
  const around = either({ base: rest(base), mine: rest(mine), theirs: rest(theirs) });
  // One side added a column and the other a row, which leaves a table with holes.
  const width = ({ cells }: Table['rows'][number]) => cells.reduce((sum: number, cell) => sum + ((cell as { props?: { colspan?: number } })?.props?.colspan ?? 1), 0);
  const spans = rows.some((row) => row.cells.some((cell) => ((cell as { props?: { rowspan?: number } })?.props?.rowspan ?? 1) > 1));
  if (!around || (!spans && new Set(rows.map(width)).size > 1)) return null;
  return { ...around.value, rows };
}

/** Puts together what is in one block, or says that it takes a person. */
function mergeOwn({ base, mine, theirs }: Three<Node['own']>): Node['own'] | null {
  const whole = either({ base, mine, theirs });
  if (whole) return whole.value;
  const type = either({ base: base.type, mine: mine.type, theirs: theirs.type });
  if (!type) return null;
  const kind = (content: unknown) => (isText(content) ? 'text' : isTable(content) ? 'table' : 'none');
  const shape = type.value === mine.type ? mine : theirs;
  const props: Record<string, unknown> = {};
  for (const name of new Set([...Object.keys(theirs.props ?? {}), ...Object.keys(mine.props ?? {})])) {
    const prop = either({ base: base.props?.[name], mine: mine.props?.[name], theirs: theirs.props?.[name] });
    // A block that became another kind has other settings, and the ones of the old kind mean nothing in it.
    if (mine.type !== theirs.type && !(name in (shape.props ?? {}))) continue;
    if (mine.type !== theirs.type && (!(name in (mine.props ?? {})) || !(name in (theirs.props ?? {})))) { props[name] = shape.props![name]; continue; }
    if (!prop) return null;
    if (prop.value !== undefined) props[name] = prop.value;
  }
  let content = either({ base: base.content, mine: mine.content, theirs: theirs.content })?.value;
  if (content === undefined && !same(mine.content, theirs.content)) {
    if (!isTable(base.content) || !isTable(mine.content) || !isTable(theirs.content)) return null;
    const table = mergeTables({ base: base.content, mine: mine.content, theirs: theirs.content });
    if (!table) return null;
    content = table;
  }
  if (kind(content) !== kind(shape.content)) return null;
  return { ...shape, type: type.value, props, content };
}

const isBlank = (own: Node['own'] | undefined) => !own || (own.type === 'paragraph' && (own.content === undefined || (Array.isArray(own.content) && own.content.length === 0)));
/** A page that nobody wrote on yet has one empty line, and each side can have made its own. */
const unlessEmpty = (blocks: Block[], other: Block[]) => (blocks.length === 1 && isBlank(blocks[0]) && !blocks[0].children?.length && !other.some((block) => block.id === blocks[0].id) ? [] : blocks);

/** Three versions of a page: `base` is what both sides started from. */
export function mergeBlocks(base: Block[], mine: Block[], theirs: Block[], newId: (id: string) => string = (id) => `${id}-2`): Merged {
  const [b, m, t] = [treeOf(base), treeOf(unlessEmpty(mine, theirs)), treeOf(unlessEmpty(theirs, mine))];
  const clashes: Clash[] = [];
  const taken = new Set<string>();
  let removed = 0;
  const result = treeOf(toBlocks(t));
  const block = (tree: Tree, id: string): Block | null => (tree.nodes.has(id) ? toBlocks(tree, [id])[0] : null);
  /** The closest block before this one that is still there, in the same place. */
  const before = (tree: Tree, id: string): string | null => {
    const { parent } = tree.nodes.get(id)!;
    const list = listIn(tree, parent);
    return list.slice(0, list.indexOf(id)).findLast((other) => result.nodes.get(other)?.parent === parent) ?? null;
  };
  const insert = (id: string, parent: string | null, after: string | null) => {
    const list = listIn(result, parent);
    list.splice(after === null ? 0 : list.indexOf(after) + 1, 0, id);
  };
  const isInside = (id: string | null, outer: string) => { for (let at = id; at !== null; at = result.nodes.get(at)?.parent ?? null) if (at === outer) return true; return false; };

  // What is in each block that both sides still have.
  const beside: { after: string; own: Node['own'] }[] = [];
  for (const [id, node] of m.nodes) {
    const there = result.nodes.get(id);
    if (!there) continue;
    const was = b.nodes.get(id);
    if (same(node.own, there.own)) continue;
    // Both wrote on the same empty line. That is two new paragraphs.
    if (isBlank(was?.own) && isText(node.own.content) && isText(there.own.content) && !isBlank(node.own) && !isBlank(there.own)) {
      // Always the same id, so that putting them together again after a broken connection does not add it twice.
      const own = { ...node.own, id: newId(id) };
      if (!result.nodes.has(own.id)) beside.push({ after: id, own });
      continue;
    }
    const merged = mergeOwn({ base: was?.own ?? { id, type: '' }, mine: node.own, theirs: there.own });
    if (!merged) clashes.push({ kind: 'both', id, base: block(b, id), mine: block(m, id), theirs: block(t, id), after: null });
    else { if (!same(merged, there.own)) taken.add(id); there.own = merged; }
  }

  // Where the blocks are, and the new ones. In the order of the page, so that a block is there before what is inside it.
  const [movedHere, movedThere] = [movedIn(b, m), movedIn(b, t)];
  for (const [id, node] of m.nodes) {
    if (node.parent !== null && !result.nodes.has(node.parent)) continue; // shown as a whole further down
    if (!b.nodes.has(id) && !result.nodes.has(id)) {
      result.nodes.set(id, { own: node.own, parent: node.parent, children: [] });
      insert(id, node.parent, before(m, id));
      taken.add(id);
    } else if (result.nodes.has(id) && movedHere.has(id) && !movedThere.has(id) && !isInside(node.parent, id)) {
      const now = result.nodes.get(id)!;
      const list = listIn(result, now.parent);
      list.splice(list.indexOf(id), 1);
      now.parent = node.parent;
      insert(id, node.parent, before(m, id));
      taken.add(id);
    }
  }
  for (const { after, own } of beside) {
    const { parent } = result.nodes.get(after)!;
    result.nodes.set(own.id, { own, parent, children: [] });
    insert(own.id, parent, after);
    taken.add(own.id);
  }

  // What I deleted goes, unless someone changed it since, or put something in it.
  const untouched = (id: string): boolean => { const node = result.nodes.get(id)!; return !m.nodes.has(id) && b.nodes.has(id) && same(node.own, b.nodes.get(id)!.own) && node.children.every(untouched); };
  for (const id of [...t.nodes.keys()]) {
    const node = result.nodes.get(id);
    if (!node || m.nodes.has(id) || !b.nodes.has(id)) continue;
    if (node.parent !== null && !m.nodes.has(node.parent) && b.nodes.has(node.parent)) continue; // goes or stays with what is around it
    if (!untouched(id)) { clashes.push({ kind: 'i-deleted', id, base: block(b, id), mine: null, theirs: block(result, id), after: null }); continue; }
    const drop = (one: string) => { removed++; result.nodes.get(one)!.children.forEach(drop); result.nodes.delete(one); };
    const list = listIn(result, node.parent);
    list.splice(list.indexOf(id), 1);
    drop(id);
  }

  // What they deleted stays deleted. Whoever changed it meanwhile gets to say whether it comes back.
  const own = (tree: Tree, id: string): Block => { const node = tree.nodes.get(id)!; return { ...node.own, children: node.children.filter((child) => !t.nodes.has(child)).map((child) => own(tree, child)) }; };
  for (const [id, node] of m.nodes) {
    if (t.nodes.has(id) || !b.nodes.has(id) || (node.parent !== null && !t.nodes.has(node.parent) && !result.nodes.has(node.parent))) continue;
    if (!same(own(m, id), own(b, id))) clashes.push({ kind: 'they-deleted', id, base: block(b, id), mine: own(m, id), theirs: null, after: before(m, id) });
  }
  return { blocks: tidy(toBlocks(result)), clashes, taken: [...taken], removed };
}

/** Columns and tabs only make sense with something to put next to each other. */
export function tidy(blocks: Block[], inside = ''): Block[] {
  return blocks.flatMap((block): Block[] => {
    const children = tidy(block.children ?? [], block.type);
    if (block.type === 'columns' && children.length < 2) return children.flatMap((column) => column.children ?? []);
    if (block.type === 'tabs' && children.length === 0) return [];
    if ((block.type === 'column' && inside !== 'columns') || (block.type === 'tab' && inside !== 'tabs')) return children;
    return [{ ...block, children }];
  });
}

/** Finds a block, wherever it is on the page. */
export function findBlock(blocks: Block[], id: string): Block | null {
  for (const block of blocks) { const found = block.id === id ? block : findBlock(block.children ?? [], id); if (found) return found; }
  return null;
}
/** Puts other blocks in the place of one. None deletes it. */
export const replaceBlock = (blocks: Block[], id: string, by: Block[]): Block[] => blocks.flatMap((block) => (block.id === id ? by : [{ ...block, children: replaceBlock(block.children ?? [], id, by) }]));
/** Puts a block after another one, or at the end when that one is gone too. Null puts it first. */
export function insertAfter(blocks: Block[], after: string | null, block: Block): Block[] {
  if (after === null) return [block, ...blocks];
  const other = findBlock(blocks, after);
  return other ? replaceBlock(blocks, after, [other, block]) : [...blocks, block];
}

// --- Cells ---

/** Puts together what two sides did to one cell. Null means that it takes a person. Lists of people, tags, pages and files come together. */
export function mergeValue(type: string, base: Value | null, mine: Value | null, theirs: Value | null): { value: Value | null } | null {
  const whole = either({ base, mine, theirs });
  if (whole) return whole;
  if (!['multiselect', 'person', 'reference', 'file'].includes(type)) return null;
  const key = (item: string | StoredFile) => (typeof item === 'string' ? item : item.url);
  const list = (value: Value | null) => (Array.isArray(value) ? value : []) as (string | StoredFile)[];
  const [was, here] = [base, mine].map((value) => new Set(list(value).map(key)));
  const left = list(theirs).filter((item) => here.has(key(item)) || !was.has(key(item)));
  const known = new Set(left.map(key));
  const value = [...left, ...list(mine).filter((item) => !was.has(key(item)) && !known.has(key(item)))];
  return { value: value.length > 0 ? value as Value : null };
}

/** The block that comes out of a clash once someone decided on its text. Settings that only one side changed are taken over, and otherwise it looks as it does on the page. */
export function withText(clash: Clash, now: Block, content: unknown): Block {
  const base = clash.base ?? { id: now.id, type: '' };
  const mine = clash.mine ?? now;
  const own = ({ children: _, ...block }: Block) => ({ ...block, content });
  const merged = isText(mine.content) && isText(now.content) ? mergeOwn({ base: own(base), mine: own(mine), theirs: own(now) }) : null;
  return { ...(merged ?? { ...now, content }), id: now.id, children: now.children ?? [] };
}

/** The blocks around one on the page, for reading it in its place. */
export function around(blocks: Block[], id: string, many = 2): { before: Block[]; after: Block[] } | null {
  const at = blocks.findIndex((block) => block.id === id);
  if (at !== -1) return { before: blocks.slice(Math.max(0, at - many), at), after: blocks.slice(at + 1, at + 1 + many) };
  for (const block of blocks) { const found = around(block.children ?? [], id, many); if (found) return found; }
  return null;
}
