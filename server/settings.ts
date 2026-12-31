// What admins can change in the app, without a restart. The environment (.env) gives the values to start from.
// Everything that decides who can reach the server or read its backups stays there: the database password, TRUSTED_PROXIES
// and BACKUP_KEY. Someone who gets hold of an admin account cannot change those.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { PERMISSIONS, type Permission } from '../shared/permissions.ts';
import { isLanguage, say, STANDARD, type Language, type Said } from '../shared/i18n.ts';
import { CHATS, isChat, type Chat, type Way } from '../shared/news.ts';
import { keepSession } from './accounts.ts';
import { record } from './activity.ts';
import { address } from './address.ts';
import { ChatError, services, type Bot } from './chat/services.ts';
import { config } from './config.ts';
import { transaction, type Queryable } from './db.ts';
import { HttpError, readJson, text, type Router, type User } from './http.ts';
import { sendTest } from './mail/letters.ts';
import { MailError, plainAddress, type MailServer } from './mail/smtp.ts';
import { refuseSettings } from './demo/mode.ts';
import { RateLimit } from './ratelimit.ts';
import { permissionsOf } from './permissions.ts';
import type { Realtime } from './realtime.ts';
import { checkClient, googleRedirect, setGoogle } from './sso.ts';

const MB = 1024 * 1024;
type Numbers = { uploadMb: number; importMb: number; backupHours: number; backupKeep: number; activityDays: number; personalSpaces: number; personalMb: number };
/** Whether there can be links that let people read a page without an account. `none` also stops the ones that are there. Who makes them is a permission. */
const LINKS = ['none', 'on'] as const;
type Plain = Numbers & { language: Language; linkPreviews: boolean; externalLinks: (typeof LINKS)[number] };
/** `words` says whether what someone wrote may be in an email. Without it, an email only says where to look. */
type StoredMail = Omit<MailServer, 'password'> & { /** Encrypted, like the one of Google. */ secret: string | null; words: boolean; /** Older news is not sent any more. */ since: string };
export type Mail = MailServer & { words: boolean; since: string };
type StoredChat = Bot & { /** The token of the bot, encrypted. */ secret: string; words: boolean };
export type ChatBot = Bot & { token: string; words: boolean };
type StoredClient = { clientId: string; /** Encrypted with the key in the data folder. */ secret: string };

const defaults: Plain = {
  language: STANDARD,
  uploadMb: config.maxUploadBytes / MB, importMb: config.maxImportBytes / MB, backupHours: config.backupHours, backupKeep: config.backupKeep, linkPreviews: config.linkPreviews, externalLinks: config.demo ? 'none' : 'on', activityDays: config.activityDays, personalSpaces: 1, personalMb: 50,
};
/** Few old backups, none at all, or a short memory of who did what takes access to the server: with an admin account alone nobody can get rid of them. */
const RANGES: Record<keyof Numbers, { label: string; min: number; max: number }> = {
  uploadMb: { label: say('The largest file'), min: 1, max: 5000 },
  importMb: { label: say('The largest import'), min: 1, max: 20_000 },
  backupHours: { label: say('The time between backups'), min: 1, max: 168 },
  backupKeep: { label: say('The number of backups'), min: 3, max: 365 },
  activityDays: { label: say('The time that activity is kept'), min: 30, max: 1095 },
  personalSpaces: { label: say('The number of Personal spaces'), min: 1, max: 5 },
  personalMb: { label: say('The size of a Personal space'), min: 10, max: 100_000 },
};
const isNumber = (key: string): key is keyof Numbers => Object.hasOwn(RANGES, key);

