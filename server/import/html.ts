// A small reader for HTML that a program wrote, as exports are: every tag that needs closing is closed. Not meant for pages from the web.

export type Element = { tag: string; attrs: Record<string, string>; children: Node[] };
export type Node = Element | string;

const EMPTY = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** Deeper than anyone nests by hand. Below it, elements become siblings, so that no page can exhaust the stack. */
const MAX_DEPTH = 400;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', hellip: '…', mdash: '—', ndash: '–', rarr: '→', copy: '©', times: '×', bull: '•', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };

const decode = (text: string) => (!text.includes('&') ? text : text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{1,8}));/gi, (all, dec?: string, hex?: string, name?: string) => {
  if (name) return ENTITIES[name] ?? all;
  const code = dec ? Number(dec) : parseInt(hex!, 16);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
}));

export function parseHtml(html: string): Element {
  const root: Element = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const addText = (text: string) => { if (text) top().children.push(decode(text).replaceAll('\0', '')); };
  const attribute = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (let at = 0; at < html.length;) {
    const open = html.indexOf('<', at);
    if (open === -1) { addText(html.slice(at)); break; }
    addText(html.slice(at, open));
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      at = end === -1 ? html.length : end + 3;
      continue;
    }
    const name = /^\/?[a-z][a-z0-9-]*/i.exec(html.slice(open + 1, open + 40))?.[0].toLowerCase();
    if (!name) {
      if (html[open + 1] === '!' || html[open + 1] === '?') { at = html.indexOf('>', open) + 1 || html.length; continue; }
      addText('<');
      at = open + 1;
      continue;
    }
    // A ">" inside quotes does not end the tag.
    let end = open + 1 + name.length;
    for (let quote = ''; end < html.length && (quote || html[end] !== '>'); end++) {
      if (quote) { if (html[end] === quote) quote = ''; } else if (html[end] === '"' || html[end] === "'") quote = html[end];
    }
    at = end + 1;
    if (name.startsWith('/')) {
      const index = stack.findLastIndex((element) => element.tag === name.slice(1));
      if (index > 0) stack.length = index;
      continue;
    }
    if (name === 'style' || name === 'script') {
      const close = html.indexOf(`</${name}`, at);
      at = close === -1 ? html.length : html.indexOf('>', close) + 1 || html.length;
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const [, key, double, single, bare] of html.slice(open + 1 + name.length, end).matchAll(attribute)) attrs[key.toLowerCase()] = decode(double ?? single ?? bare ?? '');
    const element: Element = { tag: name, attrs, children: [] };
    top().children.push(element);
    if (!EMPTY.has(name) && html[end - 1] !== '/' && stack.length < MAX_DEPTH) stack.push(element);
  }
  return root;
}

export const isElement = (node: Node | undefined): node is Element => typeof node === 'object';
export const classes = (node: Element) => (node.attrs.class ?? '').split(/\s+/);
export const hasClass = (node: Element, name: string) => classes(node).includes(name);
/** "div.source", "div" or ".source". */
export function matches(node: Element, selector: string): boolean {
  const [tag, name] = selector.split('.');
  return (!tag || node.tag === tag) && (!name || hasClass(node, name));
}

/** Everything inside that fits, in the order of the page. */
export function findAll(node: Element, selector: string): Element[] {
  const found: Element[] = [];
  const walk = (element: Element) => {
    for (const child of element.children) {
      if (!isElement(child)) continue;
      if (matches(child, selector)) found.push(child);
      walk(child);
    }
  };
  walk(node);
  return found;
}

export function find(node: Element | undefined, selector: string): Element | undefined {
  for (const child of node?.children ?? []) {
    if (!isElement(child)) continue;
    const found = matches(child, selector) ? child : find(child, selector);
    if (found) return found;
  }
}

/** The text as it is stored, line breaks included. Formulas count once, as TeX. */
export function textOf(node: Node | undefined): string {
  if (node === undefined) return '';
  if (typeof node === 'string') return node;
  if (node.tag === 'br') return '\n';
  if (hasClass(node, 'katex')) return textOf(find(node, 'annotation'));
  return node.children.map(textOf).join('');
}
