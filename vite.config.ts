import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { licenses, ours } from './scripts/licenses.ts';
import { worker } from './scripts/worker.ts';

export default defineConfig({
  root: 'web',
  plugins: [react(), licenses(), worker()],
  define: { __VERSION__: JSON.stringify(ours().version) },
  // Two copies of Yjs in one page corrupt documents.
  resolve: { dedupe: ['yjs', 'y-protocols'] },
  // The page only allows fonts from its own server, not ones written into the style sheet.
  build: { assetsInlineLimit: (file) => (/\.(woff2?|ttf)$/.test(file) ? false : undefined), outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: { proxy: { '/api': 'http://localhost:3000', '/files': 'http://localhost:3000', '/collab': { target: 'http://localhost:3000', ws: true } } },
});
