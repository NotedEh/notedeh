import { withCollaboration } from '@blocknote/core/yjs';
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu, SourceBlockWithPreviewExtension } from '@blocknote/core/extensions';
import { BlockNoteViewRaw, ComponentsContext, FilePanelController, FormattingToolbar, FormattingToolbarController, getDefaultReactSlashMenuItems, getFormattingToolbarItems, SuggestionMenuController, useBlockNoteEditor, useCreateBlockNote, useEditorState, type DefaultReactSuggestionItem } from '@blocknote/react';
import '@blocknote/react/style.css';
import { useCallback, useContext, useEffect, useImperativeHandle, useRef, useState, type JSX, type Ref } from 'react';
import { CALLOUTS, type CalloutKind } from '../../../shared/callout.ts';
import { FRAGMENT } from '../../../shared/schema.ts';
import { api, type FoundPage, type PageSummary, type User } from '../api.ts';
import { suggestDates } from '../dates.ts';
import { BesideIcon, BookmarkIcon, CalendarIcon, calloutIcons, CommentIcon, DatabaseIcon, DiagramIcon, EmbedIcon, EquationIcon, LayoutIcon, LinkIcon, OutlineIcon, PageGlyph, PageIcon, PdfIcon, SyncIcon, TabsIcon, TrailIcon } from '../icons.tsx';
import { colorOf, type LivePage } from '../live.ts';
import { ancestors, createPage, getMembers, getPages, titleOf } from '../pages.ts';
import { navigate } from '../router.ts';
import { notifyError, useTheme } from '../ui.tsx';
import { readableUrl } from '../vault/vault.ts';
import { pageInView } from './apart.tsx';
import { schema, type NoteEditor } from './blocks.tsx';
import { anchorOfSelection, commented, scrollToMark, showMarks, type Anchor, type Marked } from './commented.ts';
import { components } from './components.tsx';
import { highlightCode } from './highlight.ts';
import { ownLinks } from './own-links.ts';
import { MediaPanel } from './picture.tsx';
import { editorWords } from './words.ts';
import { t } from '../i18n.ts';

export type EditorHandle = { focus: () => void; scrollToThread: (id: string) => void };
export type Comments = {
  marked: Marked[]; active: string | null; onPick: (id: string) => void;
  /** Which of them still have their words on the page, in the order of the page. */
  onPlaces: (ids: string[]) => void;
  /** Left out for someone who may only read comments. */
  onAdd?: (place: { anchor: Anchor; quote: string } | null) => void;
};

/** Adds a page link where the slash menu was opened, or below if that line has text. */
function insertPageLink(editor: NoteEditor, pageId: string): void {
  insertOrUpdateBlockForSlashMenu(editor, { type: 'pageLink', props: { pageId } });
}

/** The line someone is typing in, if the cursor sits in a layout that cannot hold another one of its kind. */
function isInside(editor: NoteEditor, type: string): boolean {
  let block: { id: string; type: string } | undefined = editor.getTextCursorPosition().block;
  while (block && block.type !== type) block = editor.getParentBlock(block.id);
  return block !== undefined;
}

/** Adds blocks that hold others, and puts the cursor in the first of them. */
function insertLayout(editor: NoteEditor, layout: (typeof schema.PartialBlock)): void {
  const { block } = editor.getTextCursorPosition();
  const isEmpty = Array.isArray(block.content) && block.content.length === 0 && block.children.length === 0;
  const added = editor.insertBlocks([layout], block, 'after')[0];
  if (isEmpty) editor.removeBlocks([block]);
  const first = added.children[0]?.children[0];
  if (first) editor.setTextCursorPosition(first.id, 'start');
}

const CALLOUT_WORDS: Record<CalloutKind, string[]> = { info: ['note', 'tip', 'hint'], warning: ['caution', 'careful', 'attention'], important: ['danger', 'alert', 'critical'] };

/** Adds a block that is drawn from its source, ready to type that source. */
function insertSource(editor: NoteEditor, type: 'equation' | 'diagram'): void {
  const { id } = insertOrUpdateBlockForSlashMenu(editor, { type });
  editor.getExtension(SourceBlockWithPreviewExtension)?.store.setState((state) => ({ ...state, popupOpen: id }));
  editor.setTextCursorPosition(id, 'end');
}

