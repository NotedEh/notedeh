import type { HocuspocusProvider } from '@hocuspocus/provider';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, type User } from './api.ts';
import { membersIn, piecesOf, suggestPeople, withIds } from './comment-text.ts';
import type { Anchor, Marked } from './editor/commented.ts';
import type { Comments as InText } from './editor/editor.tsx';
import { CheckIcon, CloseIcon, CommentIcon, DotsIcon } from './icons.tsx';
import { markRead, setWantedThread, useInbox, useWantedThread } from './inbox.ts';
import { colorOf } from './live.ts';
import { getMembers, useMembers } from './pages.ts';
import { Outside, PersonLink } from './person.tsx';
import { formatDate } from './trash.tsx';
import { notify, notifyError, Popover } from './ui.tsx';
import { listOf, t } from './i18n.ts';

type Comment = { id: string; authorId: string | null; author: string | null; body: string; createdAt: string; editedAt: string | null };
type Thread = { id: string; anchor: Anchor | null; quote: string; resolvedAt: string | null; resolvedBy: string | null; comments: Comment[] };
type Place = { anchor: Anchor; quote: string } | null;
export type PageComments = {
  threads: Thread[]; canManage: boolean; open: boolean; setOpen: (open: boolean) => void;
  active: string | null; pick: (id: string | null) => void;
  /** Set while someone writes a comment on words they selected. */
  draft: Place; setDraft: (place: Place) => void; focusNew: number;
  /** Threads whose words are still on the page, in the order of the page. */
  places: string[]; reload: () => Promise<void>; inText: InText;
};

const DRAFT = 'draft';

/** The comments on a page, kept up to date over the page's own live connection. */
export function useComments(pageId: string | null, provider: HocuspocusProvider | undefined, scrollTo: (id: string) => void): PageComments {
  const [data, setData] = useState<{ threads: Thread[]; canManage: boolean }>({ threads: [], canManage: false });
  const [open, setOpenState] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [draft, setDraft] = useState<Place>(null);
  const [focusNew, setFocusNew] = useState(0);
  const [places, setPlaces] = useState<string[]>([]);
  const { threads } = data;
  const wanted = useWantedThread();
  const inbox = useInbox();

  const reload = useCallback(async () => {
    if (!pageId) return;
    try { setData(await api('GET', `/api/pages/${pageId}/comments`)); } catch { /* the page says why it cannot be opened, and a lost connection asks again */ }
  }, [pageId]);
  // Also without a connection to the page: this device may know them.
  useEffect(() => {
    void reload();
    if (!provider) return;
    const onNews = ({ payload }: { payload: string }) => { if (payload === 'comments') void reload(); };
    provider.on('stateless', onNews);
    provider.on('synced', reload);
    return () => { provider.off('stateless', onNews); provider.off('synced', reload); };
  }, [provider, reload]);

  // Someone followed a notification here.
  useEffect(() => {
    if (!wanted || !threads.some((thread) => thread.id === wanted)) return;
    setOpenState(true);
    setActive(wanted);
    setWantedThread(null);
    setTimeout(() => scrollTo(wanted), 100);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, threads]);

  // What is on screen does not need to stay in the inbox as unread.
  useEffect(() => {
    if (document.hidden) return;
    markRead((inbox?.notifications ?? []).filter((news) => !news.read && news.pageId === pageId && (open || !news.threadId)));
  }, [inbox, pageId, open]);

  const marked = useMemo((): Marked[] => [
    ...threads.filter((thread) => thread.anchor && (!thread.resolvedAt || thread.id === active)).map(({ id, anchor, quote }) => ({ id, anchor: anchor!, quote })),
    ...(draft ? [{ id: DRAFT, ...draft }] : []),
  ], [threads, active, draft]);
  const setOpen = (next: boolean) => { setOpenState(next); if (!next) { setActive(null); setDraft(null); } };
  const inText: InText = {
    marked, active: draft ? DRAFT : active,
    onPick: (id) => { if (id === DRAFT) return; setOpenState(true); setActive(id); },
    onPlaces: setPlaces,
    onAdd: (place) => { setOpenState(true); setActive(null); setDraft(place); setFocusNew((count) => count + 1); },
  };
  return { ...data, open, setOpen, active, pick: (id) => { setActive(id); if (id) scrollTo(id); }, draft, setDraft, focusNew, places, reload, inText };
}

export function CommentButton({ comments }: { comments: PageComments }) {
  const count = comments.threads.filter((thread) => !thread.resolvedAt).length;
  return (
    <button type="button" className="icon-button comment-button" aria-label={count ? t('Comments, {count} open', { count }) : t('Comments')} title={t('Comments')} aria-pressed={comments.open} onClick={() => comments.setOpen(!comments.open)}>
      <CommentIcon />{count > 0 && <span>{count}</span>}
    </button>
  );
}

