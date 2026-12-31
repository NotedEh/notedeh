// Checks the languages: node scripts/texts.ts [language]
//
// Collects every text of the app from the code and compares it with the lists in shared/i18n. With a language, it prints
// what that list does not have yet, ready to be filled in. Tests run the same check (test/texts.test.ts).
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseSync } from 'vite';
import { isLanguage, type Texts } from '../shared/i18n.ts';

const root = path.join(import.meta.dirname, '..');
type Node = { type: string; start: number; [key: string]: unknown };
export type Text = { /** For texts with a number in them, the one for 1. */ one?: string; at: string };
/** Functions that take a text to show, and where in the list of what they are given. */
const SHOWN: Record<string, number> = { t: 0, rich: 0, say: 0, HttpError: 1, MailError: 0, ChatError: 0, refuse: 0, text: 1, uuid: 1, note: 0, requirePermission: 3 };
/** What people see or hear, when it is written straight into the page. */
const ATTRIBUTES = /^(aria-label|title|placeholder|alt|label|hint|message|action|intro)$/;

const files = async (folder: string): Promise<string[]> => (await readdir(path.join(root, folder), { recursive: true })).filter((name) => /\.tsx?$/.test(name)).map((name) => path.join(folder, name));

/** The texts that an argument can be: `'a'`, or `x ? 'a' : 'b'`. */
function stringsIn(node: Node | undefined): string[] {
  if (!node) return [];
  if (node.type === 'Literal') return typeof node.value === 'string' ? [node.value] : [];
  if (node.type === 'ConditionalExpression') return [...stringsIn(node.consequent as Node), ...stringsIn(node.alternate as Node)];
  if (node.type === 'LogicalExpression') return [...stringsIn(node.left as Node), ...stringsIn(node.right as Node)];
  return [];
}

/** Every text in the code, and words that were written without a way to translate them. */
export async function collect(): Promise<{ texts: Map<string, Text>; bare: string[] }> {
  const texts = new Map<string, Text>();
  const bare: string[] = [];
  for (const file of (await Promise.all(['web/src', 'server', 'shared'].map(files))).flat()) {
    if (file.startsWith('shared/i18n')) continue;
    const code = await readFile(path.join(root, file), 'utf8');
    const at = (node: Node) => `${file}:${code.slice(0, node.start).split('\n').length}`;
    const add = (text: string, node: Node, one?: string) => { if (/\p{L}/u.test(text) && !texts.get(text)?.one) texts.set(text, { at: at(node), ...(one !== undefined && { one }) }); };
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) { value.forEach(visit); return; }
      if (typeof value !== 'object' || value === null || !('type' in value)) return;
      const node = value as Node;
      if (node.type === 'CallExpression' || node.type === 'NewExpression') {
        const callee = node.callee as Node;
        const method = callee.type === 'MemberExpression';
        const name = String((method ? (callee.property as Node) : callee).name);
        const given = node.arguments as Node[];
        if (name === 'tn' || name === 'richN') for (const text of stringsIn(given[2])) add(text, node, stringsIn(given[1])[0]);
        // A list of notes about an import has an ordinary name for adding to it.
        else if (name === 'add' && (callee.object as Node | undefined)?.type !== undefined && code.slice(callee.start, given[0]?.start).includes('notes.add(')) stringsIn(given[0]).forEach((text) => add(text, node));
        // Only functions, not a method such as the `say` of a mail server.
        else if (Object.hasOwn(SHOWN, name) && (!method || name === 't' || name === 'note') && !(name === 'refuse' && !file.includes('link-preview'))) stringsIn(given[SHOWN[name]]).forEach((text) => add(text, node));
      }
      // { text: 'Name' } inside of what goes into another text.
      if (node.type === 'Property' && (node.key as Node).name === 'values') (function inside(one: unknown): void {
        if (Array.isArray(one)) one.forEach(inside);
        else if (typeof one === 'object' && one !== null) { const part = one as Node; if (part.type === 'Property' && (part.key as Node).name === 'text') stringsIn(part.value as Node).forEach((text) => add(text, part)); else Object.values(part).forEach(inside); }
      })(node.value);
      if (node.type === 'JSXText' && /\p{L}{2}/u.test(String(node.value))) bare.push(`${at(node)} ${String(node.value).trim()}`);
      if (node.type === 'JSXAttribute' && ATTRIBUTES.test(String((node.name as Node).name))) {
        const given = node.value as Node | null;
        for (const text of stringsIn(given?.type === 'JSXExpressionContainer' ? given.expression as Node : given ?? undefined)) if (/\p{L}{2}/u.test(text)) bare.push(`${at(node)} ${text}`);
      }
      for (const [key, child] of Object.entries(node)) if (key !== 'type' && typeof child === 'object') visit(child);
    };
    visit(parseSync(file, code).program);
  }
  return { texts, bare };
}

const partsOf = (text: string) => [...text.matchAll(/\{\w+\}|<\/?\w+>/g)].map(([part]) => part).sort().join(' ');

/** What is wrong with the list of a language. The other Englishes only hold what differs. */
export function problems(language: string, list: Texts, texts: Map<string, Text>): { missing: string[]; wrong: string[] } {
  const missing = language.startsWith('en-') ? [] : [...texts.keys()].filter((text) => !Object.hasOwn(list, text));
  const wrong = Object.entries(list).flatMap(([text, said]) => {
    const known = texts.get(text);
    if (!known) return [`not used any more: ${text}`];
    if ((known.one !== undefined) !== Array.isArray(said)) return [`needs ${known.one !== undefined ? 'one text for 1 and one for more' : 'a single text'}: ${text}`];
    const [one, other] = Array.isArray(said) ? said : [null, said];
    // The text for one may leave the number out, and may have it where English does not.
    const loose = (words: string) => partsOf(words).replace('{count}', '').trim().replace(/ {2,}/g, ' ');
    if (partsOf(other) !== partsOf(text) || (one !== null && loose(one) !== loose(known.one!))) return [`has other {parts} than the English: ${text}`];
    return [];
  });
  return { missing, wrong };
}

if (import.meta.main) {
  const { texts, bare } = await collect();
  const wanted = process.argv[2];
  if (wanted && !isLanguage(wanted)) throw new Error(`Not a language of the app: ${wanted}`);
  for (const file of (await readdir(path.join(root, 'shared/i18n'))).filter((name) => !wanted || name === `${wanted}.ts`)) {
    const { default: list } = await import(path.join(root, 'shared/i18n', file)) as { default: Texts };
    const { missing, wrong } = problems(file.slice(0, -3), list, texts);
    if (wanted) for (const text of missing) { const { one } = texts.get(text)!; console.log(`  ${JSON.stringify(text)}: ${one === undefined ? "''" : `['', ''], // 1: ${JSON.stringify(one)}`}${one === undefined ? ',' : ''}`); }
    console.error(`${file}: ${missing.length} missing${wrong.map((line) => `\n  ${line}`).join('')}`);
    if (missing.length + wrong.length > 0) process.exitCode = 1;
  }
  console.error(`${texts.size} texts${bare.map((line) => `\n  cannot be translated: ${line}`).join('')}`);
  if (bare.length > 0) process.exitCode = 1;
}
