import { useCallback, useEffect, useState } from 'react';
import { api, type RowChange, type Version } from './api.ts';
import { ReadOnlyContent } from './editor/editor.tsx';
import { CloseIcon } from './icons.tsx';
import { formatDate } from './trash.tsx';
import { Confirm, notify, notifyError } from './ui.tsx';
import { t } from './i18n.ts';

/** What was in the columns of a row before each change. */
function ColumnChanges({ pageId, canRestore }: { pageId: string; canRestore: boolean }) {
  const [changes, setChanges] = useState<RowChange[] | null>(null);
  const load = useCallback(() => api<{ changes: RowChange[] }>('GET', `/api/rows/${pageId}/changes`).then((data) => setChanges(data.changes)), [pageId]);
  useEffect(() => { load().catch(notifyError); }, [load]);
  const undo = (change: RowChange) => { api('POST', `/api/changes/${change.id}/undo`).then(() => { notify(t('“{name}” is back to {before}', { name: change.name, before: change.before || t('empty') })); return load(); }).catch(notifyError); };
  if (!changes) return null;
  if (changes.length === 0) return <p className="hint changes">{t('Nothing here yet. Changes to the columns of this row show up here.')}</p>;
  const value = (text: string) => (text ? <span className="plain">{text}</span> : <span className="untitled">{t('Empty')}</span>);
  return (
    <ul className="list changes">
      {changes.map((change) => (
        <li key={change.id}>
          <div>
            <strong>{change.name}</strong>
            <p><s>{value(change.before)}</s> <span aria-label={t('changed to')}>→</span> {value(change.after)}</p>
            <small>{formatDate(change.at)}{change.author && `, ${change.author}`}</small>
          </div>
          {canRestore && change.canUndo && <button type="button" className="button small" aria-label={t('Set {name} back to {before}', { name: change.name, before: change.before || t('empty') })} onClick={() => undo(change)}>{t('Set back')}</button>}
        </li>
      ))}
    </ul>
  );
}

export function History({ pageId, title, isRow, canRestore, onClose }: { pageId: string; title: string; isRow: boolean; canRestore: boolean; onClose: () => void }) {
  const [showing, setShowing] = useState<'columns' | 'text'>(isRow ? 'columns' : 'text');
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selected, setSelected] = useState<Version | null>(null);
  const [content, setContent] = useState<{ id: string; blocks: unknown[] } | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    api<{ versions: Version[] }>('GET', `/api/pages/${pageId}/versions`).then(({ versions: list }) => { setVersions(list); setSelected(list[0] ?? null); }, notifyError);
  }, [pageId]);
  useEffect(() => {
    if (!selected) return;
    let current = true;
    api<{ content: unknown[] }>('GET', `/api/pages/${pageId}/versions/${selected.id}`).then((data) => { if (current) setContent({ id: selected.id, blocks: data.content }); }, notifyError);
    return () => { current = false; };
  }, [pageId, selected]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="history">
      <aside>
        <header><h2>{t('History')}</h2><button type="button" className="icon-button" aria-label={t('Close history')} autoFocus onClick={onClose}><CloseIcon /></button></header>
        {isRow && (
          <div className="row" role="group" aria-label={t('Show')}>
            {(['columns', 'text'] as const).map((part) => <button key={part} type="button" className="button small" aria-pressed={showing === part} onClick={() => setShowing(part)}>{part === 'columns' ? t('Columns') : t('Page text')}</button>)}
          </div>
        )}
        {showing === 'text' && <>
        {versions?.length === 0 && <p className="hint">{t('Nothing here yet. Versions are kept as people edit.')}</p>}
        <ol>
          {versions?.map((version, index) => (
            <li key={version.id}>
              <button type="button" aria-current={version === selected || undefined} onClick={() => setSelected(version)}>
                {formatDate(version.savedAt)}<small>{index === 0 ? t('Latest') : ''}{index === 0 && version.authors.length > 0 && ', '}{version.authors.join(', ')}{version.offline && ` ${t('(written offline)')}`}</small>
              </button>
            </li>
          ))}
        </ol>
        {canRestore && selected && versions && selected !== versions[0] && <button type="button" className="button primary" onClick={() => setAsking(true)}>{t('Restore this version')}</button>}
        </>}
      </aside>
      <main className="page">
        <div className="page-head"><h1 className="page-title">{title || t('Untitled')}</h1></div>
        {showing === 'columns' && <ColumnChanges pageId={pageId} canRestore={canRestore} />}
        {showing === 'text' && content && <ReadOnlyContent key={content.id} content={content.blocks} />}
      </main>
      {asking && selected && (
        <Confirm title={t('Restore this version?')} action={t('Restore')} onClose={() => setAsking(false)}
          onConfirm={async () => { await api('POST', `/api/pages/${pageId}/versions/${selected.id}/restore`); notify(t('Version restored')); onClose(); }}>
          {t('The page changes back to how it was on {savedAt}, for everyone. What is there now stays in the history.', { savedAt: formatDate(selected.savedAt) })}
        </Confirm>
      )}
    </div>
  );
}
