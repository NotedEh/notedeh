import { createExtension } from '@blocknote/core';
import type { HLJSApi } from 'highlight.js';
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { t } from '../i18n.ts';

export const languages: Record<string, { name: string; aliases?: string[] }> = {
  text: { name: t('Plain text'), aliases: ['txt', 'plaintext'] }, bash: { name: 'Shell', aliases: ['sh', 'shell', 'zsh'] }, c: { name: 'C' }, cpp: { name: 'C++', aliases: ['c++'] },
  csharp: { name: 'C#', aliases: ['cs'] }, css: { name: 'CSS' }, diff: { name: 'Diff' }, go: { name: 'Go' }, graphql: { name: 'GraphQL' }, ini: { name: 'INI / TOML', aliases: ['toml'] },
  java: { name: 'Java' }, javascript: { name: 'JavaScript', aliases: ['js', 'jsx'] }, json: { name: 'JSON' }, kotlin: { name: 'Kotlin', aliases: ['kt'] }, lua: { name: 'Lua' },
  makefile: { name: 'Makefile' }, markdown: { name: 'Markdown', aliases: ['md'] }, perl: { name: 'Perl' }, php: { name: 'PHP' }, powershell: { name: 'PowerShell', aliases: ['ps1', 'pwsh'] }, python: { name: 'Python', aliases: ['py'] }, r: { name: 'R' },
  ruby: { name: 'Ruby', aliases: ['rb'] }, rust: { name: 'Rust', aliases: ['rs'] }, scss: { name: 'SCSS' }, sql: { name: 'SQL' }, swift: { name: 'Swift' },
  typescript: { name: 'TypeScript', aliases: ['ts', 'tsx'] }, vbnet: { name: 'VB.NET' }, xml: { name: 'HTML / XML', aliases: ['html', 'svg'] }, yaml: { name: 'YAML', aliases: ['yml'] },
};

type Range = { from: number; to: number; className: string };

/** highlight.js answers with HTML. Reading it back as text positions means none of it is ever put on the page. */
function toRanges(html: string): Range[] {
  const ranges: Range[] = [];
  let position = 0;
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { position += node.nodeValue!.length; return; }
    const from = position;
    node.childNodes.forEach(walk);
    if (node instanceof Element && node.className) ranges.push({ from, to: position, className: node.className });
  };
  new DOMParser().parseFromString(`<pre>${html}</pre>`, 'text/html').querySelector('pre')!.childNodes.forEach(walk);
  return ranges;
}

const key = new PluginKey<DecorationSet>('noteit-highlight');

export const highlightCode = createExtension(() => {
  let hljs: HLJSApi | null = null;
  let loading = false;
  const cache = new Map<string, Range[]>();

  const load = (view: EditorView) => {
    if (loading) return;
    loading = true;
    // PowerShell is not among the common languages.
    Promise.all([import('highlight.js/lib/common'), import('highlight.js/lib/languages/powershell')]).then(([module, powershell]) => {
      hljs = module.default;
      hljs.registerLanguage('powershell', powershell.default);
      if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true));
    }, () => { loading = false; });
  };

  const hasCode = (state: EditorState) => {
    let found = false;
    state.doc.descendants((node) => { found ||= node.type.name === 'codeBlock'; return !found; });
    return found;
  };

  const decorate = (state: EditorState): DecorationSet => {
    if (!hljs) return DecorationSet.empty;
    const decorations: Decoration[] = [];
    state.doc.descendants((node, position) => {
      if (node.type.name !== 'codeBlock') return true;
      const language = String(node.attrs.language);
      // Very long blocks stay plain rather than slowing down typing.
      if (language === 'text' || !hljs!.getLanguage(language) || node.textContent.length > 50_000) return false;
      const cacheKey = `${language}\n${node.textContent}`;
      let ranges = cache.get(cacheKey);
      if (!ranges) {
        ranges = toRanges(hljs!.highlight(node.textContent, { language, ignoreIllegals: true }).value);
        if (cache.size > 200) cache.clear();
        cache.set(cacheKey, ranges);
      }
      for (const range of ranges) decorations.push(Decoration.inline(position + 1 + range.from, position + 1 + range.to, { class: range.className }));
      return false;
    });
    return DecorationSet.create(state.doc, decorations);
  };

  return {
    key: 'noteit-highlight',
    prosemirrorPlugins: [new Plugin<DecorationSet>({
      key,
      state: {
        init: (_config, state) => decorate(state),
        apply: (tr, value, _old, state) => (tr.docChanged || tr.getMeta(key) ? decorate(state) : value),
      },
      props: { decorations: (state) => key.getState(state) },
      view: (view) => {
        if (hasCode(view.state)) load(view);
        return { update: (current, before) => { if (!loading && current.state.doc !== before.doc && hasCode(current.state)) load(current); } };
      },
    })],
  };
});
