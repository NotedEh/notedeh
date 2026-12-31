// Reads Markdown on a thread of its own (markdown-reader.ts), because some text takes the parser minutes, and no import may hold up everyone else.
import { parentPort } from 'node:worker_threads';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { MATH, type MarkdownNode } from './markdown-reader.ts';

type Parsed = { type: string; children?: Parsed[]; [key: string]: unknown };

/** Deeper than anyone nests by hand. What is below keeps its words. */
const MAX_DEPTH = 60;

const FENCE = /^[ \t>]*(?:[-*+] +|\d+[.)] +)?(`{3,}|~{3,})/;

/** Markdown has no equations of its own, so they are put into something it does have. */
export function wrapMath(source: string): string {
  let fence = '';
  let equation = false;
  const lines = source.split('\n');
  let signs = lines.filter((line) => /^[ \t>]*\$\$[ \t]*$/.test(line)).length;
  return lines.map((line) => {
    const mark = FENCE.exec(line)?.[1];
    if (mark && !equation) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length && line.trim().endsWith(mark)) fence = '';
      return line;
    }
    if (fence) return line;
    const block = /^([ \t>]*)\$\$[ \t]*$/.exec(line);
    // Without a second one, it is only two signs.
    if (block && (equation || --signs > 0)) { if (equation) signs--; equation = !equation; return `${block[1]}\`\`\`${equation ? 'math' : ''}`; }
    if (equation || !line.includes('$')) return line;
    const whole = /^([ \t>]*)\$\$([^$]+)\$\$[ \t]*$/.exec(line);
    if (whole) return `${whole[1]}\`\`\`math\n${whole[1]}${whole[2].trim()}\n${whole[1]}\`\`\``;
    // Code is left alone. "$5 and $10" is money: there is a space in front of the second sign, or a number behind it.
    return line.split(/(`+[^`]*`+)/).map((part, index) => (index % 2 ? part : part.replace(/(?<![\\$\w])\$(?=[^\s$])([^$`]{0,500}[^\s$`\\])\$(?![\w$])/g, (_all, tex: string) => `\`${MATH}${tex}\``))).join('');
  }).join('\n');
}
const unwrap = (text: string) => (text.includes(MATH) ? text.replace(new RegExp(`\`${MATH}([^\`]*)\``, 'g'), '$$$1$$') : text);

const wordsOf = (node: Parsed): string => {
  let out = '';
  const waiting = [node];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    if (typeof next.value === 'string') out += (out && !/\s$/.test(out) && next.type === 'text' ? ' ' : '') + unwrap(next.value);
    for (let at = (next.children?.length ?? 0) - 1; at >= 0; at--) waiting.push(next.children![at]);
  }
  return out;
};

const PART = 20_000;
/** The time a text takes grows with the square of its length, so a long one is read in parts. Each starts with a line that ends whatever came before it. */
export function cut(source: string): string[] {
  // An address can be given far from where it is used, and some HTML goes on past an empty line.
  if (source.length < PART * 2 || /^ {0,3}(\[[^\]\n]{1,1000}\]:|<(!|\?|pre|script|style|textarea))/im.test(source)) return [source];
  const parts: string[] = [];
  let fence = '';
  let from = 0;
  let empty = false;
  for (let at = 0; at < source.length;) {
    const end = source.indexOf('\n', at) + 1 || source.length;
    if (empty && !fence && at - from > PART && /[\p{L}#]/u.test(source[at])) { parts.push(source.slice(from, at)); from = at; }
    const line = source.slice(at, end);
    const mark = FENCE.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim().endsWith(mark)) fence = '';
    empty = !line.trim();
    at = end;
  }
  return [...parts, source.slice(from)];
}

export function readMarkdown(source: string): MarkdownNode[] {
  const parsed = cut(wrapMath(source.replaceAll(MATH, ''))).flatMap((part) => (fromMarkdown(part, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as unknown as Parsed).children!);
  const addresses = new Map<string, Parsed>();
  const look = (nodes: Parsed[], depth: number) => { for (const node of nodes) { if (node.type === 'definition' && !addresses.has(String(node.identifier))) addresses.set(String(node.identifier), node); if (node.children && depth < MAX_DEPTH) look(node.children, depth + 1); } };
  look(parsed, 0);

  const copy = (node: Parsed, depth: number): MarkdownNode[] => {
    if (node.type === 'definition') return [];
    if (depth >= MAX_DEPTH && node.children) return [{ type: 'text', value: wordsOf(node) }];
    const out: MarkdownNode = { type: node.type.replace(/^(link|image)Reference$/, '$1') };
    const address = out.type !== node.type ? addresses.get(String(node.identifier)) : undefined;
    for (const key of ['value', 'url', 'alt', 'lang', 'identifier'] as const) if (typeof node[key] === 'string') out[key] = unwrap(node[key]);
    if (address) out.url = unwrap(String(address.url));
    if (node.type === 'inlineCode' && String(node.value).startsWith(MATH)) { out.type = 'math'; out.value = String(node.value).slice(1); }
    for (const key of ['depth', 'start'] as const) if (typeof node[key] === 'number') out[key] = node[key];
    if (typeof node.checked === 'boolean') out.checked = node.checked;
    if (node.ordered === true) out.ordered = true;
    if (Array.isArray(node.align)) out.align = node.align as MarkdownNode['align'];
    if (node.children) out.children = node.children.flatMap((child) => copy(child, depth + 1));
    return [out];
  };
  return parsed.flatMap((node) => copy(node, 0));
}

parentPort?.on('message', (source: string) => {
  let found: MarkdownNode[] | null = null;
  // Text that nests far too deep exhausts the stack.
  try { found = readMarkdown(source); } catch { /* told by null */ }
  parentPort!.postMessage(found);
});