function slashItems(editor: NoteEditor, pageId: string, inside: boolean): DefaultReactSuggestionItem[] {
  const simple = (title: string, subtext: string, aliases: string[], group: string, icon: JSX.Element, type: 'bookmark' | 'embed' | 'pdf' | 'tableOfContents' | 'breadcrumb' | 'synced'): DefaultReactSuggestionItem => (
    { title, subtext, aliases, group, icon, onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type }) });
  const columns = (count: number): DefaultReactSuggestionItem => ({
    title: t('{count} columns', { count }), subtext: t('Blocks side by side'), aliases: ['columns', 'layout', 'side'], group: t('Layout'), icon: <LayoutIcon size={18} />,
    onItemClick: () => insertLayout(editor, { type: 'columns', children: Array.from({ length: count }, () => ({ type: 'column', children: [{ type: 'paragraph' }] })) } as typeof schema.PartialBlock),
  });
  const own: DefaultReactSuggestionItem[] = [
    ...(isInside(editor, 'columns') ? [] : [2, 3, 4].map(columns)),
    ...(isInside(editor, 'tabs') ? [] : [{
      title: t('Tabs'), subtext: t('Several pages worth in one place'), aliases: ['tab', 'sections'], group: t('Layout'), icon: <TabsIcon size={18} />,
      onItemClick: () => insertLayout(editor, { type: 'tabs', children: [t('Tab 1'), t('Tab 2')].map((title) => ({ type: 'tab', props: { title }, children: [{ type: 'paragraph' }] })) } as typeof schema.PartialBlock),
    }]),
    simple('PDF', t('Shown on the page'), ['document', 'file'], t('Media'), <PdfIcon size={18} />, 'pdf'),
    simple(t('Bookmark'), t('A link with title and picture'), ['link', 'website', 'url'], t('Media'), <BookmarkIcon size={18} />, 'bookmark'),
    simple(t('Embed'), t('YouTube, maps, designs and more'), ['iframe', 'youtube', 'vimeo', 'figma', 'loom', 'google', 'spotify', 'map'], t('Media'), <EmbedIcon size={18} />, 'embed'),
    { title: t('Equation'), subtext: t('A formula on its own line'), aliases: ['math', 'tex', 'latex', 'formula', 'katex'], group: t('Advanced'), icon: <EquationIcon size={18} />, onItemClick: () => insertSource(editor, 'equation') },
    { title: t('Diagram'), subtext: t('Flowcharts and more, written in Mermaid'), aliases: ['mermaid', 'flowchart', 'chart', 'sequence', 'graph', 'uml'], group: t('Advanced'), icon: <DiagramIcon size={18} />, onItemClick: () => insertSource(editor, 'diagram') },
    { title: t('Inline equation'), subtext: t('A formula inside the text'), aliases: ['math', 'tex', 'latex', 'formula'], group: t('Advanced'), icon: <EquationIcon size={18} />, onItemClick: () => editor.insertInlineContent([{ type: 'math', content: 'x' }, ' '] as never) },
    simple(t('Table of contents'), t('The headings on this page'), ['toc', 'outline', 'headings'], t('Advanced'), <OutlineIcon size={18} />, 'tableOfContents'),
    simple(t('Breadcrumb'), t('Where this page is'), ['path', 'location'], t('Advanced'), <TrailIcon size={18} />, 'breadcrumb'),
    ...(inside ? [] : [simple(t('Synced block'), t('The same text in several places'), ['sync', 'copy', 'reuse'], t('Advanced'), <SyncIcon size={18} />, 'synced')]),
    ...(Object.keys(CALLOUTS) as CalloutKind[]).map((kind): DefaultReactSuggestionItem => {
      const Icon = calloutIcons[kind];
      return { title: t(CALLOUTS[kind].name), subtext: t(CALLOUTS[kind].about), aliases: ['callout', ...CALLOUT_WORDS[kind]], group: t('Basic blocks'), icon: <Icon size={18} />, onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'callout', props: { kind } }) };
    }),
    {
      title: t('New page'), subtext: t('A page inside this one'), aliases: ['subpage', 'child'], group: t('Pages'), icon: <PageIcon size={18} />,
      onItemClick: () => { createPage({ parentId: (inside && pageInView()) || pageId }).then((page) => { insertPageLink(editor, page.id); navigate(`/page/${page.id}`); }, notifyError); },
    },
    { title: t('Database'), subtext: t('A table, board, calendar or gallery, new or existing'), aliases: ['table', 'board', 'kanban', 'calendar', 'gallery', 'list', 'view', 'tasks'], group: t('Pages'), icon: <DatabaseIcon size={18} />, onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'database' }) },
    { title: t('Link to page'), subtext: t('Or type [[ anywhere'), aliases: ['reference'], group: t('Pages'), icon: <LinkIcon size={18} />, onItemClick: () => editor.insertInlineContent('[[') },
  ];
  // Items of one group must sit together, or the menu shows the group's name twice. Common groups come first.
  const groups = new Map<string, DefaultReactSuggestionItem[]>([t('Basic blocks'), t('Headings'), t('Pages'), t('Layout'), t('Media'), t('Advanced')].map((name) => [name, []]));
  for (const item of [...getDefaultReactSlashMenuItems(editor), ...own]) {
    const group = item.group ?? t('Others');
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  return [...groups.values()].flat();
}

