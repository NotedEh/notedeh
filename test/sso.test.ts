// Signing in with Google, against a stand-in for Google.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_sso_${process.pid}`;
Object.assign(process.env, { GOOGLE_CLIENT_ID: 'client-1', GOOGLE_CLIENT_SECRET: 'hush' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { google: provider } = await import('../server/sso.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '';
const PASSWORD = 'correct horse battery';

/** What the stand-in says about the next person. */
let claims: Record<string, unknown> = {};
let asked: URLSearchParams | null = null;
const google = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  asked = new URLSearchParams(body);
  const token = ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'x'].join('.');
  res.writeHead(asked.get('code') === 'bad' ? 400 : 200, { 'content-type': 'application/json' }).end(JSON.stringify(asked.get('code') === 'bad' ? { error: 'invalid_grant' } : { id_token: token }));
});

type Jar = Map<string, string>;
const cookies = (jar: Jar) => [...jar].map(([key, value]) => `${key}=${value}`).join('; ');
async function call(method: string, path: string, jar: Jar, json?: unknown) {
  const response = await fetch(base + path, { method, redirect: 'manual', headers: { cookie: cookies(jar), ...(json !== undefined && { 'content-type': 'application/json' }) }, body: json === undefined ? undefined : JSON.stringify(json) });
  for (const line of response.headers.getSetCookie()) { const [key, value] = line.split(';')[0].split('='); if (value) jar.set(key, value); else jar.delete(key); }
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, location: response.headers.get('location') };
}
const adaJar: Jar = new Map();
const me = async (jar: Jar) => (await call('GET', '/api/me', jar)).body.user;
const invite = async (role = 'member') => (await call('POST', '/api/invites', adaJar, { role })).body.path.split('/').pop() as string;
const person = (sub: string, email: string, more: object = {}) => ({ iss: 'https://accounts.google.com', aud: 'client-1', exp: Date.now() / 1000 + 600, sub, email, email_verified: true, name: email.split('@')[0], ...more });

/** Goes to "Google" and comes back as `who`. */
async function through(jar: Jar, start: object, who: Record<string, unknown>, change: (back: URLSearchParams) => void = () => {}) {
  const begun = await call('POST', '/api/sso/google/start', jar, start);
  assert.equal(begun.status, 200, JSON.stringify(begun.body));
  const to = new URL(begun.body.url).searchParams;
  claims = { nonce: to.get('nonce'), ...who };
  const back = new URLSearchParams({ state: to.get('state')!, code: 'good' });
  change(back);
  return { to, location: (await call('GET', `/api/sso/google/callback?${back}`, jar)).location };
}

