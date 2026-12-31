// How much a Personal space holds, and what happens at the limit that admins set. A full space takes no new pages and
// files. What someone writes on a page that is there still gets stored, so that nobody loses it.
import type { Queryable } from './db.ts';
import { HttpError } from './http.ts';
import { settings } from './settings.ts';

const MB = 1024 * 1024;
/** How far text may go over the limit. Without an end to it, the limit could be ignored by sending files as text. */
const EXTRA = 10 * MB;
/** Something as small as this gets in for longer, or there would be no way to throw anything away. */
const SMALL = 64 * 1024;

/** Everything in an encrypted space: text, history, databases and files. */
export async function sealedBytes(db: Queryable, vaultId: string): Promise<number> {
  const { rows: [{ bytes }] } = await db.query<{ bytes: string }>(
    `SELECT coalesce((SELECT sum(length(data)) FROM vault_entries WHERE vault_id = $1), 0) + coalesce((SELECT sum(size) FROM files WHERE vault_id = $1), 0) AS bytes`, [vaultId],
  );
  return Number(bytes);
}

/** The same for pages of Personal that are not encrypted. */
export async function plainBytes(db: Queryable, userId: string): Promise<number> {
  const { rows: [{ bytes }] } = await db.query<{ bytes: string }>(
    `WITH mine AS (SELECT id, octet_length(content::text) + coalesce(octet_length(ydoc), 0) + octet_length(cells::text) AS bytes FROM pages WHERE owner_id = $1 AND NOT work)
     SELECT coalesce((SELECT sum(bytes) FROM mine), 0) + coalesce((SELECT sum(octet_length(v.content::text)) FROM page_versions v JOIN mine ON mine.id = v.page_id), 0)
          + coalesce((SELECT sum(f.size) FROM files f JOIN mine ON mine.id = f.page_id), 0) AS bytes`, [userId],
  );
  return Number(bytes);
}

export const maxBytes = () => settings.personalMb * MB;
/** What was there before the encryption has to fit in, also when it is more than there may be now. */
const roomFor = async (db: Queryable, vaultId: string, userId: string) => Math.max(maxBytes(), vaultId === userId ? Math.ceil(await plainBytes(db, userId) * 1.2) : 0);
const full = () => new HttpError(413, 'This Personal space is full. It can hold {mb} MB. Delete something from the trash for good, or move pages out of it.', { values: { mb: settings.personalMb } });

/** Before a new page or file. `vaultId` is empty for a space that is not encrypted. The caller holds back other requests that add something. */
export async function requireRoom(db: Queryable, userId: string, vaultId: string | null, added = 0): Promise<void> {
  const used = vaultId ? await sealedBytes(db, vaultId) : await plainBytes(db, userId);
  if (used + added < maxBytes()) return;
  if (vaultId && added > 0 && used + added <= await roomFor(db, vaultId, userId)) return;
  throw full();
}

/** After text was added and other text removed. Says how much there is now. */
export async function checkText(db: Queryable, userId: string, vaultId: string, added: number, removed: number): Promise<number> {
  const used = await sealedBytes(db, vaultId);
  if (used > maxBytes() + EXTRA && added > removed && used > await roomFor(db, vaultId, userId) + EXTRA * (added < SMALL ? 2 : 1)) throw full();
  return used;
}

/** Readable copies of files wait here for a page that leaves Personal. They cannot be more than what is in there. */
export async function requireOpened(db: Queryable, userId: string, added: number): Promise<void> {
  const { rows: [{ sealed, opened }] } = await db.query<{ sealed: string; opened: string }>(
    `SELECT coalesce(sum(size) FILTER (WHERE sealed), 0) AS sealed, coalesce(sum(size) FILTER (WHERE NOT sealed), 0) AS opened FROM files WHERE vault_owner = $1`, [userId],
  );
  if (Number(opened) + added > Number(sealed)) throw new HttpError(413, 'These are more files than there are in Personal.');
}
