import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Awareness } from 'y-protocols/awareness';
import { SCHEMA_VERSION, WORKSPACE_CHANNEL } from '../../shared/schema.ts';
import type { User } from './api.ts';
import { loadInbox } from './inbox.ts';
import { loadMembers, loadPages, refreshPages as refreshSome } from './pages.ts';
import { Slow } from './slow.ts';
import { notifyError } from './ui.tsx';
import { loadReviews, setOnline } from './offline/offline.ts';
import { PageText, setTextAddress, type OpenText } from './offline/text.ts';
import { holderOf, useVault, vaultNews } from './vault/vault.ts';

/** One connection per tab carries every open page and the news about the page tree. */
type Live = { socket: HocuspocusProviderWebsocket; workspace: HocuspocusProvider };
let live: Live | null = null;
let connected = true;
let outdated = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const useConnected = () => useSyncExternalStore(subscribe, () => connected);
/** Tells everything that is open that the connection is there or broke off. */
function setConnected(now: boolean): void {
  connected = now;
  setOnline(now);
  changed();
}
/** True once the server runs a newer version than this tab. */
export const useOutdated = () => useSyncExternalStore(subscribe, () => outdated);

function refused(reason: string): void {
  if (reason !== 'outdated') return;
  outdated = true;
  changed();
}

let refresh: ReturnType<typeof setTimeout> | undefined;
function refreshPages(): void {
  clearTimeout(refresh);
  refresh = setTimeout(() => { loadPages().catch(notifyError); }, 80);
}

/** `onRenamed` is called when an admin gave the workspace another name or look. */
export function connect(onRenamed: () => void): () => void {
  const url = `${window.location.origin.replace(/^http/, 'ws')}/collab`;
  let ended = false;
  let offlineTimer: ReturnType<typeof setTimeout> | undefined;
  const socket = new HocuspocusProviderWebsocket({
    url, delay: 500, minDelay: 300, maxDelay: 10_000,
    onStatus: ({ status }) => {
      if (ended) return;
      if (status === 'connected') {
        clearTimeout(offlineTimer);
        offlineTimer = undefined;
        setConnected(true);
        void loadReviews();
        refreshPages(); // whatever was announced in the meantime
        loadMembers().catch(notifyError);
        void loadInbox();
        vaultNews();
      } else if (connected && !offlineTimer) {
        // A short interruption is normal when someone's access changes, so it is not worth a warning.
        offlineTimer = setTimeout(() => setConnected(false), 2000);
        // Also finds out whether the connection ended because the session did.
        loadPages().catch(() => {});
      }
    },
  });
  // A connection that lost its network looks alive for up to a minute, so start over as soon as the browser says so.
  const onOffline = () => { clearTimeout(offlineTimer); offlineTimer = undefined; setConnected(false); socket.onClose({ event: new CloseEvent('close', { code: 4408, reason: 'offline' }) }); };
  if (!navigator.onLine) setConnected(false);
  setTextAddress(url);
  window.addEventListener('offline', onOffline);
  const workspace = new HocuspocusProvider({
    websocketProvider: socket, name: WORKSPACE_CHANNEL, token: SCHEMA_VERSION, awareness: null,
    onStateless: ({ payload }) => { if (payload === 'name') onRenamed(); else if (payload === 'members') loadMembers().catch(notifyError); else if (payload === 'notifications') void loadInbox(); else if (payload === 'vault') vaultNews(); else if (payload === 'reviews') void loadReviews(); else if (payload.startsWith('pages:')) refreshSome(payload.slice(6).split(',')); else refreshPages(); },
    onAuthenticationFailed: ({ reason }) => refused(reason),
  });
  workspace.attach();
  live = { socket, workspace };
  changed();
  return () => {
    ended = true;
    window.removeEventListener('offline', onOffline);
    clearTimeout(offlineTimer);
    workspace.destroy();
    socket.destroy();
    live = null;
    setTextAddress(null);
    connected = true;
    setOnline(false);
    changed();
  };
}

/** The connection to open further channels on, or null while signed out. */
export const useSocket = () => useSyncExternalStore(subscribe, () => live?.socket ?? null);

/** `provider` is missing for an encrypted page, which does not go through the live connection. */
export type LivePage = OpenText;
export type Person = { id: string; name: string; color: string };

export { colorOf } from '../../shared/people.ts';

/** Opens a page for editing, live or on this device. `page` is null until its content has arrived. */
export function useLivePage(id: string, enabled: boolean, sealed = false): { page: LivePage | null; saved: boolean; /** Saving takes long enough to say so. */ slow: boolean; refusedAccess: boolean; /** Written on this device for now. */ local: boolean } {
  const current = useSyncExternalStore(subscribe, () => live);
  const [page, setPage] = useState<LivePage | null>(null);
  const [saved, setSaved] = useState(true);
  const [slow, setSlow] = useState(false);
  const [refusedAccess, setRefused] = useState(false);
  const [local, setLocal] = useState(false);
  const text = useRef<PageText>(null);
  useVault();
  const personal = sealed ? holderOf(id) : undefined;
  useEffect(() => {
    if (!enabled || !personal) return;
    let current = true;
    const { doc, ready, close } = personal.openText(id);
    const awareness = new Awareness(doc);
    ready.then(() => { if (current) setPage({ awareness, doc }); }, (error) => { if (current) notifyError(error); });
    const patience = new Slow(setSlow);
    let { sent } = personal.sync;
    const show = () => { setSaved(personal.sync.saved); patience.note(personal.sync.saved, personal.sync.sent > sent); ({ sent } = personal.sync); };
    const stop = personal.sync.onSaved(show);
    show();
    const warn = (event: BeforeUnloadEvent) => { if (!personal.sync.saved) event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => { current = false; stop(); window.removeEventListener('beforeunload', warn); awareness.destroy(); setPage(null); setSaved(true); patience.end(); setSlow(false); close(); };
  }, [id, enabled, personal]);
  useEffect(() => {
    if (!enabled || !current || sealed) return;
    const patience = new Slow(setSlow);
    const opened = new PageText(id, current.socket, {
      page: setPage, saved: (now, heard) => { setSaved(now); patience.note(now, heard); }, local: setLocal,
      refused: (no, old) => { if (old) refused('outdated'); setRefused(no); },
    });
    text.current = opened;
    const warn = (event: BeforeUnloadEvent) => { if (opened.unsaved) event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      text.current = null;
      setPage(null);
      setSaved(true);
      setLocal(false);
      opened.end();
      patience.end();
      setSlow(false);
    };
  }, [id, enabled, current, sealed]);
  const online = useConnected();
  useEffect(() => { if (online) text.current?.back(); else text.current?.lost(); }, [online, page]);
  return { page, saved, slow, refusedAccess, local };
}

/** The other people who have this page open, once each. */
export function usePeopleHere(page: { provider?: HocuspocusProvider } | null, me: User): Person[] {
  const [people, setPeople] = useState<Person[]>([]);
  const provider = page?.provider;
  useEffect(() => {
    const awareness = provider?.awareness;
    if (!awareness) return;
    const update = () => {
      const found = new Map<string, Person>();
      for (const state of awareness.getStates().values()) if (state.user?.id && state.user.id !== me.id) found.set(state.user.id, state.user);
      setPeople((before) => (before.map((person) => person.id).join() === [...found.keys()].join() ? before : [...found.values()]));
    };
    awareness.on('change', update);
    update();
    return () => { awareness.off('change', update); setPeople([]); };
  }, [provider, me.id]);
  return people;
}