before(async () => {
  await root.connect();
  await root.query(`CREATE DATABASE ${name}`);
  const owner = createPool(url.replace(/\/[^/]*$/, `/${name}`));
  await migrate(owner);
  pool = await dailyPool(owner);
  await owner.end();
  await new Promise<void>((resolve) => { google.listen(0, '127.0.0.1', resolve); });
  provider.tokenUrl = `http://127.0.0.1:${(google.address() as AddressInfo).port}/token`;
  let code = '';
  const log = console.log;
  console.log = (...args: unknown[]) => { code = /setup\/([\w-]+)/.exec(args.join(' '))?.[1] ?? code; };
  app = await createApp(pool);
  console.log = log;
  console.error = () => {};
  await new Promise<void>((resolve) => { app.server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  await call('POST', '/api/setup', adaJar, { code, workspace: 'Test', name: 'Ada', email: 'ada@example.com', password: PASSWORD });
  ada = (await me(adaJar)).id;
});
after(async () => {
  google.close();
  app?.server.close();
  await app?.realtime.close();
  app?.server.closeAllConnections();
  google.closeAllConnections();
  await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end();
});

test('someone with an invite joins and comes back with Google, without a password', async () => {
  const jar: Jar = new Map(), token = await invite();
  const { to, location } = await through(jar, { link: token }, person('bo-1', 'Bo@Example.com', { name: 'Bo Lind' }));
  assert.equal(location, '/');
  assert.deepEqual([to.get('client_id'), to.get('scope'), to.get('redirect_uri')], ['client-1', 'openid email profile', 'http://localhost:3000/api/sso/google/callback']);
  assert.equal(createHash('sha256').update(asked!.get('code_verifier')!).digest('base64url'), to.get('code_challenge'));
  assert.equal(asked!.get('client_secret'), 'hush');
  const bo = await me(jar);
  assert.deepEqual([bo.name, bo.email, bo.role], ['Bo Lind', 'bo@example.com', 'member']);
  assert.equal((await call('GET', `/api/links/${token}`, new Map())).status, 404);
  assert.equal((await call('POST', '/api/login', new Map(), { email: 'bo@example.com', password: '' })).status, 401);

  // The address at Google may change; the person stays the same.
  const again: Jar = new Map(), page = `/page/${ada}`;
  assert.equal((await through(again, { returnTo: page }, person('bo-1', 'new@example.com'))).location, page);
  assert.equal((await me(again)).id, bo.id);
  const readable = '/page/caf%C3%A9-plan-7k3x9q2mf';
  assert.equal((await through(new Map(), { returnTo: readable }, person('bo-1', 'bo@example.com'))).location, readable);
  for (const wrong of ['/page//evil.example/7k3x9q2mf', '/page/x\r\nset-cookie: a=b', '/page/../../evil-7k3x9q2mf', 'https://evil.example/page/7k3x9q2mf']) assert.equal((await through(new Map(), { returnTo: wrong }, person('bo-1', 'bo@example.com'))).location, '/', wrong);
  assert.equal((await through(new Map(), { returnTo: '//evil.example' }, person('bo-1', 'bo@example.com'))).location, '/');
});

test('an account is never handed over because of its address', async () => {
  const jar: Jar = new Map();
  assert.equal((await through(jar, {}, person('stranger', 'ada@example.com'))).location, '/?signin=not-connected');
  assert.equal((await through(jar, {}, person('stranger', 'nobody@example.com'))).location, '/?signin=no-account');
  // Whether an address is in use is only told to someone who owns it.
  assert.equal((await through(jar, {}, person('stranger', 'ada@example.com', { email_verified: false }))).location, '/?signin=no-account');
  assert.equal(await me(jar), null);
  const token = await invite();
  assert.equal((await through(jar, { link: token }, person('stranger', 'ada@example.com'))).location, `/join/${token}?signin=email-used`);
  assert.equal((await through(jar, { link: token }, person('stranger', 'x@example.com', { email_verified: false }))).location, `/join/${token}?signin=unverified`);
  assert.equal((await through(jar, { link: token }, person('bo-1', 'other@example.com'))).location, `/join/${token}?signin=taken`);
  // None of these used the invite up.
  assert.equal((await call('GET', `/api/links/${token}`, new Map())).status, 200);
  assert.equal((await pool.query(`SELECT 1 FROM users WHERE email = 'other@example.com'`)).rowCount, 0);
});

test('answers that were not meant for this browser are refused', async () => {
  const good = person('bo-1', 'bo@example.com');
  for (const [what, who, change] of [
    ['state', good, (back) => back.set('state', 'x')], ['no code', good, (back) => back.delete('code')], ['bad code', good, (back) => back.set('code', 'bad')],
    ['nonce', { ...good, nonce: 'other' }], ['audience', { ...good, aud: 'client-2' }], ['issuer', { ...good, iss: 'https://evil.example' }], ['expired', { ...good, exp: Date.now() / 1000 - 600 }], ['subject', { ...good, sub: '' }],
  ] as [string, Record<string, unknown>, ((back: URLSearchParams) => void)?][]) {
    const jar: Jar = new Map();
    assert.match((await through(jar, {}, who, change)).location!, /^\/\?signin=(expired|failed)$/, what);
    assert.equal(await me(jar), null, what);
  }
  assert.equal((await through(new Map(), {}, good, (back) => { back.delete('code'); back.set('error', 'access_denied'); })).location, '/?signin=cancelled');

  // Someone else's answer opened in this browser, and the same answer twice.
  const jar: Jar = new Map(), { body } = await call('POST', '/api/sso/google/start', jar, {});
  const to = new URL(body.url).searchParams, back = `/api/sso/google/callback?state=${to.get('state')}&code=good`;
  claims = { ...good, nonce: to.get('nonce') };
  assert.equal((await call('GET', back, new Map())).location, '/?signin=expired');
  const kept: Jar = new Map(jar);
  assert.equal((await call('GET', back, jar)).location, '/');
  assert.equal((await call('GET', back, kept)).location, '/?signin=expired');
  assert.equal((await call('POST', '/api/sso/slack/start', new Map(), {})).status, 404);
});

test('connecting takes the password, and only one person can have an account', async () => {
  assert.equal((await call('POST', '/api/sso/google/start', new Map(), { connect: true, password: PASSWORD })).status, 401);
  assert.equal((await call('POST', '/api/sso/google/start', adaJar, { connect: true, password: 'wrong' })).status, 403);
  const start = { connect: true, password: PASSWORD };
  assert.equal((await through(adaJar, start, person('bo-1', 'bo@example.com'))).location, '/settings?signin=taken');
  // Someone else signed in here in the meantime.
  const other: Jar = new Map();
  await through(other, {}, person('bo-1', 'bo@example.com'));
  const begun = await call('POST', '/api/sso/google/start', adaJar, start);
  const to = new URL(begun.body.url).searchParams;
  claims = { ...person('ada-1', 'ada@gmail.com'), nonce: to.get('nonce') };
  const mixed: Jar = new Map([...adaJar, ...other]);
  assert.equal((await call('GET', `/api/sso/google/callback?state=${to.get('state')}&code=good`, mixed)).location, '/settings?signin=expired');

  assert.equal((await through(adaJar, start, person('ada-1', 'ada@gmail.com'))).location, '/settings?signin=connected');
  assert.deepEqual((await call('GET', '/api/me/sign-in', adaJar)).body, { password: true, connected: [{ id: 'google', label: 'ada@gmail.com' }] });
  const jar: Jar = new Map();
  await through(jar, {}, person('ada-1', 'ada@gmail.com'));
  assert.equal((await me(jar)).id, ada);
  assert.equal((await call('DELETE', '/api/me/sign-in/google', adaJar)).status, 200);
  assert.equal((await through(new Map(), {}, person('ada-1', 'ada@gmail.com'))).location, '/?signin=no-account');
});

test('someone without a password can choose one, right after signing in or with a reset link', async () => {
  const jar: Jar = new Map();
  await through(jar, {}, person('bo-1', 'bo@example.com'));
  const { id } = await me(jar);
  assert.equal((await call('DELETE', '/api/me/sign-in/google', jar)).status, 409);
  await pool.query(`UPDATE sessions SET created_at = now() - interval '1 hour' WHERE user_id = $1`, [id]);
  assert.equal((await call('POST', '/api/me/password', jar, { password: PASSWORD })).status, 403);
  await through(jar, {}, person('bo-1', 'bo@example.com'));
  assert.equal((await call('POST', '/api/me/password', jar, { password: PASSWORD })).status, 200);
  assert.equal((await call('POST', '/api/me/password', jar, { password: 'another long one' })).status, 403);
  assert.equal((await call('POST', '/api/login', new Map(), { email: 'bo@example.com', password: PASSWORD })).status, 200);

  await pool.query(`DELETE FROM identities WHERE user_id = $1 AND provider = 'password'`, [id]);
  const reset = (await call('POST', `/api/members/${id}/reset`, adaJar)).body.path.split('/').pop();
  assert.equal((await call('POST', '/api/sso/google/start', new Map(), { link: reset })).status, 400);
  assert.equal((await call('POST', `/api/links/${reset}`, new Map(), { password: 'from a reset link' })).status, 200);
  assert.equal((await call('POST', '/api/login', new Map(), { email: 'bo@example.com', password: 'from a reset link' })).status, 200);
  // The link also ends what was connected, in case someone else did that.
  assert.equal((await through(new Map(), {}, person('bo-1', 'bo@example.com'))).location, '/?signin=not-connected');
  await pool.query(`INSERT INTO identities (provider, subject, user_id) VALUES ('google', 'bo-1', $1)`, [id]);

  await call('PATCH', `/api/members/${id}`, adaJar, { disabled: true });
  assert.equal((await through(new Map(), {}, person('bo-1', 'bo@example.com'))).location, '/?signin=turned-off');
});
