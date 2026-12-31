import { codeOf, codesIn, ID, moveAddresses } from './address.ts';

type Node = { type?: string; text?: string; content?: unknown; children?: unknown; rows?: { cells: unknown[] }[]; props?: Record<string, unknown> };

/** The words of a page's blocks, one line for each block, without any formatting. */
export function blocksToText(blocks: unknown[]): string {
  const lines: string[] = [];
  const inline = (content: unknown): string => {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return (content as Node[]).map((item) => {
      if (typeof item === 'string') return item;
      if (typeof item.text === 'string') return item.text;
      if (item.type === 'person') return `@${item.props?.name ?? ''}`;
      if (item.type === 'date') return String(item.props?.date ?? '');
      return inline(item.content);
    }).join('');
  };
  const walk = (list: unknown) => {
    for (const block of (Array.isArray(list) ? list : []) as Node[]) {
      const table = block.content as Node | undefined;
      if (table?.rows) for (const row of table.rows) lines.push(row.cells.map((cell) => inline(Array.isArray(cell) ? cell : (cell as Node).content)).join(' '));
      else lines.push(inline(block.content));
      for (const key of ['name', 'caption', 'title', 'description', 'url'] as const) {
        const value = block.props?.[key];
        // The address of an uploaded file says nothing that its name does not.
        if (typeof value === 'string' && !value.startsWith('/files/')) lines.push(value);
      }
      walk(block.children);
    }
  };
  walk(blocks);
  return lines.filter((line) => line.trim()).join('\n');
}

/** Whether there is nothing on a page yet but empty lines. */
export const isBlank = (blocks: unknown[]): boolean => (blocks as Node[]).every((block) => block.type === 'paragraph' && !blocksToText([block]) && !(Array.isArray(block.content) && block.content.length > 0) && isBlank((block.children ?? []) as unknown[]));

/** The same with other ids in it, wherever they are. For copies of pages, whose links should lead to each other. */
export const withNewIds = <T>(value: T, ids: Map<string, string>): T =>
  JSON.parse(moveAddresses(JSON.stringify(value), ids).replace(new RegExp(ID, 'g'), (id) => ids.get(id) ?? id));

/** The pages that blocks lead to: links and mentions, databases and synced blocks, and typed addresses. The database does the same with `links_in`. */
export const linksIn = (blocks: unknown[]): Set<string> => new Set(
  [...JSON.stringify(blocks).matchAll(/"(?:(?:pageId|databaseId)":"|(?:href|url)":"[^"]*\/page\/)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/g)].map((match) => match[1]),
);

/** Whether blocks lead to a page, in any of those ways or by the address that people see. */
export const leadsTo = (blocks: unknown[], id: string): boolean => linksIn(blocks).has(id) || codesIn(JSON.stringify(blocks)).includes(codeOf(id));

const AROUND = 90;

/** Part of the text around the first word that was found, cut at whole words. */
export function excerpt(body: string, words: string[]): string {
  const lower = body.toLowerCase();
  const found = words.map((word) => lower.indexOf(word)).filter((at) => at >= 0);
  if (found.length === 0) return '';
  const at = Math.min(...found);
  let from = Math.max(0, at - AROUND);
  let to = Math.min(body.length, at + AROUND * 2);
  if (from > 0) from = Math.max(from, body.slice(from, at).search(/\s/) + from + 1);
  if (to < body.length) to = Math.max(at + words[0].length, body.lastIndexOf(' ', to));
  return `${from > 0 ? '…' : ''}${body.slice(from, to).replace(/\s+/g, ' ').trim()}${to < body.length ? '…' : ''}`;
}
