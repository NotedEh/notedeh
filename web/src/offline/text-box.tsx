// Small pieces of a page inside a review. In a file of their own, because the editor is most of the code of the app.
import { useEffect, useMemo, type KeyboardEvent } from 'react';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { blocksToUpdate } from '../../../shared/content.ts';
import type { Block } from '../../../shared/merge.ts';
import { blocksOf } from '../../../shared/patch.ts';
import { Editor, ReadOnlyContent } from '../editor/editor.tsx';
import { getMe } from '../pages.ts';

export const Shown = ({ content }: { content: Block[] }) => <ReadOnlyContent key={JSON.stringify(content)} content={content} />;

/** One paragraph that can be changed. It is not connected to any page. */
export function TextBox({ block, onChange }: { block: Block; onChange: (content: unknown) => void }) {
  // Made once: from then on, what is typed counts.
  const live = useMemo(() => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, blocksToUpdate([block]));
    return { doc, awareness: new Awareness(doc) };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Pasting can make more than one. All of it belongs to the same paragraph here.
    const change = () => onChange(blocksOf(live.doc).flatMap((one, at) => (Array.isArray(one.content) ? [...(at > 0 && one.content.length > 0 ? [{ type: 'text', text: ' ', styles: {} }] : []), ...one.content] : [])));
    const start = setTimeout(() => live.doc.on('update', change));
    return () => { clearTimeout(start); live.doc.off('update', change); };
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const oneParagraph = (event: KeyboardEvent) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !document.querySelector('.bn-suggestion-menu')) { event.preventDefault(); event.stopPropagation(); } };
  return <div onKeyDownCapture={oneParagraph}><Editor pageId="" live={live} me={getMe()} editable inside single /></div>;
}
