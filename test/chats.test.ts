// News that goes to people in Slack and Discord.
import { speaker } from '../shared/i18n.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import pg from 'pg';
import { chatServers, DISCORD, SLACK } from './fixtures/chats.ts';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_chats_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-chats-'));
Object.assign(process.env, { DATA_DIR: dataDir, PUBLIC_URL: 'http://notes.example.com' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { inEnglish } = await import('../shared/i18n.ts');
const { createApp } = await import('../server/app.ts');
const { addresses, services } = await import('../server/chat/services.ts');
const { sendOutside } = await import('../server/outside.ts');
const { loadSettings, settings } = await import('../server/settings.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '', cy = '', dee = '', boId = '';
const stand = await chatServers();
const { sent, state } = stand;
Object.assign(addresses, stand.addresses);
const MINUTE = 60_000;

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': 'application/json' }) }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };
const refused = async (message: RegExp, ...args: Parameters<typeof call>) => { const reply = await call(...args); assert.ok(reply.status >= 400 && reply.status < 500, `${reply.status}`); assert.match(reply.body.error, message); };
const later = async (ms: number) => { const from = sent.length; await sendOutside(pool, Date.now() + ms); return sent.slice(from).map(({ service, channel, text }) => `${service} ${channel}: ${text.split('\n')[0]}`).sort(); };
const connect = async (service: string, who: string, cookie: string) => { await ok('POST', `/api/me/chats/${service}`, cookie, { who }); await ok('POST', `/api/me/chats/${service}/code`, cookie, { code: /\d{6}/.exec(sent.at(-1)!.text)![0] }); };
const chats = async (cookie: string) => (await ok('GET', '/api/me/news', cookie)).chats;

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
  ada = (await call('POST', '/api/setup', '', { code, workspace: 'Team', name: 'Ada', email: 'ada@example.com', password })).cookie;
  const join = async (who: string) => (await call('POST', `/api/links/${(await ok('POST', '/api/invites', ada, { role: 'member', note: who })).path.split('/').pop()}`, '', { name: who, email: `${who.toLowerCase()}@example.com`, password })).cookie;
  [bo, cy, dee] = [await join('Bo'), await join('Cy'), await join('Dee')];
  boId = (await ok('GET', '/api/me', bo)).user.id;
});
beforeEach(() => { Object.assign(state, { slackError: null, discordError: null, garbage: false }); });
after(async () => {
  stand.close();
  await app.realtime.close();
  app.server.closeAllConnections();
  app.server.close();
  await pool.end();
  await root.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

test('a bot is only saved once the service knows it', async () => {
  const save = (value: unknown) => ['PATCH', '/api/settings', ada, value] as const;
  assert.deepEqual(await chats(bo), []);
  await refused(/not set up/, 'POST', '/api/me/chats/slack', bo, { who: 'bo@example.com' });
  await refused(/not set up/, 'POST', '/api/me/chats/constructor', bo, { who: 'bo@example.com' });
  await refused(/Enter the token/, ...save({ slack: { token: '', words: false } }));
  await refused(/starts with “xoxb-”/, ...save({ slack: { token: 'xoxp-1', words: false } }));
  await refused(/no spaces/, ...save({ slack: { token: 'xoxb-1\r\nx: y', words: false } }));
  await refused(/does not accept/, ...save({ slack: { token: 'xoxb-1-bad', words: false } }));
  await refused(/whether messages/, ...save({ slack: { token: SLACK } }));
  await refused(/not the token of a bot/, ...save({ discord: { token: 'abc', words: false } }));
  await refused(/does not accept/, ...save({ discord: { token: 'x'.repeat(60), words: false } }));
  state.scopes = 'chat:write';
  await refused(/missing users:read, users:read\.email/, ...save({ slack: { token: SLACK, words: false } }));
  state.scopes = 'chat:write,users:read,users:read.email';
  state.garbage = true;
  await refused(/makes no sense/, ...save({ slack: { token: SLACK, words: false } }));
  state.garbage = false;
  assert.deepEqual(settings.chats, {});
  await ok(...save({ slack: { token: SLACK, words: false }, discord: { token: DISCORD, words: true } }));
  const shown = await ok('GET', '/api/settings', ada);
  assert.deepEqual([shown.chats.slack.bot, shown.chats.discord.bot], [{ id: 'T1:UBOT', name: 'Tëam <1>', words: false }, { id: '700001', name: 'notes-bot', words: true }]);
  const everything = JSON.stringify([shown, await ok('GET', '/api/activity?kind=settings', ada), (await pool.query('SELECT * FROM settings')).rows]);
  assert.ok(!everything.includes(SLACK) && !everything.includes(DISCORD), 'a token is never shown or stored as it is');
  assert.equal((await call('PATCH', '/api/settings', bo, { slack: null })).status, 403);
});

test('someone connects their own account with a code that is sent there', async () => {
  await refused(/Nobody in Slack/, 'POST', '/api/me/chats/slack', bo, { who: 'nobody@example.com' });
  await ok('POST', '/api/me/chats/slack', bo, { who: 'bo@example.com' });
  const { channel, text } = sent.at(-1)!;
  assert.equal(channel, 'U-bo');
  assert.match(text, /^\*Your code is \d{6}\*\nBo wants to get news from Team on NotedEh here\. If that is not you, do nothing\./);
  const code = /\d{6}/.exec(text)![0];
  await refused(/does not count/, 'POST', '/api/me/chats/slack/code', cy, { code });
  for (let at = 0; at < 5; at++) await refused(/not the code/, 'POST', '/api/me/chats/slack/code', bo, { code: code === '000000' ? '000001' : '000000' });
  await refused(/does not count/, 'POST', '/api/me/chats/slack/code', bo, { code });
  assert.equal((await chats(bo))[0].label, null);
  await connect('slack', 'bo@example.com', bo);
  assert.deepEqual(await chats(bo), [{ service: 'slack', name: 'Tëam <1>', label: 'bo@example.com', failed: false }, { service: 'discord', name: 'notes-bot', label: null, failed: false }]);
  await refused(/does not count/, 'POST', '/api/me/chats/slack/code', bo, { code: /\d{6}/.exec(sent.at(-1)!.text)![0] });

  // The exact name, in any of the servers.
  await refused(/Nobody in your Discord/, 'POST', '/api/me/chats/discord', bo, { who: 'bo_the' });
  await connect('discord', '@Bo', bo);
  assert.deepEqual([sent.at(-1)!.channel, (await chats(bo))[1].label], ['1800002', 'bo']);

  // Nobody is bothered over and over by someone else, and nobody can go through a list of addresses.
  await ok('POST', '/api/me/chats/slack', cy, { who: 'bo@example.com' });
  await refused(/Too many attempts/, 'POST', '/api/me/chats/slack', cy, { who: 'bo@example.com' });
  for (let at = 0; at < 3; at++) await refused(/Nobody in Slack/, 'POST', '/api/me/chats/slack', cy, { who: `x${at}@example.com` });
  await refused(/Too many attempts/, 'POST', '/api/me/chats/slack', cy, { who: 'cy@corp.example' });
  await connect('slack', 'cy@corp.example', dee);
  await ok('DELETE', '/api/me/chats/slack', dee);
  await ok('DELETE', '/api/me/chats/slack', dee);
  const log = await ok('GET', '/api/activity?kind=people', ada);
  assert.deepEqual(log.entries.filter((entry: any) => entry.actorName === 'Dee' && /connected/.test(entry.kind)).map((entry: any) => [entry.kind, entry.detail.with]), [['disconnected', 'slack'], ['connected', 'slack']]);
});

test('news goes there once, with nothing in it that the service could take for something else', async () => {
  const title = '<!channel> *x* [a](http://evil) @everyone & <@800009>';
  const page = (await ok('POST', '/api/pages', ada, { title })).page.id;
  await ok('POST', `/api/pages/${page}/comments`, ada, { body: `@[${boId}] <!here> @everyone\nsecret` });
  assert.deepEqual(await later(0), []);
  assert.equal((await later(3 * MINUTE)).length, 2);
  assert.deepEqual(await later(20 * MINUTE), []);
  const slack = sent.find((one) => one.service === 'slack' && one.text.includes('mentioned'))!;
  assert.equal(slack.text, `*Ada mentioned you on “&lt;!channel&gt; *x* [a](http://evil) @everyone &amp; &lt;@800009&gt;”*\n<http://notes.example.com/page/${page}|Open the page>`, 'without what was written');
  const discord = sent.find((one) => one.service === 'discord' && one.text.includes('mentioned'))!;
  assert.deepEqual([discord.raw.allowed_mentions, discord.raw.flags], [{ parse: [] }, 4]);
  assert.ok(discord.text.includes('\\<\\!channel\\> \\*x\\* \\[a\\]\\(http\\://evil\\) \\@everyone & \\<\\@800009\\>'), discord.text);
  assert.ok(discord.text.includes('\n> \\@Bo \\<\\!here\\> \\@everyone\n> secret\n') && discord.text.endsWith(`[Open the page](<http://notes.example.com/page/${page}>)`), discord.text);

  // Kinds that someone does not want go nowhere, and what they read in the app neither.
  await pool.query('UPDATE chats SET told_at = NULL');
  await ok('PUT', '/api/me/news', bo, { quiet: ['mention'] });
  await ok('POST', `/api/pages/${page}/comments`, ada, { body: `@[${boId}]` });
  assert.deepEqual(await later(3 * MINUTE), []);
  await ok('PUT', '/api/me/news', bo, { quiet: [] });
  await ok('POST', '/api/notifications/read', bo, {});
  assert.deepEqual(await later(3 * MINUTE), []);
});

test('a lot of news fits in one message', async () => {
  const lines = Array.from({ length: 20 }, (_one, at) => ({ title: `Title ${at} ${'*'.repeat(150)}`, words: '', quote: 'x'.repeat(200), link: { label: 'Open', url: 'http://x' } }));
  await services.discord.send(DISCORD, '1', lines, speaker('en-US'));
  const { text } = sent.at(-1)!;
  assert.match(text, /\n\n17 more in your inbox$/);
  await services.discord.send(DISCORD, '1', [{ ...lines[0], quote: '*'.repeat(400) }], speaker('en-US'));
  assert.ok(sent.at(-1)!.text.length > 900);
  await services.discord.send(DISCORD, '1', [{ ...lines[0], title: 'x'.repeat(1990) }], speaker('en-US'));
  assert.match(sent.at(-1)!.text, /1 more in your inbox/);
});

test('one service that is away does not stop the other, and nobody is tried forever', async () => {
  const page = (await ok('POST', '/api/pages', ada, { title: 'Plan' })).page.id;
  await pool.query('UPDATE chats SET told_at = NULL');
  await ok('POST', `/api/pages/${page}/comments`, ada, { body: `@[${boId}]` });
  state.slackError = 'ratelimited';
  state.discordError = [403, { code: 50007 }];
  assert.deepEqual(await later(3 * MINUTE), []);
  const { chats: shown } = await ok('GET', '/api/settings', ada);
  assert.match(inEnglish(shown.slack.error.text, shown.slack.error.values), /takes no messages right now \(ratelimited\)/);
  assert.match(inEnglish(shown.discord.error.text, shown.discord.error.values), /cannot reach this person \(50007\)/);
  assert.deepEqual((await chats(bo)).map((one: any) => one.failed), [false, true]);
  state.slackError = null;
  state.discordError = null;
  assert.deepEqual(await later(4 * MINUTE), []);
  assert.deepEqual(await later(9 * MINUTE), ['slack U-bo: *Ada mentioned you on “Plan”*']);
  await connect('discord', 'bo', bo);
  assert.equal((await chats(bo))[1].failed, false);
});

test('connections end with the bot, with a reset and with the account', async () => {
  const count = async () => (await pool.query('SELECT service FROM chats WHERE user_id = $1 ORDER BY service', [boId])).rows.map((row) => row.service);
  // The same bot again keeps them, also without typing the token.
  await ok('PATCH', '/api/settings', ada, { slack: { token: '', words: true } });
  assert.deepEqual([settings.chats.slack?.words, await count()], [true, ['discord', 'slack']]);
  state.team = 'T2';
  await ok('PATCH', '/api/settings', ada, { slack: { token: SLACK, words: true } });
  assert.deepEqual(await count(), ['discord']);
  // Someone who had the old password could have connected their own.
  const reset = await ok('POST', `/api/members/${boId}/reset`, ada, {});
  await ok('POST', `/api/links/${reset.path.split('/').pop()}`, '', { password: 'another horse battery' });
  assert.deepEqual(await count(), []);
  // Another key: nothing goes out until the token is entered again.
  await rm(path.join(dataDir, 'settings.key'));
  await loadSettings(pool);
  assert.deepEqual(settings.chats, {});
  assert.deepEqual([(await ok('GET', '/api/settings', ada)).chats.discord.unreadable, await chats(cy)], [true, []]);
  await refused(/Enter the token/, 'PATCH', '/api/settings', ada, { discord: { token: '', words: true } });
  await ok('PATCH', '/api/settings', ada, { slack: null, discord: null });
  assert.equal((await ok('GET', '/api/settings', ada)).chats.discord.bot, null);
});

