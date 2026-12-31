// Turns the body of a page from Notion's HTML export into blocks (docs/block-format.md).
import { calloutLook } from '../../shared/callout.ts';
import { codeBlock, kindOfFile, type Block, type Inline, type Styles } from './blocks.ts';
import type { DateReader } from './dates.ts';
import { classes, find, findAll, hasClass, isElement, textOf, type Element, type Node } from './html.ts';


/** What the blocks of a page need to know about the rest of the export. */
export type Surroundings = {
  dates: DateReader;
  person: (name: string) => { id: string; name: string } | undefined;
  /** What an address in the export leads to: a page or file that is being imported, an outside address, or nothing. */
  link: (href: string) => { page: string; kind: string } | { file: string; name: string } | { url: string } | null;
  /** The database that a table on this page shows. */
  database: (table: Element) => string | undefined;
  /** Something could not come along. */
  missing: (what: 'file' | 'expiring') => void;
};

const COLORS: Record<string, string> = { teal: 'green', green: 'green', gray: 'gray', brown: 'brown', orange: 'orange', yellow: 'yellow', blue: 'blue', purple: 'purple', pink: 'pink', red: 'red' };

const BLOCK = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'figure', 'pre', 'blockquote', 'table', 'hr', 'details', 'div', 'nav', 'iframe', 'video', 'audio', 'section', 'aside']);
const isBlock = (node: Node): node is Element => isElement(node) && BLOCK.has(node.tag) && !hasClass(node, 'checkbox') && !hasClass(node, 'status-dot');
const isBlank = (node: Node) => typeof node === 'string' && !node.trim();

function colors(node: Element): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of classes(node)) {
    const [, color, background] = /^(?:block-color|highlight)-(\w+?)(_background)?$/.exec(name) ?? [];
    if (color && COLORS[color]) found[background ? 'backgroundColor' : 'textColor'] = COLORS[color];
  }
  return found;
}

/** Pictures and files that Notion keeps are linked with an address that stops working after a while. */
export const expires = (url: string) => /[?&](X-Amz-Expires|expirationTimestamp)=/i.test(url);

