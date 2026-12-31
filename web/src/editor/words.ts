// The menus and hints that come with BlockNote, in the language of the app. Each language is only loaded where it is used.
import type { Dictionary } from '@blocknote/core';
import { language, type Language } from '../i18n.ts';

const lists: Partial<Record<Language, () => Promise<{ default: Dictionary }>>> = {
  'en-CA': () => import('./words/en.ts'), 'en-GB': () => import('./words/en.ts'), 'fr-CA': () => import('./words/fr.ts'), 'es-419': () => import('./words/es.ts'), de: () => import('./words/de.ts'),
};
/** Without one, or when it cannot be loaded, BlockNote speaks American English. */
export const editorWords: Dictionary | undefined = await lists[language()]?.().then((module) => module.default, () => undefined);
