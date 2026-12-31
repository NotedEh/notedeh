import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Page, type User } from './api.ts';
import { Backlinks } from './backlinks.tsx';
import { CommentButton, CommentPanel, useComments } from './comments.tsx';
import { Editor, ReadOnlyContent, type EditorHandle } from './editor/editor.tsx';
import { History } from './history.tsx';
import { DotsIcon, DownloadIcon, GlobeIcon, HistoryIcon, WidthIcon, PageGlyph } from './icons.tsx';
import { colorOf, useConnected, useLivePage, usePeopleHere } from './live.ts';
import { RowProperties } from './database/properties.tsx';
import { useDatabase } from './database/store.ts';
import { DatabaseView } from './database/view.tsx';
import { landedLabel, nameOfArea } from './move.tsx';
import { ImportNote, PageInfo } from './page-info.tsx';
import { KeepItem, OfflineStatus } from './offline/notes.tsx';
import { opened } from './offline/offline.ts';
import { ancestors, findPage, mayI, titleOf, updatePageLocally, usePage, usePages } from './pages.ts';
import { NoPage } from './no-page.tsx';
import { linkTo, navigate } from './router.ts';
import { rememberPage } from './search.tsx';
import { ShareButton } from './share.tsx';
import { removePage } from './sidebar.tsx';
import { CopyItems, StartFrom, TemplateNote } from './templates.tsx';
import { formatDate } from './trash.tsx';
import { holderOf } from './vault/vault.ts';
import { exportPersonal } from './vault/zip.ts';
import { EmojiGrid, notify, notifyError, Popover } from './ui.tsx';
import { t } from './i18n.ts';

/** The title field. While someone types here their own text wins; otherwise it follows what others change. */
function useTitle(id: string, saved: string) {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const focused = useRef(false);
  /** The title before the first letter that was not sent. */
  const before = useRef(saved);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const title = pending.current;
    if (title === null) return;
    api('PATCH', `/api/pages/${id}`, { title }, { was: { title: before.current }, about: { title } }).then(
      () => {
        if (pending.current !== title) return;
        pending.current = null;
        if (!focused.current) setDraft(null);
      },
      (error) => {
        if (error.status === 0 || error.status >= 500) timer.current = setTimeout(flush, 3000);
        else { pending.current = null; notifyError(error); }
      },
    );
  }, [id]);
  useEffect(() => flush, [flush]);

  return {
    title: draft ?? saved,
    change: (value: string) => {
      const clean = value.replace(/\n/g, ' ');
      if (pending.current === null) before.current = saved;
      setDraft(clean);
      pending.current = clean;
      updatePageLocally(id, { title: clean.trim() });
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 400);
    },
    onFocus: () => { focused.current = true; },
    onBlur: () => { focused.current = false; if (pending.current === null) setDraft(null); else flush(); },
  };
}

