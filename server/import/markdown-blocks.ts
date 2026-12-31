// Turns Markdown into blocks (docs/block-format.md).
import { calloutLook } from '../../shared/callout.ts';
import { codeBlock, kindOfFile, type Block, type Inline, type Styles } from './blocks.ts';
import { findAll, parseHtml, textOf } from './html.ts';
import type { MarkdownNode } from './markdown-reader.ts';

/** What an address leads to: a page or file that is being imported, an outside address, or nothing. */
export type Target = { page: string; title: string; database: boolean; /** Whether that page is directly inside this one. */ inside: boolean } | { file: string; name: string } | { url: string } | null;
export type Surroundings = {
  link: (href: string) => Target;
  /** What a name between double square brackets leads to, or undefined where those mean nothing. */
  wiki?: (name: string) => Target;
  /** Finds "@Name" of someone who has an account here. */
  people: RegExp | null;
  person: (name: string) => { id: string; name: string } | undefined;
  note: (what: string) => void;
};

/** What others call their callouts. */
const CALLOUT_KINDS: Record<string, 'info' | 'warning' | 'important'> = { warning: 'warning', attention: 'warning', caution: 'important', important: 'important', danger: 'important', error: 'important', failure: 'important', bug: 'important' };
const TAGS: Record<string, Styles> = {
  u: { underline: true }, ins: { underline: true }, b: { bold: true }, strong: { bold: true }, i: { italic: true }, em: { italic: true }, s: { strike: true }, del: { strike: true }, strike: { strike: true },
  code: { code: true }, kbd: { code: true }, mark: { backgroundColor: 'yellow' },
};
const HTML_LOST = 'HTML in the text, of which only the words came along';
const EMOJI = /^(?:\p{Emoji_Presentation}|\p{Emoji}\ufe0f|\p{Regional_Indicator}{2}|[0-9#*]\ufe0f?\u20e3)/u;
const text = (words: string, styles: Styles = {}): Inline => ({ type: 'text', text: words, styles });

/** An emoji in front of a title, and the rest of it. */
export function splitIcon(title: string): { icon: string; title: string } {
  const [first] = new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(title);
  return first && EMOJI.test(first.segment) && (title.length === first.segment.length || title[first.segment.length] === ' ') ? { icon: first.segment, title: title.slice(first.segment.length).trim() } : { icon: '', title };
}

export function plainText(nodes: MarkdownNode[]): string {
  return nodes.map((node) => (node.type === 'html' ? '' : node.type === 'break' ? ' ' : node.value ?? node.alt ?? plainText(node.children ?? []))).join('');
}

export function toBlocks(nodes: MarkdownNode[], around: Surroundings): Block[] {
  const footnotes = new Map<string, MarkdownNode>();
  const cited: string[] = [];

  function picture(href: string, target: Target, caption: string, width = NaN): Block | null {
    if (!target) {
      around.note('Pictures whose address leads nowhere, or that are not in the import');
      return caption ? { type: 'paragraph', content: [text(caption, { italic: true })] } : null;
    }
    if ('page' in target) return { type: 'pageLink', props: { pageId: target.page } };
    if ('url' in target) {
      if (!/^https?:/i.test(target.url)) return null;
      around.note('Pictures that load from another website, and are gone when it is');
      return { type: 'image', props: { url: target.url, name: '', caption } };
    }
    return fileBlock(target, caption === target.name || caption === href ? '' : caption, width);
  }
  const fileBlock = (file: { file: string; name: string }, caption: string, width = NaN): Block => {
    const type = kindOfFile(file.name);
    return { type, props: { url: file.file, name: file.name, ...(caption && type !== 'pdf' && { caption }), ...(type === 'image' && width >= 50 && width <= 4000 && { previewWidth: width }) } };
  };
  const mentionOr = (target: Exclude<Target, null>, content: Inline[]): Inline => {
    const words = content.map((item) => item.text ?? '').join('').trim();
    if ('page' in target) return !words || words === target.title || splitIcon(words).title === target.title ? { type: 'pageMention', props: { pageId: target.page } } : { type: 'link', href: `/page/${target.page}`, content };
    return { type: 'link', href: 'file' in target ? target.file : target.url, content };
  };

  /** Text can hold more than Markdown knows: the names of people, and links and marks from other apps. */
  function words(value: string, styles: Styles): (Inline | Block)[] {
    const out: (Inline | Block)[] = [];
    const patterns = [...(around.wiki ? ['!?\\[\\[[^\\[\\]\\n]{1,300}\\]\\]', '==[^=\\s](?:[^=\\n]{0,500}[^=\\s])?=='] : []), ...(around.people ? [around.people.source] : [])];
    // A line in the source goes on where the one before it ended.
    const line = value.replace(/[ \t]*\n[ \t]*/g, ' ');
    if (patterns.length === 0) return [text(line, styles)];
    let at = 0;
    for (const match of line.matchAll(new RegExp(patterns.join('|'), 'giu'))) {
      const [all] = match;
      let made: Inline | Block | null;
      if (all.startsWith('==')) made = text(all.slice(2, -2), { ...styles, backgroundColor: 'yellow' });
      else if (all.startsWith('@')) {
        const person = around.person(all.slice(1));
        made = person ? { type: 'person', props: { userId: person.id, name: person.name } } : null;
      } else {
        const [name, label = ''] = all.replace(/^!?\[\[|\]\]$/g, '').split(/\\?\|/).map((part) => part.trim());
        const target = around.wiki!(name);
        if (all.startsWith('!') && (target ? !('page' in target) : /\.\w{2,4}$/.test(name))) made = picture(name, target, /^\d+(x\d+)?$/.test(label) ? '' : label, parseInt(label, 10));
        else {
          if (!target && !name.startsWith('#')) around.note('Links to pages that are not in the import. Their words are still there');
          const shown = text(label || (target && 'page' in target && !name.includes('#') ? '' : name.replace(/^#+/, '')), styles);
          made = target ? mentionOr(target, [shown]) : shown;
        }
        // A picture that is not there, and has no words.
        if (!made) made = text(name, styles);
      }
      if (!made) continue;
      if (match.index > at) out.push(text(line.slice(at, match.index), styles));
      out.push(made);
      at = match.index + all.length;
    }
    if (at < line.length) out.push(text(line.slice(at), styles));
    return out;
  }

  function inline(nodes: MarkdownNode[], base: Styles = {}): (Inline | Block)[] {
    const out: (Inline | Block)[] = [];
    let styles = base;
    const open: { tag: string; before: Styles }[] = [];
    for (const node of nodes) {
      switch (node.type) {
        case 'text': out.push(...words(node.value ?? '', styles)); break;
        case 'emphasis': out.push(...inline(node.children ?? [], { ...styles, italic: true })); break;
        case 'strong': out.push(...inline(node.children ?? [], { ...styles, bold: true })); break;
        case 'delete': out.push(...inline(node.children ?? [], { ...styles, strike: true })); break;
        case 'inlineCode': out.push(text(node.value ?? '', { ...styles, code: true })); break;
        case 'math': out.push({ type: 'math', content: [text(node.value ?? '')] }); break;
        case 'break': out.push(text('\n', styles)); break;
        case 'image': { const block = picture(node.url ?? '', around.link(node.url ?? ''), (node.alt ?? '').trim()); if (block) out.push(block); break; }
        case 'footnoteReference': {
          const id = node.identifier ?? '';
          if (!cited.includes(id)) cited.push(id);
          out.push(text(`[${cited.indexOf(id) + 1}]`, styles));
          break;
        }
        case 'link': {
          const href = node.url ?? '';
          const inside = inline(node.children ?? [], styles);
          const target = around.link(href);
          if (!target && !href.startsWith('#')) around.note('Links to files that are not in the import. Their words are still there');
          if (!target) { out.push(...inside); break; }
          // A link can hold a picture, which cannot be a link here. Someone who is mentioned cannot be one either.
          const label = inside.filter((item) => item.type === 'text') as Inline[];
          if (label.length > 0 || inside.length === 0) out.push(mentionOr(target, label.length > 0 ? label : [text('page' in target ? '' : 'file' in target ? target.name : target.url)]));
          out.push(...inside.filter((item) => item.type !== 'text'));
          break;
        }
        case 'html': {
          const [, close, name] = /^<(\/?)([a-z][a-z0-9]*)/i.exec(node.value ?? '') ?? [];
          const tag = name?.toLowerCase();
          if (tag === 'br') out.push(text('\n', styles));
          else if (tag === 'img') out.push(...html(node.value!));
          else if (tag && Object.hasOwn(TAGS, tag)) {
            if (!close) { open.push({ tag, before: styles }); styles = { ...styles, ...TAGS[tag] }; }
            else { const from = open.findLastIndex((one) => one.tag === tag); if (from !== -1) { styles = open[from].before; open.length = from; } }
          } else if (tag && !close) around.note(HTML_LOST);
          break;
        }
        default: out.push(...(node.children ? inline(node.children, styles) : node.value ? [text(node.value, styles)] : []));
      }
    }
    return out;
  }

  /** The pictures and words of a piece of HTML. */
  function html(source: string): Block[] {
    const root = parseHtml(source);
    const out: Block[] = [];
    for (const image of findAll(root, 'img')) {
      const { src = '', alt = '', width } = image.attrs;
      const block = picture(src, around.link(src), alt.trim(), Number(width));
      if (block) out.push(block);
    }
    const lines = textOf(root).split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (lines.length > 0) {
      if (/<[a-z]/i.test(source)) around.note(HTML_LOST);
      out.unshift({ type: 'paragraph', content: [text(lines.join('\n'))] });
    }
    return out;
  }

  const isInline = (item: Inline | Block): item is Inline => ['text', 'link', 'math', 'person', 'pageMention', 'date'].includes(item.type);
  /** Pictures are part of the text in Markdown and blocks of their own here, so they cut a line in parts. */
  function parts(nodes: MarkdownNode[]): (Inline[] | Block)[] {
    const out: (Inline[] | Block)[] = [];
    let line: Inline[] = [];
    const flush = () => {
      if (line[0]?.type === 'text') line[0].text = line[0].text!.trimStart();
      const last = line.at(-1);
      if (last?.type === 'text') last.text = last.text!.trimEnd();
      line = line.filter((item) => item.type !== 'text' || item.text);
      if (line.length > 0) out.push(line);
      line = [];
    };
    for (const item of inline(nodes)) {
      if (!isInline(item)) { flush(); out.push(item); continue; }
      const last = line.at(-1);
      if (item.type === 'text' && last?.type === 'text' && JSON.stringify(last.styles) === JSON.stringify(item.styles)) last.text += item.text!;
      else if (item.type !== 'text' || item.text) line.push(item);
    }
    flush();
    return out;
  }

  const textBlock = (type: string, nodes: MarkdownNode[], props: Record<string, unknown> = {}): Block[] => parts(nodes).map((part) => (Array.isArray(part) ? { type, props, content: part } : part));

  function paragraph(node: MarkdownNode): Block[] {
    const [only, ...more] = (node.children ?? []).filter((child) => child.type !== 'text' || child.value!.trim());
    // A link on a line of its own is how a file, a database or a link to a page is written.
    if (only?.type === 'link' && more.length === 0) {
      const target = around.link(only.url ?? '');
      const label = plainText(only.children ?? []).trim();
      if (target && 'file' in target) return [fileBlock(target, label === target.name ? '' : label)];
      if (target && 'page' in target && (!label || label === target.title || splitIcon(label).title === target.title)) return [target.database && target.inside ? { type: 'database', props: { databaseId: target.page } } : { type: 'pageLink', props: { pageId: target.page } }];
    }
    return textBlock('paragraph', node.children ?? []);
  }

  /** The text of a block that starts with a line, and what comes after it. */
  function lead(nodes: MarkdownNode[]): { content: unknown; children: Block[] } {
    const made = blocks(nodes);
    if (nodes[0]?.type !== 'paragraph' || made[0]?.type !== 'paragraph') return { content: [], children: made };
    return { content: made[0].content, children: made.slice(1) };
  }

  function table(node: MarkdownNode): Block[] {
    const below: Block[] = [];
    const rows = node.children ?? [];
    const width = Math.max(0, ...rows.map((row) => row.children?.length ?? 0));
    if (width === 0) return [];
    const made = rows.map((row) => ({
      cells: Array.from({ length: width }, (_, x) => {
        const content: Inline[] = [];
        for (const part of parts(row.children?.[x]?.children ?? [])) if (Array.isArray(part)) content.push(...(content.length > 0 ? [text('\n')] : []), ...part); else below.push(part);
        const side = node.align?.[x];
        return { type: 'tableCell', content, props: { colspan: 1, rowspan: 1, ...((side === 'center' || side === 'right') && { textAlignment: side }) } };
      }),
    }));
    if (below.length > 0) around.note('Pictures and files in tables, which are below the table now');
    return [{ type: 'table', content: { type: 'tableContent', columnWidths: Array.from({ length: width }, () => undefined), headerRows: 1, rows: made } }, ...below];
  }

  function quote(node: MarkdownNode): Block[] {
    const [first, ...rest] = node.children ?? [];
    const start = first?.type === 'paragraph' && first.children?.[0]?.type === 'text' ? first.children[0].value! : '';
    // GitHub writes "[!NOTE]" for a callout, and other apps put a title behind it.
    const [mark, kind] = /^\[!([\w-]+)\][+-]?[ \t]*\n?/.exec(start) ?? [];
    if (!mark) return [{ type: 'quote', ...lead(node.children ?? []) }];
    const value = start.slice(mark.length);
    const cut = mark.endsWith('\n') ? -1 : value.indexOf('\n');
    const title = cut === -1 ? value : value.slice(0, cut);
    const { icon, title: after } = splitIcon(title);
    const meant = CALLOUT_KINDS[kind.toLowerCase()] ?? 'info';
    const words: MarkdownNode[] = [{ type: 'text', value: (icon ? after : title) + (icon && !after && first.children!.length > 1 ? ' ' : '') }, ...(cut === -1 ? [] : [{ type: 'break' }, { type: 'text', value: value.slice(cut + 1) }]), ...first.children!.slice(1)];
    const found = lead([{ type: 'paragraph', children: words }, ...rest]);
    // An emoji that stands for another kind would change what the callout is.
    const props = icon && calloutLook({ kind: meant, icon }).emoji ? { kind: meant, icon } : { kind: meant };
    return [{ type: 'callout', props, ...found }];
  }

  function one(node: MarkdownNode): Block[] {
    switch (node.type) {
      case 'paragraph': return paragraph(node);
      case 'heading': return textBlock('heading', node.children ?? [], { level: Math.min(Math.max(1, node.depth ?? 1), 6) });
      case 'list': return (node.children ?? []).map((item, index) => ({
        type: typeof item.checked === 'boolean' ? 'checkListItem' : node.ordered ? 'numberedListItem' : 'bulletListItem',
        ...(typeof item.checked === 'boolean' ? { props: { checked: item.checked } } : node.ordered && index === 0 && node.start! > 1 && node.start! < 1e6 ? { props: { start: node.start } } : {}),
        ...lead(item.children ?? []),
      }));
      case 'blockquote': return quote(node);
      case 'code': return node.lang === 'math' ? (node.value?.trim() ? [{ type: 'equation', content: [text(node.value.trim())] }] : []) : [codeBlock(node.lang ?? '', node.value ?? '')];
      case 'thematicBreak': return [{ type: 'divider' }];
      case 'table': return table(node);
      case 'html': return html(node.value ?? '');
      case 'footnoteDefinition': footnotes.set(node.identifier ?? '', node); return [];
    }
    return node.children ? textBlock('paragraph', node.children) : node.value ? [{ type: 'paragraph', content: [text(node.value)] }] : [];
  }
  const blocks = (list: MarkdownNode[]): Block[] => list.flatMap(one);

  const made = blocks(nodes);
  // The list grows while it is read: a footnote can have one of its own.
  for (let at = 0; at < cited.length; at++) {
    const note = footnotes.get(cited[at]);
    const { content, children } = lead(note?.children ?? []);
    if (note) made.push({ type: 'paragraph', content: [text(`[${at + 1}] `), ...(content as Inline[])], ...(children.length > 0 && { children }) });
  }
  return made;
}
