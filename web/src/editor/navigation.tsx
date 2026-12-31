import { createReactBlockSpec } from '@blocknote/react';
import { useEffect, useState } from 'react';
import { breadcrumbConfig, tableOfContentsConfig } from '../../../shared/schema.ts';
import { PageGlyph } from '../icons.tsx';
import { ancestors, findPage, titleOf, usePages } from '../pages.ts';
import { linkTo } from '../router.ts';
import { Apart, pageInView } from './apart.tsx';
import { t } from '../i18n.ts';

type Heading = { id: string; level: number; text: string };
type Block = { id: string; type: string; props: Record<string, unknown>; content?: unknown; children: Block[] };

function headingsOf(blocks: Block[]): Heading[] {
  const words = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((item) => item.text ?? words(item.content)).join('') : '');
  return blocks.flatMap((block) => [...(block.type === 'heading' ? [{ id: block.id, level: Number(block.props.level), text: words(block.content) }] : []), ...headingsOf(block.children)]);
}

export const createTableOfContents = createReactBlockSpec(tableOfContentsConfig, {
  render: ({ editor }) => {
    const read = () => headingsOf(editor.document as unknown as Block[]).filter((heading) => heading.text.trim());
    const [headings, setHeadings] = useState(read);
    useEffect(() => {
      const update = () => setHeadings((before) => { const next = read(); return JSON.stringify(before) === JSON.stringify(next) ? before : next; });
      update();
      return editor.onChange(update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editor]);
    const top = Math.min(...headings.map((heading) => heading.level));
    return (
      <Apart>
        <nav className="contents" aria-label={t('Table of contents')}>
          {headings.length === 0 && <p className="hint">{t('Headings on this page show up here.')}</p>}
          {headings.map((heading) => (
            <button key={heading.id} type="button" style={{ paddingLeft: 8 + (heading.level - top) * 18 }}
              onClick={() => editor.domElement?.querySelector(`[data-id="${CSS.escape(heading.id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{heading.text}</button>
          ))}
        </nav>
      </Apart>
    );
  },
  toExternalHTML: () => null,
});

function Breadcrumb() {
  usePages();
  const id = pageInView();
  const page = id ? findPage(id) : null;
  if (!page) return null;
  return (
    <nav className="breadcrumb" aria-label={t('Breadcrumb')}>
      {[...ancestors(page.id), page].map((step) => <a key={step.id} {...linkTo(`/page/${step.id}`)} aria-current={step === page ? 'page' : undefined}><PageGlyph icon={step.icon} kind={step.kind} />{titleOf(step)}</a>)}
    </nav>
  );
}

export const createBreadcrumb = createReactBlockSpec(breadcrumbConfig, { render: () => <Apart><Breadcrumb /></Apart>, toExternalHTML: () => null });
