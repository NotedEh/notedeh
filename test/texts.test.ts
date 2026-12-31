// The languages: whether every text is there, who gets which one, and what the server says in it.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_texts_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-texts-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');
const { collect, problems } = await import('../scripts/texts.ts');
const { inEnglish, isLanguage, LANGUAGES, languageFor, nearest, speaker } = await import('../shared/i18n.ts');
const { speakerFor } = await import('../server/language.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '';

async function call(method: string, path: string, cookie: string, json?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any; cookie: string }> {
  const response = await fetch(base + path, { method, headers: { cookie, ...headers, ...(json !== undefined && { 'content-type': 'application/json' }) }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };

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
  ada = (await call('POST', '/api/setup', '', { code, workspace: 'Test', name: 'Ada', email: 'ada@example.com', password })).cookie;
  const invite = (await ok('POST', '/api/invites', ada, { role: 'member', note: 'Bo' })).path;
  bo = (await call('POST', `/api/links/${invite.split('/').pop()}`, '', { name: 'Bo', email: 'bo@example.com', password }, { 'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8' })).cookie;
});
after(async () => {
  app?.server.close();
  await app?.realtime.close();
  app?.server.closeAllConnections();
  await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end();
  await rm(dataDir, { recursive: true, force: true });
});

test('every text of the app is in every language, with the same {parts}', async () => {
  const { texts, bare } = await collect();
  assert.ok(texts.size > 1500);
  assert.deepEqual(bare, [], 'text on a page that does not go through t()');
  const files = (await readdir(path.join(import.meta.dirname, '../shared/i18n'))).map((file) => file.slice(0, -3)).sort();
  assert.deepEqual(files, Object.keys(LANGUAGES).filter((language) => language !== 'en-US').sort());
  for (const file of files) {
    const { default: list } = await import(`../shared/i18n/${file}.ts`);
    assert.deepEqual(problems(file, list, texts), { missing: [], wrong: [] }, `${file}: node scripts/texts.ts ${file} shows what to add`);
    // Tags such as <a> are filled in by the app, so they have to be the same ones.
    const tags = (text: string) => (text.match(/<\/?\w+>/g) ?? []).sort().join();
    for (const [text, said] of Object.entries(list as Record<string, string | string[]>)) for (const one of [said].flat()) {
      assert.equal(tags(one), tags(text), `${file}: ${text}`);
      assert.ok(one.trim() !== '', `${file}: nothing for ${text}`);
    }
  }
});

test('the check finds what is missing, left over or mixed up', () => {
  const texts = new Map([['Hello {name}', { at: '' }], ['{count} pages', { one: '1 page', at: '' }], ['New', { at: '' }]]);
  assert.deepEqual(problems('de', { 'Hello {name}': 'Hallo {nam}', '{count} pages': 'Seiten', Old: 'Alt' }, texts), {
    missing: ['New'],
    wrong: ['has other {parts} than the English: Hello {name}', 'needs one text for 1 and one for more: {count} pages', 'not used any more: Old'],
  });
  assert.deepEqual(problems('en-GB', {}, texts).missing, []);
});

test('the nearest language wins, and one that is not there leaves it to the workspace', () => {
  const cases: [string[], string | null][] = [
    [['de-AT'], 'de'], [['fr-FR', 'en'], 'fr-CA'], [['es-ES'], 'es-419'], [['es-MX'], 'es-419'], [['en'], 'en-US'], [['en-US'], 'en-US'], [['en-ca'], 'en-CA'],
    [['en-AU'], 'en-GB'], [['nl', 'de'], 'de'], [['nl', 'ja'], null], [[], null], [['constructor'], null], [['__proto__'], null],
  ];
  for (const [wanted, found] of cases) assert.equal(nearest(wanted), found, wanted.join());
  assert.ok(!isLanguage('toString') && !isLanguage('en') && isLanguage('de'));
});

test('numbers and plurals follow the language', () => {
  const say = (language: 'de' | 'fr-CA' | 'es-419' | 'en-CA', count: number) => speakerFor(language).tn(count, '1 page', '{count} pages');
  assert.deepEqual([say('de', 1), say('de', 0), say('de', 1234)], ['1 Seite', '0 Seiten', '1.234 Seiten']);
  // French has the singular for zero too.
  assert.deepEqual([say('fr-CA', 0), say('fr-CA', 1), say('fr-CA', 2)], ['0 page', '1 page', '2 pages']);
  assert.deepEqual([say('en-CA', 0), say('en-CA', 1), say('en-CA', 1234)], ['0 pages', '1 page', '1,234 pages']);
});

test('what people wrote goes in as it is', () => {
  const { t } = speaker('de', { 'Moved to {name}': 'Nach {name} verschoben', Trash: 'Papierkorb' });
  assert.equal(t('Moved to {name}', { name: '{name} Trash <b>' }), 'Nach {name} Trash <b> verschoben');
  // Only what the app says itself is translated inside a text.
  assert.equal(t('Moved to {name}', { name: { text: 'Trash' } }), 'Nach Papierkorb verschoben');
  assert.equal(t('Moved to {name}', { name: 'Trash' }), 'Nach Trash verschoben');
  assert.equal(t('constructor'), 'constructor');
  assert.equal(inEnglish('Open||a verb'), 'Open');
});

const firstColumn = async (cookie: string, title: string) => { const { page } = await ok('POST', '/api/pages', cookie, { title, kind: 'database' }); return (await ok('GET', `/api/databases/${page.id}`, cookie)).columns[0].name; };

test('nobody has a language of their own until they choose one on their account', async () => {
  const me = async (cookie: string) => { const { user, language } = await ok('GET', '/api/me', cookie); return [user.language, language]; };
  assert.deepEqual(await me(ada), [null, null]);
  assert.deepEqual(await me(bo), [null, null]);
  await ok('PATCH', '/api/me', bo, { language: 'de' });
  assert.deepEqual(await me(bo), ['de', null]);
  for (const wrong of ['nl', 'toString', '', 1, {}]) assert.equal((await call('PATCH', '/api/me', bo, { language: wrong })).status, 400);
  await ok('PATCH', '/api/me', bo, { language: null });
  assert.deepEqual(await me(bo), [null, null]);
});

test('the language of the workspace is a setting for super admins, and comes before that of a browser', async () => {
  assert.equal((await call('PATCH', '/api/settings', bo, { language: 'es-419' })).status, 403);
  assert.equal((await call('PATCH', '/api/settings', ada, { language: 'nl' })).status, 400);
  await ok('PATCH', '/api/settings', ada, { language: 'es-419' });
  assert.equal((await ok('GET', '/api/me', '')).language, 'es-419');
  assert.equal(await firstColumn(ada, 'Tareas'), 'Estado');
  await ok('PATCH', '/api/me', bo, { language: 'de' });
  assert.equal(await firstColumn(bo, 'Aufgaben'), 'Status');
  await ok('PATCH', '/api/settings', ada, { language: null });
  assert.equal((await ok('GET', '/api/me', '')).language, null);
  await ok('PATCH', '/api/me', bo, { language: null });
  assert.equal(await firstColumn(bo, 'Tasks'), 'Status');
});

test('someone’s own choice comes first, then that of the workspace, and only then the browser', async () => {
  assert.equal(languageFor('de', 'es-419', 'fr-CA'), 'de');
  assert.equal(languageFor(null, 'es-419', 'fr-CA'), 'es-419');
  assert.equal(languageFor(undefined, null, 'fr-CA'), 'fr-CA');
  assert.equal(languageFor(null, null, null), 'en-CA');
  const named = async () => { const { page } = await (await fetch(`${base}/api/pages`, { method: 'POST', headers: { cookie: bo, 'content-type': 'application/json', 'accept-language': 'es-ES,es;q=0.9' }, body: JSON.stringify({ title: 'x', kind: 'database' }) })).json() as any; return (await ok('GET', `/api/databases/${page.id}`, bo)).columns[0].name; };
  assert.equal(await named(), 'Estado');
  await ok('PATCH', '/api/settings', ada, { language: 'en-US' });
  assert.equal(await named(), 'Status');
  await ok('PATCH', '/api/settings', ada, { language: null });
});

test('an error comes in English, with what it takes to say it in another language', async () => {
  const { body } = await call('PATCH', '/api/me', bo, { name: 'x'.repeat(200) });
  assert.ok(body.error && body.text);
  assert.equal(inEnglish(body.text, body.values), body.error);
  assert.notEqual(speakerFor('de').t(body.text, body.values), body.error);
});
