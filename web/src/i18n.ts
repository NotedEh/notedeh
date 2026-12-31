// The language of this browser. It is chosen before anything else is loaded (main.ts), and changing it loads the page again,
// so texts can be used anywhere, also outside of components.
import { createElement, Fragment, type ReactNode } from 'react';
import { isLanguage, nearest, speaker, STANDARD, type Language, type Speaker, type Texts, type Values } from '../../shared/i18n.ts';

const KEY = 'language';
const lists: Partial<Record<Language, () => Promise<{ default: Texts }>>> = {
  'en-CA': () => import('../../shared/i18n/en-CA.ts'),
  'en-GB': () => import('../../shared/i18n/en-GB.ts'),
  'fr-CA': () => import('../../shared/i18n/fr-CA.ts'),
  'es-419': () => import('../../shared/i18n/es-419.ts'),
  de: () => import('../../shared/i18n/de.ts'),
};
let current: Speaker = speaker('en-US');

export const language = (): Language => current.language;
export const t: Speaker['t'] = (text, values) => current.t(text, values);
export const tn: Speaker['tn'] = (count, one, other, values) => current.tn(count, one, other, values);
export const spoken = (): Speaker => current;
/** Several names or things in a row, such as "a, b and c". */
export const listOf = (parts: string[]): string => new Intl.ListFormat(language()).format(parts);

const remembered = (): Language | null => { try { const saved = localStorage.getItem(KEY); return isLanguage(saved) ? saved : null; } catch { return null; } };
export const ofBrowser = (): Language | null => nearest(navigator.languages ?? [navigator.language]);

/** What the server or an app next to it says went wrong. */
export const reasonOf = (data: { error?: string; text?: string; values?: Values }): string | undefined => (data.error === undefined ? undefined : t(data.text ?? data.error, data.values));

/** Before the app itself is loaded. Without the list, for example because the connection broke off, it is in English. */
export async function speak(): Promise<void> {
  const wanted = remembered() ?? ofBrowser() ?? STANDARD;
  const texts = await lists[wanted]?.().then((module) => module.default, () => undefined);
  current = speaker(wanted, texts);
  document.documentElement.lang = wanted;
}

/** Someone chose a language, or signed in who had chosen one before. */
export function speakFrom(wanted: Language): void {
  if (wanted === current.language) return;
  try { localStorage.setItem(KEY, wanted); } catch { return; }
  // Never in a circle, whatever the storage does.
  if (remembered() === wanted) window.location.reload();
}

type Part = ReactNode | ((inside: ReactNode) => ReactNode);
/** A sentence with links or other elements in it: `<a>text</a>` goes through the function `a`, and `{name}` is replaced. */
export function rich(text: string, parts: Record<string, Part>): ReactNode {
  return build(current.raw(text), parts);
}
export function richN(count: number, one: string, other: string, parts: Record<string, Part>): ReactNode {
  const words = current.raw(other, count);
  return build(count === 1 && words === other ? current.raw(one) : words, { count, ...parts });
}
function build(words: string, parts: Record<string, Part>): ReactNode {
  const nodes: ReactNode[] = [];
  let at = 0;
  for (const match of words.matchAll(/\{(\w+)\}|<(\w+)>(.*?)<\/\2>/gs)) {
    if (match.index > at) nodes.push(words.slice(at, match.index));
    at = match.index + match[0].length;
    const part = parts[match[1] ?? match[2]];
    if (typeof part === 'function') nodes.push(part(build(match[3] ?? '', parts)));
    else nodes.push(typeof part === 'number' ? part.toLocaleString(language()) : part ?? match[0]);
  }
  if (at < words.length) nodes.push(words.slice(at));
  return nodes.map((node, index) => createElement(Fragment, { key: index }, node));
}
export { LANGUAGES, languageFor, say } from '../../shared/i18n.ts';
export type { Language, Said, Values } from '../../shared/i18n.ts';
export const pagesOf = (count = 0): string => tn(count, '1 page', '{count} pages');
