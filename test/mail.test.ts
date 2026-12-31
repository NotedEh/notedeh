// News that goes to people by email: the sender itself, setting it up, and who gets what.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import pg from 'pg';
import { cert, mailServer } from './fixtures/mail.ts';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_mail_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-mail-'));
Object.assign(process.env, { DATA_DIR: dataDir, PUBLIC_URL: 'http://notes.example.com' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { inEnglish } = await import('../shared/i18n.ts');
const { createApp } = await import('../server/app.ts');
const { MailError, plainAddress, sendMail } = await import('../server/mail/smtp.ts');
const { writeMessage } = await import('../server/mail/message.ts');
const { sendOutside } = await import('../server/outside.ts');
const { closePersonal, remindPersonal } = await import('../server/personal.ts');
const { loadSettings, settings } = await import('../server/settings.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '', cy = '', boId = '', cyId = '';
/** The port has to be one of those that mail servers use. */
let inbox: Awaited<ReturnType<typeof mailServer>>;
const PORT = 2525;
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': 'application/json' }) }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };
const make = async (title: string, more: object = {}, cookie = ada) => (await ok('POST', '/api/pages', cookie, { title, ...more })).page.id as string;
const MAIL = { host: 'localhost', port: PORT, security: 'none', user: '', from: 'notes@example.com', words: false };
/** What arrives when the time has moved on by so much. */
const later = async (ms: number) => { const from = inbox.mails.length; await sendOutside(pool, Date.now() + ms); return inbox.mails.slice(from).map(({ to, subject }) => `${to.slice(1, 3)}: ${subject}`).sort(); };
/** Nothing waits, and nobody got an email lately. */
const clear = () => pool.query(`WITH gone AS (DELETE FROM notifications) UPDATE users SET mailed_at = NULL, quiet = '{}'`);

before(async () => {
  await root.connect();
  await root.query(`CREATE DATABASE ${name}`);
  const owner = createPool(url.replace(/\/[^/]*$/, `/${name}`));
  await migrate(owner);
  pool = await dailyPool(owner);
  await owner.end();
  let code = '';
  const log = console.log;
  console.log = (...args: unknown[]) => { code = /setup\/([\w-]+)/.exec(args.join(' '))?.[1] ?? code; };
  app = await createApp(pool);
  console.log = log;
  await new Promise<void>((resolve) => { app.server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const password = 'correct horse battery';
  ada = (await call('POST', '/api/setup', '', { code, workspace: 'Tëam <1>', name: 'Ada', email: 'ada@example.com', password })).cookie;
  const join = async (who: string) => (await call('POST', `/api/links/${(await ok('POST', '/api/invites', ada, { role: 'member', note: who })).path.split('/').pop()}`, '', { name: who, email: `${who.toLowerCase()}@example.com`, password })).cookie;
  [bo, cy] = [await join('Bo'), await join('Cy')];
  [boId, cyId] = await Promise.all([bo, cy].map(async (one) => (await ok('GET', '/api/me', one)).user.id));
  inbox = await mailServer({}, PORT);
});
beforeEach(() => { inbox.rules.answer = undefined; inbox.rules.offers = undefined; });
after(async () => {
  await inbox.close();
  await app.realtime.close();
  app.server.closeAllConnections();
  app.server.close();
  await pool.end();
  await root.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

const server = (port: number, more = {}) => ({ host: 'localhost', port, security: 'none' as const, user: '', password: '', from: 'notes@example.com', ...more });
const problem = async (sending: Promise<unknown>) => { const error = await sending.then(() => null, (one) => one); assert.ok(error instanceof MailError, String(error)); return error; };

test('mail goes out encrypted, with a password only when it is', async () => {
  const starttls = await mailServer({ offers: ['STARTTLS', 'AUTH LOGIN PLAIN'], login: 'me:pässword' });
  await sendMail(server(starttls.port, { security: 'starttls', user: 'me', password: 'pässword' }), 'bo@example.com', 'Subject: x\r\n\r\n.dot\r\nend', 'notes.example.com', cert);
  assert.deepEqual([starttls.mails[0].secure, starttls.mails[0].login, starttls.mails[0].from, starttls.mails[0].to, starttls.mails[0].raw.endsWith('\r\n..dot\r\nend')], [true, 'me:pässword', '<notes@example.com>', '<bo@example.com>', true]);
  assert.deepEqual(starttls.said.slice(0, 3), ['EHLO notes.example.com', 'STARTTLS', 'EHLO notes.example.com']);
  const tls = await mailServer({ tls: true, offers: ['AUTH LOGIN'], login: 'me:secret' });
  await sendMail(server(tls.port, { security: 'tls', user: 'me', password: 'secret' }), 'bo@example.com', 'x', '127.0.0.1', cert);
  assert.deepEqual([tls.mails[0].login, tls.said[0]], ['me:secret', 'EHLO localhost']);

  assert.match((await problem(sendMail(server(tls.port, { security: 'tls', user: 'me', password: 'wrong' }), 'bo@example.com', 'x', 'a', cert))).message, /does not accept this user name.*535/);
  // Not trusted, and trusted but for another name.
  assert.match((await problem(sendMail(server(tls.port, { security: 'tls' }), 'bo@example.com', 'x', 'a'))).message, /certificate/);
  assert.match((await problem(sendMail(server(tls.port, { security: 'tls', host: '127.0.0.1' }), 'bo@example.com', 'x', 'a', cert))).message, /certificate/);
  const before = starttls.said.length;
  assert.match((await problem(sendMail(server(starttls.port, { security: 'starttls', user: 'me', password: 'pässword' }), 'bo@example.com', 'x', 'a'))).message, /certificate/);
  assert.deepEqual(starttls.said.slice(before), ['EHLO a', 'STARTTLS'], 'the password never left');
  assert.match((await problem(sendMail(server(starttls.port, { user: 'me', password: 'pässword' }), 'bo@example.com', 'x', 'a'))).message, /encrypted connection/);

  // Someone in between who hides that the server can encrypt, or adds words of their own.
  const stripped = await mailServer({ offers: ['AUTH PLAIN'], login: 'me:secret' });
  assert.match((await problem(sendMail(server(stripped.port, { security: 'starttls', user: 'me', password: 'secret' }), 'bo@example.com', 'x', 'a', cert))).message, /STARTTLS.*Nothing was sent/);
  assert.deepEqual(stripped.said, ['EHLO a']);
  const early = await mailServer({ offers: ['STARTTLS'], early: '250-hello\r\n250 AUTH PLAIN\r\n' });
  assert.match((await problem(sendMail(server(early.port, { security: 'starttls' }), 'bo@example.com', 'x', 'a', cert))).message, /before it was safe/);
  await Promise.all([starttls, tls, stripped, early].map((one) => one.close()));
});

test('a server that is wrong, silent or something else gives a clear answer', async () => {
  const web = await mailServer({ greeting: 'HTTP/1.1 400 Bad Request' });
  assert.equal((await problem(sendMail(server(web.port), 'bo@example.com', 'x', 'a'))).message, 'That does not answer like a mail server.');
  const long = await mailServer({ greeting: `220-${'x'.repeat(50_000)}` });
  assert.match((await problem(sendMail(server(long.port), 'bo@example.com', 'x', 'a'))).message, /does not answer like/);
  const full = await mailServer({ answer: (line) => (line.startsWith('RCPT TO:<gone') ? '550 no \x1b[31msuch person' : line.startsWith('RCPT TO:<busy') ? '451 later' : undefined) });
  const gone = await problem(sendMail(server(full.port), 'gone@example.com', 'x', 'a'));
  assert.deepEqual([gone.about, gone.message], ['recipient', 'The mail server does not send mail to gone@example.com. It said: 550 no  [31msuch person']);
  assert.equal((await problem(sendMail(server(full.port), 'busy@example.com', 'x', 'a'))).about, 'later');
  await Promise.all([web, long, full].map((one) => one.close()));
  assert.match((await problem(sendMail(server(full.port), 'bo@example.com', 'x', 'a'))).message, /cannot be reached/);
});

test('addresses and headers cannot be used to slip something in', async () => {
  for (const good of ['ada@example.com', "o'neil+notes@mail.example.co.uk"]) assert.equal(plainAddress(good), good);
  assert.equal(plainAddress('ada@bücher.example'), 'ada@xn--bcher-kva.example');
  for (const bad of ['', 'ada', 'ada@', '@example.com', 'a b@example.com', 'a@example.com\r\nRCPT TO:<x@y.z>', '"a@evil.example"@example.com', 'a@example.com>', '<a@example.com', 'a@b@example.com', 'a(x)@example.com', 'a@example..com', 'a@-', 'a@example.com,b@example.com', 'é@example.com']) assert.equal(plainAddress(bad), null, bad);
  const raw = writeMessage({ name: 'Evil\r\nBcc: x@y.z <a@b.c>', address: 'notes@example.com' }, 'bo@example.com', { subject: `${'Ünï '.repeat(40)}\r\nBcc: x@y.z`, parts: [{ title: '<script>alert(1)</script>', words: '', quote: '"&', link: { label: 'Open', url: 'http://x/"onclick="' } }], foot: { words: 'a', url: 'http://x' }, language: 'en-US' });
  const [head] = raw.split('\r\n\r\n');
  assert.ok(!/^Bcc/m.test(head) && head.split('\r\n').every((line) => line.length < 100 && /^[\x20-\x7e]*$/.test(line)), head);
  const page = Buffer.from(raw.split('Content-Type: text/html')[1].split('\r\n\r\n')[1].split('\r\n--')[0], 'base64').toString();
  assert.ok(!page.includes('<script') && !page.includes('"onclick'));
});

test('a mail server is only saved once it took a test, and its password stays with it', async () => {
  const save = (more: object, cookie = ada) => call('PATCH', '/api/settings', cookie, { mail: { ...MAIL, ...more } });
  for (const [more, message] of [[{ port: 22 }, /ports 25/], [{ host: 'a b' }, /only the name/], [{ host: 'x/../y' }, /only the name/], [{ security: 'maybe' }, /encrypted/], [{ from: 'Ada <a@b.c>' }, /sender/], [{ user: 'me', password: 'x' }, /only sent over/], [{ user: 'me', security: 'starttls' }, /password as well/], [{ port: 2587 }, /cannot be reached/]] as [object, RegExp][]) {
    const reply = await save(more);
    assert.equal(reply.status, 400, JSON.stringify(more));
    assert.match(reply.body.error, message);
  }
  assert.equal(settings.mail, null);
  assert.equal((await ok('GET', '/api/me/news', bo)).email, null);
  await ok('PATCH', '/api/settings', ada, { mail: MAIL });
  const [test] = inbox.mails;
  assert.deepEqual([test.to, test.from, test.subject], ['<ada@example.com>', '<notes@example.com>', 'Email from NotedEh works']);
  assert.match(test.raw, /^From: =\?UTF-8\?B\?/m);
  assert.match(test.text, /Tëam <1> on NotedEh.*http:\/\/notes\.example\.com\/settings/);
  assert.equal((await ok('GET', '/api/me/news', bo)).email, 'bo@example.com');

  // One that asks for a password. The certificate of the test server is not one that the app trusts, so this one is put in by hand.
  await pool.query(`UPDATE settings SET value = value || '{"user": "me", "security": "starttls"}' WHERE key = 'mail'`);
  await loadSettings(pool);
  inbox.rules.offers = ['STARTTLS'];
  const others = [{ host: '127.0.0.1' }, { port: 587 }, { user: 'you' }, { security: 'tls' }];
  for (const more of others) assert.match((await save({ user: 'me', security: 'starttls', ...more })).body.error, /password as well/, JSON.stringify(more));
  const shown = JSON.stringify(await ok('GET', '/api/settings', ada));
  assert.ok(!/secret"|password"/i.test(JSON.stringify(JSON.parse(shown).mail)), 'it never comes back');
  const log = await ok('GET', '/api/activity?kind=settings', ada);
  assert.deepEqual(log.entries.find((entry: any) => entry.detail.changes?.mail)?.detail.changes, { mail: true });
  await ok('PATCH', '/api/settings', ada, { mail: null });
  assert.equal(settings.mail, null);
  inbox.rules.offers = undefined;
  await ok('PATCH', '/api/settings', ada, { mail: MAIL });
});

test('what someone has not seen in the app comes by email, once', async () => {
  const page = await make('Plan ünd more');
  await clear();
  const [{ id: thread }] = [await ok('POST', `/api/pages/${page}/comments`, bo, { body: `Look @[${cyId}], secret words` })];
  assert.deepEqual(await later(0), [], 'there is time to see it in the app');
  assert.deepEqual(await later(3 * MINUTE), ['ad: Bo commented on “Plan ünd more”', 'cy: Bo mentioned you on “Plan ünd more”']);
  const mail = inbox.mails.at(-1)!;
  assert.ok(mail.text.includes(`http://notes.example.com/page/${page}`) && mail.html.includes(`/page/${page}`));
  assert.ok(!mail.text.includes('secret words') && !mail.html.includes('secret words'), 'the text stays here unless an admin wants otherwise');
  assert.deepEqual(await later(4 * MINUTE), []);

  // Several at a time are one email, and not more than one in ten minutes.
  await ok('POST', `/api/threads/${thread}/comments`, bo, { body: 'one' });
  await ok('POST', `/api/threads/${thread}/comments`, bo, { body: 'two' });
  assert.deepEqual(await later(6 * MINUTE), []);
  assert.deepEqual(await later(14 * MINUTE), ['cy: Bo replied on “Plan ünd more”, and 1 more']);

  // Read in the app first.
  await clear();
  await ok('POST', `/api/pages/${page}/comments`, bo, { body: 'three' });
  await ok('POST', '/api/notifications/read', ada, {});
  assert.deepEqual(await later(3 * MINUTE), []);
  // With the words, and with names in them.
  await ok('PATCH', '/api/settings', ada, { mail: { ...MAIL, words: true } });
  await clear();
  await ok('POST', `/api/pages/${page}/comments`, bo, { body: `Look @[${cyId}] <b>&` });
  assert.equal((await later(3 * MINUTE)).length, 2);
  assert.ok(inbox.mails.at(-1)!.text.includes('> Look @Cy <b>&') && !inbox.mails.at(-1)!.html.includes('<b>'));
  await ok('PATCH', '/api/settings', ada, { mail: MAIL });
});

test('only to people who may know, and who want to', async () => {
  const page = await make('Closed soon');
  const say = (body = `@[${boId}] @[${cyId}]`) => ok('POST', `/api/pages/${page}/comments`, ada, { body });
  await clear();
  await say();
  await ok('PUT', '/api/me/news', bo, { quiet: ['mention'] });
  assert.deepEqual(await later(3 * MINUTE), ['cy: Ada mentioned you on “Closed soon”']);
  assert.deepEqual((await ok('GET', '/api/me/news', bo)).quiet, ['mention']);
  for (const quiet of ['email', ['everything'], [5], null]) assert.equal((await call('PUT', '/api/me/news', bo, { quiet })).status, 400);
  // Lost access, in the trash, or turned off since.
  await clear();
  await say();
  await ok('PUT', `/api/pages/${page}/access`, ada, { everyone: 'none', people: [{ id: boId, level: 'view' }] });
  assert.deepEqual(await later(3 * MINUTE), ['bo: Ada mentioned you on “Closed soon”']);
  await clear();
  await say(`@[${boId}]`);
  await ok('DELETE', `/api/pages/${page}`, ada);
  assert.deepEqual(await later(3 * MINUTE), []);
  const other = await make('Open');
  await clear();
  await ok('POST', `/api/pages/${other}/comments`, ada, { body: `@[${boId}] @[${cyId}]` });
  await ok('PATCH', `/api/members/${cyId}`, ada, { disabled: true });
  await ok('PUT', '/api/me/news', bo, { quiet: ['email'] });
  assert.deepEqual(await later(3 * MINUTE), []);
  await ok('PATCH', `/api/members/${cyId}`, ada, { disabled: false });
  cy = (await call('POST', '/api/login', '', { email: 'cy@example.com', password: 'correct horse battery' })).cookie;
  // Old news stays in the inbox.
  await ok('PUT', '/api/me/news', bo, { quiet: [] });
  assert.deepEqual(await later(2 * DAY), []);
});

test('when the mail server is away it is tried again, and one bad address does not stop the others', async () => {
  const page = await make('Later');
  await clear();
  await ok('POST', `/api/pages/${page}/comments`, ada, { body: `@[${boId}] @[${cyId}]` });
  inbox.rules.answer = (line) => (line.startsWith('EHLO') ? '421 closed for today' : undefined);
  assert.deepEqual(await later(3 * MINUTE), []);
  const { mail } = await ok('GET', '/api/settings', ada);
  assert.match(inEnglish(mail.error.text, mail.error.values), /closed for today/);
  inbox.rules.answer = (line) => (line.startsWith('RCPT TO:<bo') ? '550 who' : undefined);
  assert.deepEqual(await later(4 * MINUTE), [], 'not right away');
  assert.deepEqual(await later(9 * MINUTE), ['cy: Ada mentioned you on “Later”']);
  inbox.rules.answer = undefined;
  assert.deepEqual(await later(30 * MINUTE), [], 'the address that was refused is not tried again');
});

test('people hear that Personal is going to end, once more shortly before, and when it did', async () => {
  await make('Diary', { space: 'personal' }, bo);
  await make('Mine', { space: 'personal' }, ada);
  await clear();
  const until = async (ms: number) => { await pool.query(`UPDATE settings SET value = jsonb_set(jsonb_set(value, '{until}', to_jsonb($1::text)), '{remindAt}', to_jsonb($2::text)) WHERE key = 'personalOff'`, [new Date(Date.now() + ms).toISOString(), new Date(Date.now() + ms - 3 * DAY).toISOString()]); await loadSettings(pool); };
  await ok('PUT', '/api/me/news', bo, { quiet: ['email'] });
  await ok('POST', '/api/personal/end', ada, { days: 21 });
  const told = await later(3 * MINUTE);
  assert.equal(told.length, 1, 'not whoever has nothing in it, or did it');
  assert.match(told[0], /^bo: Personal is being turned off on \w+ \d+, \d{4}$/);
  assert.match(inbox.mails.at(-1)!.text, /You still have something in it/);
  const [news] = (await ok('GET', '/api/notifications', bo)).notifications;
  assert.deepEqual([news.kind, news.pageId, news.actor, typeof news.detail.until], ['personal-ending', null, 'Ada', 'string']);

  await remindPersonal(pool, app.realtime);
  assert.deepEqual(await later(DAY), [], 'not yet');
  await until(3 * DAY - HOUR);
  await Promise.all([remindPersonal(pool, app.realtime), remindPersonal(pool, app.realtime)]);
  await remindPersonal(pool, app.realtime);
  assert.deepEqual((await later(20 * MINUTE)).map((one) => one.split(' on ')[0]), ['ad: Personal is being turned off', 'bo: Personal is being turned off']);

  // Called off: those who heard about it hear that too.
  await ok('POST', '/api/personal/keep', ada);
  assert.deepEqual(await later(40 * MINUTE), ['bo: Personal stays after all']);
  // Called off before anyone heard.
  await clear();
  await ok('POST', '/api/personal/end', ada, { days: 5 });
  await ok('POST', '/api/personal/keep', ada);
  assert.deepEqual(await later(3 * MINUTE), []);

  await ok('POST', '/api/personal/end', ada, { days: 5 });
  await clear();
  await remindPersonal(pool, app.realtime);
  assert.deepEqual(await later(3 * MINUTE), [], 'with so little notice there is no second one');
  await until(-HOUR);
  await closePersonal(pool, app.realtime);
  assert.deepEqual(await later(3 * MINUTE), ['ad: Personal is turned off now', 'bo: Personal is turned off now']);
  assert.match(inbox.mails.at(-1)!.text, /are in My work now/);
});
