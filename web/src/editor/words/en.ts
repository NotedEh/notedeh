import { en } from '@blocknote/core/locales';
import { reworded } from '../reworded.ts';

/** For Canada and the United Kingdom. */
export default reworded(en, [[/\bColor/g, 'Colour'], [/\bcolor/g, 'colour'], [/\bGray\b/g, 'Grey']]);
