// Stores a Brotli copy of each text file next to the original, so the server never compresses on the fly.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { brotliCompressSync } from 'node:zlib';

const dir = path.resolve(import.meta.dirname, '../dist');
for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(js|css|html|svg|json|txt)$/.test(entry.name)) continue;
  const file = path.join(entry.parentPath, entry.name);
  await writeFile(`${file}.br`, brotliCompressSync(await readFile(file)));
}
