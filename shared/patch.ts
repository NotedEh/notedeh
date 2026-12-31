// Changes a live page into other content with as little as possible, so that cursors, comments and what others are typing stay where they are.
import * as Y from 'yjs';
import type { Block } from './merge.ts';
import { blocksToUpdate, docToBlocks } from './content.ts';
import { FRAGMENT } from './schema.ts';

type Child = Y.XmlElement | Y.XmlText;
type Parent = Y.XmlFragment | Y.XmlElement;
const childrenOf = (parent: Parent) => parent.toArray() as Child[];
const idOf = (child: Child) => (child instanceof Y.XmlElement ? child.getAttribute('id') : undefined);
/** Blocks are known by their id, everything else by its kind. */
const alike = (a: Child, b: Child) => (a instanceof Y.XmlText || b instanceof Y.XmlText ? a instanceof Y.XmlText && b instanceof Y.XmlText : a.nodeName === b.nodeName && idOf(a) === idOf(b));
const print = (child: Child): string => (child instanceof Y.XmlText ? JSON.stringify(child.toDelta()) : JSON.stringify([child.nodeName, Object.entries(child.getAttributes()).sort(), childrenOf(child).map(print)]));

type Letter = { insert: unknown; attributes?: Record<string, unknown> };
/** One entry for each letter, the way Yjs counts them. */
const lettersOf = (text: Y.XmlText): Letter[] => (text.toDelta() as Letter[]).flatMap(({ insert, attributes = {} }) => (typeof insert === 'string' ? insert.split('').map((letter) => ({ insert: letter, attributes })) : [{ insert, attributes }]));

function syncText(now: Y.XmlText, wanted: Y.XmlText): void {
  const [a, b] = [lettersOf(now), lettersOf(wanted)];
  const [keysA, keysB] = [a, b].map((list) => list.map((letter) => JSON.stringify(letter)));
  let start = 0;
  while (start < keysA.length && start < keysB.length && keysA[start] === keysB[start]) start++;
  let end = 0;
  while (end < keysA.length - start && end < keysB.length - start && keysA[keysA.length - 1 - end] === keysB[keysB.length - 1 - end]) end++;
  // Half of an emoji is not a letter.
  const halves = (index: number) => typeof b[index]?.insert === 'string' && /^[\udc00-\udfff]/.test(b[index].insert) || typeof a[index]?.insert === 'string' && /^[\udc00-\udfff]/.test(a[index].insert as string);
  while (start > 0 && halves(start)) start--;
  while (end > 0 && (/^[\udc00-\udfff]/.test(String(a[a.length - end]?.insert)) || /^[\udc00-\udfff]/.test(String(b[b.length - end]?.insert)))) end--;
  if (a.length - start - end > 0) now.delete(start, a.length - start - end);
  let at = start;
  let run: { text: string; attributes: Record<string, unknown> } | null = null;
  const flush = () => { if (run) { now.insert(at, run.text, run.attributes); at += run.text.length; run = null; } };
  // Left out, an attribute would be taken over from the letter before, so those that end are named.
  const names = new Set([...a, ...b].flatMap((letter) => Object.keys(letter.attributes ?? {})));
  for (const { insert, attributes = {} } of b.slice(start, b.length - end)) {
    const full = Object.fromEntries([...names].map((name) => [name, attributes[name] ?? null]));
    if (typeof insert !== 'string') { flush(); now.insertEmbed(at++, insert as object, full); continue; }
    const open = run as { text: string; attributes: Record<string, unknown> } | null;
    if (open && JSON.stringify(open.attributes) === JSON.stringify(full)) open.text += insert; else { flush(); run = { text: insert, attributes: full }; }
  }
  flush();
}

function syncElement(now: Y.XmlElement, wanted: Y.XmlElement): void {
  const [have, want] = [now.getAttributes(), wanted.getAttributes()] as Record<string, unknown>[];
  for (const name of Object.keys(have)) if (!(name in want)) now.removeAttribute(name);
  for (const [name, value] of Object.entries(want)) if (JSON.stringify(have[name]) !== JSON.stringify(value)) now.setAttribute(name, value as string);
  syncChildren(now, wanted);
}

function syncChildren(now: Parent, wanted: Parent): void {
  const want = childrenOf(wanted);
  // What stays keeps its order. Something that moved is made again in its new place, because Yjs cannot move anything.
  let index = 0;
  for (const next of want) {
    const rest = childrenOf(now).slice(index);
    const at = rest.findIndex((child) => alike(child, next));
    const kept = at === -1 ? undefined : rest[at];
    const between = at > 0 ? rest.slice(0, at) : [];
    // Skipping ahead throws away what is in between, which is only right if none of that is wanted later on.
    if (kept && !between.some((child) => want.slice(want.indexOf(next) + 1).some((other) => alike(child, other)))) {
      if (at > 0) now.delete(index, at);
      if (print(kept) !== print(next)) { if (kept instanceof Y.XmlText) syncText(kept, next as Y.XmlText); else syncElement(kept, next as Y.XmlElement); }
    } else now.insert(index, [next.clone() as Child]);
    index++;
  }
  if (now.length > index) now.delete(index, now.length - index);
}

/** Makes the page say this, in one change. */
export function applyBlocks(doc: Y.Doc, blocks: Block[]): void {
  const wanted = new Y.Doc();
  Y.applyUpdate(wanted, blocksToUpdate(blocks));
  doc.transact(() => syncChildren(doc.getXmlFragment(FRAGMENT), wanted.getXmlFragment(FRAGMENT)));
  wanted.destroy();
}

export const blocksOf = (doc: Y.Doc): Block[] => docToBlocks(doc) as Block[];
export function blocksIn(state: Uint8Array): Block[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  try { return blocksOf(doc); } finally { doc.destroy(); }
}
