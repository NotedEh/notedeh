// The encryption of Personal. Only the browser's own Web Crypto is used, which needs https:// or localhost.
//
//   master key   32 random bytes. Never leaves the browser unlocked, and is only in memory while keys are made.
//   passphrase   PBKDF2 makes a key from it, which locks one copy of the master key. The words lock another.
//   data key     made from the master key. Encrypts everything, and cannot be read back out of the browser's storage.
//   proof        made from the master key too. Shows the server that someone may replace the locked copies.
import { WORDS } from './words.ts';

export type Locked = { rounds: number; salt: string; data: string };
export type Keys = { passphrase: Locked; words: Locked };
export type Opened = { master: Uint8Array<ArrayBuffer>; key: CryptoKey; proof: string };

/** What OWASP recommends for PBKDF2 with SHA-256. The number travels with each locked key, so it can be raised later. */
const ROUNDS = 600_000;
export const WORD_COUNT = 12;

const bytesOf = (text: string) => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

export function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}
export const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** Encrypts bytes for one place. They cannot be opened as if they belonged to another place, so the server cannot swap them. */
export async function seal(key: CryptoKey, place: string, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const iv = random(12);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytesOf(place) }, key, bytes));
  const out = new Uint8Array(iv.length + data.length);
  out.set(iv);
  out.set(data, iv.length);
  return out;
}

export async function unseal(key: CryptoKey, place: string, sealed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: bytesOf(place) }, key, sealed.subarray(12)));
}

async function keyFrom(secret: string, salt: Uint8Array<ArrayBuffer>, rounds: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', bytesOf(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const LOCK = 'noteit vault key';
async function lock(master: Uint8Array<ArrayBuffer>, secret: string): Promise<Locked> {
  const salt = random(16);
  return { rounds: ROUNDS, salt: toBase64(salt), data: toBase64(await seal(await keyFrom(secret, salt, ROUNDS), LOCK, master)) };
}

async function fromMaster(master: Uint8Array<ArrayBuffer>): Promise<Opened> {
  const base = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const use = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: bytesOf(info) });
  return {
    master,
    key: await crypto.subtle.deriveKey(use('noteit vault data'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    proof: toBase64(new Uint8Array(await crypto.subtle.deriveBits(use('noteit vault proof'), base, 256))),
  };
}

export const tidyPassphrase = (value: string) => value.normalize('NFKC').trim();
export const tidyWords = (value: string) => value.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
/** The first word that is not one of ours, which is a typing mistake. */
export const unknownWord = (value: string) => tidyWords(value).split(' ').find((word) => !WORDS.includes(word));
/** 12 of 2048 words, picked at random, are 132 bits. */
export const makeWords = () => [...crypto.getRandomValues(new Uint16Array(WORD_COUNT))].map((number) => WORDS[number % WORDS.length]).join(' ');

export async function makeKeys(passphrase: string, words: string): Promise<{ keys: Keys; opened: Opened }> {
  const master = random(32);
  return { keys: { passphrase: await lock(master, tidyPassphrase(passphrase)), words: await lock(master, tidyWords(words)) }, opened: await fromMaster(master) };
}

/** Null when the secret is not the right one. */
export async function openWith(keys: Keys, by: keyof Keys, secret: string): Promise<Opened | null> {
  const { rounds, salt, data } = keys[by];
  const key = await keyFrom(by === 'words' ? tidyWords(secret) : tidyPassphrase(secret), fromBase64(salt), rounds);
  const master = await unseal(key, LOCK, fromBase64(data)).catch(() => null);
  return master && fromMaster(master);
}

/** The same key, locked with something new. */
export const relock = async (keys: Keys, opened: Opened, by: keyof Keys, secret: string): Promise<Keys> => ({ ...keys, [by]: await lock(opened.master, by === 'words' ? tidyWords(secret) : tidyPassphrase(secret)) });
