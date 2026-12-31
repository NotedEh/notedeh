import { BlockNoteSchema, createCodeBlockSpec, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { createReactBlockSpec, createReactInlineContentSpec, ReactAudioBlock, ReactVideoBlock } from '@blocknote/react';
import { useState, type CSSProperties } from 'react';
import { calloutLook, CALLOUTS, type CalloutKind } from '../../../shared/callout.ts';
import { calloutConfig, codeBlockOptions, databaseConfig, dateConfig, imageSpec, pageLinkConfig, pageMentionConfig, personConfig } from '../../../shared/schema.ts';
import { useDatabase } from '../database/store.ts';
import { DatabaseView } from '../database/view.tsx';
import { describeDate, today } from '../dates.ts';
import { calloutIcons, DatabaseIcon, LinkIcon, PageGlyph, PlusIcon } from '../icons.tsx';
import { createPage, titleOf, useMembers, usePage, usePages } from '../pages.ts';
import { PersonLink } from '../person.tsx';
import { linkTo } from '../router.ts';
import { notifyError, Popover } from '../ui.tsx';
import { Apart, pageInView } from './apart.tsx';
import { createDiagram } from './diagram.tsx';
import { createEquation, createMath } from './equation.tsx';
import { languages } from './highlight.ts';
import { createColumn, createColumns, createTab, createTabs } from './layout.tsx';
import { createBookmark, createEmbed, createPdf } from './media.tsx';
import { createBreadcrumb, createTableOfContents } from './navigation.tsx';
import { createSynced } from './synced.tsx';
import { t } from '../i18n.ts';

const createCallout = createReactBlockSpec(
  calloutConfig,
  {
    render: ({ block, editor, contentRef }) => {
      const { kind, emoji } = calloutLook(block.props);
      const Icon = calloutIcons[kind];
      const [name, about] = [t(CALLOUTS[kind].name), t(CALLOUTS[kind].about)];
      const mark = emoji || <Icon size={20} />;
      // Whoever picks a kind wants its look, so an emoji or color from before goes.
      const change = (next: CalloutKind) => editor.updateBlock(block, { props: { kind: next, icon: '', backgroundColor: 'default' } });
      return (
        <div className="callout" data-kind={kind} style={{ '--hint': `"${about}"` } as CSSProperties}>
          <span contentEditable={false}>
            {editor.isEditable
              ? <Popover label={t('Kind')} trigger={<button type="button" className="callout-icon" aria-label={t('{name}. Change the kind', { name })} title={name}>{mark}</button>}>
                  {(close) => <div className="menu">{(Object.keys(CALLOUTS) as CalloutKind[]).map((id) => {
                    const Other = calloutIcons[id];
                    return <button key={id} type="button" className="callout-kind" data-kind={id} aria-pressed={id === kind} onClick={() => { change(id); close(); }}><Other size={18} /> {t(CALLOUTS[id].name)}</button>;
                  })}</div>}
                </Popover>
              : <span className="callout-icon" role="img" aria-label={name} title={name}>{mark}</span>}
          </span>
          <div className="callout-text" ref={contentRef} />
        </div>
      );
    },
  },
);

function PageLinkView({ pageId }: { pageId: string }) {
  const page = usePage(pageId);
  if (!page) return <span className="page-link missing"><LinkIcon /> {page === null ? t('A page that is in the trash or not shared with you') : ''}</span>;
  return <a className="page-link" {...linkTo(`/page/${page.id}`)} draggable={false}><PageGlyph icon={page.icon} kind={page.kind} /><span>{titleOf(page)}</span></a>;
}

const createPageLink = createReactBlockSpec(
  pageLinkConfig,
  { render: ({ block }) => <PageLinkView pageId={block.props.pageId} /> },
);

/** What an empty database block offers: a new database inside this page, or one that is already there. */
function ChooseDatabase({ pageId, onChoose }: { pageId: string | null; onChoose: (id: string) => void }) {
  const { pages } = usePages();
  const [query, setQuery] = useState('');
  const databases = [...pages.values()].filter((page) => page.kind === 'database');
  const found = databases.filter((page) => titleOf(page).toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8);
  return (
    <div className="choose-database">
      {pageId && <button type="button" className="button" onClick={() => { createPage({ parentId: pageId }, { kind: 'database' }).then((page) => onChoose(page.id), notifyError); }}><PlusIcon size={14} /> {t('New database')}</button>}
      {databases.length > 0 && <input value={query} placeholder={t('Or show an existing one')} aria-label={t('Find a database')} onChange={(event) => setQuery(event.target.value)} />}
      <div className="menu">{found.map((page) => <button key={page.id} type="button" onClick={() => onChoose(page.id)}><PageGlyph icon={page.icon} kind="database" /> {titleOf(page)}</button>)}</div>
    </div>
  );
}

function EmbeddedDatabase({ databaseId, viewId, onPin }: { databaseId: string; viewId: string; onPin?: (viewId: string) => void }) {
  const page = usePage(databaseId);
  const store = useDatabase(page ? databaseId : null);
  if (page === null) return <p className="hint database-note">{t('A database that is in the trash or not shared with you')}</p>;
  return (
    <div className="embedded">
      {page && <a className="embedded-title" {...linkTo(`/page/${page.id}`)}>{page.icon ? <PageGlyph icon={page.icon} /> : <DatabaseIcon />}{page.title || t('Untitled database')}</a>}
      {store && <DatabaseView store={store} inPage={{ firstView: viewId, onPin }} />}
    </div>
  );
}

const createDatabase = createReactBlockSpec(databaseConfig, {
  render: ({ block, editor }) => {
    const { databaseId, viewId } = block.props;
    const change = (props: { databaseId?: string; viewId?: string }) => { editor.updateBlock(block, { props }); };
    return (
      <Apart>
        {databaseId ? <EmbeddedDatabase databaseId={databaseId} viewId={viewId} onPin={editor.isEditable ? (id) => change({ viewId: id }) : undefined} />
          : editor.isEditable ? <ChooseDatabase pageId={pageInView()} onChoose={(id) => change({ databaseId: id })} /> : <span />}
      </Apart>
    );
  },
});

function PersonView({ userId, name }: { userId: string; name: string }) {
  const member = useMembers().find((person) => person.id === userId);
  return <PersonLink id={member?.id} className="mention">@{member?.name ?? name}</PersonLink>;
}

function PageMentionView({ pageId }: { pageId: string }) {
  const page = usePage(pageId);
  if (!page) return <span className="mention missing">{page === null ? t('Page not available') : '…'}</span>;
  return <a className="mention page" {...linkTo(`/page/${page.id}`)} draggable={false}><PageGlyph icon={page.icon} kind={page.kind} />{titleOf(page)}</a>;
}

const createPerson = createReactInlineContentSpec(personConfig, { render: ({ inlineContent }) => <PersonView {...inlineContent.props} /> });
const createPageMention = createReactInlineContentSpec(pageMentionConfig, { render: ({ inlineContent }) => <PageMentionView pageId={inlineContent.props.pageId} /> });
const createDate = createReactInlineContentSpec(dateConfig, {
  render: ({ inlineContent, updateInlineContent, editor }) => {
    const { date } = inlineContent.props;
    if (!editor.isEditable) return <time className="mention" dateTime={date}>{describeDate(date)}</time>;
    return (
      <Popover label={t('Change date')} trigger={<button type="button" className="mention"><time dateTime={date}>{describeDate(date)}</time></button>}>
        {() => <input type="date" aria-label={t('Date')} autoFocus defaultValue={date || today()} onChange={(event) => { if (event.target.value) updateInlineContent({ type: 'date', props: { date: event.target.value } }); }} />}
      </Popover>
    );
  },
});

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    image: imageSpec,
    video: ReactVideoBlock(),
    audio: ReactAudioBlock(),
    codeBlock: createCodeBlockSpec({ ...codeBlockOptions, supportedLanguages: languages }),
    callout: createCallout(),
    pageLink: createPageLink(),
    database: createDatabase(),
    columns: createColumns(),
    column: createColumn(),
    tabs: createTabs(),
    tab: createTab(),
    equation: createEquation(),
    diagram: createDiagram(),
    tableOfContents: createTableOfContents(),
    breadcrumb: createBreadcrumb(),
    bookmark: createBookmark(),
    embed: createEmbed(),
    pdf: createPdf(),
    synced: createSynced(),
  },
  inlineContentSpecs: { ...defaultInlineContentSpecs, person: createPerson, pageMention: createPageMention, date: createDate, math: createMath },
});
export type NoteEditor = typeof schema.BlockNoteEditor;
