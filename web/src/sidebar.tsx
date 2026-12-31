import { useEffect, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { PageSummary } from './api.ts';
import { adminTabs } from './admin.tsx';
import { ActivityIcon, BellIcon, ChevronIcon, ColumnsIcon, DatabaseIcon, DotsIcon, ImportIcon, LockIcon, PageGlyph, PeopleIcon, PlusIcon, SearchIcon, TrashIcon } from './icons.tsx';
import { WorkspaceIcon } from './look.tsx';
import { addressOf, usePageAt } from './address.ts';
import { useInbox } from './inbox.ts';
import { VERSION } from './version.ts';
import { areaAt, landedLabel, maySwitch, MoveDialog, nameOfArea, sameArea, type Area } from './move.tsx';
import { amOutside, ancestors, childrenOf, createPage, mayI, movePage, titleOf, trashPage, usePages, type Place } from './pages.ts';
import { peopleTabs } from './people.tsx';
import { PersonalNote } from './vault/screens.tsx';
import { useVault, type PersonalSpace } from './vault/vault.ts';
import { linkTo, navigate, staysHere, usePath } from './router.ts';
import { CopyItems } from './templates.tsx';
import { notify, notifyError, Popover } from './ui.tsx';
import { t } from './i18n.ts';

const OPEN_KEY = 'open-pages';
const readOpen = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')); } catch { return new Set(); } };

const top = ({ space, vault }: Area): Place => ({ parentId: null, space, vault });
const EMPTY = { workspace: '', work: t('Only you see these pages. They stay with the workspace if you leave.'), personal: t('Pages here are only for you.') };
const placeOf = (page: PageSummary): Place => (page.parentId === null ? top(page) : { parentId: page.parentId });

/** `id` is a page, or `area` the heading of a space. */
type Drop = { id: string; zone: 'before' | 'inside' | 'after'; area?: Area };

export async function removePage(page: Pick<PageSummary, 'id' | 'parentId' | 'title'>, currentId: string | null): Promise<void> {
  const leaving = currentId !== null && (currentId === page.id || ancestors(currentId).some((parent) => parent.id === page.id));
  await trashPage(page.id);
  notify(t('Moved “{title}” to the trash', { title: titleOf(page) }));
  if (leaving) navigate(page.parentId ? `/page/${page.parentId}` : '/', { replace: true });
}

/** Out of the workspace counts as well: from My work, a page can be deleted. */
const mayTrash = (page: PageSummary) => page.space !== 'workspace' || mayI('pages.trash');

export function Sidebar({ asking: requests, workspace, onSearch }: { /** What waits for an admin. */ asking: number; workspace: string; onSearch: () => void }) {
  const tree = usePages();
  const { pages, loaded } = tree;
  const path = usePath();
  const unread = useInbox()?.unread ?? 0;
  const currentId = usePageAt(path) ?? null;
  const [open, setOpen] = useState(readOpen);
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [asking, setAsking] = useState<{ page: PageSummary; place: Place; before: string | null } | null>(null);

  const setPageOpen = (id: string, value: boolean) => setOpen((before) => {
    if (before.has(id) === value) return before;
    const next = new Set(before);
    if (value) next.add(id); else next.delete(id);
    localStorage.setItem(OPEN_KEY, JSON.stringify([...next].filter((key) => pages.has(key))));
    return next;
  });

  // Opening a page from a link shows where it sits in the tree.
  useEffect(() => {
    if (currentId) for (const parent of ancestors(currentId)) setPageOpen(parent.id, true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, loaded]);

  const move = (page: PageSummary, place: Place, before: string | null) => {
    if (!sameArea(areaAt(place), page)) setAsking({ page, place, before });
    else movePage(page.id, place, before).catch(notifyError);
  };

  const add = async (place: Place, kind: PageSummary['kind'] = 'page') => {
    try {
      const page = await createPage(place, { kind });
      if (place.parentId) setPageOpen(place.parentId, true);
      navigate(`/page/${page.id}`);
    } catch (error) { notifyError(error); }
  };

  const { spaces, ends } = useVault();
  const areas: (Area & { personal?: PersonalSpace })[] = [
    { space: 'workspace' }, { space: 'work' },
    ...(spaces.length > 0 ? spaces.map((personal) => ({ space: 'personal' as const, vault: personal.first ? undefined : personal.id, personal })) : ends?.off || amOutside() ? [] : [{ space: 'personal' as const }]),
  ];
  const canDrop = (id: string) => {
    const [page, target] = [dragged === null ? undefined : pages.get(dragged), pages.get(id)];
    return page !== undefined && target !== undefined && page !== target && maySwitch(page, target) && !ancestors(id).some((parent) => parent.id === page.id);
  };

  const dragOver = (event: DragEvent, id: string) => {
    if (!canDrop(id)) { setDrop(null); return; }
    event.preventDefault();
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    const at = (event.clientY - box.top) / box.height;
    const zone = at < 0.28 ? 'before' : at > 0.72 ? 'after' : 'inside';
    if (drop?.id !== id || drop.zone !== zone) setDrop({ id, zone });
  };

  const finishDrop = (event: DragEvent) => {
    event.preventDefault();
    const page = dragged && pages.get(dragged);
    const target = drop && pages.get(drop.id);
    if (!page || !drop) return;
    if (drop.area) move(page, top(drop.area), null);
    else if (!target) return;
    else if (drop.zone === 'inside') {
      setPageOpen(target.id, true);
      move(page, { parentId: target.id }, null);
    } else {
      const siblings = childrenOf(target, tree).filter((page) => page.id !== dragged);
      const before = drop.zone === 'before' ? target : siblings[siblings.indexOf(target) + 1];
      move(page, placeOf(target), before?.id ?? null);
    }
    setDragged(null);
    setDrop(null);
  };

  /** The same moves as dragging, for people who use the keyboard: Alt with the arrow keys. */
  const moveByKey = (event: KeyboardEvent, page: PageSummary) => {
    if (!event.altKey) return;
    const siblings = childrenOf(page, tree);
    const index = siblings.indexOf(page);
    const parent = page.parentId ? pages.get(page.parentId) : undefined;
    let step: [Place, string | null] | null = null;
    if (event.key === 'ArrowUp' && index > 0) step = [placeOf(page), siblings[index - 1].id];
    if (event.key === 'ArrowDown' && index < siblings.length - 1) step = [placeOf(page), siblings[index + 2]?.id ?? null];
    if (event.key === 'ArrowRight' && index > 0) { step = [{ parentId: siblings[index - 1].id }, null]; setPageOpen(siblings[index - 1].id, true); }
    if (event.key === 'ArrowLeft' && parent) {
      const uncles = childrenOf(parent, tree);
      step = [placeOf(parent), uncles[uncles.indexOf(parent) + 1]?.id ?? null];
    }
    if (!step) return;
    event.preventDefault();
    movePage(page.id, ...step).catch(notifyError);
  };

  const branch = (place: Place) => (
    <ul>
      {childrenOf(place, tree).map((page) => {
        const isOpen = open.has(page.id);
        const hasChildren = childrenOf({ parentId: page.id }, tree).length > 0;
        return (
          <li key={page.id}>
            <div className="tree-row" data-current={page.id === currentId || undefined} data-drop={drop?.id === page.id ? drop.zone : undefined}
              draggable={page.level === 'edit'} onDragStart={(event) => { setDragged(page.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', titleOf(page)); }}
              onDragEnd={() => { setDragged(null); setDrop(null); }} onDragOver={(event) => dragOver(event, page.id)} onDrop={finishDrop}>
              <button type="button" className="twist" data-open={isOpen || undefined} data-empty={!hasChildren || undefined} tabIndex={page.kind === 'database' ? -1 : undefined} aria-expanded={isOpen}
                aria-label={`${isOpen ? t('Close') : t('Open')} ${titleOf(page)}`} onClick={() => setPageOpen(page.id, !isOpen)}><ChevronIcon size={14} /></button>
              <a {...linkTo(`/page/${page.id}`, (event) => { if (hasChildren && page.kind === 'page' && staysHere(event)) setPageOpen(page.id, !isOpen); })} draggable={false} aria-current={page.id === currentId ? 'page' : undefined} onKeyDown={(event) => moveByKey(event, page)}>
                <PageGlyph icon={page.icon} kind={page.kind} /><span>{titleOf(page)}{page.landed && <em title={landedLabel(page.landed)}>{landedLabel(page.landed)}</em>}</span>{page.restricted && <span className="lock" title={t('Only some people can open this page')}><LockIcon size={12} /></span>}{page.template && <small>{t('Template')}</small>}
              </a>
              <Popover label={t('Options for {title}', { title: titleOf(page) })} trigger={<button type="button" className="icon-button" aria-label={t('Options for {title}', { title: titleOf(page) })}><DotsIcon /></button>}>
                {(close) => (
                  <div className="menu">
                    <button type="button" onClick={() => { close(); navigator.clipboard?.writeText(window.location.origin + addressOf(page.id)).then(() => notify(t('Link copied')), notifyError); }}>{t('Copy link')}</button>
                    {page.level === 'edit' && <CopyItems page={page} close={close} />}
                    {page.level === 'edit' && mayTrash(page) && areas.filter((area) => !sameArea(area, page) && maySwitch(page, area) && !amOutside()).map((area) => (
                      <button key={area.vault ?? area.space} type="button" onClick={() => { close(); move(page, top(area), null); }}>{t('Move to')} {area.space === 'workspace' ? t('the workspace') : nameOfArea(area)}</button>
                    ))}
                    {page.level === 'edit' && mayTrash(page) && <button type="button" className="danger" onClick={() => { close(); removePage(page, currentId).catch(notifyError); }}>{t('Move to trash')}</button>}
                  </div>
                )}
              </Popover>
              {page.level === 'edit' && page.kind === 'page' && !(page.space === 'personal' && ends) && <button type="button" className="icon-button" aria-label={t('Add a page inside {title}', { title: titleOf(page) })} title={t('Add a page inside')} onClick={() => add({ parentId: page.id })}><PlusIcon /></button>}
            </div>
            {isOpen && page.kind === 'page' && (hasChildren ? branch({ parentId: page.id }) : <p className="hint empty">{t('No pages inside')}</p>)}
          </li>
        );
      })}
    </ul>
  );

  const section = (area: (typeof areas)[number]) => {
    const { space, vault, personal } = area;
    const id = vault ?? space;
    const name = nameOfArea(area);
    const place = top(area);
    const locked = personal?.status === 'locked' || personal?.closed;
    const fixed = locked || (space === 'personal' && ends !== null);
    return (
      <section key={id} aria-label={name} onDragOver={(event) => {
        const page = dragged && pages.get(dragged);
        // Between the rows of its own space there is nothing to drop on.
        if (!page || !maySwitch(page, area) || (sameArea(page, area) && page.parentId === null)) { setDrop(null); return; }
        event.preventDefault();
        if (drop?.id !== id) setDrop({ id, zone: 'inside', area });
      }} onDrop={finishDrop}>
        <h2 className="space" data-drop={drop?.id === id || undefined}><span>{name}{personal?.closed && ` (${t('closed')})`}</span>
          {!fixed && (space !== 'workspace' || mayI('pages.top')) && <><button type="button" className="icon-button" aria-label={t('New database in {name}', { name })} title={t('New database')} onClick={() => add(place, 'database')}><DatabaseIcon size={15} /></button>
          <button type="button" className="icon-button" aria-label={t('New page in {name}', { name })} title={t('New page')} onClick={() => add(place)}><PlusIcon /></button></>}</h2>
        {personal && <PersonalNote space={personal} />}
        {branch(place)}
        {space === 'workspace' && amOutside() && childrenOf(place, tree).length === 0 && <p className="hint empty">{t('Pages that someone shares with you show up here.')}</p>}
        {EMPTY[space] && !fixed && childrenOf(place, tree).length === 0 && <p className="hint empty">{EMPTY[space]}</p>}
      </section>
    );
  };

  return (
    <nav className="sidebar" aria-label={t('Pages')}>
      <header>
        <div className="workspace"><WorkspaceIcon /><span>{workspace}</span></div>
        <button type="button" className="quiet" onClick={onSearch}><SearchIcon /> <span className="grow">{t('Search')}</span><kbd>{/Mac|iP/.test(navigator.platform) ? '⌘K' : t('Ctrl K')}</kbd></button>
        <a className="quiet" {...linkTo('/inbox')} data-current={path === '/inbox' || undefined}><BellIcon /> <span className="grow">{t('Inbox')}</span>{unread > 0 && <span className="count" aria-label={t('{unread} unread', { unread })}>{unread > 99 ? '99+' : unread}</span>}</a>
      </header>
      <div className="tree" onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrop(null); }}>
        {areas.map(section)}
      </div>
      <footer>
        <a className="quiet" {...linkTo('/trash')} data-current={path === '/trash' || undefined}><TrashIcon /> {t('Trash')}</a>
        {peopleTabs().length > 0 && <a className="quiet" {...linkTo('/people')} data-current={/^\/people(\/|$)/.test(path) || undefined}><PeopleIcon /> {t('People')}</a>}
        {!amOutside() && <a className="quiet" {...linkTo('/import')} data-current={path === '/import' || undefined}><ImportIcon /> {t('Import')}</a>}
        {adminTabs().length > 0 && <a className="quiet" {...linkTo('/admin')} data-current={/^\/admin(\/|$)/.test(path) || undefined}><ColumnsIcon /> <span className="grow">{t('Admin settings')}</span>{requests > 0 && <span className="count" aria-label={t('{requests} waiting', { requests })}>{requests}</span>}</a>}
        {mayI('activity') && <a className="quiet" {...linkTo('/activity')} data-current={path === '/activity' || undefined}><ActivityIcon /> {t('Activity')}</a>}
        <a className="version" {...linkTo('/about')} aria-label={t('About NotedEh, version {version}', { version: VERSION })} title={t('About NotedEh')}>{t('NotedEh {version}', { version: VERSION })}</a>
      </footer>
      {asking && <MoveDialog {...asking} onClose={() => setAsking(null)} />}
    </nav>
  );
}
