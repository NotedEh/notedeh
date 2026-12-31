import { useCallback, useEffect, useState } from 'react';
import { api, type TrashedPage } from './api.ts';
import { PageGlyph } from './icons.tsx';
import { loadPages, titleOf } from './pages.ts';
import { linkTo } from './router.ts';
import { Confirm, notify, notifyError } from './ui.tsx';
import { language, t, tn } from './i18n.ts';

export const formatDate = (value: string) => new Date(value).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' });
export const dayOnly = (value: string) => new Date(value).toLocaleDateString(language(), { dateStyle: 'long' });

export function Trash() {
  const [pages, setPages] = useState<TrashedPage[] | null>(null);
  const [deleting, setDeleting] = useState<TrashedPage | null>(null);
  const load = useCallback(() => api<{ pages: TrashedPage[] }>('GET', '/api/trash').then((data) => setPages(data.pages)), []);
  useEffect(() => { load().catch(notifyError); }, [load]);
  /** Goes on by itself, and says how it went. */
  const erase = async (page: TrashedPage) => {
    setPages((now) => now && now.filter((one) => one.id !== page.id));
    try {
      await api('DELETE', `/api/trash/${page.id}`);
      notify(t('Deleted “{title}” for good', { title: titleOf(page) }));
    } catch (error) { notifyError(error); }
    await load().catch(notifyError);
  };
  if (!pages) return null;
  return (
    <main className="panel">
      <h1>{t('Trash')}</h1>
      <p className="hint">{t('Pages stay here until someone restores them or deletes them for good.')}</p>
      {pages.length === 0 ? <p>{t('The trash is empty.')}</p> : (
        <ul className="list">
          {pages.map((page) => (
            <li key={page.id}>
              <PageGlyph icon={page.icon} />
              <div><a {...linkTo(`/page/${page.id}`)}>{titleOf(page)}</a><small>{formatDate(page.trashedAt)}{page.subpages > 0 && `, ${tn(page.subpages, 'with 1 page inside', 'with {count} pages inside')}`}</small></div>
              <button type="button" className="button" onClick={() => api('POST', `/api/trash/${page.id}/restore`).then(() => { notify(t('Restored “{title}”', { title: titleOf(page) })); return Promise.all([load(), loadPages()]); }).catch(notifyError)}>{t('Restore')}</button>
              <button type="button" className="button danger" onClick={() => setDeleting(page)}>{t('Delete')}</button>
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <Confirm title={t('Delete “{title}” for good?', { title: titleOf(deleting) })} action={t('Delete for good')} onClose={() => setDeleting(null)}
          onConfirm={async () => { void erase(deleting); }}>
          {deleting.subpages === 0 ? t('This removes the page, along with files used nowhere else.') : tn(deleting.subpages, 'This removes the page and the page inside it, along with files used nowhere else.', 'This removes the page and the {count} pages inside it, along with files used nowhere else.')} {t('It cannot be undone.')}
        </Confirm>
      )}
    </main>
  );
}
