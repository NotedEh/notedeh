import type { BlockNoteEditorOptions } from '@blocknote/core';
import { readPath } from '../../../shared/address.ts';
import { findPageAt, pageAt } from '../address.ts';
import { navigate } from '../router.ts';

/** The path of an address, if it is that of a page in this NotedEh. */
function ownPage(address: string): string | null {
  const { origin } = window.location;
  if (/\s/.test(address) || !URL.canParse(address, origin)) return null;
  const url = new URL(address, origin);
  return url.origin === origin && readPath(url.pathname) ? url.pathname : null;
}

/** Links to pages of this NotedEh open in the same tab, and others in a new one. A pasted address turns into a mention, so that it shows the title of the page and follows it. */
export const ownLinks: Pick<BlockNoteEditorOptions<any, any, any>, 'links' | 'pasteHandler'> = {
  links: {
    onClick: (event) => {
      const address = (event.target as Element | null)?.closest?.('a')?.getAttribute('href');
      if (!address) return false;
      const path = ownPage(address);
      if (path && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) navigate(path);
      // What others put in a page is not trusted to be an address that is safe to open.
      else if (/^((https?|ftps?|mailto|tel|sms|callto|xmpp):|\/)/i.test(address)) window.open(address, '_blank', 'noopener');
      return true;
    },
  },
  pasteHandler: ({ event, editor, defaultPasteHandler }) => {
    const address = event.clipboardData?.getData('text/plain').trim() ?? '';
    const path = ownPage(address);
    const { selection, schema } = editor.prosemirrorState;
    const { type } = selection.$from.parent;
    // With words selected, the address becomes a link on them. Code keeps what was pasted.
    if (!path || !selection.empty || !type.inlineContent || !schema.nodes.pageMention || !type.contentMatch.matchType(schema.nodes.pageMention)) return defaultPasteHandler();
    const insert = (id: string | null) => editor.insertInlineContent([id ? { type: 'pageMention', props: { pageId: id } } : { type: 'link', href: address, content: address }, ' '] as never, { updateSelection: true });
    const known = pageAt(path);
    if (known) insert(known);
    else void findPageAt(path).catch(() => null).then(insert);
    return true;
  },
};

// They look like mentions, with the picture of a page. The full address is only known here, so its rule cannot be in styles.css.
const picture = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>')}")`;
const mine = (rest: string) => ['', window.location.origin].map((origin) => `.page .bn-editor a[data-inline-content-type="link"][href^="${origin}/page/"]${rest}`).join(', ');
const sheet = document.createElement('style');
sheet.textContent = `${mine('')} { color: var(--ink); background: var(--side); box-shadow: 0 0 0 1px var(--line); border-radius: 4px; padding: 0 5px 0 3px; font-weight: 500; text-decoration: none; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
${mine(':hover')} { background: var(--hover); }
${mine('::before')} { content: ""; display: inline-block; width: 15px; height: 15px; margin-right: 3px; vertical-align: -.15em; background: var(--soft); mask: ${picture} center / contain no-repeat; -webkit-mask: ${picture} center / contain no-repeat; }`;
document.head.append(sheet);