/** Where a comment is written. Enter sends it, and @ finds people. */
function Write({ initial = '', placeholder, action, focus, onSend, onCancel }: { initial?: string; placeholder: string; action: string; focus?: number | boolean; onSend: (body: string) => Promise<unknown>; onCancel?: () => void }) {
  const [text, setText] = useState(() => membersIn(initial));
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<ReturnType<typeof suggestPeople>>(null);
  const [choice, setChoice] = useState(0);
  const picked = useRef(new Map<string, string>());
  const field = useRef<HTMLTextAreaElement>(null);
  const cursor = useRef<number | null>(null);
  useEffect(() => {
    if (!focus) return;
    // After the menu or toolbar this came from has closed, because that takes the focus along.
    const timer = setTimeout(() => { field.current?.focus(); field.current?.setSelectionRange(text.length, text.length); });
    return () => clearTimeout(timer);
  }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (cursor.current !== null) { field.current?.setSelectionRange(cursor.current, cursor.current); cursor.current = null; } });

  const look = (value: string, at: number) => { setFound(suggestPeople(value, at)); setChoice(0); };
  const choose = (index: number) => {
    const person = found?.people[index];
    if (!person || !found) return;
    const end = field.current!.selectionStart;
    picked.current.set(person.name, person.id);
    setText(`${text.slice(0, found.at)}@${person.name} ${text.slice(end)}`);
    cursor.current = found.at + person.name.length + 2;
    setFound(null);
    field.current!.focus();
  };
  const send = () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    onSend(withIds(text.trim(), picked.current)).then(() => { setText(''); picked.current.clear(); }, notifyError).finally(() => setBusy(false));
  };
  return (
    <form className="write" onSubmit={(event) => { event.preventDefault(); send(); }}>
      <textarea ref={field} rows={1} value={text} placeholder={placeholder} aria-label={placeholder} maxLength={9000} disabled={busy}
        onChange={(event) => { setText(event.target.value); look(event.target.value, event.target.selectionStart); }} onBlur={() => setFound(null)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (found && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') setFound(null);
            else if (event.key === 'ArrowDown') setChoice((choice + 1) % found.people.length);
            else if (event.key === 'ArrowUp') setChoice((choice + found.people.length - 1) % found.people.length);
            else choose(choice);
          } else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } else if (event.key === 'Escape' && onCancel) { event.stopPropagation(); onCancel(); }
        }} />
      {found && (
        <div className="popover people" role="listbox" aria-label={t('People')}>
          {found.people.map((person, index) => (
            <button key={person.id} type="button" role="option" aria-selected={index === choice} className="suggestion" onMouseDown={(event) => event.preventDefault()} onClick={() => choose(index)}>
              <span className="avatar" style={{ background: colorOf(person.id) }}>{person.name[0]}</span>{person.name}<Outside id={person.id} />
            </button>
          ))}
        </div>
      )}
      {(text.trim() || onCancel) && (
        <div className="row end">
          {onCancel && <button type="button" className="button small" onClick={onCancel}>{t('Cancel')}</button>}
          <button className="button small primary" disabled={busy || !text.trim()}>{action}</button>
        </div>
      )}
    </form>
  );
}

const Body = ({ text }: { text: string }) => (
  <p className="comment-text">{piecesOf(text).map((piece, index) => (
    piece.type === 'person' ? <PersonLink key={index} id={piece.id} className="mention">{piece.text}</PersonLink> : piece.type === 'link' ? <a key={index} href={piece.text} target="_blank" rel="noreferrer noopener">{piece.text}</a> : piece.text
  ))}</p>
);

