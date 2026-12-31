import type { IncomingMessage, ServerResponse } from 'node:http';
import type pg from 'pg';
import { isLanguage, nearest, STANDARD, type Language } from '../shared/i18n.ts';
import { ROLES, type Role } from '../shared/permissions.ts';
import { record } from './activity.ts';
import { address } from './address.ts';
import { config } from './config.ts';
import { LOCK_ACCOUNTS, transaction, type Queryable } from './db.ts';
import { aboutDemo } from './demo/mode.ts';
import { cleanName, mixesAlphabets, nameKey } from '../shared/people.ts';
import { isNear, peopleOf, readEnd, requireNoPersonal, turnOff, usualEnd } from './guests.ts';
import { HANDLED, HttpError, isOutside, network, readJson, text, uuid, type Context, type Router, type User } from './http.ts';
import { workspaceLook } from './look.ts';
import { hashPassword, hashToken, newToken, verifyPassword } from './passwords.ts';
import { RateLimit } from './ratelimit.ts';
import { covers, may, MORE, outranks, permissionsOf } from './permissions.ts';
import { loadSettings, workspaceLanguage } from './settings.ts';
import type { Realtime } from './realtime.ts';
import { beginSignIn, findProvider, finishSignIn, providers, SignInProblem, takeFlow, type Profile, type Purpose } from './sso.ts';

const SESSION_DAYS = 30;
const INVITE_DAYS = 7;
const RESET_HOURS = 24;
/** How recent a sign-in must be to choose a first password. */
const FRESH_MINUTES = 10;
// The __Host- prefix stops other subdomains from planting a session cookie, but browsers only accept it over HTTPS.
export const cookieName = () => (address.secure ? `__Host-${config.sessionName}` : config.sessionName);

function sessionToken(req: IncomingMessage): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === cookieName() && value) return value;
  }
  return null;
}

function setCookie(res: ServerResponse, value: string, maxAge: number): void {
  res.appendHeader('set-cookie', `${cookieName()}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${address.secure ? '; Secure' : ''}`);
}

