import { createReactBlockSpec } from '@blocknote/react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { syncedConfig } from '../../../shared/schema.ts';
import { api } from '../api.ts';
import { PlusIcon, SyncIcon } from '../icons.tsx';
import { useLivePage } from '../live.ts';
import { createPage, findPage, getMe, titleOf, usePage } from '../pages.ts';
import { linkTo } from '../router.ts';
import { notifyError } from '../ui.tsx';
import { getVisit } from '../visit.ts';
import { SharedText } from '../visitor.tsx';
import { Apart, pageInView } from './apart.tsx';
import { rich, t } from '../i18n.ts';

// The editor shows this block, and this block shows an editor, so one of them has to come later.
const Editor = lazy(() => import('./editor.tsx').then((module) => ({ default: module.Editor })));

type Found = { id: string; text: string; pageTitle: string };

function Choose({ onChoose }: { onChoose: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found[]>([]);
  const page = pageInView();
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => { api<{ blocks: Found[] }>('GET', `/api/synced?q=${encodeURIComponent(query)}`).then(({ blocks }) => { if (current) setFound(blocks); }, notifyError); }, query ? 150 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [query]);
  return (
    <div className="ask">
      {page && <button type="button" className="button" onClick={() => { createPage({ parentId: page }, { kind: 'synced' }).then((made) => onChoose(made.id), notifyError); }}><PlusIcon size={14} /> {t('New synced block')}</button>}
      <input value={query} placeholder={t('Or find one to show here too')} aria-label={t('Find a synced block')} onChange={(event) => setQuery(event.target.value)} />
      <div className="menu">
        {found.map((block) => <button key={block.id} type="button" onClick={() => onChoose(block.id)}><SyncIcon size={14} /><span className="grow found"><span>{block.text.split('\n')[0]}</span><small>{titleOf({ title: block.pageTitle })}</small></span></button>)}
      </div>
    </div>
  );
}

function Synced({ pageId, editable }: { pageId: string; editable: boolean }) {
  const page = usePage(pageId);
  const visiting = getVisit() !== null;
  const { page: live, refusedAccess } = useLivePage(pageId, Boolean(page) && !visiting, page?.sealed);
  const home = page?.parentId;
  const homePage = usePage(home ?? '');
  if (page === null || refusedAccess) return <p className="hint database-note">{t('A synced block that is in the trash or not shared with you')}</p>;
  return (
    <div className="synced">
      <div className="synced-label"><SyncIcon size={12} /> {home && home !== pageInView() && homePage ? <>{rich('Synced from <a>{title}</a>', { title: titleOf(findPage(home) ?? homePage), a: (text) => <a {...linkTo(`/page/${home}`)}>{text}</a> })}</> : t('Synced block')}</div>
      {visiting && page && <SharedText id={pageId} />}
      {live && page && <Suspense><Editor key={live.doc.guid} pageId={pageId} live={live} me={getMe()} editable={editable && page.level === 'edit'} inside /></Suspense>}
    </div>
  );
}

export const createSynced = createReactBlockSpec(syncedConfig, {
  render: ({ block, editor }) => {
    const { pageId } = block.props;
    return <Apart>{pageId ? <Synced pageId={pageId} editable={editor.isEditable} /> : editor.isEditable ? <Choose onChoose={(id) => { editor.updateBlock(block, { props: { pageId: id } }); }} /> : <span />}</Apart>;
  },
  toExternalHTML: () => null,
});
