import type { Look } from '../../shared/look.ts';
import { PersonalEnding } from './vault/screens.tsx';
import { openFileLinks, signedOut, start } from './vault/vault.ts';
import { lazy, StrictMode, Suspense, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { About } from './about.tsx';
import { DemoBar, enterDemo, WhoAreYou, type Demo } from './demo.tsx';
import { Activity } from './activity.tsx';
import { Admin, adminTabs } from './admin.tsx';
import { api, setSignedOutHandler, type Provider, type User } from './api.ts';
import { Join, Setup, SignIn } from './auth.tsx';
import { InboxPage } from './inbox-page.tsx';
import { speakFrom, t, ofBrowser, languageFor, type Language } from './i18n.ts';
import { MenuIcon } from './icons.tsx';
import { clearInbox } from './inbox.ts';
import { tokenOf } from './visit.ts';
import { applyLook } from './look.tsx';
import { connect, useConnected, useOutdated } from './live.ts';
import { childrenOf, createPage, loadPages, mayI, setMe, usePage, usePages } from './pages.ts';
import { addressOf, pageAt, usePageAt } from './address.ts';
import { MeMenu } from './me-menu.tsx';
import { OfflineBanner, ReviewsBanner } from './offline/notes.tsx';
import { forget, start as startOffline, stop as stopOffline } from './offline/offline.ts';
import { Reviews } from './offline/reviews.tsx';
import { NoPage } from './no-page.tsx';
import { correct, navigate, usePath } from './router.ts';
import { People, peopleTabs } from './people.tsx';
import { PersonPage } from './person.tsx';
import { Search } from './search.tsx';
import { Import } from './import.tsx';
import { Settings } from './settings.tsx';
import { Sidebar } from './sidebar.tsx';
import { Trash } from './trash.tsx';
import { notifyError, Notices } from './ui.tsx';
import './styles.css';

// The editor is most of the code, so the sign-in screens do not wait for it.
const PageView = lazy(() => import('./page-view.tsx'));

const Visitor = lazy(() => import('./visitor.tsx'));

type Me = { user: User | null; /** Only in a demo, which is a copy of a sample workspace for one visitor. */ demo?: Demo; workspace: string | null; look: Look; /** What the workspace speaks, for everyone who chose nothing else. Null: whatever their browser speaks. */ language: Language | null; /** For admins: how many people want to read a closed Personal space again. */ asking?: number; needsSetup: boolean; providers: Provider[] };

function Home() {
  const { pages, loaded } = usePages();
  const last = localStorage.getItem('last-page');
  const target = last && pages.has(last) ? last : (childrenOf({ parentId: null })[0] ?? childrenOf({ parentId: null, space: 'work' })[0] ?? [...pages.values()].find((page) => page.parentId === null))?.id;
  useEffect(() => { if (target) navigate(`/page/${target}`, { replace: true }); }, [target]);
  if (!loaded || target) return null;
  return (
    <main className="panel">
      <h1>{t('No pages yet')}</h1>
      <p>{t('Pages hold your notes, and any page can hold more pages.')}</p>
      <button type="button" className="button primary" onClick={() => createPage({ parentId: null, space: mayI('pages.top') ? 'workspace' : 'work' }).then((page) => navigate(`/page/${page.id}`), notifyError)}>{t('Create the first page')}</button>
    </main>
  );
}

function Workspace({ me, refresh }: { me: Me & { user: User }; refresh: () => Promise<void> }) {
  setMe(me.user);
  const path = usePath();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const connected = useConnected();
  const outdated = useOutdated();
  const mayKeep = me.user.can.includes('offline');
  useEffect(() => {
    let end: (() => void) | undefined;
    let ended = false;
    // What is on this device comes first, because without a connection it is all there is.
    void startOffline(me.user).then(() => {
      if (ended) return;
      loadPages().catch(notifyError);
      const disconnect = connect(() => void refresh());
      const stop = start(me.user.id);
      end = () => { stop(); disconnect(); };
    });
    document.addEventListener('click', openFileLinks, true);
    // The next person to sign in here has an inbox of their own.
    return () => { ended = true; document.removeEventListener('click', openFileLinks, true); end?.(); stopOffline(); clearInbox(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.user.id, mayKeep, refresh]);
  const pageId = usePageAt(path);
  const page = usePage(pageId ?? '');
  const address = pageId && page ? addressOf(pageId) : null;
  useEffect(() => {
    if (!address) return;
    // Not at every letter that is typed in the title. Browsers allow only so many changes.
    const timer = setTimeout(() => { if (pageAt(window.location.pathname) === pageId) correct(address); }, 600);
    return () => clearTimeout(timer);
  }, [address, pageId]);
  useEffect(() => setMenuOpen(false), [pageId, pageId ? '' : path]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      // With text selected in the editor, the same keys add a link to it.
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.anchorNode?.parentElement?.closest('.bn-editor[contenteditable="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!document.querySelector('dialog[open]')) setSearching(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  useEffect(() => { if (!path.startsWith('/page/')) document.title = me.workspace ?? 'NotedEh'; }, [path, me.workspace]);
  return (
    <div className="shell" data-menu={menuOpen || undefined} data-demo={me.demo && true}>
      {me.demo && <DemoBar demo={me.demo} me={me.user} />}
      <button type="button" className="icon-button menu-toggle" aria-label={t('Show pages')} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}><MenuIcon size={20} /></button>
      <Sidebar asking={me.asking ?? 0} workspace={me.workspace ?? 'NotedEh'} onSearch={() => { setMenuOpen(false); setSearching(true); }} />
      {searching && <Search onClose={() => setSearching(false)} />}
      <div className="scrim" onClick={() => setMenuOpen(false)} />
      <div className="content">
        {outdated ? (
          <div className="banner" role="alert"><p>{t('NotedEh was updated. Reload to keep editing.')}</p><button type="button" className="button" onClick={() => window.location.reload()}>{t('Reload')}</button></div>
        ) : !connected ? <OfflineBanner /> : path !== '/review' && <ReviewsBanner />}
        <PersonalEnding />
        <MeMenu user={me.user} onSignOut={refresh} />
        <Suspense>
          {pageId ? <PageView key={pageId} id={pageId} me={me.user} />
            : path.startsWith('/page/') ? pageId === null && <NoPage message={t('This page does not exist, or it is not shared with you.')} />
            : path === '/inbox' ? <InboxPage />
            : path === '/trash' ? <Trash />
            : path === '/review' ? <Reviews />
            : path === '/import' ? <Import />
            : path === '/settings' ? <Settings user={me.user} workspaceLanguage={me.language} providers={me.providers} onUserChange={refresh} />
            : /^\/people(\/|$)/.test(path) && peopleTabs().length > 0 ? <People path={path} user={me.user} onUserChange={refresh} />
            : /^\/admin(\/|$)/.test(path) && adminTabs().length > 0 ? <Admin path={path} own={me.user.language} asking={me.asking ?? 0} onChange={refresh} />
            : path.startsWith('/person/') ? <PersonPage key={path} id={path.slice(8)} myId={me.user.id} />
            : path === '/about' ? <About system={mayI('system')} />
            : path === '/activity' ? <Activity />
            : <Home />}
        </Suspense>
      </div>
    </div>
  );
}

function App() {
  const path = usePath();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(() => api<Me>('GET', '/api/me').then(async (next) => { await enterDemo(next.demo); speakFrom(languageFor(next.user?.language, next.language, ofBrowser())); applyLook(next.look); setMe(next); setError(''); }, (problem: Error) => setError(problem.message)), []);
  useEffect(() => {
    setSignedOutHandler(() => { signedOut(); void forget(); setMe((before) => before && { ...before, user: null }); });
    void refresh();
  }, [refresh]);

  if (error && !me) return <main className="auth"><h1>{t('NotedEh is not answering')}</h1><p className="hint">{error}</p><button type="button" className="button" onClick={refresh}>{t('Try again')}</button></main>;
  if (!me) return null;
  const visiting = tokenOf(path);
  if (visiting) return <Suspense><Visitor token={visiting} path={path} /></Suspense>;
  const enter = () => { navigate('/', { replace: true }); void refresh(); };
  if (path === '/about' && !me.user) return <About back />;
  if (path.startsWith('/join/')) return <Join token={path.slice(6)} workspace={me.workspace} providers={me.providers} onDone={enter} />;
  if (me.needsSetup) return <Setup code={path.startsWith('/setup/') ? path.slice(7) : null} onDone={enter} />;
  if (!me.user && me.demo) return <WhoAreYou people={me.demo.people} />;
  if (!me.user) return <SignIn workspace={me.workspace} providers={me.providers} onDone={() => void refresh()} />;
  return <Workspace me={{ ...me, user: me.user }} refresh={refresh} />;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /><Notices /></StrictMode>);
