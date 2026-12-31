// Encrypts backups with a key that cannot open them again. The server has the public half (BACKUP_KEY); the other
// half, the restore key, is only needed to put a backup back and is kept somewhere else.
//
//   Each file:  "NBK1", a public key made for this file (32 bytes), then blocks of 64 KB, each followed by its tag.
//   Its key:    HKDF over the X25519 secret that the two public keys share, with what the file is as `info`.
//   Each block: AES-256-GCM. The nonce holds its number and whether it is the last, so none can be moved or left out.
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, type KeyObject } from 'node:crypto';

const PUBLIC = 'notedeh-backup-';
const SECRET = 'notedeh-restore-';
/** Keys made before 1.38.0 begin with the older name of NotedEh, and stay good. */
const renamed = (text: string) => text.trim().replace(/^noteit-(?=backup-|restore-)/, 'notedeh-');
const MAGIC = Buffer.from('NBK1');
const BLOCK = 64 * 1024;
const TAG = 16;
/** What Node wants around the 32 bytes of a private X25519 key. */
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');

/** `id` tells keys apart without giving anything away. */
export type BackupKey = { id: string; raw: Buffer; key: KeyObject };
export type RestoreKey = BackupKey & { secret: KeyObject };

const sum = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
/** Four extra bytes, so that a typing mistake is noticed right away. */
const show = (prefix: string, bytes: Buffer) => prefix + Buffer.concat([bytes, sum(bytes).subarray(0, 4)]).toString('base64url');
function read(prefix: string, text: string): Buffer | null {
  const bytes = Buffer.from(text.startsWith(prefix) ? text.slice(prefix.length) : '', 'base64url');
  const raw = bytes.subarray(0, 32);
  return bytes.length === 36 && sum(raw).subarray(0, 4).equals(bytes.subarray(32)) ? raw : null;
}
const rawOf = (key: KeyObject) => Buffer.from(key.export({ format: 'jwk' }).x!, 'base64url');
const publicFrom = (raw: Buffer): BackupKey => ({ id: sum(raw).toString('hex').slice(0, 16), raw, key: createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: raw.toString('base64url') }, format: 'jwk' }) });

export function makeBackupKeys(): { backupKey: string; restoreKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return { backupKey: show(PUBLIC, rawOf(publicKey)), restoreKey: show(SECRET, Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url')) };
}

/** BACKUP_KEY from the settings. Backups that are not encrypted although someone asked for it would be worse than not starting. */
export function readBackupKey(value: string | undefined): BackupKey | null {
  const text = renamed(value ?? '');
  if (!text) return null;
  if (text.startsWith(SECRET)) throw new Error(`BACKUP_KEY holds the restore key. That one must not be on the server: keep it somewhere else, and set the one that starts with ${PUBLIC}`);
  const raw = read(PUBLIC, text);
  if (!raw) throw new Error(`BACKUP_KEY is not complete. It starts with ${PUBLIC} and comes from: node server/make-backup-key.ts`);
  return publicFrom(raw);
}

export function readRestoreKey(value: string): RestoreKey {
  const text = renamed(value);
  if (text.startsWith(PUBLIC)) throw new Error(`That is the key that makes backups. Opening one needs the restore key, which starts with ${SECRET}`);
  const raw = read(SECRET, text);
  if (!raw) throw new Error(`That is not a complete restore key. It starts with ${SECRET}`);
  const secret = createPrivateKey({ key: Buffer.concat([PKCS8, raw]), format: 'der', type: 'pkcs8' });
  return { ...publicFrom(rawOf(createPublicKey(secret))), secret };
}

const fileKey = (secret: KeyObject, other: KeyObject, once: Buffer, raw: Buffer, what: string) => Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey: secret, publicKey: other }), Buffer.concat([once, raw]), `noteit backup ${what}`, 32));
const nonce = (number: number, last: boolean) => { const iv = Buffer.alloc(12); iv[0] = last ? 1 : 0; iv.writeUInt32BE(number, 8); return iv; };

/** Pieces of one size, and which one is the last. There is always a last one, even if it is empty. */
async function* blocks(source: AsyncIterable<Buffer>, size: number): AsyncGenerator<{ data: Buffer; last: boolean }> {
  let held: Buffer[] = [];
  let length = 0;
  for await (const chunk of source) {
    held.push(chunk);
    length += chunk.length;
    if (length <= size) continue;
    let all = Buffer.concat(held);
    // One full piece may be the last, so it waits until there is more.
    for (; all.length > size; all = all.subarray(size)) yield { data: all.subarray(0, size), last: false };
    held = [all];
    length = all.length;
  }
  yield { data: Buffer.concat(held), last: true };
}

/** How large a file of this many bytes is once it is encrypted. */
export const sealedSize = (bytes: number) => MAGIC.length + 32 + bytes + TAG * Math.max(1, Math.ceil(bytes / BLOCK));

/** For a pipeline. `what` names the file, and it only opens again under the same name. */
export const encrypt = (key: BackupKey, what: string) => async function* (source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const once = rawOf(publicKey);
  const secret = fileKey(privateKey, key.key, once, key.raw, what);
  yield Buffer.concat([MAGIC, once]);
  let number = 0;
  for await (const { data, last } of blocks(source, BLOCK)) {
    const cipher = createCipheriv('aes-256-gcm', secret, nonce(number++, last));
    yield Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  }
};

export const decrypt = (key: RestoreKey, what: string) => async function* (source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  const damaged = () => new Error(`This backup is damaged: ${what} cannot be opened.`);
  const START = MAGIC.length + 32;
  let head = Buffer.alloc(0);
  let secret: Buffer | null = null;
  const body = async function* () {
    for await (const chunk of source) {
      if (secret) { yield chunk; continue; }
      head = Buffer.concat([head, chunk]);
      if (head.length < START) continue;
      const once = head.subarray(MAGIC.length, START);
      if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw damaged();
      secret = fileKey(key.secret, publicFrom(once).key, once, key.raw, what);
      yield head.subarray(START);
    }
  };
  let number = 0;
  for await (const { data, last } of blocks(body(), BLOCK + TAG)) {
    if (!secret || data.length < TAG) throw damaged();
    const decipher = createDecipheriv('aes-256-gcm', secret, nonce(number++, last), { authTagLength: TAG });
    decipher.setAuthTag(data.subarray(-TAG));
    try { yield Buffer.concat([decipher.update(data.subarray(0, -TAG)), decipher.final()]); } catch { throw damaged(); }
  }
};
