// Turns page content (docs/block-format.md) into Markdown, for exports.
import { calloutLook, CALLOUTS } from './callout.ts';

type Inline = { type?: string; text?: string; styles?: Record<string, unknown>; content?: unknown; href?: string; props?: Record<string, unknown> };
type Block = { type: string; props?: Record<string, unknown>; content?: unknown; children?: Block[] };

export type MarkdownLinks = {
  /** The title of a page, and where a link to it should lead. Null when the reader may not know about it. */
  page: (id: string) => { title: string; href: string | null } | null;
  person: (id: string) => string | undefined;
  /** Where an uploaded file ends up. Other addresses stay as they are. */
  file: (url: string, name: string) => string;
  /** The blocks inside a synced block, or null when they cannot be shown. */
  synced: (id: string) => unknown[] | null;
};

const str = (value: unknown) => (typeof value === 'string' ? value : '');
const escape = (text: string) => text.replace(/([\\`*_[\]<~|])/g, '\\$1');
/** What would turn a line of plain text into a heading, a list or a quote. */
const escapeStart = (line: string) => line.replace(/^(\s*)([#>+-]|\d+[.)])(?=\s|$)/, (_all, space: string, mark: string) => `${space}${mark.slice(0, -1)}\\${mark.slice(-1)}`);
const address = (href: string) => (/[\s()<>]/.test(href) ? `<${href.replace(/[<>\n]/g, encodeURIComponent)}>` : href);
const link = (text: string, href: string | null) => (href && !/^\s*(javascript|vbscript|data):/i.test(href) ? `[${text}](${address(href)})` : text);
const fence = (text: string, language: string) => {
  const marks = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((run) => run[0].length + 1)));
  return `${marks}${language}\n${text}\n${marks}`;
};

export function plain(content: unknown): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? (content as Inline[]).map((item) => (typeof item === 'string' ? item : item.text ?? plain(item.content))).join('') : '';
}

export function toMarkdown(blocks: unknown[], links: MarkdownLinks): string {
  const inline = (content: unknown, breaks = '  \n'): string => {
    if (typeof content === 'string') return escape(content);
    if (!Array.isArray(content)) return '';
    return (content as Inline[]).map((item) => {
      switch (item.type) {
        case 'link': return link(inline(item.content), str(item.href));
        case 'person': return `@${escape(links.person(str(item.props?.userId)) ?? str(item.props?.name))}`;
        case 'pageMention': { const page = links.page(str(item.props?.pageId)); return page ? link(escape(page.title), page.href) : 'Page not available'; }
        case 'date': return str(item.props?.date);
        case 'math': return `$${plain(item.content)}$`;
      }
      const text = item.text ?? '';
      const styles = item.styles ?? {};
      // Marks only work right next to the words, so spaces go outside of them.
      const [, before, words, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
      if (!words) return text.replaceAll('\n', breaks);
      let out = styles.code ? `${words.includes('`') ? '`` ' : '`'}${words}${words.includes('`') ? ' ``' : '`'}` : escape(words).replaceAll('\n', breaks);
      if (styles.strike) out = `~~${out}~~`;
      if (styles.italic) out = `*${out}*`;
      if (styles.bold) out = `**${out}**`;
      if (styles.underline) out = `<u>${out}</u>`;
      return `${before.replaceAll('\n', breaks)}${out}${after.replaceAll('\n', breaks)}`;
    }).join('');
  };
  const indent = (text: string, by: string) => text.split('\n').map((line) => (line ? by + line : line)).join('\n');

  const table = (block: Block): string => {
    const rows: string[][] = [];
    const sides: unknown[] = [];
    ((block.content as { rows?: { cells: unknown[] }[] })?.rows ?? []).forEach((row, y) => {
      const line = rows[y] ??= [];
      let x = 0;
      for (const cell of row.cells) {
        const { content, props } = (Array.isArray(cell) ? { content: cell } : cell ?? {}) as Inline;
        while (line[x] !== undefined) x++;
        // Markdown has no merged cells, so the places next to and below the text stay empty.
        for (let dy = 0; dy < (Number(props?.rowspan) || 1); dy++) for (let dx = 0; dx < (Number(props?.colspan) || 1); dx++) (rows[y + dy] ??= [])[x + dx] = dy || dx ? '' : inline(content, '<br>');
        if (y === 0) sides[x] = props?.textAlignment;
      }
    });
    if (rows.length === 0) return '';
    const width = Math.max(...rows.map((row) => row.length));
    const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`;
    // A column goes by its first cell.
    return [line(rows[0]), line(Array.from({ length: width }, (_, x) => (sides[x] === 'center' ? ':---:' : sides[x] === 'right' ? '---:' : '---'))), ...rows.slice(1).map(line)].join('\n');
  };

  const media = (props: Record<string, unknown>, picture = false): string => {
    const url = str(props.url);
    if (!url) return '';
    const name = str(props.caption) || str(props.name) || str(props.title) || url;
    return `${picture ? '!' : ''}${link(escape(name), url.startsWith('/files/') ? links.file(url, str(props.name)) : url)}`;
  };

  /** One block without the blocks inside it. */
  const single = (block: Block, number: number): string => {
    const props = block.props ?? {};
    switch (block.type) {
      case 'heading': return `${'#'.repeat(Number(props.level) || 1)} ${inline(block.content, ' ')}`;
      case 'bulletListItem': case 'toggleListItem': return `- ${inline(block.content)}`;
      case 'numberedListItem': return `${number}. ${inline(block.content)}`;
      case 'checkListItem': return `- [${props.checked ? 'x' : ' '}] ${inline(block.content)}`;
      case 'quote': return indent(inline(block.content) || ' ', '> ');
      // GitHub and others show this with a color and an icon. Elsewhere it is a quote.
      case 'callout': {
        const { kind, emoji } = calloutLook(props);
        return indent(`[!${CALLOUTS[kind].markdown}]\n${`${emoji} ${inline(block.content)}`.trim()}`.trim(), '> ');
      }
      case 'codeBlock': return fence(plain(block.content), str(props.language) === 'text' ? '' : str(props.language));
      case 'equation': return `$$\n${plain(block.content)}\n$$`;
      case 'diagram': return fence(plain(block.content), 'mermaid');
      case 'divider': return '---';
      case 'table': return table(block);
      case 'image': return media(props, true);
      case 'file': case 'video': case 'audio': case 'pdf': case 'embed': case 'bookmark': return media(props);
      case 'pageLink': case 'database': {
        const page = links.page(str(props.pageId) || str(props.databaseId));
        return page ? link(escape(page.title), page.href) : '';
      }
      case 'synced': return render((links.synced(str(props.pageId)) ?? []) as Block[]);
      case 'tab': return str(props.title) ? `**${escape(str(props.title))}**` : '';
      // These are made from what is around them, which the export has as well.
      case 'tableOfContents': case 'breadcrumb': case 'columns': case 'column': case 'tabs': return '';
      default: return inline(block.content).split('\n').map(escapeStart).join('\n');
    }
  };

  const isItem = (block: Block | undefined) => /ListItem$/.test(block?.type ?? '');
  const render = (list: Block[]): string => {
    let out = '';
    let number = 0;
    let previous: Block | undefined;
    for (const block of list) {
      number = block.type !== 'numberedListItem' ? 0 : previous?.type === block.type ? number + 1 : Number(block.props?.start) || 1;
      const own = single(block, number);
      const inside = block.children?.length ? render(block.children) : '';
      const pad = block.type === 'numberedListItem' ? ' '.repeat(`${number}. `.length) : isItem(block) ? '  ' : '';
      const inCallout = block.type === 'callout';
      const close = isItem(block) && isItem(block.children?.[0]) ? '\n' : '\n\n';
      const whole = [isItem(block) ? own.split('\n').map((line, index) => (index ? pad + line : line)).join('\n') : own, inside && (inCallout ? inside.replace(/^/gm, '> ').replace(/ +$/gm, (end) => (end === ' ' ? '' : end)) : indent(inside, pad))].filter(Boolean).join(inCallout ? '\n>\n' : close);
      if (!whole) continue;
      if (out) out += isItem(block) && isItem(previous) ? '\n' : '\n\n';
      out += whole;
      previous = block;
    }
    return out;
  };
  return render(blocks as Block[]);
}
