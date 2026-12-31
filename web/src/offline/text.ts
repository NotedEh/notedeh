// The text of one open page, with or without a connection. While there is one, the live provider sends every letter. When it
// breaks off, the page is written on this device, and once it is back that is put together with what others wrote.
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { mergeBlocks, same, type Block, type Clash } from '../../../shared/merge.ts';
import { SCHEMA_VERSION } from '../../../shared/schema.ts';
import { api, ApiError, type PageSummary } from '../api.ts';
import { getMe, titleOf } from '../pages.ts';
import { ask, getOffline, idFor, isOnline, makesPage, onSent, onTabNews, readCopy, readDrafts, refreshDrafts, saveCopy, seenAt, send, tell, type NewReview } from './offline.ts';
import { remove, saveDraft, settleDraft, type Draft } from './store.ts';
import { t } from '../i18n.ts';
import { notifyError } from '../ui.tsx';

const SAVE_MS = 300;
const SAVE_AGAIN_MS = 5000;
const COPY_MS = 1500;
/** With this many changes since the last copy of the whole text, they are put together. */
const MANY = 400;

const stateOf = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc);
const docOf = (...updates: Uint8Array[]) => { const doc = new Y.Doc(); for (const update of updates) Y.applyUpdate(doc, update); return doc; };

// --- Sending what was written offline ---

let address: string | null = null;
export const setTextAddress = (url: string | null) => { address = url; };

/**
 * Opens a page next to the one on screen, for as long as it takes to change something on it. This has a connection of its
 * own, because one connection cannot have the same page twice.
 */
export async function withLivePage<T>(id: string, run: (doc: Y.Doc) => Promise<T> | T): Promise<T> {
  if (!address || !isOnline()) throw new ApiError(0, t('NotedEh cannot be reached. Check your connection.'));
  const doc = new Y.Doc();
  let settle: { done: () => void; failed: (error: Error) => void } | undefined;
  const wait = (what: Promise<void>) => { const timer = setTimeout(() => settle?.failed(new ApiError(0, t('The server takes too long to answer.'))), 20_000); return what.finally(() => { clearTimeout(timer); }); };
  const next = () => wait(new Promise<void>((done, failed) => { settle = { done, failed }; }));
  const synced = next();
  const socket = new HocuspocusProviderWebsocket({ url: address, delay: 500, minDelay: 300, maxDelay: 2000 });
  const provider = new HocuspocusProvider({
    websocketProvider: socket, name: id, document: doc, awareness: null, token: SCHEMA_VERSION,
    onSynced: () => settle?.done(),
    onUnsyncedChanges: ({ number }) => { if (number === 0) settle?.done(); },
    onAuthenticationFailed: ({ reason }) => settle?.failed(new ApiError(reason === 'outdated' ? 0 : 403, reason === 'outdated' ? t('NotedEh was updated. Reload to go on.') : t('This page is in the trash or not shared with you.'))),
    onClose: () => settle?.failed(new ApiError(0, t('The connection broke off.'))),
  });
  provider.attach();
  try {
    await synced;
    const result = await run(doc);
    if (provider.hasUnsyncedChanges) await next();
    return result;
  } finally { provider.destroy(); socket.destroy(); doc.destroy(); }
}

/** What the other side had when the connection broke off, together with those letters that did arrive. */
function startOf(draft: Draft, remote: Y.Doc): Y.Doc {
  const there = Y.decodeStateVector(Y.encodeStateVector(remote));
  const arrived = draft.sent.map((update) => [...Y.parseUpdateMeta(update).to].every(([client, clock]) => (there.get(client) ?? 0) >= clock));
  // Taking something out has no number of its own. It arrived if something that was sent later did.
  const last = draft.sent.findLastIndex((update, at) => arrived[at] && Y.parseUpdateMeta(update).to.size > 0);
  return docOf(draft.base, ...draft.sent.slice(0, last + 1));
}

const isEmpty = (blocks: Block[]) => blocks.every((block) => block.type === 'paragraph' && !(block.content as unknown[] | undefined)?.length && !block.children?.length);
const textOf = (clash: Clash) => ({ kind: clash.kind, id: clash.id, base: clash.base, mine: clash.mine, after: clash.after });

