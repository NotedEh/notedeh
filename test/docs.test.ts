// The README and the guides: whether every link in them leads somewhere.
import assert from 'node:assert/strict';
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..');
/** What only the public copy shows is checked there, by this same test. */
const withoutCode = (text: string) => text.replace(/<!-- public[^]*?-->/g, '').replace(/^ *```[\s\S]*?^ *```/gm, '').replace(/`[^`\n]*`/g, (code) => code.replace(/[[\]()#]/g, ''));
/** What Gitea and GitHub make of a heading. */
const anchor = (heading: string) => heading.toLowerCase().replace(/[^\p{L}\p{N}\- _]/gu, '').trim().replaceAll(' ', '-');

test('links in the README and the guides lead to files and headings that exist', async () => {
  const guides = (await readdir(path.join(root, 'docs'))).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`);
  const texts = new Map<string, string>();
  for (const file of ['README.md', 'CONTRIBUTING.md', 'CHANGELOG.md', ...guides]) texts.set(file, withoutCode(await readFile(path.join(root, file), 'utf8')));
  const anchors = new Map([...texts].map(([file, text]) => [file, new Set([...text.matchAll(/^#+ (.+)$/gm)].map((match) => anchor(match[1])))]));
  const linked = new Set<string>();
  for (const [file, text] of texts) for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^https?:/.test(target)) continue;
    const [name, heading] = target.split('#');
    const other = name === '' ? file : path.posix.join(path.posix.dirname(file), name);
    await assert.doesNotReject(access(path.join(root, other)), `${file}: ${target}`);
    if (heading !== undefined) assert.ok(anchors.get(other)?.has(heading), `${file}: ${target}`);
    if (file === 'README.md') linked.add(other);
  }
  assert.deepEqual(guides.filter((guide) => !linked.has(guide)), [], 'guides that the README does not lead to');
});

test('an install from before 1.38.0 cannot start with empty volumes by accident', async () => {
  const [compose, env] = await Promise.all(['compose.yaml', '.env.example'].map((file) => readFile(path.join(root, file), 'utf8')));
  assert.match(compose, /^name: \$\{NOTEDEH_NAME:\?[^}]*NOTEDEH_NAME=noteit[^}]*\}$/m);
  // Every other name in it comes from the same line of .env.
  assert.deepEqual(compose.match(/noteit/g)!.length, 1);
  assert.match(env, /^NOTEDEH_NAME=notedeh$/m);
});