export async function startSession(db: Queryable, res: ServerResponse, userId: string): Promise<void> {
  const token = newToken();
  await db.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`, [hashToken(token), userId, SESSION_DAYS]);
  setCookie(res, token, SESSION_DAYS * 86_400);
}

/** Runs a change of the address. The cookie can have another name after it, and the person who made the change stays signed in. */
export async function keepSession(pool: pg.Pool, ctx: Context, change: () => Promise<void>): Promise<void> {
  const [token, name] = [sessionToken(ctx.req), cookieName()];
  await change();
  if (!token || cookieName() === name) return;
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  await startSession(pool, ctx.res, ctx.user!.id);
}

/** What the browser asks for, if NotedEh has it. */
const spokenBy = (req: IncomingMessage): Language | null => nearest((req.headers['accept-language'] ?? '').slice(0, 500).split(',').map((one) => one.split(';')[0].trim()).filter((tag) => /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(tag)));

export async function currentUser(pool: pg.Pool, req: IncomingMessage): Promise<User | null> {
  const token = sessionToken(req);
  if (!token) return null;
  const { rows } = await pool.query<User>(
    `SELECT u.id, u.email, u.name, u.role, u.language, u.ends_at AS "endsAt" FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.disabled_at IS NULL AND (u.ends_at IS NULL OR u.ends_at > now())`,
    [hashToken(token)],
  );
  return rows[0] ? { ...rows[0], browser: spokenBy(req) } : null;
}

function email(value: unknown): string {
  const address = text(value, 'Email', { min: 1, max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) throw new HttpError(400, 'That does not look like an email address.');
  return address;
}

function password(value: unknown): string {
  if (typeof value !== 'string' || value.length < 10) throw new HttpError(400, 'Use a password of at least 10 characters.');
  if (value.length > 256) throw new HttpError(400, 'Use a password of at most 256 characters.');
  return value;
}

/** The name of a person, as others get to see it. */
function personName(value: unknown): string {
  const name = cleanName(text(value, 'Name', { min: 1, max: 100 }));
  if (!/[\p{L}\p{N}]/u.test(name)) throw new HttpError(400, 'Use a name with letters in it.');
  if (mixesAlphabets(name)) throw new HttpError(400, 'That name mixes letters of different alphabets in one word.');
  return name;
}

/**
 * Makes sure that nobody can be taken for someone else. Accounts that are turned off count too, because what
 * those people wrote is still there. Whoever calls this holds LOCK_ACCOUNTS, so that a name cannot be given out twice.
 */
async function nameTaken(db: Queryable, name: string, except: string | null = null): Promise<boolean> {
  const { rows } = await db.query<{ name: string }>('SELECT name FROM users WHERE id IS DISTINCT FROM $1', [except]);
  return rows.some((person) => nameKey(person.name) === nameKey(name));
}
const NAME_TAKEN = 'Someone here already has that name. Add a last name or an initial, so that people can tell you apart.';
const lockAccounts = (db: Queryable) => db.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ACCOUNTS]);

async function createUser(db: Queryable, input: { email: string; name: string; role: string; hash?: string; endsAt?: Date | null }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    'INSERT INTO users (email, name, role, ends_at, end_told) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING RETURNING id',
    [input.email, input.name, input.role, input.endsAt ?? null, Boolean(input.endsAt && isNear(input.endsAt))],
  );
  if (!rows[0]) throw new HttpError(409, 'Someone already uses that email address.');
  if (input.hash) await setPassword(db, rows[0].id, input.hash);
  return rows[0].id;
}

/** Someone who joined with Google has no password until they choose one. */
const setPassword = (db: Queryable, userId: string, hash: string) => db.query(
  `INSERT INTO identities (provider, subject, user_id, secret) VALUES ('password', $1::uuid::text, $1::uuid, $2) ON CONFLICT (provider, subject) DO UPDATE SET secret = excluded.secret`, [userId, hash],
);

/** Ties an account elsewhere to one here. Each of them can only be tied once. */
async function connect(db: Queryable, provider: string, userId: string, profile: Profile): Promise<void> {
  const { rowCount } = await db.query('INSERT INTO identities (provider, subject, user_id, label) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [provider, profile.subject, userId, profile.email]);
  if (!rowCount) throw new SignInProblem('taken');
}

export async function createResetLink(db: Queryable, userId: string, createdBy: string | null): Promise<string> {
  const token = newToken();
  await db.query(`DELETE FROM links WHERE kind = 'reset' AND user_id = $1`, [userId]);
  await db.query(
    `INSERT INTO links (token_hash, kind, user_id, created_by, expires_at) VALUES ($1, 'reset', $2, $3, now() + make_interval(hours => $4))`,
    [hashToken(token), userId, createdBy, RESET_HOURS],
  );
  return `/join/${token}`;
}

export async function addAccountRoutes(router: Router, pool: pg.Pool, realtime: Realtime): Promise<void> {
  const loginsByIp = new RateLimit(30, 15 * 60_000);
  const loginsByEmail = new RateLimit(10, 15 * 60_000);
  // From everywhere together. Higher, because otherwise anyone could keep someone out by typing wrong passwords.
  const loginsByEmailAnywhere = new RateLimit(100, 15 * 60_000);
  const takeLogin = (ip: string, address: string) => {
    loginsByEmail.take(`${network(ip)} ${address}`);
    loginsByEmailAnywhere.take(address);
  };
  const clearLogin = (ip: string, address: string) => {
    loginsByEmail.clear(`${network(ip)} ${address}`);
    loginsByEmailAnywhere.clear(address);
  };
  const linkUses = new RateLimit(30, 15 * 60_000);
  // Nothing can be guessed there, and a whole office may share one address.
  const providerStarts = new RateLimit(200, 15 * 60_000);
  // Checked when the email is unknown, so that the answer takes as long either way.
  const decoyHash = await hashPassword(newToken());

  // Until the first account exists, whoever holds this code (it is only in the logs) can create it.
  let setupCode: string | null = null;
  const { rows: [{ count }] } = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM users');
  if (count === 0) {
    setupCode = newToken().slice(0, 16);
    console.log(`\nWelcome to NotedEh. Create the first account at:\n\n  ${address.url}/setup/${setupCode}\n`);
  }

  router.add('GET', '/api/me', 'public', async (ctx) => {
    const { name, look } = await workspaceLook(pool);
    // People who want to read a closed Personal space again, for the admins who decide about it.
    const can = ctx.user ? [...await permissionsOf(pool, ctx.user)] : [];
    const asking = can.includes('personal.access') ? (await pool.query('SELECT 1 FROM vaults v JOIN users u ON u.id = v.user_id WHERE v.closed_at IS NOT NULL AND v.asked_at IS NOT NULL AND u.disabled_at IS NULL')).rowCount : undefined;
    return { user: ctx.user && { ...ctx.user, can }, demo: await aboutDemo(pool), asking, workspace: name, look, language: workspaceLanguage(), needsSetup: setupCode !== null, providers: [...providers.values()].map(({ id, name }) => ({ id, name })) };
  });

  router.add('POST', '/api/setup', 'public', async (ctx) => {
    linkUses.take(network(ctx.ip));
    const body = await readJson(ctx);
    if (setupCode === null) throw new HttpError(409, 'NotedEh is already set up. Sign in instead.');
    if (typeof body.code !== 'string' || !hashToken(body.code).equals(hashToken(setupCode))) {
      throw new HttpError(403, 'That setup link is not valid. Use the one in the app logs.');
    }
    const input = { email: email(body.email), name: personName(body.name), role: 'super', hash: await hashPassword(password(body.password)) };
    const workspace = text(body.workspace, 'Workspace name', { min: 1, max: 100 });
    await transaction(pool, async (db) => {
      await lockAccounts(db);
      if ((await db.query('SELECT 1 FROM users LIMIT 1')).rowCount) throw new HttpError(409, 'NotedEh is already set up. Sign in instead.');
      await db.query('INSERT INTO workspace (name) VALUES ($1)', [workspace]);
      const id = await createUser(db, input);
      // Whoever sets it up most likely speaks what the others do.
      const language = spokenBy(ctx.req);
      if (language && language !== STANDARD) await db.query(`INSERT INTO settings (key, value, changed_by) VALUES ('language', $1, $2)`, [JSON.stringify(language), id]);
      await record(db, 'joined', { actor: id, ip: ctx.ip, detail: { role: 'super' } });
      await startSession(db, ctx.res, id);
    });
    setupCode = null;
    await loadSettings(pool);
  });

  router.add('POST', '/api/login', 'public', async (ctx) => {
    const body = await readJson(ctx);
    const address = typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 254) : '';
    const attempt = typeof body.password === 'string' ? body.password.slice(0, 256) : '';
    loginsByIp.take(network(ctx.ip));
    takeLogin(ctx.ip, address);
    const { rows } = await pool.query<{ id: string; secret: string; disabled: boolean }>(
      `SELECT u.id, i.secret, NOT (u.disabled_at IS NULL AND (u.ends_at IS NULL OR u.ends_at > now())) AS disabled FROM users u
       JOIN identities i ON i.user_id = u.id AND i.provider = 'password' WHERE u.email = $1`,
      [address.replaceAll('\0', '')],
    );
    const account = rows[0];
    const correct = await verifyPassword(attempt, account?.secret ?? decoyHash);
    // Without the address that was typed: people type passwords there by mistake.
    if (!account || !correct || account.disabled) await record(pool, 'sign-in-failed', { actor: null, target: account?.id, ip: ctx.ip, detail: { off: Boolean(correct && account?.disabled) } });
    if (!account || !correct) throw new HttpError(401, 'That email and password do not match.');
    if (account.disabled) throw new HttpError(403, 'This account is turned off. Ask an admin to turn it back on.');
    clearLogin(ctx.ip, address);
    await pool.query('DELETE FROM sessions WHERE expires_at < now()');
    await startSession(pool, ctx.res, account.id);
    await record(pool, 'signed-in', { actor: account.id, ip: ctx.ip, detail: { with: 'password' } });
  });

  router.add('POST', '/api/logout', 'public', async (ctx) => {
    const token = sessionToken(ctx.req);
    if (token) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
    setCookie(ctx.res, '', 0);
    await realtime.recheck();
  });

  router.add('PATCH', '/api/me', 'member', async (ctx) => {
    const body = await readJson(ctx);
    if (body.language !== undefined) {
      if (body.language !== null && !isLanguage(body.language)) throw new HttpError(400, 'NotedEh does not speak that language.');
      await pool.query('UPDATE users SET language = $2 WHERE id = $1', [ctx.user!.id, body.language]);
      if (body.name === undefined) return;
    }
    const name = personName(body.name);
    await transaction(pool, async (db) => {
      await lockAccounts(db);
      if (await nameTaken(db, name, ctx.user!.id)) throw new HttpError(409, NAME_TAKEN);
      await db.query('UPDATE users SET name = $2 WHERE id = $1', [ctx.user!.id, name]);
      if (name !== ctx.user!.name) await record(db, 'renamed', { actor: ctx.user!.id, detail: { from: ctx.user!.name, to: name } });
    });
    // Names on open pages come from the live connection.
    await realtime.recheck();
    realtime.announce('members');
  });

  const hasPassword = async (userId: string) => Boolean((await pool.query(`SELECT 1 FROM identities WHERE provider = 'password' AND user_id = $1`, [userId])).rowCount);
  const checkPassword = async (userId: string, given: unknown) => {
    const { rows } = await pool.query<{ secret: string }>(`SELECT secret FROM identities WHERE provider = 'password' AND user_id = $1`, [userId]);
    if (!rows[0] || !(await verifyPassword(String(given ?? '').slice(0, 256), rows[0].secret))) throw new HttpError(403, 'Your current password is not right.');
  };

  router.add('POST', '/api/me/password', 'member', async (ctx) => {
    const body = await readJson(ctx);
    const user = ctx.user!;
    takeLogin(ctx.ip, user.email);
    if (await hasPassword(user.id)) await checkPassword(user.id, body.current);
    else {
      // Nothing to check it against, so an old session on a borrowed device must not be enough.
      const { rowCount } = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1 AND created_at > now() - make_interval(mins => $2)', [hashToken(sessionToken(ctx.req)!), FRESH_MINUTES]);
      if (!rowCount) throw new HttpError(403, 'Sign out and in again first, then choose a password within {minutes} minutes.', { values: { minutes: FRESH_MINUTES } });
    }
    const hash = await hashPassword(password(body.password));
    clearLogin(ctx.ip, user.email);
    await transaction(pool, async (db) => {
      await setPassword(db, user.id, hash);
      await db.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      await startSession(db, ctx.res, user.id);
      await record(db, 'password-changed', { actor: user.id, ip: ctx.ip });
    });
    await realtime.recheck();
  });

  // --- Invite and password-reset links ---

  /** Members are up to whoever may invite, and people from outside to whoever may work with them. Making an admin is more than that. */
  const mayInvite = async (db: Queryable, maker: { id: string; role: Role }, role: Role) => (await may(db, maker, role === 'external' ? 'people.outside' : role === 'member' ? 'people.invite' : 'people.manage')) && (await covers(db, maker, role));

  async function findLink(db: Queryable, token: string, lock = false) {
    const { rows } = await db.query<{ id: string; kind: 'invite' | 'reset'; role: Role; user_id: string; email: string; name: string; target: Role; endsAt: Date | null; maker: string | null; makerRole: Role; makerOff: boolean }>(
      `SELECT l.id, l.kind, l.role, l.user_id, u.email, u.name, u.role AS target, l.account_ends AS "endsAt", l.created_by AS maker, m.role AS "makerRole", m.disabled_at IS NOT NULL AS "makerOff"
       FROM links l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN users m ON m.id = l.created_by
       WHERE l.token_hash = $1 AND l.expires_at > now() AND (l.account_ends IS NULL OR l.account_ends > now()) ${lock ? 'FOR UPDATE OF l' : ''}`,
      [hashToken(token)],
    );
    const [link] = rows;
    // It counts for as long as whoever made it could make it again. One without a maker comes from the server itself.
    const maker = link?.maker ? { id: link.maker, role: link.makerRole } : null;
    if (!link || (maker && (link.makerOff || !(link.kind === 'invite' ? await mayInvite(db, maker, link.role) : (await may(db, maker, 'people.manage')) && (await outranks(db, maker, { id: link.user_id, role: link.target })))))) throw new HttpError(404, 'This link has expired or was already used. Ask an admin for a new one.');
    return link;
  }

  router.add('GET', '/api/links/:token', 'public', async (ctx) => {
    linkUses.take(network(ctx.ip));
    const link = await findLink(pool, ctx.params.token);
    return { kind: link.kind, email: link.email, name: link.name, endsAt: link.endsAt };
  });

  router.add('POST', '/api/links/:token', 'public', async (ctx) => {
    linkUses.take(network(ctx.ip));
    const body = await readJson(ctx);
    await findLink(pool, ctx.params.token);
    const hash = await hashPassword(password(body.password));
    await transaction(pool, async (db) => {
      const link = await findLink(db, ctx.params.token, true);
      let userId = link.user_id;
      if (link.kind === 'invite') {
        const name = personName(body.name);
        await lockAccounts(db);
        if (await nameTaken(db, name)) throw new HttpError(409, NAME_TAKEN);
        userId = await createUser(db, { email: email(body.email), name, role: link.role, endsAt: link.endsAt, hash });
      } else {
        await setPassword(db, userId, hash);
        // Whoever had the old password could have connected an account of their own, which would still let them in.
        await db.query(`DELETE FROM identities WHERE user_id = $1 AND provider <> 'password'`, [userId]);
        await db.query('DELETE FROM chats WHERE user_id = $1', [userId]);
        await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      }
      await db.query('DELETE FROM links WHERE id = $1', [link.id]);
      await record(db, link.kind === 'invite' ? 'joined' : 'reset-used', { actor: userId, ip: ctx.ip, detail: link.kind === 'invite' ? { role: link.role } : {} });
      await startSession(db, ctx.res, userId);
    });
    await realtime.recheck();
    realtime.announce('members');
  });

  // --- Signing in with an account from elsewhere ---

  router.add('GET', '/api/me/sign-in', 'member', async (ctx) => {
    const { rows } = await pool.query<{ provider: string; label: string | null }>('SELECT provider, label FROM identities WHERE user_id = $1', [ctx.user!.id]);
    return { password: rows.some((row) => row.provider === 'password'), connected: rows.filter((row) => row.provider !== 'password').map(({ provider, label }) => ({ id: provider, label })) };
  });

  /** Gives the address of the provider to go to. The way back leads to the callback below. */
  router.add('POST', '/api/sso/:provider/start', 'public', async (ctx) => {
    providerStarts.take(network(ctx.ip));
    const provider = findProvider(ctx.params.provider);
    const body = await readJson(ctx);
    let purpose: Purpose = { kind: 'sign-in', returnTo: /^\/page\/[\w%-]{9,700}$/.test(String(body.returnTo)) ? String(body.returnTo) : '/' };
    if (body.connect) {
      const user = ctx.user;
      if (!user) throw new HttpError(401, 'Sign in to continue.');
      // Like changing the password: this gives a new way in, so an open session alone is not enough.
      takeLogin(ctx.ip, user.email);
      await checkPassword(user.id, body.password);
      clearLogin(ctx.ip, user.email);
      purpose = { kind: 'connect', userId: user.id };
    } else if (body.link !== undefined) {
      const token = text(body.link, 'Link', { min: 1, max: 100 });
      if ((await findLink(pool, token)).kind !== 'invite') throw new HttpError(400, 'This link is for choosing a password.');
      purpose = { kind: 'join', token };
    }
    return { url: beginSignIn(ctx.res, provider, purpose) };
  });

  /** Where the provider sends people back to. This is a page visit, so every outcome is a page as well. */
  router.add('GET', '/api/sso/:provider/callback', 'public', async (ctx) => {
    const provider = findProvider(ctx.params.provider);
    let back = '/';
    try {
      const flow = takeFlow(ctx, provider);
      const { purpose } = flow;
      if (purpose.kind === 'join') back = `/join/${encodeURIComponent(purpose.token)}`;
      if (purpose.kind === 'connect') back = '/settings';
      const profile = await finishSignIn(ctx, provider, flow);
      if (purpose.kind === 'connect') {
        // Someone else may have signed in here since.
        if (ctx.user?.id !== purpose.userId) throw new SignInProblem('expired');
        await connect(pool, provider.id, purpose.userId, profile);
        await record(pool, 'connected', { actor: purpose.userId, ip: ctx.ip, detail: { with: provider.id } });
        back = '/settings?signin=connected';
      } else if (purpose.kind === 'join') {
        if (!profile.emailVerified) throw new SignInProblem('unverified');
        await joinWith(ctx, provider.id, purpose.token, profile);
        back = '/';
      } else {
        await signInWith(ctx, provider.id, profile);
        back = purpose.returnTo;
      }
    } catch (error) {
      const code = error instanceof SignInProblem ? error.code : error instanceof HttpError && error.status === 404 ? 'link-used' : error instanceof HttpError && error.status === 409 ? 'email-used' : null;
      if (!code) throw error;
      back += `?signin=${code}`;
    }
    ctx.res.writeHead(303, { location: back, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end();
    return HANDLED;
  });

  async function signInWith(ctx: Context, provider: string, profile: Profile): Promise<void> {
    const { rows: [account] } = await pool.query<{ id: string; disabled: boolean }>(
      'SELECT u.id, NOT (u.disabled_at IS NULL AND (u.ends_at IS NULL OR u.ends_at > now())) AS disabled FROM identities i JOIN users u ON u.id = i.user_id WHERE i.provider = $1 AND i.subject = $2', [provider, profile.subject],
    );
    if (!account) {
      // Never connected by address alone. People type their own address when they join, so an account can carry
      // someone else's, and whoever made it would get to see what that person writes.
      const known = profile.emailVerified && (await pool.query('SELECT 1 FROM users WHERE email = $1', [profile.email])).rowCount;
      throw new SignInProblem(known ? 'not-connected' : 'no-account');
    }
    if (account.disabled) {
      await record(pool, 'sign-in-failed', { actor: null, target: account.id, ip: ctx.ip, detail: { off: true, with: provider } });
      throw new SignInProblem('turned-off');
    }
    await pool.query('DELETE FROM sessions WHERE expires_at < now()');
    await startSession(pool, ctx.res, account.id);
    await record(pool, 'signed-in', { actor: account.id, ip: ctx.ip, detail: { with: provider } });
  }

  async function joinWith(ctx: Context, provider: string, token: string, profile: Profile): Promise<void> {
    await transaction(pool, async (db) => {
      const link = await findLink(db, token, true);
      await lockAccounts(db);
      // There is no form here to choose another name in, so this one gets a number. It can be changed in the settings.
      const given = cleanName(profile.name).slice(0, 90);
      const wanted = /[\p{L}\p{N}]/u.test(given) && !mixesAlphabets(given) ? given : profile.email.split('@')[0].slice(0, 90);
      let name = wanted;
      for (let number = 2; await nameTaken(db, name); number++) name = `${wanted} (${number})`;
      const userId = await createUser(db, { email: email(profile.email), name, role: link.role, endsAt: link.endsAt });
      await connect(db, provider, userId, profile);
      await db.query('DELETE FROM links WHERE id = $1', [link.id]);
      await record(db, 'joined', { actor: userId, ip: ctx.ip, detail: { role: link.role, with: provider } });
      await startSession(db, ctx.res, userId);
    });
    realtime.announce('members');
  }

  router.add('DELETE', '/api/me/sign-in/:provider', 'member', async (ctx) => {
    if (ctx.params.provider === 'password' || !(await hasPassword(ctx.user!.id))) throw new HttpError(409, 'Choose a password first, so that you can still sign in.');
    const { rowCount } = await pool.query('DELETE FROM identities WHERE user_id = $1 AND provider = $2', [ctx.user!.id, ctx.params.provider]);
    if (rowCount) await record(pool, 'disconnected', { actor: ctx.user!.id, detail: { with: ctx.params.provider } });
  });

  // --- Member management ---

  router.add('GET', '/api/members', 'member', async (ctx) => {
    // Everyone needs the names, to mention people, share pages and fill in person columns. The rest is for admins.
    const can = await permissionsOf(pool, ctx.user!);
    const all = can.has('people.manage') || can.has('groups');
    // Whoever may only invite sees the invites they made.
    const invites = all || can.has('people.invite') || can.has('people.outside') ? (await pool.query(`SELECT id, note, role, account_ends AS "endsAt", expires_at AS "expiresAt" FROM links WHERE kind = 'invite' AND expires_at > now() AND ($1 OR created_by = $2) ORDER BY created_at DESC`, [can.has('people.manage'), ctx.user!.id])).rows : [];
    const known = isOutside(ctx.user!) ? [...await peopleOf(pool, ctx.user!)] : null;
    if (!all) return { members: (await pool.query(`SELECT id, name, disabled_at IS NOT NULL AS disabled, role = 'external' AS external FROM users WHERE $1::uuid[] IS NULL OR id = ANY ($1) ORDER BY lower(name)`, [known])).rows, invites };
    // Admins see how many pages someone has in My work, to decide about them when turning off the account, and nothing else of them.
    const members = await pool.query(
      `SELECT id, name, email, role, role = 'external' AS external, ends_at AS "endsAt", disabled_at IS NOT NULL AS disabled, (SELECT count(*)::int FROM pages p WHERE p.owner_id = users.id AND p.work AND p.kind <> 'synced') AS "workPages"
       FROM users ORDER BY lower(name)`,
    );
    return { members: members.rows, invites };
  });

  const isRole = (value: unknown): value is Role => typeof value === 'string' && Object.hasOwn(ROLES, value);
  const requireAccount = async (db: Queryable, actor: User, id: string) => {
    const { rows: [person] } = await db.query<{ id: string; role: Role; endsAt: Date | null }>('SELECT id, role, ends_at AS "endsAt" FROM users WHERE id = $1', [id]);
    if (!person) throw new HttpError(404, 'That person no longer exists.');
    if (!(await outranks(db, actor, person))) throw new HttpError(403, MORE);
    return person;
  };

  router.add('POST', '/api/invites', ['people.invite', 'people.outside', 'people.manage'], async (ctx) => {
    const body = await readJson(ctx);
    const role: Role = isRole(body.role) ? body.role : 'member';
    if (!(await mayInvite(pool, ctx.user!, role))) throw new HttpError(403, role === 'super' ? 'Only a super admin can invite another one.' : role === 'admin' ? 'You do not have permission to invite an admin.' : role === 'external' ? 'You do not have permission to invite people from outside.' : 'You do not have permission to invite members.');
    const endsAt = role !== 'external' ? null : body.endsAt === undefined ? usualEnd() : readEnd(body.endsAt);
    const token = newToken();
    const note = text(body.note ?? '', 'Note', { max: 100 });
    await pool.query(
      `INSERT INTO links (token_hash, kind, role, note, created_by, expires_at, account_ends) VALUES ($1, 'invite', $2, $3, $4, now() + make_interval(days => $5), $6)`,
      [hashToken(token), role, note, ctx.user!.id, INVITE_DAYS, endsAt],
    );
    await record(pool, 'invited', { actor: ctx.user!.id, detail: { role, note, ...(endsAt && { until: endsAt.toISOString() }) } });
    return { path: `/join/${token}` };
  });

  router.add('DELETE', '/api/invites/:id', ['people.invite', 'people.outside', 'people.manage'], async (ctx) => {
    const { rows: [gone] } = await pool.query<{ note: string }>(`DELETE FROM links WHERE id = $1 AND kind = 'invite' AND ($2 OR created_by = $3) RETURNING note`, [uuid(ctx.params.id), await may(pool, ctx.user!, 'people.manage'), ctx.user!.id]);
    if (gone) await record(pool, 'invite-cancelled', { actor: ctx.user!.id, detail: { note: gone.note } });
  });

  router.add('POST', '/api/members/:id/reset', 'people.manage', async (ctx) => {
    const id = uuid(ctx.params.id);
    await requireAccount(pool, ctx.user!, id);
    const path = await createResetLink(pool, id, ctx.user!.id);
    await record(pool, 'reset-link', { actor: ctx.user!.id, target: id });
    return { path };
  });

  router.add('PATCH', '/api/members/:id', 'people.manage', async (ctx) => {
    const id = uuid(ctx.params.id);
    const body = await readJson(ctx);
    await transaction(pool, async (db) => {
      // Two admins demoting each other at once must not leave the workspace without one.
      await lockAccounts(db);
      const person = await requireAccount(db, ctx.user!, id);
      let less = body.disabled === true;
      if (body.role !== undefined && !isRole(body.role)) throw new HttpError(400, 'That role does not exist.');
      if (isRole(body.role)) {
        if (!(await covers(db, ctx.user!, body.role))) throw new HttpError(403, body.role === 'super' ? 'You cannot make someone a super admin, because that is more than you may do yourself.' : 'You cannot make someone an admin, because that is more than you may do yourself.');
        const change = body.role !== person.role;
        const endsAt = body.role === 'external' ? usualEnd() : null;
        if (change && body.role === 'external') await requireNoPersonal(db, id);
        if (change) await db.query('UPDATE users SET role = $2, ends_at = $3, end_told = false WHERE id = $1', [id, body.role, endsAt]);
        less ||= change;
        if (change) Object.assign(person, { role: body.role, endsAt });
        if (change) await record(db, 'role-changed', { actor: ctx.user!.id, target: id, detail: { role: body.role } });
      }
      if (typeof body.disabled === 'boolean') {
        const changed = body.disabled ? await turnOff(db, id) : Boolean((await db.query('UPDATE users SET disabled_at = NULL WHERE id = $1 AND disabled_at IS NOT NULL', [id])).rowCount);
        if (changed) await record(db, body.disabled ? 'turned-off' : 'turned-on', { actor: ctx.user!.id, target: id });
        // One that has ended would end again right away.
        if (!body.disabled && body.endsAt === undefined && person.endsAt && person.endsAt.getTime() <= Date.now()) body.endsAt = usualEnd().toISOString();
      }
      if (body.endsAt !== undefined) {
        if (person.role !== 'external') throw new HttpError(400, 'Only accounts for people from outside end on a day.');
        const endsAt = readEnd(body.endsAt);
        await db.query('UPDATE users SET ends_at = $2, end_told = $3 WHERE id = $1', [id, endsAt, isNear(endsAt)]);
        await record(db, 'end-changed', { actor: ctx.user!.id, target: id, detail: { until: endsAt.toISOString() } });
      }
      // Links that this person made while they could do more would be a way back in.
      if (less) await db.query('DELETE FROM links WHERE created_by = $1', [id]);
      const { rows } = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM users WHERE role = 'super' AND disabled_at IS NULL`);
      if (rows[0].count === 0) throw new HttpError(409, 'NotedEh needs at least one active super admin.');
    });
    await realtime.recheck();
    realtime.announce('members');
    realtime.announce();
  });
}