export function CommentPanel({ comments, pageId, me, mayWrite, hasText }: { comments: PageComments; pageId: string; me: User; /** Without the permission, people can only read what others wrote. */ mayWrite: boolean; hasText: boolean }) {
  const { threads, active, places, draft, reload } = comments;
  const [editing, setEditing] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  useMembers(); // names in the text
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (active) list.current?.querySelector(`[data-id="${active}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [active, threads.length]);

  const save = async (method: string, url: string, body?: unknown) => {
    const { id, unreached = [] } = (await api<{ id?: string; unreached?: string[] }>(method, url, body)) ?? {};
    const names = unreached.map((id) => getMembers().find((member) => member.id === id)?.name ?? t('Someone'));
    if (names.length > 0) notify(t('{names} cannot open this page, so they will not hear about this. Share it with them first.', { names: listOf(names) }));
    await reload();
    return id;
  };
  // Comments on the whole page come first, then the others in the order of the page.
  const rank = (thread: Thread) => (!thread.anchor ? -1 : places.includes(thread.id) ? places.indexOf(thread.id) : 1e6);
  const sorted = [...threads].sort((a, b) => rank(a) - rank(b));
  const resolved = sorted.filter((thread) => thread.resolvedAt);
  const shown = sorted.filter((thread) => !thread.resolvedAt || showResolved || thread.id === active);

  return (
    <aside className="comments" aria-label={t('Comments')} onKeyDown={(event) => { if (event.key === 'Escape') comments.setOpen(false); }}>
      <header><h2>{t('Comments')}</h2><button type="button" className="icon-button" aria-label={t('Close comments')} onClick={() => comments.setOpen(false)}><CloseIcon /></button></header>
      <div className="threads" ref={list}>
        {threads.length === 0 && !draft && <p className="hint">{hasText && mayWrite ? t('Nothing yet. Select words on the page to comment on them, or write about the whole page below.') : t('Nothing yet.')}</p>}
        {shown.map((thread) => {
          const isActive = thread.id === active;
          return (
            <section key={thread.id} className="thread" data-id={thread.id} data-active={isActive || undefined} data-resolved={thread.resolvedAt ? true : undefined} aria-label={t('Comment by {author}', { author: thread.comments[0].author ?? t('someone') })} onClick={() => { if (!isActive) comments.pick(thread.id); }}>
              {thread.quote && <blockquote>{thread.quote}{!thread.resolvedAt && hasText && !places.includes(thread.id) && <small>{t('These words are no longer on the page.')}</small>}</blockquote>}
              {thread.comments.map((comment, index) => (
                <div key={comment.id} className="comment">
                  <div className="comment-head">
                    <span className="avatar" style={{ background: colorOf(comment.authorId ?? '') }}>{(comment.author ?? '?')[0]}</span>
                    <b><PersonLink id={comment.authorId}>{comment.author ?? t('Someone who left')}</PersonLink></b>
                    <small className="grow" title={comment.editedAt ? t('Changed {editedAt}', { editedAt: formatDate(comment.editedAt) }) : undefined}>{formatDate(comment.createdAt)}{comment.editedAt && ` (${t('edited')})`}</small>
                    {index === 0 && mayWrite && <button type="button" className="icon-button" aria-label={thread.resolvedAt ? t('Open again') : t('Resolve')} title={thread.resolvedAt ? t('Open again') : t('Resolve')} data-on={thread.resolvedAt ? true : undefined} onClick={(event) => { event.stopPropagation(); if (isActive && !thread.resolvedAt) comments.pick(null); save('PATCH', `/api/threads/${thread.id}`, { resolved: !thread.resolvedAt }).catch(notifyError); }}><CheckIcon /></button>}
                    {(comment.authorId === me.id || comments.canManage) && (
                      <Popover label={t('Options for this comment')} placement="bottom-end" trigger={<button type="button" className="icon-button" aria-label={t('Options for this comment')}><DotsIcon /></button>}>
                        {(close) => (
                          <div className="menu">
                            {comment.authorId === me.id && mayWrite && <button type="button" onClick={() => { close(); setEditing(comment.id); }}>{t('Edit')}</button>}
                            <button type="button" className="danger" onClick={() => { close(); save('DELETE', `/api/comments/${comment.id}`).catch(notifyError); }}>{t('Delete')}</button>
                          </div>
                        )}
                      </Popover>
                    )}
                  </div>
                  {editing === comment.id
                    ? <Write initial={comment.body} placeholder={t('Edit comment')} action={t('Save')} focus onCancel={() => setEditing(null)} onSend={(body) => save('PATCH', `/api/comments/${comment.id}`, { body }).then(() => setEditing(null))} />
                    : <Body text={comment.body} />}
                </div>
              ))}
              {thread.resolvedAt && <small>{thread.resolvedBy ? t('Resolved by {name}', { name: thread.resolvedBy }) : t('Resolved')}</small>}
              {isActive && mayWrite && <Write placeholder={t('Reply')} action={t('Reply')} onSend={(body) => save('POST', `/api/threads/${thread.id}/comments`, { body })} />}
            </section>
          );
        })}
        {resolved.length > 0 && <button type="button" className="button small" onClick={() => setShowResolved(!showResolved)}>{showResolved ? t('Hide resolved') : t('Show {resolved} resolved', { resolved: resolved.length })}</button>}
      </div>
      {mayWrite ? <footer>
        {draft && <blockquote>{draft.quote}<button type="button" className="icon-button" aria-label={t('Comment on the whole page instead')} title={t('Comment on the whole page instead')} onClick={() => comments.setDraft(null)}><CloseIcon size={12} /></button></blockquote>}
        <Write key={draft ? 'words' : 'page'} placeholder={draft ? t('Comment on these words') : t('Comment on this page')} action={t('Comment')} focus={draft ? comments.focusNew : comments.focusNew > 0 && comments.focusNew}
          onSend={async (body) => {
            const id = await save('POST', `/api/pages/${pageId}/comments`, { body, ...draft });
            comments.setDraft(null);
            if (draft && id) comments.pick(id);
          }} />
      </footer> : <footer><p className="hint">{t('You do not have permission to write comments in the workspace.')}</p></footer>}
    </aside>
  );
}
