// Makes a release in Gitea, or on GitHub, for the version in package.json, with its notes from CHANGELOG.md, and tags the commit.
// Runs in the workflow check.yaml after the image is published. Does nothing for a version that has a release.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type Entry = { version: string; date: string; notes: string };

/** What CHANGELOG.md says about each version, newest first. */
export function entries(changelog: string): Entry[] {
  return changelog.split(/^## /m).slice(1).map((part) => {
    const [heading, ...rest] = part.split('\n');
    const [, version, date] = /^(\d+\.\d+\.\d+) \((\d{4}-\d{2}-\d{2})\)$/.exec(heading) ?? [];
    if (!version) throw new Error(`Not a version with its date: ## ${heading}`);
    return { version, date, notes: rest.join('\n').trim() };
  });
}

/** Links to files of the repository only work in a release with the whole address. */
export const withAddresses = (notes: string, files: string): string => notes.replace(/\]\((?!https?:)([^)]+)\)/g, `](${files}/$1)`);

if (import.meta.main) {
  const { GITHUB_API_URL, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_TOKEN } = process.env;
  if (!GITHUB_API_URL || !GITHUB_SERVER_URL || !GITHUB_REPOSITORY || !GITHUB_SHA || !GITHUB_TOKEN) throw new Error('This runs in Actions.');
  const root = path.join(import.meta.dirname, '..');
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as { version: string };
  const entry = entries(await readFile(path.join(root, 'CHANGELOG.md'), 'utf8')).find((one) => one.version === version);
  if (!entry) throw new Error(`CHANGELOG.md has nothing about ${version}.`);
  const tag = `v${version}`;
  const call = (method: string, address: string, json?: unknown) => fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/releases${address}`, {
    method, headers: { authorization: `token ${GITHUB_TOKEN}`, 'content-type': 'application/json' }, body: json === undefined ? undefined : JSON.stringify(json),
  });
  const found = await call('GET', `/tags/${tag}`);
  if (found.ok) console.log(`${version} has a release.`);
  else if (found.status !== 404) throw new Error(`The server answered ${found.status}: ${await found.text()}`);
  else {
    const body = `Released on ${entry.date}.\n\n${withAddresses(entry.notes, `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/${GITHUB_SERVER_URL === 'https://github.com' ? 'blob' : 'src/tag'}/${tag}`)}`;
    const made = await call('POST', '', { tag_name: tag, target_commitish: GITHUB_SHA, name: version, body });
    if (!made.ok) throw new Error(`The server answered ${made.status}: ${await made.text()}`);
    console.log(`Released ${version}`);
  }
}
