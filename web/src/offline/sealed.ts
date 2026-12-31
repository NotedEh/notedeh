// The encrypted pages of Personal without a connection. They are kept as they come from the server, so without the key that
// this browser only has while the space is unlocked, nobody can read them here either. One person writes in there, so there is
// nobody to ask: what two devices of theirs wrote is put together by Yjs. Files are not kept, only text and databases.
import { ApiError } from '../api.ts';
import { getOffline, refreshSealed } from './offline.ts';
import { add, change, readAll, remove, keysOf, read } from './store.ts';
import { t } from '../i18n.ts';

type Entry = { doc: string; seq: number; data: string };
type Sent = { entries: { doc: string; data: string; upTo?: number }[]; drop?: string[] };
type Room = { used: number; max: number };
const keyOf = (space: string, doc: string) => `${space}/${doc}`;
const isUnreachable = (error: unknown) => error instanceof ApiError && error.status === 0;

const waitingOf = async (space: string) => (await readAll('sealedWaiting')).filter((one) => one.space === space);

/** What was written here comes after everything known of the server. The half says that it has no number there yet. */
async function fromDevice(space: string, asked: Map<string, number>): Promise<{ entries: Entry[]; more: false }> {
  const waiting = await waitingOf(space);
  const entries: Entry[] = [];
  for (const [doc, from] of asked) {
    const kept = await read('sealed', keyOf(space, doc));
    const mine = waiting.flatMap(({ body }) => (body as Sent).entries.filter((entry) => entry.doc === doc));
    if (!kept && mine.length === 0) throw new ApiError(0, t('This is not on this device. It shows once you are online again.'));
    const last = kept?.entries.at(-1)?.seq ?? 0;
    entries.push(...(kept?.entries ?? []).filter((entry) => entry.seq > from).map((entry) => ({ doc, ...entry })), ...mine.map(({ data }) => ({ doc, seq: last + 0.5, data })));
  }
  return { entries: entries.sort((a, b) => a.seq - b.seq), more: false };
}

async function keepEntries(space: string, asked: Map<string, number>, entries: Entry[]): Promise<void> {
  for (const [doc, from] of asked) {
    const fresh = entries.filter((entry) => entry.doc === doc).map(({ seq, data }) => ({ seq, data }));
    if (fresh.length === 0 && from > 0) continue;
    await change('sealed', keyOf(space, doc), (now) => ({ key: keyOf(space, doc), entries: from === 0 ? fresh : [...(now?.entries ?? []).filter((entry) => entry.seq <= from), ...fresh] }));
  }
}

/** Sends what was written without a connection, oldest first. One tab at a time. */
async function sendWaiting(space: string, post: (body: unknown) => Promise<unknown>): Promise<void> {
  await navigator.locks.request('noteit-sealed', async () => {
    for (const { n, body } of await waitingOf(space)) { await post(body); await remove('sealedWaiting', [n]); }
  });
  await refreshSealed();
}

/** Stands between Personal and the server. `room` is what the space held when the server last said so. */
export async function throughDevice<T>(space: string, method: string, url: string, body: unknown, user: string, room: Room, ask: (method: string, url: string, body?: unknown) => Promise<unknown>): Promise<T> {
  const { on } = getOffline();
  const address = `/api/vaults/${space}/entries`;
  const post = (what: unknown) => ask('POST', address, what);
  try {
    if (on && getOffline().sealed > 0) await sendWaiting(space, post);
    if (method === 'POST') return await post(body) as T;
    const asked = new Map(new URL(url, location.origin).searchParams.get('docs')!.split(',').map((item) => { const [doc, seq] = item.split(':'); return [doc, Math.floor(Number(seq))] as const; }));
    const answer = await ask('GET', url.replace(/(:\d+)\.\d+/g, '$1')) as { entries: Entry[] };
    if (on) await keepEntries(space, asked, answer.entries).catch(() => { /* the disk is full */ });
    return answer as T;
  } catch (error) {
    if (!on || !isUnreachable(error)) throw error;
    if (method === 'GET') return await fromDevice(space, new Map(new URL(url, location.origin).searchParams.get('docs')!.split(',').map((item) => { const [doc, seq] = item.split(':'); return [doc, Number(seq)]; }))) as T;
    const { entries, drop } = body as Sent;
    // Whatever another device adds meanwhile has to stay, so only what this one knew is replaced.
    await add('sealedWaiting', { space, user, body: { entries: entries.map((entry) => ({ ...entry, ...(entry.upTo !== undefined && { upTo: Math.floor(entry.upTo) }) })), drop } });
    await refreshSealed();
    return room as T;
  }
}

/** Spaces that are gone or closed leave nothing behind. */
export async function dropSealed(keep: string[]): Promise<void> {
  const gone = (await keysOf('sealed') as string[]).filter((key) => !keep.includes(key.split('/')[0]));
  if (gone.length > 0) await remove('sealed', gone);
}

/** Up to which entry each document is on this device already. One with many is fetched anew, because the server has it as a single one by then. */
export async function knownUpTo(space: string, docs: string[]): Promise<Map<string, number>> {
  const known = new Map((await readAll('sealed')).map(({ key, entries }) => [key, entries.length > 60 ? 0 : entries.at(-1)?.seq ?? 0]));
  return new Map(docs.map((doc) => [doc, known.get(keyOf(space, doc)) ?? 0]));
}