/** The items that match, those whose own name does first. Items of one group stay together. */
function matchingItems(items: DefaultReactSuggestionItem[], query: string): DefaultReactSuggestionItem[] {
  const words = query.trim().toLowerCase();
  const found = filterSuggestionItems(items, query);
  if (!words) return found;
  const rank = (item: DefaultReactSuggestionItem) => (item.title.toLowerCase().startsWith(words) ? 0 : 1);
  const best = new Map<string | undefined, number>();
  for (const item of found) best.set(item.group, Math.min(best.get(item.group) ?? 1, rank(item)));
  const order = [...best.keys()];
  return found.toSorted((a, b) => best.get(a.group)! - best.get(b.group)! || order.indexOf(a.group) - order.indexOf(b.group) || rank(a) - rank(b));
}

type Found = { id: string; title: string; icon: string; kind?: PageSummary['kind']; where: string };

/** The last answer from the server about rows of databases, which this tab does not know by itself. */
let lastRows: { words: string; rows: FoundPage[] } | null = null;
async function fetchRows(words: string): Promise<FoundPage[]> {
  const { pages } = await api<{ pages: FoundPage[] }>('GET', `/api/find?q=${encodeURIComponent(words)}`).catch(() => ({ pages: [] }));
  lastRows = { words, rows: pages };
  return pages;
}

/**
 * Pages by title. Someone who types fast and presses Enter must get what they typed, so the menu never waits for
 * the server while there is something to show. Rows join in with the next letter, or at once if nothing else fits.
 */
async function findPages(currentId: string, words: string, limit: number, hasOthers = false): Promise<Found[]> {
  const tree = [...getPages().pages.values()].filter((page) => page.id !== currentId && titleOf(page).toLowerCase().includes(words)).slice(0, limit)
    .map((page) => ({ ...page, where: ancestors(page.id).map(titleOf).join(' / ') }));
  if (words.length < 2) return tree;
  let rows: FoundPage[] = [];
  if (lastRows && words.includes(lastRows.words)) rows = lastRows.rows.filter((row) => titleOf(row).toLowerCase().includes(words));
  if (lastRows?.words !== words) {
    const fresh = fetchRows(words);
    if (tree.length === 0 && rows.length === 0 && !hasOthers) rows = await fresh;
  }
  const others = rows.filter((page) => page.id !== currentId && !getPages().pages.has(page.id)).map((page) => ({ ...page, where: page.parentTitle ?? '' }));
  return [...tree, ...others].slice(0, limit);
}