/** What counts now. Read these each time, because they can change while NotedEh runs. */
export const settings = { ...defaults, /** Where email goes out, once an admin set it up. */ mail: null as Mail | null, /** The bots that people can get messages from. */ chats: {} as Partial<Record<Chat, ChatBot>>, get maxUploadBytes(): number { return this.uploadMb * MB; }, get maxImportBytes(): number { return this.importMb * MB; } };
/** The last change counts: when PUBLIC_URL is another one than it was when an admin chose this address, that one is newer. It is the way back in when nobody can sign in at the address. */
type StoredAddress = { url: string; insteadOf: string };
/** Personal is off from `until` on. `closed` says that everything was moved or closed by then. `remindAt` is when people hear about it again, and null once they did. */
export type PersonalEnd = { until: string; by: string; closed: boolean; remindAt?: string | null };
let stored: Partial<Plain> & { google?: StoredClient; mail?: StoredMail; slack?: StoredChat; discord?: StoredChat; address?: StoredAddress; personalOff?: PersonalEnd } = {};
/** What an admin chose for everyone, or whoever set this up. */
export const workspaceLanguage = (): Language | null => stored.language ?? null;
/** Changed in personal.ts. */
export const personalEnd = (): PersonalEnd | null => stored.personalOff ?? null;
/** There is a secret in the database, but not the key to it. */
let unreadable = false;
let mailUnreadable = false;
let chatsUnreadable: Chat[] = [];

// --- Secrets ---

// The key is in a file next to the uploads, which backups leave out: a copy of the database gives nothing away.
const keyFile = () => path.join(config.dataDir, 'settings.key');
async function readKey(): Promise<Buffer | null> {
  const found = await readFile(keyFile(), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return null; });
  if (found === null) return null;
  const key = Buffer.from(found.trim(), 'hex');
  return key.length === 32 ? key : null;
}
async function makeKey(): Promise<Buffer> {
  await mkdir(config.dataDir, { recursive: true });
  const key = randomBytes(32);
  await writeFile(keyFile(), `${key.toString('hex')}\n`, { mode: 0o600 });
  return key;
}

/** What a secret is for is part of the encryption, so that one cannot be put in the place of another. */
type Purpose = 'google' | 'mail' | Chat;
const label = (purpose: Purpose) => Buffer.from(`noteit settings: ${purpose}`);
async function seal(secret: string, purpose: Purpose): Promise<string> {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', (await readKey()) ?? (await makeKey()), nonce).setAAD(label(purpose));
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64');
}
async function unseal(sealed: string, purpose: Purpose): Promise<string | null> {
  const key = await readKey();
  if (!key) return null;
  const bytes = Buffer.from(sealed, 'base64');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 }).setAAD(label(purpose)).setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  } catch { return null; }
}

// --- Reading and changing ---

/** Reads what admins changed. Before the update that brings the table, there is nothing to read. */
export async function loadSettings(db: Queryable): Promise<void> {
  const { rows: [{ there }] } = await db.query<{ there: boolean }>(`SELECT to_regclass('public.settings') IS NOT NULL AS there`);
  const { rows } = there ? await db.query<{ key: string; value: unknown }>('SELECT key, value FROM settings') : { rows: [] };
  stored = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  if (stored.address && stored.address.insteadOf !== config.publicUrl) delete stored.address;
  address.url = stored.address?.url ?? config.publicUrl;
  const { google, mail, slack, discord, address: _address, personalOff: _personalOff, ...plain } = stored;
  Object.assign(settings, defaults, plain);
  const secret = google ? await unseal(google.secret, 'google') : null;
  unreadable = google !== undefined && secret === null;
  if (unreadable) console.error(`The Google client secret in the settings cannot be read, because ${keyFile()} is missing or another one. Enter the secret again under Admin settings.`);
  const password = mail?.secret ? await unseal(mail.secret, 'mail') : '';
  mailUnreadable = mail !== undefined && password === null;
  if (mailUnreadable) console.error(`The password of the mail server in the settings cannot be read, because ${keyFile()} is missing or another one. Enter it again under Admin settings.`);
  const { secret: _secret, ...server } = mail ?? {};
  settings.mail = mail && password !== null ? { ...server as Omit<StoredMail, 'secret'>, password } : null;
  settings.chats = {};
  chatsUnreadable = [];
  for (const [service, bot] of Object.entries({ slack, discord }) as [Chat, StoredChat | undefined][]) {
    if (!bot) continue;
    const token = await unseal(bot.secret, service);
    if (token !== null) settings.chats[service] = { id: bot.id, name: bot.name, words: bot.words, token };
    else {
      chatsUnreadable.push(service);
      console.error(`The ${CHATS[service]} token in the settings cannot be read, because ${keyFile()} is missing or another one. Enter it again under Admin settings.`);
    }
  }
  setGoogle(google && secret !== null ? { clientId: google.clientId, clientSecret: secret } : config.google);
}

