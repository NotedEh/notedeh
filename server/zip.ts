import type { Writable } from 'node:stream';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';

const deflate = promisify(deflateRaw);
const MAX = 0xffffffff;
export const MAX_ZIP_ENTRIES = 65_000;

/** Writes a ZIP file entry by entry, so that a large export never sits in memory as a whole. */
export class ZipWriter {
  private out: Writable;
  private offset = 0;
  private directory: Buffer[] = [];
  private stamp: number;

  constructor(out: Writable) {
    this.out = out;
    const now = new Date();
    this.stamp = ((((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) << 16 | (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) >>> 0;
  }

  private async write(chunk: Buffer): Promise<void> {
    this.offset += chunk.length;
    if (this.out.destroyed) throw new Error('The download was cancelled');
    if (this.out.write(chunk)) return;
    // Whichever does not happen stops listening, or a slow download would collect thousands of listeners.
    const over = new AbortController();
    try { await Promise.race([once(this.out, 'drain', { signal: over.signal }), once(this.out, 'close', { signal: over.signal })]); } finally { over.abort(); }
  }

  /** Pictures, videos and the like are packed already, so `store` keeps them as they are. */
  async add(name: string, content: string | Buffer, { store = false } = {}): Promise<void> {
    const data = Buffer.from(content as string);
    const packed = store ? data : await deflate(data);
    const path = Buffer.from(name);
    if (this.offset + packed.length + path.length + 100 > MAX || this.directory.length >= MAX_ZIP_ENTRIES) throw new Error('The export is too large for one ZIP file');
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(0x0800, 2); // names are UTF-8
    shared.writeUInt16LE(store ? 0 : 8, 4);
    shared.writeUInt32LE(this.stamp, 6);
    shared.writeUInt32LE(crc32(data), 10);
    shared.writeUInt32LE(packed.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(path.length, 22);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    shared.copy(entry, 6);
    entry.writeUInt32LE(this.offset, 42);
    this.directory.push(Buffer.concat([entry, path]));
    await this.write(Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), shared, path]));
    await this.write(packed);
  }

  /** `comment` is a note at the end of the file, in plain letters, that says where it is from. */
  async finish(comment = ''): Promise<void> {
    const start = this.offset;
    for (const entry of this.directory) await this.write(entry);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.directory.length, 8);
    end.writeUInt16LE(this.directory.length, 10);
    end.writeUInt32LE(this.offset - start, 12);
    end.writeUInt32LE(start, 16);
    end.writeUInt16LE(comment.length, 20);
    await this.write(Buffer.concat([end, Buffer.from(comment, 'latin1')]));
    this.out.end();
  }
}
