// Keeps the encrypted documents of Personal the same in every tab and on every device of one person. Each document is a
// Yjs document. Changes are encrypted here and added to a list on the server, which passes them on without reading them.
import * as Y from 'yjs';
import { fromBase64, seal, toBase64, unseal } from './crypto.ts';
import { t } from '../i18n.ts';

export type Call = <T = unknown>(method: string, url: string, body?: unknown) => Promise<T>;
type Entry = { doc: string; seq: number; data: string };
type Bytes = Uint8Array<ArrayBuffer>;

/** `sealedAs` is the id that a space had when it was encrypted, if that is another one now. `read` changes nothing, and neither does `move`, which tells the server that the space is about to go to My work. */
type Use = { sealedAs?: string; mode?: 'edit' | 'read' | 'move' };
export type OpenDoc = { id: string; doc: Y.Doc; users: number; ready: Promise<void> };
type Held = OpenDoc & { seq: number; count: number; pending: Uint8Array[]; loaded: boolean };

const SAVE_MS = 400;
const RETRY_MS = 3000;
/** With more entries than this, a document is written anew as a single one. */
const MANY_ENTRIES = 40;
const BATCH_BYTES = 8 * 1024 * 1024;
const REMOTE = Symbol('from the server');

export class Sync {
  /** The id of the Personal space. That of the first is the id of the person. */
  readonly space: string;
  private call: Call;
  private key: CryptoKey;
  private sealedAs: string;
  private mode: NonNullable<Use['mode']>;
  private docs = new Map<string, Held>();
  /** Documents to be written as a whole, such as an older version of a page. */
  private whole = new Map<string, Bytes>();
  private drop = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  private ended = false;
  /** How often the server took something. */
  sent = 0;
  /** How much is in the space and may be, in bytes, as the server last said. */
  used = 0;
  max = Infinity;
  /** Hears why the server does not take any more. */
  onRefused: (message: string) => void = () => {};
  private refused = false;
  /** The highest entry number seen. The server never goes below it, except when a backup is put back. */
  last = 0;

  constructor(call: Call, key: CryptoKey, space: string, { sealedAs = space, mode = 'edit' }: Use = {}) {
    this.call = call;
    this.key = key;
    this.space = space;
    this.sealedAs = sealedAs;
    this.mode = mode;
  }

  private place = (id: string) => `noteit:${this.sealedAs}:${id}`;
  seal = (id: string, bytes: Bytes) => seal(this.key, this.place(id), bytes);
  unseal = (id: string, bytes: Bytes) => unseal(this.key, this.place(id), bytes);

  get readOnly(): boolean { return this.mode !== 'edit'; }
  /** For requests that a closed space only answers when it is about to be moved. */
  get why(): string { return this.mode === 'move' ? 'for=move' : ''; }