export default function PageView({ id, me }: { id: string; me: User }) {
  const tree = usePages();
  const entry = usePage(id);
  const isDatabase = entry?.kind === 'database';
  const parent = entry?.parentId ? findPage(entry.parentId) : undefined;
  const isRow = parent?.kind === 'database';
  const store = useDatabase(isDatabase ? id : isRow ? parent.id : null);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const editor = useRef<EditorHandle>(null);
  const connected = useConnected();
  const { page: live, saved, slow, refusedAccess, local } = useLivePage(id, entry?.kind === 'page', entry?.sealed);
  const people = usePeopleHere(isDatabase ? store : live, me);
  // On a page the editor says who is there. A database has no editor.
  useEffect(() => { if (isDatabase) store?.provider?.setAwarenessField('user', { id: me.id, name: me.name, color: colorOf(me.id) }); }, [isDatabase, store, me.id, me.name]);
  const { title, change: changeTitle, ...titleFocus } = useTitle(id, entry?.title ?? page?.title ?? '');
  const isNew = useRef(entry?.title === '');
  const comments = useComments(entry?.sealed ? null : id, isDatabase ? store?.provider : live?.provider, (thread) => editor.current?.scrollToThread(thread));

  // The text of a synced block has no page of its own to show, so its address leads to where it was made.
  const home = entry?.kind === 'synced' ? entry.parentId : null;
  useEffect(() => { if (home) navigate(`/page/${home}`, { replace: true }); }, [home]);

  // Asked again whenever the page enters or leaves the tree, so trash, restore and sharing show up by themselves.
  const known = entry !== undefined;
  const inTree = Boolean(entry);
  const level = entry?.level;
  useEffect(() => {
    if (!tree.loaded || !known) return;
    let current = true;
    api<{ page: Page }>('GET', `/api/pages/${encodeURIComponent(id)}`).then(({ page: loaded }) => {
      if (!current) return;
      setError('');
      setPage(loaded);
      if (loaded.trashRoot) return;
      localStorage.setItem('last-page', id);
      rememberPage(id);
      if (!entry?.sealed) opened(id);
    }, (problem: Error) => { if (current) setError(problem.message); });
    return () => { current = false; };
  }, [id, tree.loaded, known, inTree, level, refusedAccess]);

  // What this person changes is not asked for again. It shows once it is saved.
  const wasSaved = useRef(saved);
  const edited = useCallback(() => setPage((before) => before && { ...before, updatedAt: new Date().toISOString(), updatedBy: me.name, updatedById: me.id }), [me.id, me.name]);
  // Connecting counts as not saved for a moment too, so what was typed here decides.
  const wrote = useRef(false);
  useEffect(() => {
    const doc = live?.doc;
    wrote.current = false;
    if (!doc) return;
    const note = (change: { local: boolean; changed: Map<unknown, unknown> }) => { if (change.local && change.changed.size > 0) wrote.current = true; };
    doc.on('afterTransaction', note);
    return () => doc.off('afterTransaction', note);
  }, [live]);
  useEffect(() => { if (saved && !wasSaved.current && (isDatabase || wrote.current)) { edited(); wrote.current = false; } wasSaved.current = saved; }, [saved, edited, isDatabase]);
  const askAgain = useCallback(() => { api<{ page: Page }>('GET', `/api/pages/${encodeURIComponent(id)}`).then(({ page: loaded }) => setPage(loaded), () => { /* the page itself says what is wrong */ }); }, [id]);
  const dismiss = () => {
    setPage({ ...page!, origin: { ...page!.origin!, seen: true } });
    api('PATCH', `/api/pages/${id}`, { importSeen: true }).catch((error) => { setPage(page); notifyError(error); });
  };

  useEffect(() => { document.title = title || t('Untitled'); }, [title]);
  const closeHistory = useCallback(() => setShowHistory(false), []);

  // Without a connection, nobody can say more about it than that.
  const missing = t('This page is not on this device. You can open it when the connection is back.');
  if (error) return <NoPage message={connected ? error : missing} />;
  if (entry === undefined) return connected || !tree.loaded ? null : <NoPage message={missing} />;
  if (!page) return null;

  if (!entry) {
    if (page.trashRoot === null) return null;
    return (
      <>
        <div className="banner">
          <p>{t('This page is in the trash.')}</p>
          <button type="button" className="button" onClick={() => api('POST', `/api/trash/${page.trashRoot}/restore`).then(() => notify(t('Restored')), notifyError)}>{t('Restore')}</button>
        </div>
        <main className="page">
          <div className="page-head">{page.icon && <div className="page-icon"><PageGlyph icon={page.icon} /></div>}<h1 className="page-title">{page.title || t('Untitled')}</h1></div>
          {page.kind === 'database' ? <p className="hint database-note">{t('Restore this database to see its rows.')}</p> : <ReadOnlyContent content={page.content ?? []} />}
        </main>
      </>
    );
  }

  const editable = entry.level === 'edit';
  // What is in the workspace and My work stays there, so taking copies of them is a permission. A closed Personal space is only for reading.
  const mayExport = entry.space === 'personal' ? editable : mayI('export');
  const mayTrash = entry.space !== 'workspace' || mayI('pages.trash');
  const mayComment = entry.space !== 'workspace' || mayI('comments');
  const closed = entry.space === 'personal' && !editable;
  const { icon } = entry;
  const changeIcon = (value: string) => {
    updatePageLocally(id, { icon: value });
    api('PATCH', `/api/pages/${id}`, { icon: value }, { was: { icon }, about: { title: entry.title } }).catch(notifyError);
  };
  const changeWidth = () => {
    updatePageLocally(id, { wide: !entry.wide });
    api('PATCH', `/api/pages/${id}`, { wide: !entry.wide }).catch((error) => { updatePageLocally(id, { wide: entry.wide }); notifyError(error); });
  };

  return (
    <>
      <header className="topbar">
        <nav aria-label={t('Location')}>
          {entry.space !== 'workspace' && <span>{nameOfArea(entry)}</span>}
          {ancestors(id).map((parent) => <a key={parent.id} {...linkTo(`/page/${parent.id}`)}>{titleOf(parent)}</a>)}
          <span>{title || t('Untitled')}</span>
        </nav>
        {people.length > 0 && (
          <div className="people-here" aria-label={t('Also here: {map}', { map: people.map((person) => person.name).join(', ') })} role="img">
            {people.slice(0, 5).map((person) => <span key={person.id} className="avatar" style={{ background: person.color }} title={person.name}>{person.name[0]}</span>)}
            {people.length > 5 && <span className="avatar more">+{people.length - 5}</span>}
          </div>
        )}
        <OfflineStatus id={id} sealed={entry.sealed} connected={connected} editable={editable} saved={saved} slow={slow} local={local} edited={page.updatedBy ? t('Last edited {day} by {name}', { day: formatDate(page.updatedAt), name: page.updatedBy }) : t('Last edited {day}', { day: formatDate(page.updatedAt) })} />
        <ShareButton page={entry} me={me} />
        {!entry.sealed && <CommentButton comments={comments} />}
        {editable && !isDatabase && <button type="button" className="icon-button width" aria-pressed={entry.wide} aria-label={t('Full width')} title={entry.wide ? t('Make the page narrow, for everyone') : t('Use the full width, for everyone')} onClick={changeWidth}><WidthIcon /></button>}
        {!isDatabase && <button type="button" className="icon-button" aria-label={t('Page history')} title={t('History')} onClick={() => setShowHistory(true)}><HistoryIcon /></button>}
        {!closed && <Popover label={t('Export')} placement="bottom-end" trigger={<button type="button" className="icon-button" aria-label={t('Export or print')} title={t('Export or print')}><DownloadIcon /></button>}>
          {(close) => (
            <div className="menu">
              {mayExport && (entry.sealed
                ? <button type="button" onClick={() => { close(); exportPersonal(holderOf(id), nameOfArea(entry), id).catch(notifyError); }}>{isDatabase ? t('Download as CSV and Markdown') : t('Download as Markdown')}</button>
                : <a href={`/api/export?page=${id}`} download onClick={close}>{isDatabase ? t('Download as CSV and Markdown') : t('Download as Markdown')}</a>)}
              {/* After the menu is gone, so that it is not on the paper. */}
              <button type="button" onClick={() => { close(); setTimeout(() => window.print(), 50); }}>{t('Print or save as PDF')}</button>
              {mayExport && <p className="hint">{t('The download includes the pages and files inside.')}</p>}
            </div>
          )}
        </Popover>}
        {(editable || (mayI('offline') && !entry.sealed)) && (
          <Popover label={t('More')} placement="bottom-end" trigger={<button type="button" className="icon-button" aria-label={t('More for this page')} title={t('More')}><DotsIcon /></button>}>
            {(close) => (
              <div className="menu">
                {!entry.sealed && <KeepItem page={entry} close={close} />}
                {editable && <CopyItems page={entry} close={close} />}
                {editable && mayTrash && <button type="button" className="danger" onClick={() => { close(); removePage(entry, id).catch(notifyError); }}>{t('Move to trash')}</button>}
              </div>
            )}
          </Popover>
        )}
      </header>
      <main className="page" data-wide={isDatabase || undefined} data-full={entry.wide || undefined} data-closed={closed || undefined}>
        <div className="page-head">
          {editable ? (
            <Popover label={t('Page icon')} trigger={<button type="button" className="page-icon" data-empty={!icon || undefined} aria-label={icon ? t('Change icon') : t('Add icon')}>{icon ? <PageGlyph icon={icon} /> : t('Add icon')}</button>}>
              {(close) => (
                <>
                  <EmojiGrid onPick={(char) => { changeIcon(char); close(); }} />
                  {icon && <button type="button" className="button" onClick={() => { changeIcon(''); close(); }}>{t('Remove icon')}</button>}
                </>
              )}
            </Popover>
          ) : icon && <div className="page-icon"><PageGlyph icon={icon} /></div>}
          <textarea className="page-title" rows={1} value={title} placeholder={isDatabase ? t('Untitled database') : t('Untitled')} aria-label={t('Page title')} maxLength={500} readOnly={!editable} autoFocus={isNew.current && editable} {...titleFocus}
            onChange={(event) => { changeTitle(event.target.value); edited(); }}
            onKeyDown={(event) => {
              if ((event.key !== 'Enter' && event.key !== 'ArrowDown') || event.nativeEvent.isComposing) return;
              event.preventDefault();
              editor.current?.focus();
            }} />
        </div>
        {page.origin && !page.origin.seen ? <ImportNote page={page} onDismiss={editable ? dismiss : undefined} /> : <PageInfo page={page} onOpen={askAgain} />}
        <Backlinks key={id} pageId={id} />
        {page.outside && <p className="hint reads-along"><GlobeIcon size={13} /> {t('People from outside can open this page.')}</p>}
        {entry.landed && <p className="hint landed">{`${landedLabel(entry.landed)}. ${entry.landed.byId === me.id ? t('Only you and admins can open it until someone shares it.') : t('Only {name} and admins can open it until someone shares it.', { name: entry.landed.by ?? t('they') })}`}</p>}
        {entry.template && <TemplateNote page={entry} isRow={isRow} />}
        {isRow && store && <RowProperties store={store} rowId={id} />}
        {isDatabase && store && <DatabaseView store={store} />}
        {!live && local && <p className="hint">{connected ? t('Sending what you wrote offline…') : t('The text of this page is not on this device. It shows up when the connection is back.')}</p>}
        {live && editable && <StartFrom page={entry} doc={live.doc} />}
        {live && <Editor key={live.doc.guid} ref={editor} pageId={id} live={live} me={me} editable={editable} comments={entry.sealed ? undefined : mayComment ? comments.inText : { ...comments.inText, onAdd: undefined }} />}
      </main>
      {comments.open && !entry.sealed && <CommentPanel comments={comments} pageId={id} me={me} mayWrite={mayComment} hasText={entry.kind === 'page'} />}
      {showHistory && <History pageId={id} title={title} isRow={isRow} canRestore={editable} onClose={closeHistory} />}
    </>
  );
}
