import { createExtension, type ExtensionOptions } from '@blocknote/core';
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from 'y-prosemirror';
import * as Y from 'yjs';

type Node = EditorState['doc'];
export type Anchor = { start: unknown; end: unknown };
export type Marked = { id: string; anchor: Anchor; quote: string };
type Range = { id: string; from: number; to: number };
type State = { marked: Marked[]; active: string | null; ranges: Range[]; shown: DecorationSet };

const key = new PluginKey<State>('noteit-commented');

/** The words between two places, one line for each block, and where each character is. Mentions and the like count as nothing. */
function wordsIn(doc: Node, from: number, to: number): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  doc.nodesBetween(from, to, (node, position) => {
    if (node.isTextblock && text && !text.endsWith('\n')) { text += '\n'; at.push(position); }
    if (!node.isText) return;
    const start = Math.max(from, position);
    const words = node.text!.slice(start - position, to - position);
    for (let index = 0; index < words.length; index++) at.push(start + index);
    text += words;
  });
  return { text, at };
}

type Binding = { doc: Y.Doc; type: Y.XmlFragment; mapping: Map<Y.AbstractType<unknown>, Node | Node[]> };
const bindingOf = (state: EditorState) => (ySyncPluginKey.getState(state) as { binding?: Binding } | undefined)?.binding;

function locate(state: EditorState, { id, anchor, quote }: Marked): Range | null {
  const binding = bindingOf(state);
  if (binding) {
    try {
      const [from, to] = [anchor.start, anchor.end].map((place) => relativePositionToAbsolutePosition(binding.doc, binding.type, Y.createRelativePositionFromJSON(place), binding.mapping as never));
      if (from !== null && to !== null && from < to && to <= state.doc.content.size) return { id, from, to };
    } catch { /* the place is gone */ }
  }
  return find(state.doc, id, quote);
}

/** Turning a line into a heading, or restoring a version, replaces the text the comment was tied to. The same words are the next best thing. */
function find(doc: Node, id: string, quote: string): Range | null {
  if (!quote) return null;
  const { text, at } = wordsIn(doc, 0, doc.content.size);
  const index = text.indexOf(quote);
  return index === -1 ? null : { id, from: at[index], to: at[index + quote.length - 1] + 1 };
}

const draw = (state: EditorState, ranges: Range[], active: string | null) => DecorationSet.create(state.doc, ranges.map(({ id, from, to }) => (
  Decoration.inline(from, to, { class: `commented${id === active ? ' active' : ''}`, 'data-thread': id })
)));

/** Marks the words that comments are about. The marks are only drawn: they are not part of the page, so people who can only read can comment too. */
export const commented = createExtension(({ options }: ExtensionOptions<{ onPick: (id: string) => void; onPlaces: (ids: string[]) => void }>) => ({
  key: 'noteit-commented',
  prosemirrorPlugins: [new Plugin<State>({
    key,
    state: {
      init: () => ({ marked: [], active: null, ranges: [], shown: DecorationSet.empty }),
      apply: (tr, value, _old, state) => {
        const next = tr.getMeta(key) as Pick<State, 'marked' | 'active'> | undefined;
        const { marked, active } = next ?? value;
        let { ranges } = value;
        // A change by someone else is in the live document already. One's own gets there after this.
        const sync = ySyncPluginKey.getState(state) as { isChangeOrigin?: boolean } | undefined;
        if (next || (tr.docChanged && sync?.isChangeOrigin)) ranges = marked.flatMap((one) => locate(state, one) ?? []);
        else if (tr.docChanged) {
          ranges = ranges.flatMap(({ id, from, to }) => {
            const range = { id, from: tr.mapping.map(from, 1), to: tr.mapping.map(to, -1) };
            return range.from < range.to ? [range] : find(state.doc, id, marked.find((one) => one.id === id)?.quote ?? '') ?? [];
          });
        } else return value;
        return { marked, active, ranges, shown: draw(state, ranges, active) };
      },
    },
    props: {
      decorations: (state) => key.getState(state)?.shown,
      handleDOMEvents: {
        click: (_view, event) => {
          const id = (event.target as Element | null)?.closest?.('[data-thread]')?.getAttribute('data-thread');
          if (id) options.onPick(id);
          return false;
        },
      },
    },
    view: () => {
      let before = '';
      return {
        update: (view) => {
          const ids = [...key.getState(view.state)!.ranges].sort((a, b) => a.from - b.from).map((range) => range.id);
          if (ids.join() === before) return;
          before = ids.join();
          options.onPlaces(ids);
        },
      };
    },
  })],
}));

export const showMarks = (view: EditorView, marked: Marked[], active: string | null) => view.dispatch(view.state.tr.setMeta(key, { marked, active }).setMeta('addToHistory', false));

/** What is selected, tied to the text so that it moves along with it. Null without any words in it. */
export function anchorOfSelection(view: EditorView): { anchor: Anchor; quote: string } | null {
  let { from, to } = view.state.selection;
  // Without the right to edit, the editor does not follow what the browser selects.
  const selected = view.dom.ownerDocument.getSelection();
  if (!view.editable) {
    if (!selected?.rangeCount || selected.isCollapsed || !view.dom.contains(selected.anchorNode) || !view.dom.contains(selected.focusNode)) return null;
    const range = selected.getRangeAt(0);
    from = view.posAtDOM(range.startContainer, range.startOffset);
    to = view.posAtDOM(range.endContainer, range.endOffset);
  }
  const { text, at } = wordsIn(view.state.doc, from, to);
  const quote = text.trim();
  const binding = bindingOf(view.state);
  if (!quote || !binding) return null;
  // From the first word to the last, without the edges of the blocks around them.
  const first = at[text.indexOf(quote)];
  const last = at[text.indexOf(quote) + quote.length - 1];
  const place = (position: number): Y.RelativePosition => absolutePositionToRelativePosition(position, binding.type, binding.mapping as never);
  const end = place(last);
  // Holds on to the last character from its right side, so that words typed after it stay outside.
  return { anchor: { start: Y.relativePositionToJSON(place(first)), end: Y.relativePositionToJSON(new Y.RelativePosition(end.type, end.tname, end.item, -1)) }, quote: quote.slice(0, 1900) };
}

export function scrollToMark(view: EditorView, id: string): void {
  view.dom.querySelector(`[data-thread="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
