import { lazy, Suspense, useEffect, useState } from 'react';
import { usePageAt, addressOf } from './address.ts';
import { api, type PageSummary } from './api.ts';
import { useDatabase } from './database/store.ts';
import { RowProperties } from './database/properties.tsx';
import { DatabaseView } from './database/view.tsx';
import { MenuIcon, PageGlyph, ThemeIcon } from './icons.tsx';
import { WorkspaceIcon } from './look.tsx';
import { ancestors, childrenOf, findPage, loadPages, titleOf, usePage, usePages } from './pages.ts';
import { correct, linkTo } from './router.ts';
import { toggleTheme } from './ui.tsx';
import { startVisit, type Shared } from './visit.ts';
import { t } from './i18n.ts';

const ReadOnlyContent = lazy(() => import('./editor/editor.tsx').then((module) => ({ default: module.ReadOnlyContent })));

/** The text of a page that was shared, or of a synced block on it. */
export function SharedText({ id }: { id: string }) {
  const [text, setText] = useState<{ content: unknown[] } | { error: string } | null>(null);
  useEffect(() => {
    let current = true;
    api<{ content: unknown[] }>('GET', `/api/pages/${id}`).then((found) => { if (current) setText(found); }, (error: Error) => { if (current) setText({ error: error.message }); });
    return () => { current = false; };
  }, [id]);
  if (!text) return null;
  return 'error' in text ? <p className="hint">{text.error}</p> : <Suspense><ReadOnlyContent content={text.content} /></Suspense>;
}

function SharedPage({ id }: { id: string }) {
  const page = usePage(id);
  const parent = usePage(page?.parentId ?? '');
  const isDatabase = page?.kind === 'database';
  const isRow = parent?.kind === 'database';
  const store = useDatabase(isDatabase ? id : isRow ? parent.id : null);
  const title = page ? titleOf(page) : '';
  useEffect(() => { if (title) document.title = title; }, [title]);
  if (page === undefined) return null;
  if (page === null) return <NotShared />;
  return (
    <main className="page" data-wide={isDatabase || undefined} data-full={page.wide || undefined}>
      <div className="page-head">
        {page.icon && <div className="page-icon"><PageGlyph icon={page.icon} /></div>}
        <h1 className="page-title">{title}</h1>
      </div>
      {isRow && store && <RowProperties store={store} rowId={id} />}
      {isDatabase ? store && <DatabaseView store={store} /> : <SharedText id={id} />}
    </main>
  );
}

const NotShared = () => <main className="panel"><h1>{t('Page not available')}</h1><p>{t('This page is not part of what was shared with you.')}</p></main>;

function Tree({ pages, current }: { pages: PageSummary[]; current: string | null | undefined }) {
  return (
    <ul>
      {pages.map((page) => {
        const inside = childrenOf({ parentId: page.id });
        return (
          <li key={page.id}>
            <a {...linkTo(`/page/${page.id}`)} aria-current={page.id === current ? 'page' : undefined}><PageGlyph icon={page.icon} kind={page.kind} /><span>{titleOf(page)}</span></a>
            {inside.length > 0 && <Tree pages={inside} current={current} />}
          </li>
        );
      })}
    </ul>
  );
}

function Reading({ shared, path }: { shared: Shared; path: string }) {
  const { pages, loaded } = usePages();
  const [menu, setMenu] = useState(false);
  const id = usePageAt(path);
  const page = usePage(id ?? '');
  const address = id && page ? addressOf(id) : null;
  useEffect(() => { if (address) correct(address); }, [address]);
  useEffect(() => setMenu(false), [id]);
  if (!loaded) return null;
  const root = pages.get(shared.root);
  const tree = pages.size > 1;
  return (
    <div className="visitor" data-tree={tree || undefined}>
      <header className="topbar">
        {tree && <button type="button" className="icon-button visitor-menu" aria-label={t('Show pages')} aria-expanded={menu} onClick={() => setMenu(!menu)}><MenuIcon size={20} /></button>}
        <WorkspaceIcon />
        <nav aria-label={t('Location')}>
          <span>{shared.workspace}</span>
          {id && ancestors(id).map((above) => <a key={above.id} {...linkTo(`/page/${above.id}`)}>{titleOf(above)}</a>)}
          {id && findPage(id) && <span>{titleOf(findPage(id)!)}</span>}
        </nav>
        <small>{t('Shared with you, read only')}</small>
        <button type="button" className="icon-button" aria-label={t('Switch light or dark')} title={t('Switch light or dark')} onClick={toggleTheme}><ThemeIcon /></button>
      </header>
      <div className="visitor-body">
        {tree && root && <nav className="visitor-tree" data-open={menu || undefined} aria-label={t('Pages')}><Tree pages={[root]} current={id} /></nav>}
        <div className="visitor-page">{id === undefined ? null : id === null ? <NotShared /> : <SharedPage key={id} id={id} />}</div>
      </div>
    </div>
  );
}

export default function Visitor({ token, path }: { token: string; path: string }) {
  const [shared, setShared] = useState<Shared | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { startVisit(token).then(async (found) => { await loadPages(); setShared(found); }).catch((problem: Error) => setError(problem.message)); }, [token]);
  if (error) return <main className="auth"><h1>{t('Nothing to see here')}</h1><p>{error}</p></main>;
  return shared && <Reading shared={shared} path={path} />;
}
