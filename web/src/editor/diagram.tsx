import { plainContentToString } from '@blocknote/core';
import { createReactBlockSpec, SourceBlockWithPreview } from '@blocknote/react';
import { useDeferredValue, useEffect, useRef, useState } from 'react';
import mermaidFile from 'mermaid/dist/mermaid.min.js?url';
import { diagramConfig, equationMeta } from '../../../shared/schema.ts';
import { useConnected } from '../live.ts';
import { useTheme } from '../ui.tsx';
import { t } from '../i18n.ts';

type Size = { width: number; height: number };
const size = (value: unknown) => (typeof value === 'number' && value > 0 && value < 20_000 ? value : null);

/**
 * Mermaid has had many reports of diagrams that could run scripts, so it never gets near the page. It draws in a frame of its own
 * that is not allowed to reach anything (`web/public/diagram.js`), and only the size of the drawing comes back.
 */
function Diagram({ source, onError }: { source: string; onError: (error: string | undefined) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [drawn, setDrawn] = useState<Size | null>(null);
  const turn = useRef(0);
  const dark = useTheme() === 'dark';
  // The frame is closed off from what this device keeps, so it cannot draw without a connection.
  const connected = useConnected();
  useEffect(() => {
    if (ready || connected) return;
    onError(t('Diagrams are drawn when the connection is back.'));
    return () => onError(undefined);
  }, [ready, connected, onError]);
  // Typing goes first, and the drawing follows.
  const settled = useDeferredValue(source);

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || typeof event.data !== 'object' || !event.data) return;
      const { data } = event;
      if (data.ready) setReady(true);
      else if (data.failed) onError(t('The diagram could not be loaded. Reload the page to try again.'));
      else if (data.turn !== turn.current) return;
      else if (typeof data.error === 'string') onError(data.error);
      else {
        const [width, height] = [size(data.width), size(data.height)];
        if (width && height) { setDrawn({ width, height }); onError(undefined); }
      }
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [onError]);
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => frame.current?.contentWindow?.postMessage({ source: settled, dark, turn: ++turn.current }, '*'), 150);
    return () => clearTimeout(timer);
  }, [ready, settled, dark]);

  return (
    <iframe ref={frame} className="diagram" title={t('Diagram')} sandbox="allow-scripts" loading="lazy" tabIndex={-1} src={`/diagram.html#${encodeURIComponent(mermaidFile)}`}
      style={drawn ? { width: drawn.width, aspectRatio: `${drawn.width} / ${drawn.height}` } : { width: '100%', height: 80 }} />
  );
}

function DiagramPreview(props: Omit<Parameters<typeof SourceBlockWithPreview>[0], 'preview' | 'error'> & { source: string }) {
  const [error, setError] = useState<string>();
  const { source } = props;
  return <SourceBlockWithPreview {...props} error={source.trim() ? error : undefined} emptySourcePlaceholder={t('Add a Mermaid diagram')} errorPreview={t('This diagram cannot be drawn. Click to see why')} preview={source.trim() ? <Diagram source={source} onError={setError} /> : undefined} />;
}

export const createDiagram = createReactBlockSpec(diagramConfig, {
  meta: equationMeta,
  // A formula is one line, but a diagram has many.
  experimental_keyboard: { enter: 'line-break' },
  render: ({ block, editor, contentRef }) => <DiagramPreview block={block as never} editor={editor as never} contentRef={contentRef} source={plainContentToString(block.content as never)} />,
  toExternalHTML: ({ block }) => <pre><code className="language-mermaid">{plainContentToString(block.content as never)}</code></pre>,
});
