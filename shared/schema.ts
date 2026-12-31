// The parts of the editor's schema that the server and the web app must agree on.
import { defaultBlockSpecs, defaultProps } from '@blocknote/core';

/**
 * Raise this whenever a block, inline type or prop is added, renamed or removed, or when old tabs would misread an answer. A tab that was
 * opened before an update must not keep editing: the editor drops anything it does not
 * know, which would delete new kinds of content for everyone.
 */
export const SCHEMA_VERSION = '10';

/** Where the page's text lives inside its Yjs document. */
export const FRAGMENT = 'content';

/** The live channel everyone joins to hear that pages were added, moved, renamed or shared. */
export const WORKSPACE_CHANNEL = 'workspace';

/** `icon` is an emoji from before there were kinds. New ones have none. */
export const calloutConfig = {
  type: 'callout', propSchema: { kind: { default: 'info', values: ['info', 'warning', 'important'] }, icon: { default: '' }, backgroundColor: defaultProps.backgroundColor, textColor: defaultProps.textColor }, content: 'inline',
} as const;
/** The editor's own picture. With `beside`, the text after it goes next to it: on its left where the picture is aligned right, otherwise on its right. */
export const imageSpec = {
  ...defaultBlockSpecs.image,
  config: { ...defaultBlockSpecs.image.config, propSchema: { ...defaultBlockSpecs.image.config.propSchema, beside: { default: false } } },
} as const;
export const pageLinkConfig = { type: 'pageLink', propSchema: { pageId: { default: '' } }, content: 'none' } as const;
export const codeBlockOptions = { defaultLanguage: 'text' };

// The name is kept next to the id so that exported text still makes sense on its own.
export const personConfig = { type: 'person', propSchema: { userId: { default: '' }, name: { default: '' } }, content: 'none' } as const;
export const pageMentionConfig = { type: 'pageMention', propSchema: { pageId: { default: '' } }, content: 'none' } as const;
export const dateConfig = { type: 'date', propSchema: { date: { default: '' } }, content: 'none' } as const;

/** Shows a database inside a page. The database itself is a page of its own, so removing this block does not delete it. */
export const databaseConfig = { type: 'database', propSchema: { databaseId: { default: '' }, viewId: { default: '' } }, content: 'none' } as const;

// --- Blocks that hold other blocks. The editor removes a set of columns once only one of them has anything left in it. ---
export const columnsConfig = { type: 'columns', propSchema: {}, content: 'none', layoutOnly: true, children: { allow: ['column'], min: 2 } } as const;
/** `width` is relative to the other columns. */
export const columnConfig = { type: 'column', propSchema: { width: { default: 1 } }, content: 'none', layoutOnly: true, placeable: 'namedOnly', children: { allow: 'blocks', exclude: ['columns'] } } as const;
export const tabsConfig = { type: 'tabs', propSchema: {}, content: 'none', layoutOnly: true, children: { allow: ['tab'], min: 1, dissolve: false } } as const;
export const tabConfig = { type: 'tab', propSchema: { title: { default: '' } }, content: 'none', layoutOnly: true, placeable: 'namedOnly', children: { allow: 'blocks', exclude: ['tabs'] } } as const;

/** Both hold TeX. */
export const equationConfig = { type: 'equation', propSchema: {}, content: 'plain' } as const;
/** Holds the source of a Mermaid diagram. */
export const diagramConfig = { type: 'diagram', propSchema: {}, content: 'plain' } as const;
export const equationMeta = { code: true, defining: true, hasPreview: true } as const;
export const mathConfig = { type: 'math', propSchema: {}, content: 'plain' } as const;

export const tableOfContentsConfig = { type: 'tableOfContents', propSchema: {}, content: 'none' } as const;
export const breadcrumbConfig = { type: 'breadcrumb', propSchema: {}, content: 'none' } as const;
export const bookmarkConfig = { type: 'bookmark', propSchema: { url: { default: '' }, title: { default: '' }, description: { default: '' }, image: { default: '' }, icon: { default: '' } }, content: 'none' } as const;
export const embedConfig = { type: 'embed', propSchema: { url: { default: '' }, height: { default: 420 } }, content: 'none' } as const;
export const pdfConfig = { type: 'pdf', propSchema: { url: { default: '' }, name: { default: '' }, height: { default: 600 } }, content: 'none' } as const;

/** Shows the text of a page of kind "synced", which every copy of the block shares. */
export const syncedConfig = { type: 'synced', propSchema: { pageId: { default: '' } }, content: 'none' } as const;
