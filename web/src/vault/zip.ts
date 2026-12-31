// Exports of Personal. The server cannot read those pages, so the ZIP file is made here.
import { EXPORT_MARK, fileName, planExport } from '../../../shared/export.ts';
import type { Personal } from './model.ts';
import { t } from '../i18n.ts';

type Bytes = Uint8Array<ArrayBuffer>;
const TABLE = Uint32Array.from({ length: 256 }, (_, start) => { let value = start; for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1; return value; });
const crc32 = (data: Uint8Array) => { let value = 0xffffffff; for (const byte of data) value = TABLE[(value ^ byte) & 255] ^ (value >>> 8); return (value ^ 0xffffffff) >>> 0; };
const deflate = async (data: Bytes): Promise<Bytes> => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

/** The same layout as server/zip.ts, kept in memory as parts of a Blob. */
export async function zip(write: (add: (name: string, data: string | Uint8Array, packed?: boolean) => Promise<void>) => Promise<void>): Promise<Blob> {
  const parts: Bytes[] = [];
  const directory: Bytes[] = [];
  let offset = 0;
  const now = new Date();
  const stamp = ((((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) << 16 | (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) >>> 0;
  await write(async (name, content, packed = false) => {
    const data = (typeof content === 'string' ? new TextEncoder().encode(content) : content) as Bytes;
    const body = packed ? data : await deflate(data);
    const path = new TextEncoder().encode(name);
    if (offset + body.length + path.length + 100 > 0xffffffff || directory.length >= 65_000) throw new Error(t('That is too much for one ZIP file. Export single pages instead.'));
    const shared = new DataView(new ArrayBuffer(26));
    shared.setUint16(0, 20, true);
    shared.setUint16(2, 0x0800, true); // names are UTF-8
    shared.setUint16(4, packed ? 0 : 8, true);
    shared.setUint32(6, stamp, true);
    shared.setUint32(10, crc32(data), true);
    shared.setUint32(14, body.length, true);
    shared.setUint32(18, data.length, true);
    shared.setUint16(22, path.length, true);
    const fields = new Uint8Array(shared.buffer);
    const entry = new Uint8Array(46 + path.length);
    const view = new DataView(entry.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    entry.set(fields, 6);
    view.setUint32(42, offset, true);
    entry.set(path, 46);
    directory.push(entry);
    parts.push(Uint8Array.of(0x50, 0x4b, 3, 4), fields, path, body);
    offset += 4 + fields.length + path.length + body.length;
  });
  const size = directory.reduce((sum, entry) => sum + entry.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, directory.length, true);
  end.setUint16(10, directory.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  end.setUint16(20, EXPORT_MARK.length, true);
  return new Blob([...parts, ...directory, new Uint8Array(end.buffer), EXPORT_MARK], { type: 'application/zip' });
}

/** One page with everything in it, or a whole space. */
export async function exportPersonal(personal: Personal | undefined, name: string, root: string | null = null): Promise<void> {
  if (!personal) throw new Error(t('Unlock {name} first.', { name }));
  const source = personal.exportSource(root);
  const plan = planExport(source);
  if (plan.count === 0) throw new Error(t('There is nothing to export yet.'));
  const url = URL.createObjectURL(await zip(plan.write));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${root ? fileName(source.pages.get(root)!.title) : fileName(name)}.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
