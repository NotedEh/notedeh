import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

/** Serves the built web app. The file list is read once, so a request can never reach outside the folder. */
export async function createStatic(dir: string): Promise<(req: IncomingMessage, res: ServerResponse, pathname: string) => Promise<boolean>> {
  const files = new Map<string, number>();
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    files.set('/' + path.relative(dir, full).split(path.sep).join('/'), (await stat(full)).size);
  }

  return async (req, res, pathname) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    // Addresses such as /page/<id> belong to the web app, which reads them itself.
    const isAsset = pathname.startsWith('/assets/');
    const name = files.has(pathname) ? pathname : isAsset ? null : '/index.html';
    if (!name || !files.has(name)) return false;

    const headers: Record<string, string | number> = {
      'content-type': TYPES[path.extname(name)] ?? 'application/octet-stream',
      'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
      vary: 'accept-encoding',
    };
    let served = name;
    if (files.has(`${name}.br`) && /\bbr\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      served = `${name}.br`;
      headers['content-encoding'] = 'br';
    }
    headers['content-length'] = files.get(served)!;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else createReadStream(path.join(dir, served)).on('error', () => res.destroy()).pipe(res);
    return true;
  };
}
