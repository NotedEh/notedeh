import { de } from '@blocknote/core/locales';
import { reworded } from '../reworded.ts';

export default reworded({ ...de, placeholders: { ...de.placeholders, default: 'Schreib etwas, oder tippe „/“ für Befehle', toggleListItem: 'Aufklappbare Liste' } }, [[/^Unterüberschrift$/, 'Unterüberschriften'], [/^Text Blocksatz$/, 'Blocksatz'], [/ausblendbare Unter/, 'ausblendbaren Unter'], [/ Ihres /, ' deines '], [/^Möchten Sie diesen Kommentar/, 'Möchtest du diesen Kommentar']]);