/** Puts what was written offline together with the page as it is now. Whatever needs a person is written down for them. */
export async function sendDraft(draft: Draft): Promise<void> {
  const { blocksOf, applyBlocks } = await import('../../../shared/patch.ts');
  const { pages } = await api<{ pages: PageSummary[] }>('GET', `/api/lookup?ids=${draft.id}`, undefined, { direct: true });
  const page = pages.find((one) => one.id === draft.id);
  const mineDoc = docOf(draft.mine);
  const mine = blocksOf(mineDoc);
  const review = async (part: unknown, more: Pick<NewReview, 'kind' | 'data'>) => ask({ id: await idFor(draft.user, draft.key, draft.since, part), pageId: draft.id, since: draft.since, ...more });
  let how: 'same' | 'merged' | 'gone' = 'gone';
  if (page?.level !== 'edit') {
    await review('page', { kind: 'refused', data: { what: 'text', title: draft.title, mine, message: page ? t('You can only read this page now.') : t('This page was deleted, or it is not shared with you anymore.') } });
  } else {
    how = await withLivePage(draft.id, async (remote): Promise<'same' | 'merged'> => {
      const start = startOf(draft, remote);
      if (Y.equalSnapshots(Y.snapshot(start), Y.snapshot(remote))) {
        // Nobody else changed anything, so it goes in as if it had been typed just now.
        Y.applyUpdate(remote, draft.mine);
        return 'same';
      }
      const before = blocksOf(remote);
      if (same(mine, before)) return 'merged';
      // A page that was made on this device is empty on the server, whatever that has for an empty line.
      const base = isEmpty(blocksOf(start)) && isEmpty(before) ? before : blocksOf(start);
      const untouched = same(base, before);
      let kept: string | null = null;
      if (!untouched) kept = (await api<{ before: string | null }>('POST', `/api/pages/${draft.id}/offline-version`, { content: mine }, { direct: true })).before;
      for (let tries = 0; ; tries++) {
        const theirs = blocksOf(remote);
        const merged = mergeBlocks(base, mine, theirs);
        const ask = async () => {
          for (const clash of merged.clashes) await review(clash.id, { kind: 'text', data: { title: draft.title, before: kept, clash: textOf(clash) } });
          // Only worth a look where both sides did something.
          if (!untouched && (merged.taken.length > 0 || merged.removed > 0)) await review('merged', { kind: 'merged', data: { title: draft.title, before: kept, taken: merged.taken, removed: merged.removed } });
        };
        // Someone who never stops typing: it goes in at once, with nothing in between, and the questions follow.
        if (tries === 20) { applyBlocks(remote, merged.blocks); await ask(); return 'merged'; }
        await ask();
        // Someone may have typed on while that was written down. Then it is compared again, because this must not undo a letter.
        if (!same(blocksOf(remote), theirs)) continue;
        applyBlocks(remote, merged.blocks);
        return 'merged';
      }
    });
  }
  const left = await settleDraft(draft.key, draft.mine);
  settled.set(draft.key, { how, used: draft.mine });
  tell({ settled: draft.key, used: draft.mine, how });
  mineDoc.destroy();
  if (left) { const more = (await readDrafts()).find((one) => one.key === draft.key); if (more && how !== 'gone') await sendDraft(more); }
}
const settled = new Map<string, { how: 'same' | 'merged' | 'gone'; used: Uint8Array }>();
onTabNews((news) => { if ('settled' in news) settled.set(news.settled, news); });

// --- One open page ---

/**
 * Leaving a page tells the server, and without a connection that message would wait in line. The server would get it after
 * someone opened the page again, and take it as leaving once more.
 */
export function letGo(provider: HocuspocusProvider): void {
  const { status, configuration: { providerMap } } = provider.configuration.websocketProvider;
  if (status !== 'connected' && providerMap.get(provider.effectiveName) === provider) providerMap.delete(provider.effectiveName);
}

export type OpenText = { provider?: HocuspocusProvider; awareness: Awareness; doc: Y.Doc };
type On = {
  page: (page: OpenText | null) => void;
  /** Whether everything is on the server, or on its way there is no longer needed. `heard`: the server took something just now. */
  saved: (saved: boolean, heard?: boolean) => void;
  refused: (refused: boolean, outdated: boolean) => void;
  /** Written on this device, and being put together with what others wrote. */
  local: (local: boolean) => void;
};

export class PageText {
  private id: string;
  private socket: HocuspocusProviderWebsocket;
  private on: On;
  private doc!: Y.Doc;
  private awareness!: Awareness;
  private provider: HocuspocusProvider | undefined;
  private shown = false;
  private ended = false;
  /** What the server has for sure, and what happened since. `own` was made here. */
  private base!: Uint8Array;
  private log: { update: Uint8Array; own: boolean }[] = [];
  private confirmed = 0;
  private copyTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set while this page is written without a connection. */
  private draft: Omit<Draft, 'mine'> | null = null;
  private changed = false;
  /** Being written to the disk of this device. */
  private saving = 0;
  private warned = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private returning = false;
  private stops: (() => void)[] = [];

