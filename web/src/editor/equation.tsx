import { plainContentToString } from '@blocknote/core';
import { createReactBlockSpec, createReactInlineContentSpec, SourceBlockWithPreview, SourceInlineContentWithPreview } from '@blocknote/react';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { equationConfig, equationMeta, mathConfig } from '../../../shared/schema.ts';
import { t } from '../i18n.ts';

/** KaTeX is large, so it only loads with the first equation. */
type Katex = typeof import('katex').default;
let katex: Katex | null = null;
let loading = false;
const listeners = new Set<() => void>();
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!katex && !loading) {
    loading = true;
    Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([module]) => { katex = module.default; listeners.forEach((each) => each()); }, () => { loading = false; });
  }
  return () => { listeners.delete(listener); };
}

function useTex(source: string, displayMode: boolean): { html?: string; error?: string } {
  const lib = useSyncExternalStore(subscribe, () => katex);
  const last = useRef<string>(undefined);
  const result = useMemo(() => {
    if (!lib || !source.trim()) return {};
    // Without "trust", KaTeX refuses links, pictures and anything else that could reach outside of the formula.
    try { return { html: lib.renderToString(source, { displayMode, trust: false, maxSize: 50, maxExpand: 500 }) }; } catch (error) { return { error: (error as Error).message.replace(/^KaTeX parse error: /, '') }; }
  }, [lib, source, displayMode]);
  useEffect(() => { if (result.html) last.current = result.html; });
  return { html: result.html ?? (result.error ? last.current : undefined), error: result.error };
}

export const createEquation = createReactBlockSpec(equationConfig, {
  meta: equationMeta,
  render: ({ block, editor, contentRef }) => {
    const source = plainContentToString(block.content as never);
    const { html, error } = useTex(source, true);
    return <SourceBlockWithPreview block={block} editor={editor} contentRef={contentRef} source={source} error={error} emptySourcePlaceholder={t('Add an equation')} errorPreview={t('This equation cannot be shown. Click to see why')} preview={html && <div dangerouslySetInnerHTML={{ __html: html }} />} />;
  },
  toExternalHTML: ({ block }) => <pre><code className="language-latex">{plainContentToString(block.content as never)}</code></pre>,
});

export const createMath = createReactInlineContentSpec(mathConfig, {
  meta: { hasPreview: true, code: true } as never,
  render: ({ inlineContent, editor, node, getPos, contentRef }) => {
    const source = plainContentToString(inlineContent.content as never);
    const { html, error } = useTex(source, false);
    return <SourceInlineContentWithPreview editor={editor} node={node} getPos={getPos} contentRef={contentRef} source={source} error={error} emptySourcePlaceholder={t('Equation')} preview={html && <span dangerouslySetInnerHTML={{ __html: html }} />} />;
  },
  toExternalHTML: ({ inlineContent }) => <code>{plainContentToString(inlineContent.content as never)}</code>,
});
