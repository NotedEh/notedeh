// Collects what the page About NotedEh shows: dist/projects.json with our own version and source code and a link to each project that
// is part of the app, and dist/licenses.txt with the texts, which most licenses ask to go along with every copy.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { system } from './system.ts';

export type Project = { name: string; license: string; url: string };
export type Projects = { ours: Project & { version: string }; others: Project[] };
type License = Project & { text: string };

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim();

/** The folder of the package that a file belongs to. Scripts written by the build tool itself are in no package. */
export const packageOf = (file: string): string | null => file.replaceAll('\\', '/').match(/^.*\/node_modules\/(?:@[^/]+\/)?[^/@]+(?=\/)/)?.[0] ?? null;

/** What the server needs to run. The rest is only for building, and gets in through the files the browser loads. */
function serverPackages(): string[] {
  const { packages } = JSON.parse(read(path.join(root, 'package-lock.json'))) as { packages: Record<string, { dev?: boolean; optional?: boolean }> };
  const needed = Object.entries(packages).filter(([name, { dev }]) => name && !dev);
  return needed.map(([name]) => path.join(root, name)).filter((dir) => existsSync(dir));
}

export function licenseOf(dir: string): License {
  const { name, license, homepage, repository } = JSON.parse(read(path.join(dir, 'package.json')));
  const names = readdirSync(dir);
  const files = names.filter((file) => /^(licen[cs]e|copying|notice|third.?party)/i.test(file)).sort();
  // A few packages only have it at the end of their description.
  const readme = names.find((file) => /^readme/i.test(file));
  const text = files.length > 0 ? files.map((file) => read(path.join(dir, file))).join('\n\n') : readme && read(path.join(dir, readme)).match(/^#+ *licen[cs]e *\n([^]*)/im)?.[1].trim();
  if (typeof license !== 'string' || !text) throw new Error(`No license found for ${name}. Look it up before using it.`);
  return { name, license, text, url: projectPage(typeof repository === 'string' ? repository : repository?.url) ?? homepage ?? `https://www.npmjs.com/package/${name}` };
}

/** Packages write the address of their project in many ways, such as `git+https://…`, `git://…` or only `owner/name` for GitHub. */
export function projectPage(repository: string | undefined): string | null {
  const address = repository?.replace(/^(git\+)?(https?|git|ssh):\/\/(git@)?/, 'https://').replace(/^(github:)?([\w.-]+\/[\w.-]+)$/, 'https://github.com/$2').replace(/(\.git)?(\/tree\/.*)?(#.*)?$/, '');
  return address?.startsWith('https://') ? address : null;
}

/** One link for each project, however many packages it publishes. */
export function projectsOf(list: License[]): Project[] {
  const projects = new Map<string, Project>();
  for (const { name, license, url } of list) {
    const known = projects.get(url.toLowerCase());
    if (!known) projects.set(url.toLowerCase(), { name, license, url });
    else projects.set(url.toLowerCase(), { url, name: url.split('/').at(-1)!, license: known.license.split(', ').includes(license) ? known.license : `${known.license}, ${license}` });
  }
  return [...projects.values()].sort((a, b) => a.name.replace('@', '').localeCompare(b.name.replace('@', ''), 'en'));
}

/** What is copied into our own files instead of installed. */
const copied: License[] = [{
  name: 'BIP 39 English word list', license: 'MIT', url: 'https://github.com/bitcoin/bips/tree/master/bip-0039', text: 'The word list for recovery words, from Bitcoin Improvement Proposal 39 by Marek Palatinus, Pavol Rusnak, Aaron Voisine and Sean Bowe. Published under the MIT License.',
}, {
  name: 'Bricolage Grotesque', license: 'OFL-1.1', url: 'https://github.com/ateliertriay/bricolage', text: 'The letters of the NotedEh logo were drawn from this font. Copyright 2022 The Bricolage Grotesque Project Authors. Published under the SIL Open Font License, Version 1.1.',
}];

/** Ours comes from package.json, so whoever runs a changed version only has to change the address there to offer their own source code. */
export function ours(): License & { version: string } {
  const { version, license, repository } = JSON.parse(read(path.join(root, 'package.json')));
  const url = projectPage(repository.url);
  if (!url) throw new Error('package.json needs the address of the source code, which the license asks to offer to everyone who uses the app.');
  return { name: 'NotedEh', version, license, url, text: read(path.join(root, 'LICENSE')) };
}

export function licenses(): Plugin {
  return {
    name: 'licenses',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.values(bundle).flatMap((part) => (part.type === 'chunk' ? part.moduleIds : part.originalFileNames.map((file) => path.resolve(root, 'web', file))));
      const dirs = new Set([...serverPackages(), ...files.map(packageOf).filter((dir) => dir !== null)]);
      // The same package can be installed in two places.
      const all = new Map([...copied, ...[...dirs].map(licenseOf)].map((one) => [one.name + one.text, one]));
      const list = [...all.values()];
      const { text: _, ...own } = ours();
      const { bugs } = JSON.parse(read(path.join(root, 'package.json'))) as { bugs?: { email?: string } };
      this.emitFile({ type: 'asset', fileName: 'projects.json', source: JSON.stringify({ ours: own, others: projectsOf(list) } satisfies Projects) });
      this.emitFile({ type: 'asset', fileName: 'licenses.txt', source: [ours(), ...list].map(({ name, license, url, text }) => `${name} (${license})\n${url}\n\n${text}\n`).concat(system(bugs?.email)).join(`\n${'-'.repeat(80)}\n\n`) });
    },
  };
}
