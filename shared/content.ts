// Turns page content from blocks (docs/block-format.md) into the shared Yjs form and back.
import { BlockNoteEditor, BlockNoteSchema, createBlockSpec, createCodeBlockSpec, createInlineContentSpec, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { blocksToYDoc, blocksToYXmlFragment, yDocToBlocks } from '@blocknote/core/yjs';
import * as Y from 'yjs';
import {
  bookmarkConfig, breadcrumbConfig, calloutConfig, codeBlockOptions, columnConfig, columnsConfig, databaseConfig, dateConfig, diagramConfig, embedConfig, equationConfig, equationMeta, FRAGMENT, imageSpec,
  mathConfig, pageLinkConfig, pageMentionConfig, pdfConfig, personConfig, syncedConfig, tabConfig, tableOfContentsConfig, tabsConfig,
} from './schema.ts';

// Nothing is ever drawn on the server.
const render = (): never => { throw new Error('The server does not render blocks.'); };

const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    image: imageSpec,
    codeBlock: createCodeBlockSpec(codeBlockOptions),
    callout: createBlockSpec(calloutConfig, { render })(),
    pageLink: createBlockSpec(pageLinkConfig, { render })(),
    database: createBlockSpec(databaseConfig, { render })(),
    columns: createBlockSpec(columnsConfig, { renderFrame: render })(),
    column: createBlockSpec(columnConfig, { renderFrame: render })(),
    tabs: createBlockSpec(tabsConfig, { renderFrame: render })(),
    tab: createBlockSpec(tabConfig, { renderFrame: render })(),
    equation: createBlockSpec(equationConfig, { meta: equationMeta, render })(),
    diagram: createBlockSpec(diagramConfig, { meta: equationMeta, render })(),
    tableOfContents: createBlockSpec(tableOfContentsConfig, { render })(),
    breadcrumb: createBlockSpec(breadcrumbConfig, { render })(),
    bookmark: createBlockSpec(bookmarkConfig, { render })(),
    embed: createBlockSpec(embedConfig, { render })(),
    pdf: createBlockSpec(pdfConfig, { render })(),
    synced: createBlockSpec(syncedConfig, { render })(),
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    person: createInlineContentSpec(personConfig, { render }),
    pageMention: createInlineContentSpec(pageMentionConfig, { render }),
    date: createInlineContentSpec(dateConfig, { render }),
    math: createInlineContentSpec(mathConfig, { render }),
  },
});
const editor = BlockNoteEditor.create({ schema });
type Blocks = (typeof schema.PartialBlock)[];

/**
 * A live page always starts with a line in it. If the first person to type had to create it, two people
 * starting at the same moment would each make their own, and the editor would drop one along with its text.
 */
const orEmptyLine = (blocks: unknown[]) => (blocks.length > 0 ? blocks : [{ type: 'paragraph' }]) as Blocks;

export function blocksToUpdate(blocks: unknown[]): Uint8Array {
  return Y.encodeStateAsUpdate(blocksToYDoc(editor, orEmptyLine(blocks), FRAGMENT));
}

export function docToBlocks(doc: Y.Doc): unknown[] {
  return doc.getXmlFragment(FRAGMENT).length === 0 ? [] : yDocToBlocks(editor, doc, FRAGMENT);
}

/** Replaces everything on a live page, as one change that reaches everyone who has it open. */
export function replaceContent(doc: Y.Doc, blocks: unknown[]): void {
  const fragment = doc.getXmlFragment(FRAGMENT);
  fragment.delete(0, fragment.length);
  blocksToYXmlFragment(editor, orEmptyLine(blocks) as Parameters<typeof blocksToYXmlFragment<any, any, any>>[1], fragment);
}
