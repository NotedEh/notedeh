// Pages that come from Personal into the workspace: closed until someone shares them.
import { speaker } from '../shared/i18n.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { explain, headline } from '../shared/news.ts';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const name = `noteit_test_landing_${process.pid}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'noteit-landing-'));
Object.assign(process.env, { DATA_DIR: path.join(dataDir, 'data'), BACKUP_DIR: path.join(dataDir, 'backups'), BACKUP_KEEP: '2' });
const { createPool, migrate } = await import('../server/db.ts');
const { dailyPool } = await import('../server/db-account.ts');
const { createApp } = await import('../server/app.ts');

const root = new pg.Client({ connectionString: url });
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof createApp>>;
let base = '';
let ada = '', bo = '', cy = '', dee = '', adaId = '', boId = '', cyId = '';

async function call(method: string, path: string, cookie: string, json?: unknown): Promise<{ status: number; body: any; cookie: string }> {
  const response = await fetch(base + path, { method, headers: { cookie, ...(json !== undefined && { 'content-type': 'application/json' }) }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (...args: Parameters<typeof call>) => { const reply = await call(...args); assert.equal(reply.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(reply.body)}`); return reply.body; };
const make = async (title: string, more: object = {}, cookie = ada) => (await ok('POST', '/api/pages', cookie, { title, ...more })).page.id as string;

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
  bo = (await call('POST', `/api/links/${invite.split('/').pop()}`, '', { name: 'Bo', email: 'bo@example.com', password })).cookie;
  const join = async (who: string, role: string) => (await call('POST', `/api/links/${(await ok('POST', '/api/invites', ada, { role, note: who })).path.split('/').pop()}`, '', { name: who, email: `${who.toLowerCase()}@example.com`, password })).cookie;
  [cy, dee] = [await join('Cy', 'member'), await join('Dee', 'admin')];
  [adaId, boId, cyId] = await Promise.all([ada, bo, cy].map(async (one) => (await ok('GET', '/api/me', one)).user.id));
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

type Summary = { id: string; parentId: string | null; title: string; space: string; restricted: boolean; landed: { byId: string; by: string; at: string } | null };
const seen = async (id: string, cookie: string): Promise<Summary | undefined> => (await ok('GET', '/api/pages', cookie)).pages.find((page: Summary) => page.id === id);
const move = (id: string, cookie: string, to: object) => call('POST', `/api/pages/${id}/move`, cookie, to);
const news = async (cookie: string) => (await ok('GET', '/api/notifications', cookie)).notifications.filter((one: any) => one.kind === 'moved-in').map((one: any) => ({ pageId: one.pageId, actor: one.actor, pages: one.detail.pages }));
const share = (id: string, cookie: string, more: object) => ok('PUT', `/api/pages/${id}/access`, cookie, { everyone: 'none', people: [], groups: [], ...more });
/** What the browser sends for a page of an encrypted space. */
const sealed = (title: string) => {
  const [top, kid] = [randomUUID(), randomUUID()];
  return { top, kid, pages: [{ id: top, title, content: [] }, { id: kid, parentId: top, title: `${title} kid`, content: [] }] };
};

/** Both ways out of Personal, readable and encrypted, have to end up the same. */
const ways: Record<string, (title: string, to: object) => Promise<{ top: string; kid: string }>> = {
  readable: async (title, to) => {
    const top = await make(title, { space: 'personal' }, bo), kid = await make(`${title} kid`, { parentId: top }, bo);
    assert.equal((await move(top, bo, to)).status, 200);
    return { top, kid };
  },
  encrypted: async (title, to) => {
    const { top, kid, pages } = sealed(title);
    await ok('POST', '/api/vault/move-out', bo, { ...to, pages });
    return { top, kid };
  },
};

for (const [way, bring] of Object.entries(ways)) {
  test(`a page from Personal (${way}) lands closed, and says where it came from until it is shared`, async () => {
    const open = await make('Open to all');
    for (const to of [{ parentId: null, space: 'workspace' }, { parentId: open }]) {
      await pool.query('DELETE FROM notifications');
      const { top, kid } = await bring('Plans', to);
      // At the top level, wherever it was dropped, or everyone who can open that page could read it.
      const mine = (await seen(top, bo))!;
      assert.deepEqual([mine.parentId, mine.space, mine.restricted, mine.title, mine.landed?.by, mine.landed?.byId], [null, 'workspace', true, 'Plans', 'Bo', boId]);
      assert.ok(Date.now() - Date.parse(mine.landed!.at) < 60_000);
      for (const id of [top, kid]) {
        assert.ok(await seen(id, ada), 'admins can open it');
        assert.equal(await seen(id, cy), undefined);
        assert.equal((await call('GET', `/api/pages/${id}`, cy)).status, 404);
        assert.equal((await call('GET', `/api/pages/${id}`, bo)).status, 200);
      }
      assert.equal((await seen(kid, bo))!.landed, null);
      assert.ok(!JSON.stringify(await ok('GET', '/api/search?q=plans', cy)).includes(top));
      // One message for each admin, and none for anyone else.
      for (const admin of [ada, dee]) assert.deepEqual(await news(admin), [{ pageId: top, actor: 'Bo', pages: 1 }]);
      for (const other of [bo, cy]) assert.deepEqual(await news(other), []);

      // Whoever moved it can change it and share it. Saving without letting anyone in is not sharing.
      assert.equal((await call('PATCH', `/api/pages/${top}`, bo, { title: 'Plans' })).status, 200);
      await share(top, bo, {});
      assert.ok((await seen(top, bo))!.landed);
      assert.equal((await call('PUT', `/api/pages/${top}/access`, cy, { everyone: 'edit', people: [] })).status, 404);
      await share(top, bo, { people: [{ id: cyId, level: 'view' }] });
      assert.equal((await seen(top, bo))!.landed, null);
      assert.ok(await seen(kid, cy));
    }
  });

  test(`moved on or shared by an admin, a page from Personal (${way}) is one like any other`, async () => {
    const fresh = () => bring('Ideas', { parentId: null, space: 'workspace' });
    let { top, kid } = await fresh();
    await share(top, dee, { everyone: 'view' });
    assert.deepEqual([(await seen(top, cy))?.landed, Boolean(await seen(kid, cy))], [null, true]);
    // Into another page it stays closed, until it follows that page.
    ({ top, kid } = await fresh());
    const open = await make('Team');
    assert.equal((await move(top, bo, { parentId: open })).status, 200);
    assert.deepEqual([(await seen(top, bo))!.parentId, Boolean((await seen(top, bo))!.landed), await seen(kid, cy)], [open, true, undefined]);
    await ok('PUT', `/api/pages/${top}/access`, bo, { inherit: true });
    assert.deepEqual([(await seen(top, cy))!.landed, Boolean(await seen(kid, cy))], [null, true]);
    // A group counts as well.
    ({ top, kid } = await fresh());
    const group = (await ok('POST', '/api/groups', ada, { name: `Crew ${way}`, people: [cyId] })).id;
    await share(top, bo, { groups: [{ id: group, level: 'view' }] });
    assert.equal((await seen(top, bo))!.landed, null);
    // My work is not the workspace: nothing to tell, nothing to show.
    await pool.query('DELETE FROM notifications');
    ({ top } = await bring('Job', { parentId: null, space: 'work' }));
    assert.deepEqual([(await seen(top, bo))!.space, (await seen(top, bo))!.landed, await seen(top, ada), await news(ada)], ['work', null, undefined, []]);
    // Taken back to My work, it says no more where it came from.
    ({ top } = await fresh());
    assert.equal((await move(top, bo, { parentId: null, space: 'work' })).status, 200);
    assert.deepEqual([(await seen(top, bo))!.landed, (await pool.query('SELECT 1 FROM page_people WHERE page_id = $1', [top])).rowCount], [null, 0]);
  });
}

test('an admin who moves a page tells the others only, who can turn that off for messages outside the app', async () => {
  await pool.query('DELETE FROM notifications');
  const top = await make('From Ada', { space: 'personal' });
  assert.equal((await move(top, ada, { parentId: null, space: 'workspace' })).status, 200);
  assert.deepEqual([await news(ada), (await news(dee)).length, (await seen(top, dee))!.landed!.byId], [[], 1, adaId]);
  await ok('PUT', '/api/me/news', dee, { quiet: ['moved-in'] });
  assert.deepEqual((await ok('GET', '/api/me/news', dee)).quiet, ['moved-in']);
  const told = { kind: 'moved-in' as const, actor: 'Bo', pageTitle: 'Plans', detail: { pages: 2 } };
  assert.equal(headline(told, speaker('en-US')), 'Bo moved “Plans” from Personal to the workspace');
  assert.equal(explain(told.kind, told.detail, speaker('en-US')), '2 pages came along inside it. Only they and admins can open it until one of them shares it.');
});