/** A new Google client, checked with Google. Without a secret, the one that is there stays. */
async function readClient(value: unknown): Promise<StoredClient> {
  const from = value as { clientId?: unknown; clientSecret?: unknown };
  const clientId = text(from?.clientId, 'Client ID', { min: 1, max: 200 });
  if (!/^[\w.-]+$/.test(clientId)) throw new HttpError(400, 'That is not a client ID. Copy it from the Google Cloud console, it ends in “.apps.googleusercontent.com”.');
  const kept = stored.google?.clientId === clientId ? stored.google.secret : null;
  const secret = text(from.clientSecret ?? '', 'Client secret', { max: 200 }) || (kept && (await unseal(kept, 'google')));
  if (!secret) throw new HttpError(400, 'Enter the client secret as well.');
  if (/\s/.test(secret)) throw new HttpError(400, 'A client secret has no spaces in it. Copy it again.');
  if ((await checkClient({ clientId, clientSecret: secret })) === 'refused') throw new HttpError(400, 'Google does not accept this client ID and secret. Copy both again from the Google Cloud console.');
  return { clientId, secret: await seal(secret, 'google') };
}

/** Ports that mail servers take mail on. With any port, an admin account could be used to look around in the network of the server. */
const MAIL_PORTS = [25, 465, 587, 2465, 2525, 2587];
const mailTests = new RateLimit(20, 10 * 60_000);

/** Another mail server, which has to take a message for the admin before it counts. Without a password, the one that is there stays, but only for the same server: it must not go to another one. */
async function readMail(value: unknown, admin: User, workspace: string): Promise<StoredMail> {
  const from = (value ?? {}) as Record<string, unknown>;
  const host = text(from.host, 'Mail server', { min: 1, max: 253 }).toLowerCase();
  if (!/^[a-z0-9.-]+$|^[0-9a-f:.]+$/.test(host)) throw new HttpError(400, 'Enter only the name of the mail server, such as smtp.example.com.');
  const port = Number(from.port);
  if (!MAIL_PORTS.includes(port)) throw new HttpError(400, 'Mail servers use the ports {ports}.', { values: { ports: MAIL_PORTS.join(', ') } });
  const { security, words } = from;
  if (security !== 'tls' && security !== 'starttls' && security !== 'none') throw new HttpError(400, 'Choose how the connection is encrypted.');
  if (typeof words !== 'boolean') throw new HttpError(400, 'Say whether emails can have the text of comments in them.');
  const user = text(from.user ?? '', 'User name', { max: 254 });
  const sender = plainAddress(text(from.from, 'Sender', { min: 1, max: 254 }));
  if (!sender) throw new HttpError(400, 'The sender has to be an email address, such as notes@example.com.');
  if (typeof from.password === 'string' && from.password.length > 500) throw new HttpError(400, 'That password is too long.');
  // As it was typed: a password can have a space at the end.
  let password = user && typeof from.password === 'string' ? from.password : '';
  if (user && security === 'none') throw new HttpError(400, 'A password is only sent over an encrypted connection. Choose TLS or STARTTLS, or leave the user name empty.');
  if (user && !password) {
    const old = stored.mail;
    const same = old && old.host === host && old.port === port && old.security === security && old.user === user;
    password = (same && old.secret && (await unseal(old.secret, 'mail'))) || '';
    if (!password) throw new HttpError(400, 'Enter the password as well.');
  }
  mailTests.take(admin.id);
  try { await sendTest({ host, port, security, user, password, from: sender }, admin, workspace); } catch (error) {
    if (error instanceof MailError) throw new HttpError(400, error.said.text, { values: error.said.values });
    throw error;
  }
  return { host, port, security, user, from: sender, secret: password ? await seal(password, 'mail') : null, words, since: stored.mail?.since ?? new Date().toISOString() };
}

