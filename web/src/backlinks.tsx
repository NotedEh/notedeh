import { useEffect, useState } from 'react';
import { api, type FoundPage, type PageSummary } from './api.ts';
import { PageGlyph } from './icons.tsx';
import { titleOf } from './pages.ts';
import { linkTo } from './router.ts';
import { Popover } from './ui.tsx';
import { t, tn } from './i18n.ts';

/** Which pages lead to this one. Asked for when the page opens; nothing is shown when there are none. */
export function Backlinks({ pageId }: { pageId: string }) {
  const [pages, setPages] = useState<(FoundPage & Pick<PageSummary, 'kind'>)[]>([]);
  useEffect(() => {
    let current = true;
    api<{ pages: typeof pages }>('GET', `/api/pages/${pageId}/backlinks`).then((found) => { if (current) setPages(found.pages); }, () => { /* the page itself says what is wrong */ });
    return () => { current = false; };
  }, [pageId]);
  if (pages.length === 0) return null;
  return (
    <div className="backlinks">
      <Popover label={t('Linked from')} trigger={<button type="button">{t('Linked from')} {tn(pages.length, '1 page', '{count} pages')}</button>}>
        {(close) => (
          <div className="menu">
            {pages.map((page) => (
              <a key={page.id} {...linkTo(`/page/${page.id}`, close)}><PageGlyph icon={page.icon} kind={page.kind} /><span>{titleOf(page)}</span>{page.parentTitle && <small>{page.parentTitle}</small>}</a>
            ))}
          </div>
        )}
      </Popover>
    </div>
  );
}
