import { useEffect, useState } from 'react';
import type * as Y from 'yjs';
import { FRAGMENT } from '../../shared/schema.ts';
import { api, type PageSummary } from './api.ts';
import { PageGlyph } from './icons.tsx';
import { childrenOf, loadPages, refreshPages, titleOf, updatePageLocally, usePages } from './pages.ts';
import { navigate } from './router.ts';
import { notify, notifyError } from './ui.tsx';
import { t } from './i18n.ts';

type Template = Pick<PageSummary, 'id' | 'title' | 'icon'>;

/** Copies a page with everything in it and opens the copy. With `use`, a template becomes a normal page. */
export async function copyPage(id: string, { use = false } = {}): Promise<void> {
  const copy = await api<{ id: string }>('POST', `/api/pages/${id}/copy`, { use });
  await loadPages();
  navigate(`/page/${copy.id}`);
}

export async function setTemplate(id: string, template: boolean): Promise<void> {
  updatePageLocally(id, { template });
  try { await api('PATCH', `/api/pages/${id}`, { template }); } catch (error) { updatePageLocally(id, { template: !template }); throw error; }
}

/** What can be done with a page as a whole, for the menus that hold more than this. */
export function CopyItems({ page, close }: { page: PageSummary; close: () => void }) {
  return (
    <>
      <button type="button" onClick={() => { close(); copyPage(page.id).then(() => notify(t('This is the copy')), notifyError); }}>{t('Duplicate')}</button>
      {page.kind === 'page' && <button type="button" onClick={() => { close(); setTemplate(page.id, !page.template).then(() => notify(page.template ? t('This is a normal page again') : t('New pages can now start from this one')), notifyError); }}>{page.template ? t('Stop using as template') : t('Use as template')}</button>}
    </>
  );
}

/** Whether there is nothing on the page but the empty line that every page starts with. */
const isEmpty = (doc: Y.Doc) => { const text = doc.getXmlFragment(FRAGMENT); return text.length > 0 && text.toString().replace(/<\/?(blockgroup|blockcontainer|paragraph)\b[^>]*>/gi, '') === ''; };

/** On an empty page: what it can start from. Goes away as soon as something is written. */
export function StartFrom({ page, doc }: { page: PageSummary; doc: Y.Doc }) {
  const tree = usePages();
  const [empty, setEmpty] = useState(() => isEmpty(doc));
  const [templates, setTemplates] = useState<Template[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const look = () => setEmpty(isEmpty(doc));
    look();
    doc.on('update', look);
    return () => { doc.off('update', look); };
  }, [doc]);
  const open = empty && !page.template && childrenOf({ parentId: page.id }, tree).length === 0;
  useEffect(() => {
    if (!open) return;
    let current = true;
    api<{ templates: Template[] }>('GET', `/api/templates?for=${page.id}`).then((found) => { if (current) setTemplates(found.templates); }, () => { /* only an offer */ });
    return () => { current = false; };
  }, [open, page.id]);
  if (!open || templates.length === 0) return null;
  const fill = async (template: Template) => {
    setBusy(true);
    try {
      await api('POST', `/api/pages/${page.id}/fill`, { template: template.id });
      await loadPages();
      refreshPages([page.id]);
    } catch (error) { notifyError(error); } finally { setBusy(false); }
  };
  return (
    <section className="start-from" aria-label={t('Start from a template')}>
      <p className="hint">{t('Write something, or start from a template:')}</p>
      <div>{templates.map((template) => <button key={template.id} type="button" className="button" disabled={busy} onClick={() => fill(template)}><PageGlyph icon={template.icon} /> {titleOf(template)}</button>)}</div>
    </section>
  );
}

/** On a template: what it is for. */
export function TemplateNote({ page, isRow }: { page: PageSummary; isRow: boolean }) {
  return (
    <p className="hint template-note">
      {t('This is a template.')} {isRow ? t('New rows of this database can start as a copy of it.') : t('New pages can start as a copy of it, for everyone who can open it.')}{page.level === 'edit' && <> <button type="button" onClick={() => setTemplate(page.id, false).catch(notifyError)}>{t('Stop using as template')}</button></>}</p>
  );
}
