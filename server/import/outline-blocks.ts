// Turns the text of a document from Outline's JSON export into blocks (docs/block-format.md).
import { codeBlock, isDiagram, isMermaid, kindOfFile, type Block, type Inline, type Styles } from './blocks.ts';
import type { EmojiReader } from './emoji.ts';

/** A piece of a document. The export can come from anywhere, so nothing in here is certain. */
export type OutlineNode = { type: string; text: string; attrs: Record<string, unknown>; marks: { type: string; attrs: Record<string, unknown> }[]; content: OutlineNode[] };

type Target = { page: string; title: string } | { file: string; name: string } | { url: string } | null;
export type Surroundings = {
  person: (name: string) => { id: string; name: string } | undefined;
  /** What an address leads to: a page or file that is being imported, an outside address, or nothing. */
  link: (href: string) => Target;
  /** The page for a document or collection that is mentioned. */
  page: (id: string) => string | undefined;
  emoji: EmojiReader;
  note: (what: string) => void;
};

/** Text without what the database cannot hold. */
export const str = (value: unknown): string => (typeof value === 'string' ? value.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '\ufffd') : '');
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

/** Deeper than anyone nests by hand. What is below is left out, so that no document can exhaust the stack. */
const MAX_DEPTH = 200;

export function readNode(value: unknown, onCut: () => void, depth = 0): OutlineNode {
  const from = isRecord(value) ? value : {};
  const inside = listOf(from.content);
  if (depth >= MAX_DEPTH && inside.length > 0) onCut();
  return {
    type: str(from.type), text: str(from.text), attrs: isRecord(from.attrs) ? from.attrs : {},
    marks: listOf(from.marks).map((mark) => ({ type: str(mark.type), attrs: isRecord(mark.attrs) ? mark.attrs : {} })),
    content: depth >= MAX_DEPTH ? [] : inside.map((child) => readNode(child, onCut, depth + 1)),
  };
}

const textOf = (node: OutlineNode): string => (node.type === 'br' ? '\n' : node.text + node.content.map(textOf).join(''));

/** Outline keeps a color as its value. Here colors have names, so this is the closest one. */
export function colorName(value: unknown): string | undefined {
  const [, r, g, b] = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(str(value))?.map((part) => parseInt(part, 16)) ?? [];
  if (r === undefined) return undefined;
  const most = Math.max(r, g, b);
  const range = most - Math.min(r, g, b);
  if (range < 26) return 'gray';
  const hue = (((most === r ? (g - b) / range : most === g ? (b - r) / range + 2 : (r - g) / range + 4) * 60) + 360) % 360;
  return hue < 20 ? 'red' : hue < 40 ? 'orange' : hue < 65 ? 'yellow' : hue < 170 ? 'green' : hue < 245 ? 'blue' : hue < 300 ? 'purple' : hue < 345 ? 'pink' : 'red';
}

const STYLES: Record<string, string> = { strong: 'bold', em: 'italic', underline: 'underline', strikethrough: 'strike', code_inline: 'code' };
const INLINE = new Set(['text', 'br', 'emoji', 'mention', 'math_inline', 'image']);
/** Outline has four kinds of notices, and here there are three. */
const NOTICES: Record<string, Record<string, string>> = { info: { kind: 'info' }, tip: { kind: 'info' }, success: { kind: 'info', icon: '✅' }, warning: { kind: 'warning' } };
const text = (words: string, styles: Styles = {}): Inline => ({ type: 'text', text: words, styles });

