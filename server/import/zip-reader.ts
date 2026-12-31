import { createWriteStream } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';
import { HttpError } from '../http.ts';

export type ZipEntry = { name: string; size: number; packed: number; method: number; crc: number; offset: number };

const damaged = () => new HttpError(400, 'This ZIP file is damaged or incomplete. Download it again and retry.');
const MAX_DIRECTORY = 200 * 1024 * 1024;

/**
 * Reads a ZIP file from disk, entry by entry. Names are only ever used to look things up, never as a place to write to.
 * An entry that unpacks to more than it announced is refused, so adding up `size` tells what a file can grow to.
 */
export class ZipReader {
  readonly entries: ZipEntry[];
  /** What the program that made the file wrote at its end. */
  readonly comment: string;
  private file: FileHandle;

  private constructor(file: FileHandle, { entries, comment }: { entries: ZipEntry[]; comment: string }) {
    this.file = file;
    this.entries = entries;
    this.comment = comment;
  }

  static async open(path: string): Promise<ZipReader> {
    const file = await open(path);
    try {
      return new ZipReader(file, await readDirectory(file));
    } catch (error) {
      await file.close();
      throw error instanceof RangeError ? damaged() : error;
    }
  }

  close(): Promise<void> { return this.file.close(); }

  /** Where the packed bytes are. The entry repeats its name in front of them, and the length can differ from the directory's. */
  private async start(entry: ZipEntry): Promise<number> {
    const header = await readAt(this.file, entry.offset, 30);
    if (header.readUInt32LE(0) !== 0x04034b50) throw damaged();
    return entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  }

  private async unpack(entry: ZipEntry, write: (chunks: AsyncIterable<Buffer>) => Promise<void>): Promise<void> {
    const start = await this.start(entry);
    let size = 0;
    let sum = 0;
    const check = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        sum = crc32(chunk, sum);
        if (size > entry.size) done(damaged());
        else done(null, chunk);
      },
    });
    const { file } = this;
    async function* packed() {
      const end = start + entry.packed;
      for (let at = start; at < end;) {
        const chunk = await readAt(file, at, Math.min(256 * 1024, end - at));
        at += chunk.length;
        yield chunk;
      }
    }
    try {
      if (entry.method === 8) await pipeline(packed, createInflateRaw(), check, write);
      else await pipeline(packed, check, write);
    } catch (error) {
      throw /^Z_/.test((error as NodeJS.ErrnoException).code ?? '') ? damaged() : error;
    }
    if (size !== entry.size || sum !== entry.crc) throw damaged();
  }

  async read(entry: ZipEntry, limit: number): Promise<Buffer> {
    if (entry.size > limit) throw new HttpError(400, '“{name}” is too large to read.', { values: { name: entry.name.split('/').pop()! } });
    const chunks: Buffer[] = [];
    await this.unpack(entry, async (source) => { for await (const chunk of source) chunks.push(chunk); });
    return Buffer.concat(chunks);
  }

  async extract(entry: ZipEntry, target: string): Promise<void> {
    await this.unpack(entry, (source) => pipeline(source, createWriteStream(target, { flags: 'wx' })));
  }
}

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  for (let done = 0; done < length;) {
    const { bytesRead } = await file.read(buffer, done, length - done, position + done);
    if (bytesRead === 0) throw damaged();
    done += bytesRead;
  }
  return buffer;
}

const big = (buffer: Buffer, at: number) => {
  const value = Number(buffer.readBigUInt64LE(at));
  if (!Number.isSafeInteger(value)) throw damaged();
  return value;
};

async function readDirectory(file: FileHandle): Promise<{ entries: ZipEntry[]; comment: string }> {
  const { size: total } = await file.stat();
  const notZip = () => new HttpError(400, 'This is not a ZIP file.');
  if (total < 22) throw notZip();
  // The list of contents is at the end, followed by at most 64 KB of comment.
  const tail = await readAt(file, Math.max(0, total - 65_557), Math.min(total, 65_557));
  const at = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (at === -1 || at + 22 > tail.length) throw notZip();
  let count = tail.readUInt16LE(at + 10);
  let size = tail.readUInt32LE(at + 12);
  let offset = tail.readUInt32LE(at + 16);
  if ((count === 0xffff || size === 0xffffffff || offset === 0xffffffff) && at >= 20 && tail.readUInt32LE(at - 20) === 0x07064b50) {
    const end = await readAt(file, big(tail, at - 12), 56);
    if (end.readUInt32LE(0) !== 0x06064b50) throw damaged();
    [count, size, offset] = [big(end, 32), big(end, 40), big(end, 48)];
  }
  if (size > MAX_DIRECTORY || offset + size > total) throw damaged();
  const directory = await readAt(file, offset, size);
  const entries: ZipEntry[] = [];
  for (let position = 0; entries.length < count;) {
    if (directory.readUInt32LE(position) !== 0x02014b50) throw damaged();
    const [flags, method] = [directory.readUInt16LE(position + 8), directory.readUInt16LE(position + 10)];
    const [nameLength, extraLength, commentLength] = [28, 30, 32].map((field) => directory.readUInt16LE(position + field));
    const entry: ZipEntry = {
      name: directory.toString('utf8', position + 46, position + 46 + nameLength).replaceAll('\\', '/'),
      method, crc: directory.readUInt32LE(position + 16), packed: directory.readUInt32LE(position + 20), size: directory.readUInt32LE(position + 24), offset: directory.readUInt32LE(position + 42),
    };
    const extraEnd = position + 46 + nameLength + extraLength;
    for (let field = position + 46 + nameLength; field + 4 <= extraEnd;) {
      const [id, length] = [directory.readUInt16LE(field), directory.readUInt16LE(field + 2)];
      if (id === 1) {
        // Only the numbers that did not fit are here, always in this order.
        let value = field + 4;
        for (const key of ['size', 'packed', 'offset'] as const) if (entry[key] === 0xffffffff) { entry[key] = big(directory, value); value += 8; }
      }
      field += 4 + length;
    }
    if (flags & 1) throw new HttpError(400, 'This ZIP file is protected with a password.');
    if (method !== 0 && method !== 8) throw new HttpError(400, 'This ZIP file is packed in a way NotedEh cannot read.');
    if (!entry.name.endsWith('/')) entries.push(entry);
    else count--;
    position = extraEnd + commentLength;
  }
  return { entries, comment: tail.toString('latin1', at + 22) };
}
