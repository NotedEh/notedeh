import { es } from '@blocknote/core/locales';
import { reworded } from '../reworded.ts';

export default reworded({ ...es, placeholders: { ...es.placeholders, default: 'Escribe, o teclea “/” para ver los comandos', toggleListItem: 'Lista plegable' } }, [
  [/vídeo/g, 'video'], [/Vídeo/g, 'Video'], [/^Añadir/, 'Agregar'], [/añadir/g, 'agregar'], [/^Introduce/, 'Ingresa'], [/Toggle vacío/, 'Lista plegable vacía'], [/^Marrón$/, 'Café'],
  [/^Lista Numerada$/, 'Lista numerada'], [/^Lista Plegable$/, 'Lista plegable'], [/^Encabezado Plegable/, 'Encabezado plegable'], [/con Viñetas/, 'con viñetas'], [/de Verificación/, 'de verificación'], [/de Código/, 'de código'],
]);