  constructor(id: string, live: HocuspocusProviderWebsocket, on: On) {
    this.id = id;
    this.socket = live;
    this.on = on;
    this.stops.push(onSent(() => { if (isOnline()) this.back(); }));
    this.stops.push(onTabNews((news) => { if ('draft' in news && news.draft === this.draft?.key) Y.applyUpdate(this.doc, news.update, 'tab'); }));
    if (isOnline() && !getOffline().drafts.has(id) && !makesPage(id)) this.live(new Y.Doc());
    else if (isOnline()) void this.waitForSending();
    else void this.fromDevice();
  }

  // --- With a connection ---

  private live(doc: Y.Doc, awareness = new Awareness(doc)): void {
    [this.doc, this.awareness] = [doc, awareness];
    // A document that was written on this device is on the server by now.
    this.fold();
    doc.off('update', this.write);
    doc.on('update', this.track);
    let waiting = 0;
    const provider = new HocuspocusProvider({
      // A page can be open more than once in a tab, such as a synced block that is on a page twice, or in the page and in its history.
      websocketProvider: this.socket, name: this.id, sessionAwareness: true, document: doc, awareness, token: SCHEMA_VERSION,
      onSynced: () => { if (this.provider === provider && !this.ended) { this.shown = true; this.on.page({ provider, doc, awareness }); } },
      onUnsyncedChanges: ({ number }) => {
        if (this.provider !== provider || this.draft) return;
        this.on.saved(number === 0, number < waiting);
        waiting = number;
        if (number === 0) { this.confirmed = this.log.length; this.copy(); }
      },
      onAuthenticated: () => { if (this.provider === provider) this.on.refused(false, false); },
      onAuthenticationFailed: ({ reason }) => { if (this.provider === provider) this.on.refused(reason !== 'outdated', reason === 'outdated'); },
    });
    this.provider = provider;
    provider.attach();
  }

  private track = (update: Uint8Array, origin: unknown): void => { this.log.push({ update, own: origin !== this.provider }); };
  /** Keeps a copy of what the server has, not at every letter. */
  private copy(): void {
    if (this.log.length > MANY) this.fold();
    this.copyTimer ??= setTimeout(() => {
      this.copyTimer = undefined;
      if (this.ended || this.draft || !this.provider?.synced || this.provider.hasUnsyncedChanges) return;
      this.fold();
      void saveCopy(this.id, this.base).catch(() => { /* the disk is full */ });
    }, COPY_MS);
  }
  private fold(): void { this.base = stateOf(this.doc); this.log = []; this.confirmed = 0; }

  // --- Without one ---

  /** The connection broke off. */
  lost(): void {
    if (this.ended || this.draft) return;
    if (!getOffline().on) return; // the provider sends what it has once the connection is back
    if (!this.shown) { this.drop(); void this.fromDevice(); return; }
    const own = this.log.slice(this.confirmed).filter((entry) => entry.own).map((entry) => entry.update);
    const base = Y.mergeUpdates([this.base, ...this.log.filter((entry, at) => at < this.confirmed || !entry.own).map((entry) => entry.update)]);
    letGo(this.provider!);
    this.provider!.detach();
    // The last copy can be a moment old.
    void saveCopy(this.id, base).catch(() => {});
    this.local({ key: crypto.randomUUID(), base, sent: own, since: seenAt() });
    if (own.length > 0) { this.changed = true; void this.save(); }
  }

  private local(draft: Pick<Draft, 'key' | 'base' | 'sent' | 'since'>): void {
    this.draft = { ...draft, id: this.id, user: getMe().id, title: '' };
    this.changed = false;
    this.doc.off('update', this.track);
    this.doc.on('update', this.write);
    this.on.saved(true);
    this.on.local(true);
  }