  /** A full space takes no new pages and files. */
  get full(): boolean { return this.used >= this.max; }
  sized = ({ used, max }: { used: number; max: number }): void => { this.used = used; this.max = max; };
  /** Whether everything is on the server. */
  get saved(): boolean { return this.busy === null && this.whole.size === 0 && this.drop.size === 0 && ![...this.docs.values()].some((held) => held.pending.length > 0); }
  onSaved(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private tell(): void { this.listeners.forEach((listener) => listener()); }

  // --- Reading ---

  /** The decrypted entries of some documents, in order. */
  private async fetch(from: Map<string, number>): Promise<{ id: string; seq: number; bytes: Bytes }[]> {
    const found: { id: string; seq: number; bytes: Bytes }[] = [];
    const ids = [...from.keys()];
    const at = new Map(from);
    for (let start = 0; start < ids.length; start += 100) {
      const batch = ids.slice(start, start + 100);
      for (let more = true; more;) {
        const answer = await this.call<{ entries: Entry[]; more: boolean }>('GET', `/api/vaults/${this.space}/entries?${this.why}&docs=${batch.map((id) => `${id}:${at.get(id)}`).join(',')}`);
        for (const { doc, seq, data } of answer.entries) {
          found.push({ id: doc, seq, bytes: await this.unseal(doc, fromBase64(data)) });
          at.set(doc, seq);
          // What waits on this device comes after the last number, with a half.
          this.last = Math.max(this.last, Math.floor(seq));
        }
        more = answer.more;
      }
    }
    return found;
  }

  /** Opens a document until `close`. Everyone who opens it gets the same one. */
  open(id: string): OpenDoc {
    const known = this.docs.get(id);
    if (known) { known.users++; return known; }
    const doc = new Y.Doc();
    const held: Held = { id, doc, users: 1, seq: 0, count: 0, pending: [], loaded: false, ready: Promise.resolve() };
    this.docs.set(id, held);
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE || this.readOnly) return;
      held.pending.push(update);
      this.schedule(SAVE_MS);
      this.tell();
    });
    held.ready = this.load(held).catch((error) => { if (this.docs.get(id) === held) this.docs.delete(id); throw error; });
    held.ready.catch(() => {}); // whoever waits for it hears of it
    return held;
  }

  private async load(held: Held): Promise<void> {
    // What this tab wrote a moment ago has to be there to be read.
    if (this.whole.has(held.id)) await this.flush();
    this.apply(held, await this.fetch(new Map([[held.id, 0]])));
    held.loaded = true;
    if (held.count > MANY_ENTRIES && !this.readOnly) { held.count = 0; this.compact(held); }
  }

  private apply(held: Held, entries: { seq: number; bytes: Bytes }[]): void {
    const fresh = entries.filter((entry) => entry.seq > held.seq);
    if (fresh.length === 0) return;
    Y.applyUpdate(held.doc, Y.mergeUpdates(fresh.map((entry) => entry.bytes)), REMOTE);
    held.seq = fresh.at(-1)!.seq;
    held.count += fresh.length;
  }

  private compact(held: Held): void {
    void (async () => {
      const { seq } = held;
      const data = toBase64(await this.seal(held.id, Y.encodeStateAsUpdate(held.doc) as Bytes));
      this.sized(await this.call('POST', `/api/vaults/${this.space}/entries`, { entries: [{ doc: held.id, data, upTo: seq }] }));
    })().catch(() => { /* another time */ });
  }

  close(id: string): void {
    const held = this.docs.get(id);
    if (!held || --held.users > 0) return;
    void this.flush().finally(() => { if (held.users === 0 && held.pending.length === 0 && this.docs.get(id) === held) { this.docs.delete(id); held.doc.destroy(); } });
  }

  /** Gets what other tabs and devices added to the open documents. */
  async pull(): Promise<void> {
    const open = [...this.docs.values()].filter((held) => held.loaded);
    if (open.length === 0 || this.ended) return;
    const entries = await this.fetch(new Map(open.map((held) => [held.id, held.seq])));
    for (const held of open) this.apply(held, entries.filter((entry) => entry.id === held.id));
  }

  /** Asks for whatever comes after these numbers, so that this device has it when there is no connection. */
  async keep(from: Map<string, number>): Promise<void> { if (!this.readOnly) await this.fetch(from); }

  /** Documents that are only read once, such as for a search. Those without any entry are left out. */
  async readAll(ids: string[]): Promise<Map<string, Bytes>> {
    await this.flush();
    const parts = new Map<string, Bytes[]>();
    for (const { id, bytes } of await this.fetch(new Map(ids.map((id) => [id, 0])))) {
      const list = parts.get(id);
      if (list) list.push(bytes); else parts.set(id, [bytes]);
    }
    return new Map([...parts].map(([id, list]) => [id, list.length === 1 ? list[0] : Y.mergeUpdates(list) as Bytes]));
  }

  // --- Writing ---

  /** Stores a document as a whole, in place of what was in it. Not for one that is open. */
  write(id: string, bytes: Bytes): void {
    if (this.readOnly) throw new Error(t('This space is closed.'));
    this.drop.delete(id); this.whole.set(id, bytes); this.schedule(SAVE_MS); this.tell();
  }
  remove(ids: string[]): void {
    for (const id of ids) { this.whole.delete(id); this.drop.add(id); const held = this.docs.get(id); if (held) held.pending = []; }
    if (ids.length > 0) { this.schedule(SAVE_MS); this.tell(); }
  }

  private schedule(ms: number): void {
    if (this.ended) return;
    this.timer ??= setTimeout(() => { this.timer = undefined; this.flush().catch(() => this.schedule(RETRY_MS)); }, ms);
  }

  /** Sends everything that is waiting. Fails when the server cannot be reached, and then it is tried again later. */
  async flush(): Promise<void> {
    while (this.busy) await this.busy.catch(() => {});
    if (this.saved || this.ended) return;
    this.busy = this.send();
    this.tell();
    try { await this.busy; this.refused = false; this.sent++; } catch (error) {
      this.busy = null;
      this.schedule(RETRY_MS);
      // Tried again all the same: there is room after something else is deleted. Said only once.
      if ((error as { status?: number }).status === 413 && !this.refused) { this.refused = true; this.onRefused((error as Error).message); }
      throw error;
    } finally { this.busy = null; this.tell(); }
    if (!this.saved) await this.flush();
  }

  private async send(): Promise<void> {
    // As many as the server takes at once. The rest follows.
    const drop = [...this.drop].slice(0, 20_000);
    const jobs: { id: string; bytes: Bytes; upTo?: number; done: () => void }[] = [];
    let size = 0;
    for (const [id, bytes] of this.whole) {
      if (jobs.length > 0 && size > BATCH_BYTES || jobs.length >= 500) break;
      size += bytes.length;
      jobs.push({ id, bytes, upTo: Number.MAX_SAFE_INTEGER, done: () => { if (this.whole.get(id) === bytes) this.whole.delete(id); } });
    }
    for (const held of this.docs.values()) {
      const count = held.pending.length;
      if (count === 0) continue;
      const first = held.pending[0];
      jobs.push({ id: held.id, bytes: Y.mergeUpdates(held.pending) as Bytes, done: () => { if (held.pending[0] === first) held.pending.splice(0, count); } });
    }
    const entries = await Promise.all(jobs.map(async ({ id, bytes, upTo }) => ({ doc: id, data: toBase64(await this.seal(id, bytes)), upTo })));
    this.sized(await this.call('POST', `/api/vaults/${this.space}/entries`, { entries, drop }));
    jobs.forEach((job) => job.done());
    // One that was written again while this was on its way is no longer in the list.
    drop.forEach((id) => this.drop.delete(id));
  }

  end(): void {
    this.ended = true;
    clearTimeout(this.timer);
    for (const held of this.docs.values()) held.doc.destroy();
    this.docs.clear();
  }
}