async function pageItems(editor: NoteEditor, currentId: string, query: string): Promise<DefaultReactSuggestionItem[]> {
  const words = query.replace(/^\[/, '').toLowerCase();
  return (await findPages(currentId, words, 20)).map((page) => ({
    title: titleOf(page), subtext: page.where || undefined, icon: <PageGlyph icon={page.icon} kind={page.kind} />, onItemClick: () => insertPageLink(editor, page.id),
  }));
}

async function mentionItems(editor: NoteEditor, currentId: string, query: string): Promise<DefaultReactSuggestionItem[]> {
  const words = query.toLowerCase();
  const insert = (item: Parameters<NoteEditor['insertInlineContent']>[0]) => () => editor.insertInlineContent([...(item as []), ' ']);
  const people = getMembers().filter((person) => !person.disabled && person.name.toLowerCase().includes(words)).slice(0, 6);
  const dates = suggestDates(query);
  const pages = words ? await findPages(currentId, words, 6, dates.length + people.length > 0) : [];
  return [
    ...dates.map(({ label, date }) => ({ title: label, group: t('Date'), icon: <CalendarIcon />, onItemClick: insert([{ type: 'date', props: { date } }]) })),
    ...people.map(({ id, name, external }) => ({ title: name, subtext: external ? t('External') : undefined, group: t('People'), icon: <span className="avatar" style={{ background: colorOf(id) }}>{name[0]}</span>, onItemClick: insert([{ type: 'person', props: { userId: id, name } }]) })),
    ...pages.map((page) => ({ title: titleOf(page), group: t('Pages'), icon: <PageGlyph icon={page.icon} kind={page.kind} />, onItemClick: insert([{ type: 'pageMention', props: { pageId: page.id } }]) })),
  ];
}

/** Merged cells and header rows come from imports and from pasted tables, so they can be made and undone here too. */
const TABLES = { splitCells: true, headers: true };

/** Puts the text after a picture next to it, or under it again. */
function BesideButton() {
  const { FormattingToolbar: parts } = useContext(ComponentsContext)!;
  const editor = useBlockNoteEditor(schema);
  const picture = useEditorState({ editor, selector: () => {
    const blocks = editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
    const [block] = blocks;
    return blocks.length === 1 && block.type === 'image' && block.props.url ? { id: block.id, beside: block.props.beside } : null;
  } });
  if (!picture || !editor.isEditable) return null;
  const label = picture.beside ? t('Put the text under the picture') : t('Put the text next to the picture');
  return <parts.Button className="" label={label} mainTooltip={label} icon={<BesideIcon />} isSelected={picture.beside} onClick={() => { editor.updateBlock(picture.id, { type: 'image', props: { beside: !picture.beside } }); }} />;
}

/** Shows fixed content, such as an older version or a page in the trash. */
export function ReadOnlyContent({ content }: { content: unknown[] }) {
  const theme = useTheme();
  const editor = useCreateBlockNote({ schema, tables: TABLES, resolveFileUrl: async (url) => (await readableUrl(url)) ?? url, initialContent: content.length > 0 ? (content as (typeof schema.PartialBlock)[]) : undefined, ...ownLinks, extensions: [highlightCode()] });
  return <ComponentsContext.Provider value={components}><BlockNoteViewRaw editor={editor} theme={theme} editable={false} /></ComponentsContext.Provider>;
}

/** People who cannot edit get no toolbar, so this button shows up next to what they select. */
function SelectionComment({ editor, onAdd }: { editor: NoteEditor; onAdd: () => void }) {
  const [spot, setSpot] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    const look = () => {
      const selection = document.getSelection();
      const dom = editor.prosemirrorView.dom;
      if (!selection?.rangeCount || selection.isCollapsed || !dom.contains(selection.anchorNode) || !dom.contains(selection.focusNode)) { setSpot(null); return; }
      const box = selection.getRangeAt(0).getBoundingClientRect();
      setSpot({ left: Math.min(Math.max(box.left + box.width / 2, 70), window.innerWidth - 70), top: box.top > 60 ? box.top - 42 : box.bottom + 8 });
    };
    document.addEventListener('selectionchange', look);
    window.addEventListener('scroll', look, true);
    return () => { document.removeEventListener('selectionchange', look); window.removeEventListener('scroll', look, true); };
  }, [editor]);
  if (!spot) return null;
  return <button type="button" className="button small selection-comment" style={spot} onMouseDown={(event) => event.preventDefault()} onClick={onAdd}><CommentIcon size={14} /> {t('Comment')}</button>;
}