export function toBlocks(nodes: OutlineNode[], around: Surroundings): Block[] {
  function stylesOf(node: OutlineNode): Styles {
    const styles: Styles = {};
    for (const { type, attrs } of node.marks) {
      if (STYLES[type]) styles[STYLES[type]] = true;
      else if (type === 'highlight') styles.backgroundColor = colorName(attrs.color) ?? 'yellow';
      else if (type === 'text_color') { const color = colorName(attrs.color); if (color) styles.textColor = color; }
    }
    return styles;
  }

  function mention({ attrs }: OutlineNode, styles: Styles): Inline {
    const label = str(attrs.label);
    const id = str(attrs.modelId);
    switch (attrs.type) {
      case 'document': case 'collection': {
        const page = around.page(id);
        if (page) return { type: 'pageMention', props: { pageId: page } };
        around.note('Mentions of documents that are not in the export, which became text');
        return text(label || 'Untitled', styles);
      }
      case 'date': {
        const [, day, time, zone] = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})[\d:.]*(Z|[+-]\d{2}:?\d{2})?)?$/.exec(id) ?? [];
        if (!day || Number.isNaN(Date.parse(day))) return text(label || id, styles);
        return time ? text(`${day} ${time}${zone ? ` ${zone === 'Z' ? 'UTC' : `UTC${zone}`}` : ''}`, styles) : { type: 'date', props: { date: day } };
      }
      case 'issue': case 'pull_request': case 'project': case 'url': {
        const target = around.link(str(attrs.href));
        return target && 'url' in target ? { type: 'link', href: target.url, content: [text(label || target.url, styles)] } : text(label, styles);
      }
      case 'group': return text(`@${label}`, styles);
      default: {
        const person = around.person(label);
        if (person) return { type: 'person', props: { userId: person.id, name: person.name } };
        if (label) around.note('Mentions of people who have no account here with the same name, which became text');
        return text(`@${label}`, styles);
      }
    }
  }

  function picture({ attrs }: OutlineNode): Block | null {
    const target = around.link(str(attrs.src));
    const caption = str(attrs.alt);
    if (!target || 'page' in target) {
      if (!target) around.note('Pictures whose address leads nowhere, such as one on somebody’s own computer');
      return caption ? { type: 'paragraph', content: [text(caption, { italic: true })] } : null;
    }
    if ('url' in target) around.note('Pictures that load from another website, and are gone when it is. Save them here before you turn off Outline');
    const side = /^(left|right)-50$/.exec(str(attrs.layoutClass))?.[1];
    const width = Math.round(Number(attrs.width));
    return { type: 'image', props: { url: 'file' in target ? target.file : target.url, name: 'file' in target ? target.name : '', caption, ...(width >= 50 && width <= 4000 && { previewWidth: width }), ...(side && { beside: true, textAlignment: side }) } };
  }

  /** A line of text. Pictures are part of the text in Outline and blocks of their own here, so they cut the line in parts. */
  function parts(nodes: OutlineNode[]): (Inline[] | Block)[] {
    const out: (Inline[] | Block)[] = [];
    let line: Inline[] = [];
    let href = '';
    const flush = () => {
      // The spaces around a picture were part of a line that is cut there now.
      if (line[0]?.type === 'text') line[0].text = line[0].text!.trimStart();
      const last = line.at(-1);
      if (last?.type === 'text') last.text = last.text!.trimEnd();
      line = line.filter((item) => item.type !== 'text' || item.text);
      if (line.some((item) => item.type !== 'text' || item.text!.trim())) out.push(line);
      line = [];
      href = '';
    };
    for (const node of nodes) {
      if (node.type === 'image') { flush(); const block = picture(node); if (block) out.push(block); continue; }
      const styles = stylesOf(node);
      const address = str(node.marks.find((mark) => mark.type === 'link')?.attrs.href);
      let item: Inline;
      if (node.type === 'mention') item = mention(node, styles);
      else if (node.type === 'math_inline') { const tex = textOf(node).trim(); item = tex ? { type: 'math', content: [text(tex)] } : text(''); }
      else if (node.type === 'emoji') { const name = str(node.attrs['data-name']); item = text(around.emoji(name) ?? (textOf(node) || (/^[\w+-]{1,40}$/.test(name) && !/-.*-/.test(name) ? `:${name}:` : '')), styles); }
      else item = text(textOf(node), styles);
      if (item.type === 'text' && !item.text) continue;
      const last = line.at(-1);
      if (address && item.type === 'text') {
        // Words with a different look are pieces of their own, but one link.
        if (href === address && last?.type === 'link') { (last.content as Inline[]).push(item); continue; }
        const target = around.link(address);
        if (target && 'page' in target && (item.text!.trim() === target.title || item.text === address)) { line.push({ type: 'pageMention', props: { pageId: target.page } }); href = ''; continue; }
        if (target) { line.push({ type: 'link', href: 'page' in target ? `/page/${target.page}` : 'file' in target ? target.file : target.url, content: [item] }); href = address; continue; }
      }
      href = '';
      if (item.type === 'text' && last?.type === 'text' && JSON.stringify(last.styles) === JSON.stringify(item.styles)) last.text += item.text!;
      else line.push(item);
    }
    flush();
    return out;
  }

  const textBlock = (type: string, node: OutlineNode, props: Record<string, unknown> = {}): Block[] => {
    const found = parts(node.content);
    // An empty line keeps two parts of a page apart.
    return found.length === 0 ? [{ type, props, content: [] }] : found.map((part) => (Array.isArray(part) ? { type, props, content: part } : part));
  };

  /** The text of a block whose first line is a paragraph in Outline, and what comes after it. */
  function lead(nodes: OutlineNode[]): { content: unknown; children: Block[] } {
    const made = blocks(nodes);
    if (nodes[0]?.type !== 'paragraph' || made[0]?.type !== 'paragraph') return { content: [], children: made };
    return { content: made[0].content, children: made.slice(1) };
  }

  const items = (node: OutlineNode, make: (item: OutlineNode, index: number) => Block): Block[] => node.content.filter((item) => item.content.length > 0).map(make);

  function table(node: OutlineNode): Block[] {
    const below: Block[] = [];
    const rows = node.content.filter((row) => row.content.length > 0);
    type Cell = { type: 'tableCell'; content: Inline[]; props: { colspan: number; rowspan: number; textAlignment?: string } };
    const cell = (content: Inline[], colspan = 1, rowspan = 1): Cell => ({ type: 'tableCell', content, props: { colspan, rowspan } });
    const made: Cell[][] = rows.map(() => []);
    const taken = rows.map(() => new Set<number>());
    const widths: (number | undefined)[] = [];
    rows.forEach((row, y) => {
      let x = 0;
      for (const { attrs, content } of row.content) {
        while (taken[y].has(x)) x++;
        const span = (value: unknown, most: number) => Math.min(Math.max(1, Math.trunc(Number(value)) || 1), most);
        let wide = span(attrs.colspan, 50);
        const high = span(attrs.rowspan, rows.length - y);
        // Cells must not lie on top of each other, or the editor cannot open the table.
        for (let dx = 1; dx < wide; dx++) if (taken[y].has(x + dx)) wide = dx;
        for (let dy = 0; dy < high; dy++) for (let dx = 0; dx < wide; dx++) taken[y + dy].add(x + dx);
        const one = cell(words(content, below), wide, high);
        if (attrs.alignment === 'center' || attrs.alignment === 'right') one.props.textAlignment = attrs.alignment;
        made[y].push(one);
        if (Array.isArray(attrs.colwidth)) attrs.colwidth.slice(0, wide).forEach((value, dx) => { const pixels = Math.round(Number(value)); if (pixels >= 20 && pixels <= 4000) widths[x + dx] ??= pixels; });
        x += wide;
      }
    });
    const width = Math.max(0, ...taken.map((row) => Math.max(-1, ...row) + 1));
    if (width === 0) return [];
    // A row that is too short gets empty cells at its end.
    made.forEach((row, y) => { for (let x = 0; x < width; x++) if (!taken[y].has(x)) row.push(cell([])); });
    if (below.length > 0) around.note('Pictures and files in tables, which are below the table now');
    const headerRows = rows[0].content.every((one) => one.type === 'th');
    const headerCols = rows.every((row) => row.content[0].type === 'th') && !(headerRows && rows.length === 1);
    return [{ type: 'table', content: { type: 'tableContent', columnWidths: Array.from({ length: width }, (_, x) => widths[x]), ...(headerRows && { headerRows: 1 }), ...(headerCols && { headerCols: 1 }), rows: made.map((cells) => ({ cells })) } }, ...below];
  }

  /** Everything in a cell as lines of text. What is not text goes below the table. */
  function words(nodes: OutlineNode[], below: Block[]): Inline[] {
    const lines: Inline[][] = [];
    const walk = (list: Block[], mark = '') => {
      list.forEach((block, index) => {
        if (Array.isArray(block.content) && block.type !== 'equation' && block.type !== 'diagram') {
          const bullet = block.type === 'bulletListItem' ? '• ' : block.type === 'numberedListItem' ? `${index + 1}. ` : block.type === 'checkListItem' ? (block.props?.checked ? '☑ ' : '☐ ') : '';
          if (block.content.length > 0) lines.push([...(mark || bullet ? [text(mark + bullet)] : []), ...block.content]);
          walk(block.children ?? [], `${mark}  `);
        } else if (block.type === 'equation') lines.push([{ type: 'math', content: block.content }]);
        else below.push(block);
      });
    };
    walk(blocks(nodes));
    return lines.flatMap((line, index) => (index === 0 ? line : [text('\n'), ...line]));
  }

  function file(href: string, name: string, preview: boolean): Block[] {
    const target = around.link(href);
    if (!target || 'page' in target) return name ? [{ type: 'paragraph', content: [text(name, { italic: true })] }] : [];
    if ('url' in target) return [{ type: 'paragraph', content: [{ type: 'link', href: target.url, content: [text(name || target.url)] }] }];
    const kind = kindOfFile(target.name);
    // Outline shows an attached file as a line to click, unless someone asked for more.
    return [{ type: preview && kind !== 'image' ? kind : 'file', props: { url: target.file, name: target.name } }];
  }

  function one(node: OutlineNode): Block[] {
    const { attrs, content } = node;
    switch (node.type) {
      case 'paragraph': return textBlock('paragraph', node);
      case 'heading': return textBlock('heading', node, { level: Math.min(Math.max(1, Math.trunc(Number(attrs.level)) || 1), 6) });
      case 'bullet_list': return items(node, (item) => ({ type: 'bulletListItem', ...lead(item.content) }));
      case 'ordered_list': {
        const start = Math.trunc(Number(attrs.order));
        return items(node, (item, index) => ({ type: 'numberedListItem', ...(index === 0 && start > 1 && start < 1e6 && { props: { start } }), ...lead(item.content) }));
      }
      case 'checkbox_list': return items(node, (item) => ({ type: 'checkListItem', props: { checked: item.attrs.checked === true }, ...lead(item.content) }));
      case 'blockquote': return [{ type: 'quote', ...lead(content) }];
      case 'container_notice': return [{ type: 'callout', props: NOTICES[str(attrs.style)] ?? NOTICES.info, ...lead(content) }];
      case 'container_toggle': {
        const [first, ...rest] = content;
        if (first?.type !== 'heading') return [{ type: 'toggleListItem', ...lead(content) }];
        const [head, ...more] = one(first);
        return head.type === 'heading' ? [{ ...head, props: { ...head.props, isToggleable: true }, children: [...more, ...blocks(rest)] }] : [head, ...more, ...blocks(rest)];
      }
      case 'code_fence': case 'code_block': {
        const [language, code] = [str(attrs.language), textOf(node).replace(/\n$/, '')];
        // Outline shows nothing at all for these, so people do not know that they are there.
        if (isMermaid(language) && !code.trim()) return [];
        if (isMermaid(language) && !isDiagram(code)) around.note('Mermaid blocks with other text in them, which became code. Outline does not show these, so see if you still need them');
        return [codeBlock(language, code)];
      }
      case 'math_block': { const tex = textOf(node).trim(); return tex ? [{ type: 'equation', content: [text(tex)] }] : []; }
      case 'hr': return [{ type: 'divider' }];
      case 'table': return table(node);
      case 'attachment': return file(str(attrs.href), str(attrs.title), attrs.preview === true);
      case 'video': return file(str(attrs.src), str(attrs.title), true);
      case 'embed': {
        const target = around.link(str(attrs.href));
        if (target && 'page' in target) return [{ type: 'pageLink', props: { pageId: target.page } }];
        if (target && 'url' in target && /^https?:/i.test(target.url)) return [{ type: 'embed', props: { url: target.url } }];
        return file(str(attrs.href), '', true);
      }
    }
    if (node.type) around.note('Parts of a document that NotedEh does not know, which became text');
    return content.length > 0 ? blocks(content) : node.text ? [{ type: 'paragraph', content: [text(node.text)] }] : [];
  }

  function blocks(list: OutlineNode[]): Block[] {
    const out: Block[] = [];
    for (let at = 0; at < list.length; at++) {
      if (!INLINE.has(list[at].type)) { out.push(...one(list[at])); continue; }
      // Text that is not in a paragraph.
      const from = at;
      while (at + 1 < list.length && INLINE.has(list[at + 1].type)) at++;
      out.push(...textBlock('paragraph', { type: 'paragraph', text: '', attrs: {}, marks: [], content: list.slice(from, at + 1) }));
    }
    return out;
  }

  const made = blocks(nodes);
  // Outline ends every document with an empty line.
  while (made.length > 0 && made.at(-1)!.type === 'paragraph' && Array.isArray(made.at(-1)!.content) && (made.at(-1)!.content as Inline[]).length === 0) made.pop();
  return made;
}
