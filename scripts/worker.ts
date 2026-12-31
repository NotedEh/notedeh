// Writes the service worker, with a list of what the app needs to open without a connection.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
const isOwn = (file: string | null) => file !== null && !file.includes('node_modules');

export function worker(): Plugin {
  return {
    name: 'worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      // Parts of packages that are only loaded when needed, such as other languages, are kept once someone used them.
      const wanted = new Set<string>();
      const add = (name: string) => {
        const part = bundle[name];
        // Diagrams are drawn in a frame that this device cannot give anything to.
        if (!part || wanted.has(name) || name.includes('mermaid')) return;
        wanted.add(name);
        if (part.type !== 'chunk') return;
        part.imports.forEach(add);
        for (const file of [...(part.viteMetadata?.importedCss ?? []), ...(part.viteMetadata?.importedAssets ?? [])]) add(file);
      };
      for (const part of Object.values(bundle)) if (part.type === 'chunk' && (part.isEntry || (part.isDynamicEntry && isOwn(part.facadeModuleId)))) add(part.fileName);
      const assets = [...wanted, ...Object.keys(bundle).filter((name) => /\.(css|woff2|png|svg)$/.test(name) && !wanted.has(name))].filter((name) => name.startsWith('assets/')).map((name) => `/${name}`).sort();
      const icons = readdirSync(path.join(root, 'web/public')).filter((name) => /\.(png|ico|svg|webmanifest)$/.test(name)).map((name) => `/${name}`);
      const files = [...assets, ...icons];
      const source = readFileSync(path.join(root, 'web/worker.js'), 'utf8');
      const version = createHash('sha256').update(JSON.stringify(files) + source + String(bundle['index.html']?.type === 'asset' ? bundle['index.html'].source : '')).digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: `const VERSION = ${JSON.stringify(version)};\nconst FILES = ${JSON.stringify([...files, '/index.html'])};\n${source}` });
    },
  };
}
