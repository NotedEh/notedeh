// The programs around NotedEh in the image: those of Alpine Linux, and Node.js. Their licenses ask for their texts to go along, and the GPL
// ones for an offer of the source code. The build runs on the same base as the image, so what is installed here is what is in the image.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const INSTALLED = '/lib/apk/db/installed', NODE = '/usr/local/LICENSE';

export type Program = { name: string; version: string; license: string; origin: string; commit: string };

/** Reads Alpine's own list: one block for each package, one letter for each line. */
export const programs = (list: string): Program[] => list.trim().split(/\n\n+/).map((block) => {
  const line = (letter: string) => new RegExp(`^${letter}:(.*)$`, 'm').exec(block)?.[1] ?? '';
  return { name: line('P'), version: line('V'), license: line('L'), origin: line('o'), commit: line('c') };
}).filter(({ name }) => name !== '');

/** `contact` is the address of whoever hands out the image, from package.json. */
export function describe(list: Program[], contact: string): string {
  const rows = list.map(({ name, version, license, origin, commit }) => `${name} ${version} (${license})\n  https://gitlab.alpinelinux.org/alpine/aports/-/tree/${commit}/main/${origin}`);
  return `Programs of Alpine Linux in the image

These come with the Docker image, unchanged, as Alpine Linux publishes them. The address after each leads to how Alpine builds it, and from where it takes the source code.

${rows.join('\n')}

Source code: whoever got this image can also ask for the complete source code of the programs above that are under the GNU General Public License or the GNU Lesser General Public License. Write to ${contact}. This offer holds for at least three years after that image was handed out, for everyone, and costs no more than sending it.`;
}

/** Nothing outside of the image, where these programs are not handed out. */
export function system(contact: string | undefined): string[] {
  if (!existsSync(INSTALLED)) return [];
  if (!contact) throw new Error('package.json needs an email address under "bugs", where people can ask for the source code of the programs in the image.');
  const texts = path.join(import.meta.dirname, 'texts-of-licenses');
  return [
    describe(programs(readFileSync(INSTALLED, 'utf8')), contact),
    ...readdirSync(texts).sort().map((file) => readFileSync(path.join(texts, file), 'utf8').trim()),
    `Node.js\nhttps://nodejs.org\n\n${readFileSync(NODE, 'utf8').trim()}`,
  ].map((text) => `${text}\n`);
}