export function toBlocks(body: Element, around: Surroundings): Block[] {
  function inlines(nodes: Node[]): Inline[] {
    const out: Inline[] = [];
    const add = (text: string, styles: Styles) => {
      const last = out.at(-1);
      if (last?.type === 'text' && JSON.stringify(last.styles) === JSON.stringify(styles)) last.text += text;
      else if (text) out.push({ type: 'text', text, styles });
    };
    const walk = (node: Node, styles: Styles): void => {
      if (typeof node === 'string') { add(node.replaceAll('\ufeff', ''), styles); return; }
      const inside = (more: Styles = {}) => { for (const child of node.children) walk(child, { ...styles, ...more }); };
      if (hasClass(node, 'notion-text-equation-token') || hasClass(node, 'katex')) {
        const tex = textOf(find(node, 'annotation')).replace(/\s+/g, ' ').trim();
        if (tex) out.push({ type: 'math', content: [{ type: 'text', text: tex, styles: {} }] });
        return;
      }
      if (hasClass(node, 'user')) {
        const name = textOf(node).replace(/^\s*@/, '').trim();
        const person = around.person(name);
        if (person) out.push({ type: 'person', props: { userId: person.id, name: person.name } });
        else add(`@${name}`, styles);
        return;
      }
      if (hasClass(node, 'icon') || hasClass(node, 'checkbox')) return;
      switch (node.tag) {
        case 'br': add('\n', styles); return;
        case 'strong': case 'b': inside({ bold: true }); return;
        case 'em': case 'i': inside({ italic: true }); return;
        case 'del': case 's': inside({ strike: true }); return;
        case 'u': inside({ underline: true }); return;
        case 'code': inside({ code: true }); return;
        case 'mark': inside(colors(node)); return;
        case 'span': inside(/border-bottom:\s*0?\.05em/.test(node.attrs.style ?? '') ? { underline: true } : {}); return;
        case 'time': {
          const text = textOf(node).replace(/^\s*@/, '');
          const { date, more } = around.dates.read(text, node.attrs.datetime);
          if (date && !more) out.push({ type: 'date', props: { date } });
          else add(text, styles);
          return;
        }
        case 'img': return;
        case 'a': {
          const target = around.link(node.attrs.href ?? '');
          if (target && 'page' in target) { out.push({ type: 'pageMention', props: { pageId: target.page } }); return; }
          const href = target && ('file' in target ? target.file : target.url);
          if (!href) { inside(); return; }
          const from = out.length;
          // Keeps the words of the link apart from the text in front of it.
          out.push({ type: 'mark' });
          inside();
          const content = out.splice(from).slice(1).map((item) => (item.type === 'text' ? item : { type: 'text', text: textOf(node), styles }));
          if (content.length > 0) out.push({ type: 'link', href, content });
          return;
        }
        default: inside();
      }
    };
    for (const node of nodes) walk(node, {});
    // The file is laid out with line breaks and spaces of its own around the text.
    const first = out[0];
    if (first?.type === 'text') first.text = first.text!.replace(/^\s+/, '');
    const last = out.at(-1);
    if (last?.type === 'text') last.text = last.text!.replace(/\s+$/, '');
    return out.filter((item) => item.type !== 'text' || item.text);
  }

  /** The text of a block, and the blocks inside it. */
  function split(node: Element): { content: Inline[]; children: Block[] } {
    // The words of a to-do are in a span next to the box, in older exports along with everything inside it.
    const nodes = node.children.flatMap((child) => (isElement(child) && classes(child).some((name) => name.startsWith('to-do-children')) ? child.children : [child]));
    const at = nodes.findIndex(isBlock);
    return { content: inlines(at === -1 ? nodes : nodes.slice(0, at)), children: at === -1 ? [] : blocks(nodes.slice(at)) };
  }

  /** Like `split`, for boxes whose first paragraph is the text of the block itself. */
  function lead(node: Element): { content: Inline[]; children: Block[] } {
    const { content, children } = split(node);
    if (content.length > 0 || children[0]?.type !== 'paragraph') return { content, children };
    const [first, ...rest] = children;
    return { content: first.content as Inline[], children: [...(first.children ?? []), ...rest] };
  }

  function media(href: string, caption: string, picture: Element | undefined): Block | null {
    const target = around.link(href);
    if (target && 'file' in target) {
      const type = picture ? 'image' : kindOfFile(target.name);
      const width = Number(/width:\s*(\d+)(?:\.\d+)?px/.exec(picture?.attrs.style ?? '')?.[1]);
      return { type, props: { url: target.file, name: target.name, ...(type !== 'pdf' && { caption }), ...(type === 'image' && width >= 50 && width <= 4000 && { previewWidth: width }) } };
    }
    if (!target || 'page' in target) {
      if (!target) around.missing('file');
      let name = href.split('/').pop()!.split('?')[0];
      try { name = decodeURIComponent(name); } catch { /* not encoded */ }
      const text = [name, caption].filter(Boolean).join(': ');
      return text ? { type: 'paragraph', content: [{ type: 'text', text, styles: { italic: true } }] } : null;
    }
    if (expires(target.url)) around.missing('expiring');
    if (picture) return { type: 'image', props: { url: target.url, name: '', caption } };
    return { type: 'embed', props: { url: target.url } };
  }

  function figure(node: Element): Block[] {
    const caption = textOf(find(node, 'figcaption')).trim();
    const bookmark = find(node, 'a.bookmark');
    if (bookmark) {
      const text = (name: string) => textOf(find(bookmark, name)).replace(/\s+/g, ' ').trim();
      const picture = (name: string) => { const src = find(bookmark, name)?.attrs.src ?? ''; return /^https?:/.test(src) ? src : ''; };
      const target = around.link(bookmark.attrs.href ?? '');
      if (!target || !('url' in target)) return [paragraph([bookmark])];
      return [{ type: 'bookmark', props: { url: target.url, title: text('.bookmark-title').slice(0, 300), description: (caption || text('.bookmark-description')).slice(0, 1000), image: picture('img.bookmark-image'), icon: picture('img.bookmark-icon') } }];
    }
    if (hasClass(node, 'equation') || find(node, '.equation-container')) {
      const tex = textOf(find(node, 'annotation')).trim();
      return tex ? [{ type: 'equation', content: [{ type: 'text', text: tex, styles: {} }] }] : [];
    }
    if (hasClass(node, 'callout')) {
      const icon = textOf(find(node, 'span.icon')).trim();
      const box = node.children.filter(isElement).at(-1);
      const { content, children } = box ? lead(box) : { content: [], children: [] };
      const { kind, emoji } = calloutLook({ icon: [...icon].length <= 10 ? icon : '' });
      // Gray is what Notion gives every callout, so nobody chose it.
      const { backgroundColor, ...others } = colors(node);
      return [{ type: 'callout', props: { kind, ...(emoji && { icon: emoji }), ...others, ...(backgroundColor && backgroundColor !== 'gray' && { backgroundColor }) }, content, children }];
    }
    if (hasClass(node, 'link-to-page') || find(node, '.link-to-page')) return pageLink(node);
    const source = find(node, 'div.source');
    const picture = hasClass(node, 'image') || !source ? findAll(node, 'img').find((image) => !hasClass(image, 'icon')) : undefined;
    const href = picture ? picture.attrs.src : find(source ?? node, 'a')?.attrs.href;
    if (href) return [media(href, caption, picture)].filter((block) => block !== null);
    return blocks(node.children);
  }

  const paragraph = (nodes: Node[]): Block => ({ type: 'paragraph', content: inlines(nodes) });

  /** A line that is nothing but a link to a page, as Notion shows the pages inside a page. */
  function pageLink(node: Element): Block[] {
    const target = around.link(find(node, 'a')?.attrs.href ?? '');
    return [target && 'page' in target ? { type: 'pageLink', props: { pageId: target.page } } : paragraph(node.children)];
  }

  function table(node: Element): Block[] {
    const id = around.database(node);
    if (id) return [{ type: 'database', props: { databaseId: id } }];
    const rows = findAll(node, 'tr').map((row) => row.children.filter(isElement).filter((cell) => cell.tag === 'td' || cell.tag === 'th').map((cell) => inlines(cell.children)));
    const width = Math.max(0, ...rows.map((row) => row.length));
    if (width === 0) return [];
    return [{ type: 'table', content: { type: 'tableContent', rows: rows.map((row) => ({ cells: Array.from({ length: width }, (_, index) => row[index] ?? []) })) } }];
  }

  function toggle(node: Element): Block[] {
    const summary = node.children.filter(isElement).find((child) => child.tag === 'summary');
    const title = summary?.children.filter(isElement).find((child) => /^h[1-6]$/.test(child.tag));
    const rest = blocks(node.children.filter((child) => child !== summary));
    const content = inlines((title ?? summary)?.children ?? []);
    const size = Number(/font-size:\s*([\d.]+)em/.exec(summary?.attrs.style ?? '')?.[1] ?? 0);
    const level = title ? Number(title.tag[1]) : size >= 1.8 ? 1 : size >= 1.45 ? 2 : size > 1 ? 3 : 0;
    const color = { ...colors(node), ...(summary && colors(summary)) };
    return [level ? { type: 'heading', props: { level, isToggleable: true, ...color }, content, children: rest } : { type: 'toggleListItem', props: color, content, children: rest }];
  }

  function list(node: Element): Block[] {
    const out: Block[] = [];
    const start = Number(node.attrs.start);
    for (const item of node.children) {
      if (!isElement(item) || item.tag !== 'li') continue;
      const details = item.children.filter(isElement).find((child) => child.tag === 'details');
      if (hasClass(node, 'toggle') && details) { out.push(...toggle(details).map((block) => ({ ...block, props: { ...colors(node), ...block.props } }))); continue; }
      const { content, children } = split(item);
      const props: Record<string, unknown> = colors(node);
      let type = 'bulletListItem';
      if (node.tag === 'ol') {
        type = 'numberedListItem';
        if (out.length === 0 && start > 1) props.start = start;
      } else if (hasClass(node, 'to-do-list')) {
        type = 'checkListItem';
        props.checked = Boolean(find(item, '.checkbox') ? hasClass(find(item, '.checkbox')!, 'checkbox-on') : find(item, 'input') && 'checked' in find(item, 'input')!.attrs);
      }
      out.push({ type, props, content, children });
    }
    return out;
  }

  function columns(node: Element): Block[] {
    const parts = node.children.filter(isElement).filter((child) => hasClass(child, 'column'));
    const made = parts.map((part) => ({ width: Number(/width:\s*([\d.]+)%/.exec(part.attrs.style ?? '')?.[1] ?? 0), children: blocks(part.children) }));
    const full = made.filter((part) => part.children.length > 0);
    if (full.length < 2) return full.flatMap((part) => part.children);
    // Notion gives percentages; here a column is as wide as its share.
    const total = full.reduce((sum, part) => sum + part.width, 0);
    const known = total > 0 && full.every((part) => part.width > 0);
    return [{ type: 'columns', children: full.map((part) => ({ type: 'column', props: { width: known ? Math.round((part.width / total) * full.length * 100) / 100 : 1 }, children: withoutColumns(part.children) })) }];
  }

  /** Columns cannot be put straight into a column. */
  const withoutColumns = (list: Block[]): Block[] => list.flatMap((block) => (block.type === 'columns' ? block.children!.flatMap((column) => column.children ?? []) : [block]));

  function one(node: Element): Block[] {
    if (/^h[1-6]$/.test(node.tag)) {
      if (hasClass(node, 'collection-title')) return [];
      const { content, children } = split(node);
      return [{ type: 'heading', props: { level: Number(node.tag[1]), ...colors(node) }, content, children }];
    }
    switch (node.tag) {
      case 'p': {
        if (hasClass(node, 'link-to-page')) return pageLink(node);
        const { content, children } = split(node);
        return [{ type: 'paragraph', props: colors(node), content, children }];
      }
      case 'ul': case 'ol': return list(node);
      case 'blockquote': return [{ type: 'quote', props: colors(node), ...lead(node) }];
      case 'details': return toggle(node);
      case 'figure': return figure(node);
      case 'table': return table(node);
      case 'hr': return [{ type: 'divider' }];
      case 'pre': {
        const code = find(node, 'code') ?? node;
        return [codeBlock(/language-(.+)/.exec(code.attrs.class ?? '')?.[1] ?? '', textOf(code).replace(/\n$/, ''))];
      }
      case 'nav': return hasClass(node, 'table_of_contents') ? [{ type: 'tableOfContents' }] : blocks(node.children);
      case 'iframe': case 'video': case 'audio': {
        const src = node.attrs.src ?? find(node, 'source')?.attrs.src;
        return src ? [media(src, '', undefined)].filter((block) => block !== null) : [];
      }
    }
    if (hasClass(node, 'table_of_contents')) return [{ type: 'tableOfContents' }];
    if (hasClass(node, 'column-list')) return columns(node);
    if (hasClass(node, 'link-to-page')) return pageLink(node);
    // Anything else is a box around blocks, such as "indented" and synced blocks. What is inside still counts.
    return blocks(node.children);
  }

  function blocks(nodes: Node[]): Block[] {
    const out: Block[] = [];
    let loose: Node[] = [];
    const flush = () => {
      if (!loose.every(isBlank)) {
        const block = paragraph(loose);
        if ((block.content as Inline[]).length > 0) out.push(block);
      }
      loose = [];
    };
    for (const node of nodes) {
      if (!isBlock(node)) { loose.push(node); continue; }
      flush();
      out.push(...one(node));
    }
    flush();
    return out;
  }

  return blocks(body.children);
}
