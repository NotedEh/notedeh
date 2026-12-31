// What the server writes to people itself, such as emails, is in the language of whoever reads it.
import { languageFor, speaker, type Language, type Speaker, type Texts } from '../shared/i18n.ts';
import german from '../shared/i18n/de.ts';
import canadian from '../shared/i18n/en-CA.ts';
import british from '../shared/i18n/en-GB.ts';
import spanish from '../shared/i18n/es-419.ts';
import french from '../shared/i18n/fr-CA.ts';
import type { User } from './http.ts';
import { workspaceLanguage } from './settings.ts';

const lists: Record<Language, Texts> = { 'en-US': {}, 'en-CA': canadian, 'en-GB': british, 'fr-CA': french, 'es-419': spanish, de: german };
const speakers = new Map<Language, Speaker>();

export function speakerFor(language: Language): Speaker {
  if (!speakers.has(language)) speakers.set(language, speaker(language, lists[language]));
  return speakers.get(language)!;
}
/** The same choice as in the browser, so that what the server names fits what is around it. */
export const speakerOf = (person: Pick<User, 'language' | 'browser'>): Speaker => speakerFor(languageFor(person.language, workspaceLanguage(), person.browser ?? null));