/** Another bot for Slack or Discord, which the service has to know. Without a token, the one that is there stays. */
async function readChat(service: Chat, value: unknown): Promise<StoredChat> {
  const { token: typed, words } = (value ?? {}) as Record<string, unknown>;
  if (typeof words !== 'boolean') throw new HttpError(400, 'Say whether messages can have the text of comments in them.');
  const kept = stored[service];
  const token = text(typed ?? '', 'Token', { max: 300 }) || (kept && (await unseal(kept.secret, service)));
  if (!token) throw new HttpError(400, 'Enter the token.');
  // It goes into a header.
  if (!/^[\x21-\x7e]+$/.test(token)) throw new HttpError(400, 'A token has no spaces in it. Copy it again.');
  try { return { ...await services[service].check(token), secret: await seal(token, service), words }; } catch (error) {
    if (error instanceof ChatError) throw new HttpError(400, error.said.text, { values: error.said.values });
    throw error;
  }
}

/** Only the address that the admin is using right now, which the browser tells. A wrong one, or one of someone else, would lock everyone out or lead them away. */
function readAddress(value: unknown, origin: string | undefined): StoredAddress {
  if (typeof value !== 'string' || !origin || value !== origin || !/^https?:\/\//.test(origin)) throw new HttpError(400, 'Open NotedEh at the new address first, and choose it from there.');
  return { url: origin, insteadOf: config.publicUrl };
}

/** How sending goes, for the admins. */
type Status = { sentAt: string | null; error: Said | null; failedAt: string | null };
export const statusOf: Record<Way, Status> = { email: { sentAt: null, error: null, failedAt: null }, slack: { sentAt: null, error: null, failedAt: null }, discord: { sentAt: null, error: null, failedAt: null } };
export const workspaceName = async (db: Queryable) => (await db.query<{ name: string }>('SELECT name FROM workspace')).rows[0]?.name ?? 'NotedEh';

/** Which permission each setting takes. */
const NEEDS: Record<string, Permission> = {
  workspace: 'settings.general', language: 'settings.general', address: 'settings.general', google: 'settings.sign-in', mail: 'settings.notifications', slack: 'settings.notifications', discord: 'settings.notifications',
  personalSpaces: 'settings.personal', personalMb: 'settings.personal', uploadMb: 'settings.files', importMb: 'settings.files', linkPreviews: 'settings.files',
  backupHours: 'settings.backups', backupKeep: 'settings.backups', activityDays: 'settings.backups', externalLinks: 'links.all',
};
const ANY = [...new Set(Object.values(NEEDS))];

export function addSettingsRoutes(router: Router, pool: pg.Pool, realtime: Realtime): void {
  /** Only what this person can change. Never a secret, only whether there is one. */
  router.add('GET', '/api/settings', [...ANY, 'look', 'system', 'personal.access'], async (ctx) => {
    const own = await permissionsOf(pool, ctx.user!);
    const { google, mail, slack, discord, address: chosen, personalOff: _personalOff, ...plain } = stored;
    const { rows: connected } = await pool.query<{ service: Chat; count: number }>('SELECT service, count(*)::int AS count FROM chats GROUP BY service');
    const chat = (service: Chat, bot: StoredChat | undefined) => ({ bot: bot ? { id: bot.id, name: bot.name, words: bot.words } : null, unreadable: chatsUnreadable.includes(service), people: connected.find((one) => one.service === service)?.count ?? 0, ...statusOf[service] });
    const { rows: [workspace] } = await pool.query<{ name: string }>('SELECT name FROM workspace');
    const { rows: [changed] } = await pool.query('SELECT s.changed_at AS at, u.name AS by FROM settings s LEFT JOIN users u ON u.id = s.changed_by ORDER BY s.changed_at DESC LIMIT 1');
    const { rows: [{ count }] } = await pool.query<{ count: number }>(
      `SELECT count(DISTINCT i.user_id)::int AS count FROM identities i JOIN users u ON u.id = i.user_id AND u.disabled_at IS NULL
       WHERE i.provider = 'google' AND NOT EXISTS (SELECT 1 FROM identities p WHERE p.user_id = i.user_id AND p.provider = 'password')`,
    );
    return {
      workspace: workspace.name, values: Object.fromEntries(Object.entries(plain).filter(([key]) => own.has(NEEDS[key]))), defaults, ranges: RANGES, changed: changed ?? null, address: !own.has('settings.general') ? null : { url: address.url, fromEnv: chosen ? config.publicUrl : null },
      google: !own.has('settings.sign-in') ? null : { clientId: google?.clientId ?? null, unreadable, fromEnv: config.google?.clientId ?? null, redirectUri: googleRedirect(), withoutPassword: count },
      mail: !own.has('settings.notifications') ? null : { server: mail ? { host: mail.host, port: mail.port, security: mail.security, user: mail.user, from: mail.from, words: mail.words } : null, unreadable: mailUnreadable, ports: MAIL_PORTS, ...statusOf.email },
      chats: !own.has('settings.notifications') ? null : { slack: chat('slack', slack), discord: chat('discord', discord) },
    };
  });

  /** Changes the settings that are named. Null goes back to the value from the environment. */
  router.add('PATCH', '/api/settings', ANY, async (ctx) => {
    const body = await readJson(ctx);
    refuseSettings(Object.keys(body));
    const own = await permissionsOf(pool, ctx.user!);
    for (const key of Object.keys(body)) if (Object.hasOwn(NEEDS, key) && !own.has(NEEDS[key])) throw new HttpError(403, 'You do not have permission to change this: {what}.', { values: { what: { text: PERMISSIONS[NEEDS[key]].label } } });
    const next = new Map<string, unknown>();
    // Not a setting like the others: it is typed in at setup, so there is always one and nothing to go back to.
    const { workspace, ...others } = body;
    const name = workspace === undefined ? null : text(workspace, 'Workspace name', { min: 1, max: 100 });
    for (const [key, value] of Object.entries(others)) {
      if (value === null && (isNumber(key) || key === 'linkPreviews' || key === 'language' || key === 'externalLinks' || key === 'google' || key === 'mail' || isChat(key) || key === 'address')) next.set(key, null);
      else if (isNumber(key)) {
        const { label, min, max } = RANGES[key];
        if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw new HttpError(400, '{label} has to be a whole number from {min} to {max}.', { values: { label: { text: label }, min, max } });
        next.set(key, value);
      } else if (key === 'linkPreviews' && typeof value === 'boolean') next.set(key, value);
      else if (key === 'language' && isLanguage(value)) next.set(key, value);
      else if (key === 'externalLinks' && LINKS.some((known) => known === value)) next.set(key, value);
      else if (key === 'address') next.set(key, readAddress(value, ctx.req.headers.origin));
      else if (key === 'google') next.set(key, await readClient(value));
      else if (key === 'mail') next.set(key, await readMail(value, ctx.user!, name ?? (await workspaceName(pool))));
      else if (isChat(key)) next.set(key, await readChat(key, value));
      else throw new HttpError(400, 'That setting does not exist.');
    }
    // Secrets stay out of it.
    const told: [string, unknown][] = [...next].map(([key, value]) => [key, (key === 'google' || key === 'mail' || isChat(key)) && value !== null ? true : key === 'address' && value !== null ? (value as StoredAddress).url : value]);
    if (name !== null) told.push(['workspace', name]);
    await transaction(pool, async (db) => {
      if (name !== null) await db.query('UPDATE workspace SET name = $1', [name]);
      for (const [key, value] of next) {
        if (value === null) await db.query('DELETE FROM settings WHERE key = $1', [key]);
        // A conversation belongs to one bot. Another one cannot write in it.
        if (isChat(key) && stored[key]?.id !== (value as StoredChat | null)?.id) await db.query('DELETE FROM chats WHERE service = $1', [key]);
        if (value !== null) await db.query('INSERT INTO settings (key, value, changed_by) VALUES ($1, $2, $3) ON CONFLICT (key) DO UPDATE SET value = excluded.value, changed_by = excluded.changed_by, changed_at = now()', [key, JSON.stringify(value), ctx.user!.id]);
      }
      if (told.length > 0) await record(db, 'settings-changed', { actor: ctx.user!.id, detail: { changes: Object.fromEntries(told) } });
    });
    for (const [key, way] of [['mail', 'email'], ['slack', 'slack'], ['discord', 'discord']] as const) if (next.has(key)) Object.assign(statusOf[way], { error: null, failedAt: null });
    await keepSession(pool, ctx, () => loadSettings(pool));
    if (name !== null) realtime.announce('name');
    console.log(`${ctx.user!.name} changed the settings: ${told.map(([key]) => key).join(', ')}`);
  });
}