/** `inside` is set where the editor sits in a block of another one, and `single` where it is about the text of one paragraph. */
export function Editor({ pageId, live, me, editable, inside = false, single = false, comments, ref }: { pageId: string; live: LivePage; me: User; editable: boolean; inside?: boolean; single?: boolean; comments?: Comments; ref?: Ref<EditorHandle> }) {
  const theme = useTheme();
  // The editor is made once, and calls whatever is current by then.
  const latest = useRef(comments);
  latest.current = comments;
  const editor = useCreateBlockNote(withCollaboration({
    schema,
    dictionary: editorWords,
    tables: TABLES,
    trailingBlock: !single,
    ...ownLinks, extensions: [highlightCode(), ...(comments ? [commented({ onPick: (id) => latest.current?.onPick(id), onPlaces: (ids) => latest.current?.onPlaces(ids) })] : [])],
    collaboration: { fragment: live.doc.getXmlFragment(FRAGMENT), provider: { awareness: live.awareness }, user: { id: me.id, name: me.name, color: colorOf(me.id) } },
    resolveFileUrl: async (url) => (await readableUrl(url)) ?? url,
    uploadFile: single ? undefined : async (file) => {
      try {
        const saved = await api<{ url: string; name: string }>('POST', `/api/files?page=${pageId}&name=${encodeURIComponent(file.name || 'file')}`, file);
        return saved.url;
      } catch (error) {
        notifyError(error);
        throw error;
      }
    },
  }));
  useImperativeHandle(ref, () => ({
    focus: () => { editor.focus(); editor.setTextCursorPosition(editor.document[0], 'start'); },
    scrollToThread: (id) => scrollToMark(editor.prosemirrorView, id),
  }), [editor]);
  const { marked, active } = comments ?? {};
  useEffect(() => { if (marked) showMarks(editor.prosemirrorView, marked, active ?? null); }, [editor, marked, active]);
  const addComment = useCallback(() => latest.current?.onAdd?.(anchorOfSelection(editor.prosemirrorView)), [editor]);
  const canComment = Boolean(comments?.onAdd);
  const toolbar = useCallback(function Toolbar() {
    const { FormattingToolbar: parts } = useContext(ComponentsContext)!;
    return <FormattingToolbar>{getFormattingToolbarItems()}<BesideButton />{canComment && <parts.Button className="" label={t('Comment')} mainTooltip={t('Comment')} secondaryTooltip="Ctrl+Shift+M" icon={<CommentIcon />} onClick={addComment} />}</FormattingToolbar>;
  }, [addComment, canComment]);
  useEffect(() => {
    if (!canComment) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'm' || !event.shiftKey || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      event.preventDefault();
      addComment();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addComment, canComment]);

  // Someone who starts writing inside a block, such as a synced one or a database, has left the block that was chosen here. Otherwise a
  // diagram or an equation that is still chosen takes their letters, and Backspace deletes it.
  useEffect(() => {
    const onFocus = ({ target }: FocusEvent) => {
      const dom = editor.prosemirrorView.dom;
      let block = target instanceof Element && dom.contains(target) ? target.closest('.apart') : null;
      while (block && block.closest('.bn-editor') !== dom) block = block.parentElement?.closest('.apart') ?? null;
      const id = block?.closest('[data-node-type="blockContainer"]')?.getAttribute('data-id');
      if (id && editor.getTextCursorPosition().block.id !== id && editor.getBlock(id)) editor.setTextCursorPosition(id);
    };
    window.addEventListener('focusin', onFocus);
    return () => window.removeEventListener('focusin', onFocus);
  }, [editor]);

  /** Clicking the empty space under the text starts a new line, which matters most after a table, picture or code. */
  const continueBelow = () => {
    const last = editor.document[editor.document.length - 1];
    const isEmptyLine = last.type === 'paragraph' && last.content.length === 0 && last.children.length === 0;
    const line = isEmptyLine ? last : editor.insertBlocks([{ type: 'paragraph' }], last, 'after')[0];
    editor.focus();
    editor.setTextCursorPosition(line, 'end');
  };

  return (
    <ComponentsContext.Provider value={components}>
      <BlockNoteViewRaw editor={editor} theme={theme} editable={editable} slashMenu={false} formattingToolbar={false} filePanel={false} sideMenu={!single} comments={false} attributionTooltip={false}>
        <FormattingToolbarController formattingToolbar={toolbar} />
        <FilePanelController filePanel={MediaPanel} />
        {!single && <SuggestionMenuController triggerCharacter="/" getItems={async (query) => matchingItems(slashItems(editor, pageId, inside), query)} />}
        <SuggestionMenuController triggerCharacter="@" getItems={async (query) => mentionItems(editor, pageId, query)} />
        <SuggestionMenuController triggerCharacter="[[" getItems={async (query) => pageItems(editor, pageId, query)} />
      </BlockNoteViewRaw>
      {canComment && !editable && <SelectionComment editor={editor} onAdd={addComment} />}
      {!inside && <div className="page-tail" onMouseDown={(event) => { if (editable) { event.preventDefault(); continueBelow(); } }} />}
    </ComponentsContext.Provider>
  );
}
