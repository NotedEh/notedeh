import { fr } from '@blocknote/core/locales';
import { reworded } from '../reworded.ts';

/** In Canada, files are "téléversés" to a site and "téléchargés" from it. */
const upload = reworded(fr.file_panel, [[/^Télécharger/, 'Téléverser'], [/téléchargement/, 'téléversement']]);
export default reworded({
  ...fr, file_panel: upload,
  placeholders: { ...fr.placeholders, default: 'Écrivez, ou tapez « / » pour les commandes', toggleListItem: 'Liste repliable' },
}, [[/^Diviseur$/, 'Séparateur'], [/^Média$/, 'Médias'], [/Numérotée/, 'numérotée'], [/Repliable/, 'repliable'], [/retait/, 'retrait'], [/^Marron$/, 'Brun'], [/deuxième niveau Utilisé/, 'deuxième niveau utilisé'], [/^Utilisé pour (afficher|insérer|diviser) /, 'Pour $1 '], [/^Utilisé pour /, 'Pour '], [/à puce non/, 'à puces non'], [/'/g, '’']]);
