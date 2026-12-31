// CHANGELOG.md, which the notes of each release are made from (scripts/release.ts).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { entries, withAddresses } from '../scripts/release.ts';

const root = path.join(import.meta.dirname, '..');
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as { version: string };
const all = entries(await readFile(path.join(root, 'CHANGELOG.md'), 'utf8'));

test('the newest entry is about this version, and the others follow in order', () => {
  assert.equal(all[0].version, version, 'add what changed to CHANGELOG.md');
  const size = (one: string) => one.split('.').reduce((sum, part) => sum * 1000 + Number(part), 0);
  for (const [index, { version: one, date, notes }] of all.entries()) {
    assert.ok(notes.includes('\n- ') || notes.startsWith('- '), `${one}: nothing in it`);
    for (const [, section] of notes.matchAll(/^\*\*(.+)\*\*$/gm)) assert.ok(['Before you update', 'New', 'Changed', 'Fixed', 'Security'].includes(section), `${one}: ${section}`);
    const older = all[index + 1];
    if (older) assert.ok(size(one) > size(older.version) && date >= older.date, `${one} after ${older.version}`);
  }
});

test('an entry needs a version and a date', () => {
  assert.throws(() => entries('# Changelog\n\n## Unreleased\n\n- x\n'), /Unreleased/);
  assert.equal(withAddresses('[a](README.md#update) [b](https://example.com)', 'https://git/x'), '[a](https://git/x/README.md#update) [b](https://example.com)');
});

test('a release is made once, on the commit that was checked', async () => {
  const asked: { method: string; url: string; body: string }[] = [];
  let there = false;
  const gitea = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    asked.push({ method: req.method!, url: req.url!, body });
    assert.equal(req.headers.authorization, 'token secret');
    if (req.method === 'POST') there = true;
    res.writeHead(req.method === 'POST' ? 201 : there ? 200 : 404).end('{}');
  });
  await new Promise<void>((resolve) => { gitea.listen(0, '127.0.0.1', resolve); });
  const server = `http://127.0.0.1:${(gitea.address() as AddressInfo).port}`;
  const run = () => promisify(execFile)(process.execPath, [path.join(root, 'scripts/release.ts')], { env: { ...process.env, NODE_TEST_CONTEXT: undefined, GITHUB_API_URL: `${server}/api/v1`, GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: 'a/b', GITHUB_SHA: 'abc123', GITHUB_TOKEN: 'secret' } });
  try {
    assert.match((await run()).stdout, /^Released /);
    assert.match((await run()).stdout, /has a release/);
  } finally { gitea.close(); }
  assert.deepEqual(asked.map(({ method, url }) => `${method} ${url}`), [`GET /api/v1/repos/a/b/releases/tags/v${version}`, 'POST /api/v1/repos/a/b/releases', `GET /api/v1/repos/a/b/releases/tags/v${version}`]);
  const { tag_name: tag, target_commitish: commit, name, body } = JSON.parse(asked[1].body);
  assert.deepEqual([tag, commit, name], [`v${version}`, 'abc123', version]);
  assert.ok(body.startsWith(`Released on ${all[0].date}.\n\n`));
});
