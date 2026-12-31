import { speak } from './i18n.ts';

// Texts can be used anywhere in the app, so the language is there before any of it is loaded.
void speak().then(() => import('./app.tsx'));
