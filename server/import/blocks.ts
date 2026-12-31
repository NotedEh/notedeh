// What every import makes its pages from (docs/block-format.md).

export type Block = { type: string; props?: Record<string, unknown>; content?: unknown; children?: Block[] };
export type Styles = Record<string, string | boolean>;
export type Inline = { type: string; text?: string; styles?: Styles; href?: string; content?: unknown; props?: Record<string, string> };

/** Names that Notion and Outline give the languages of code blocks, where they differ from the ones used here. */
const LANGUAGES: Record<string, string> = {
  'plain text': 'text', shell: 'bash', ps1: 'powershell', pwsh: 'powershell', 'c++': 'cpp', 'c#': 'csharp', html: 'xml', toml: 'ini', 'vb.net': 'vbnet', 'visual basic': 'vbnet', jsx: 'javascript', tsx: 'typescript', docker: 'text', less: 'css', sass: 'scss',
  markup: 'xml', vb: 'vbnet', clike: 'c',
};
const KNOWN = new Set(['text', 'bash', 'c', 'cpp', 'csharp', 'css', 'diff', 'go', 'graphql', 'ini', 'java', 'javascript', 'json', 'kotlin', 'lua', 'makefile', 'markdown', 'perl', 'php', 'powershell', 'python', 'r', 'ruby', 'rust', 'scss', 'sql', 'swift', 'typescript', 'vbnet', 'xml', 'yaml']);
const KINDS: [RegExp, string][] = [[/\.(png|jpe?g|gif|webp|avif|svg)$/i, 'image'], [/\.(mp4|webm|mov|m4v)$/i, 'video'], [/\.(mp3|m4a|ogg|wav|aac|flac)$/i, 'audio'], [/\.pdf$/i, 'pdf']];

/** The language of a code block, or plain text for one that has no colors here. */
export function codeLanguage(name: string): string {
  const known = LANGUAGES[name.toLowerCase()] ?? name.toLowerCase();
  return KNOWN.has(known) ? known : 'text';
}

/** The words that a Mermaid diagram starts with, in version 13. */
const DIAGRAMS = /^(?:graph|flowchart|swimlane|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|quadrantChart|requirement|gitGraph|C4|c4|mindmap|timeline|zenuml|sankey|xychart|block|packet|kanban|architecture|radar|treemap|treeView|venn|ishikawa|wardley|cynefin|usecase|eventmodeling|railroad|agentflow|info|json|yaml)/;

/** Whether Mermaid can take this for a diagram. Settings and comments may come before it. */
export const isDiagram = (code: string): boolean => DIAGRAMS.test(code.trimStart().replace(/^---[^\S\n]*\n[^]*?\n[^\S\n]*---[^\S\n]*(?:\n|$)/, '').replace(/^(?:\s*%%[^\n]*(?:\n|$))+/, '').trimStart());
export const isMermaid = (language: string): boolean => /^mermaid/i.test(language);

/** A block of code, or the drawing that a Mermaid source stands for. */
export function codeBlock(name: string, code: string): Block {
  const content = code ? [{ type: 'text', text: code, styles: {} }] : [];
  return isMermaid(name) && isDiagram(code) ? { type: 'diagram', content } : { type: 'codeBlock', props: { language: codeLanguage(name) }, content };
}

/** The block that shows a file with this name. */
export const kindOfFile = (name: string): string => KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? 'file';