  private write = (update: Uint8Array, origin: unknown): void => {
    if (origin === 'tab' || !this.draft) return;
    this.changed = true;
    tell({ draft: this.draft.key, id: this.id, update });
    this.saveTimer ??= setTimeout(() => { void this.save(); }, SAVE_MS);
  };
  private async save(): Promise<void> {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.changed || !this.draft) return;
    this.changed = false;
    this.saving++;
    try {
      const { findPage } = await import('../pages.ts');
      await saveDraft({ ...this.draft, title: titleOf(findPage(this.id) ?? { title: '' }), mine: stateOf(this.doc) });
      this.on.saved(true);
      await refreshDrafts();
      if (isOnline()) this.back();
    } catch {
      this.changed = true;
      this.on.saved(false);
      if (!this.warned) notifyError(new Error(t('This device could not keep what you just wrote. Leave this tab open. It tries again every few seconds. Often the device is full, and then it helps to delete something.')));
      this.warned = true;
      // The disk is full, for example. There may be room again before the next letter.
      if (!this.ended) this.saveTimer ??= setTimeout(() => { void this.save(); }, SAVE_AGAIN_MS);
    } finally { this.saving--; }
  }

  /** Opens the page from what is on this device: what was written here before, or the last copy. */
  private async fromDevice(): Promise<void> {
    const before = (await readDrafts().catch(() => [])).find((draft) => draft.id === this.id && draft.user === getMe().id);
    let copy = before?.mine ?? await readCopy(this.id).catch(() => undefined);
    let base = copy;
    // Made on this device, so the server starts from nothing.
    if (!copy && makesPage(this.id)) { copy = (await import('../../../shared/content.ts')).blocksToUpdate([]); base = stateOf(new Y.Doc()); }
    if (this.ended || this.draft || this.provider) return;
    if (!copy) { if (isOnline()) this.live(new Y.Doc()); else this.on.local(true); return; }
    this.doc = docOf(copy);
    this.awareness = new Awareness(this.doc);
    this.local(before ?? { key: crypto.randomUUID(), base: base!, sent: [], since: seenAt() });
    this.shown = true;
    this.on.page({ doc: this.doc, awareness: this.awareness });
    if (isOnline()) this.back();
  }

  private drop(): void {
    if (this.provider) { letGo(this.provider); this.provider.destroy(); }
    this.provider = undefined;
  }

  // --- When it is back ---

  private async waitForSending(): Promise<void> {
    if (!await send() && (getOffline().drafts.has(this.id) || makesPage(this.id) || !isOnline())) { await this.fromDevice(); return; }
    if (!this.ended && !this.provider && !this.draft) this.live(new Y.Doc());
  }

  /** The connection is there again. What was written here goes first, and then the page is live again. */
  back(): void {
    if (this.ended || !this.draft || this.returning) {
      if (!this.ended && !this.draft && !this.provider) this.live(new Y.Doc());
      return;
    }
    this.returning = true;
    void (async () => {
      const { key } = this.draft!;
      for (;;) {
        await this.save();
        if (!(await readDrafts()).some((draft) => draft.key === key)) {
          if (this.changed) continue;
          break;
        }
        const all = await send();
        if (!isOnline()) return;
        // Something else that is stuck does not concern this page.
        if (!all && (await readDrafts()).some((draft) => draft.key === key)) return;
      }
      if (this.ended || !isOnline()) return;
      const end = settled.get(key);
      const { doc, awareness } = this;
      this.draft = null;
      this.on.local(false);
      if (!end || end.how === 'same') {
        if (this.provider) { doc.off('update', this.write); this.fold(); doc.on('update', this.track); this.provider.attach(); } else this.live(doc, awareness);
        return;
      }
      // The page says something else now, so the editor starts again from what the server has.
      this.shown = false;
      this.on.page(null);
      this.drop();
      this.live(new Y.Doc());
      setTimeout(() => { awareness.destroy(); doc.destroy(); });
    })().catch(() => { /* tried again when the connection is back */ }).finally(() => { this.returning = false; });
  }

  /** Whether closing the tab now would lose something. */
  get unsaved(): boolean { return this.draft ? this.changed || this.saving > 0 : Boolean(this.provider?.hasUnsyncedChanges); }

  end(): void {
    this.ended = true;
    this.stops.forEach((stop) => stop());
    clearTimeout(this.copyTimer);
    const { provider, awareness, doc } = this;
    if (this.draft) { void this.save().finally(() => { provider?.destroy(); awareness.destroy(); doc.destroy(); }); return; }
    if (!provider) return;
    if (provider.synced && !provider.hasUnsyncedChanges) { void saveCopy(this.id, stateOf(doc)).catch(() => {}); }
    // Leaving a page while something is on its way must not drop it, so it closes once everything is sent.
    if (!provider.hasUnsyncedChanges) { letGo(provider); provider.destroy(); return; }
    provider.setAwarenessField('user', null);
    provider.on('unsyncedChanges', ({ number }: { number: number }) => { if (number === 0) setTimeout(() => provider.destroy()); });
  }
}

/** Takes away what someone wrote offline without sending it. */
export const dropDrafts = async (keys: string[]) => { await remove('drafts', keys); await refreshDrafts(); };
export type { Block };
