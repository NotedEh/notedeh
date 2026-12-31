import { useEffect, useId, useRef, useState } from 'react';
import { api, type PageSummary } from './api.ts';
import { PageGlyph, SearchIcon } from './icons.tsx';
import { getPages, titleOf } from './pages.ts';
import { navigate } from './router.ts';
import { notifyError } from './ui.tsx';
import { t } from './i18n.ts';

type Result = { id: string; title: string; icon: string; kind: PageSummary['kind']; excerpt: string; parentTitle: string | null };

/** The text with the words that were searched for standing out. */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0) return text;
  const pattern = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return text.split(pattern).map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part));
}

/** What to offer before anything is typed: the pages opened last. */
const RECENT = 'recent-pages';
const readRecent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT) ?? '[]'); } catch { return []; } };
export const rememberPage = (id: string) => localStorage.setItem(RECENT, JSON.stringify([id, ...readRecent().filter((other) => other !== id)].slice(0, 8)));

export function Search({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ query: string; results: Result[] } | null>(null);
  const [active, setActive] = useState(0);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const trimmed = query.trim();
  useEffect(() => {
    if (!trimmed) { setFound(null); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<{ results: Result[] }>('GET', `/api/search?q=${encodeURIComponent(trimmed)}`, undefined, { signal: controller.signal })
        .then(({ results }) => { setFound({ query: trimmed, results }); setActive(0); }, (error) => { if (!controller.signal.aborted) notifyError(error); });
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [trimmed]);
  const recent = readRecent().flatMap((page): Result[] => { const known = getPages().pages.get(page); return known ? [{ id: known.id, title: known.title, icon: known.icon, kind: known.kind, excerpt: '', parentTitle: null }] : []; });
  const results = trimmed ? found?.results ?? [] : recent;
  const words = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const open = (result: Result | undefined) => { if (result) { dialog.current?.close(); navigate(`/page/${result.id}`); } };
  useEffect(() => { list.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [active]);
  return (
    <dialog ref={dialog} className="search" aria-label={t('Search')} onClose={onClose} onClick={(event) => { if (event.target === dialog.current) dialog.current.close(); }}>
      <div className="search-box">
        <SearchIcon size={18} />
        <input autoFocus value={query} placeholder={t('Search pages, rows and text')} aria-label={t('Search')} role="combobox" aria-expanded={results.length > 0} aria-controls={id} aria-activedescendant={results[active] && `${id}-${active}`}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (results.length > 0) setActive((active + (event.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length); }
            // The list may still be the one for what was typed before.
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && (!trimmed || found?.query === trimmed)) { event.preventDefault(); open(results[active]); }
          }} />
      </div>
      {!trimmed && recent.length > 0 && <p className="menu-label">{t('Opened recently')}</p>}
      <ul ref={list} id={id} role="listbox" aria-label={t('Results')}>
        {results.map((result, index) => (
          <li key={result.id} id={`${id}-${index}`} role="option" aria-selected={index === active} onMouseMove={() => setActive(index)} onClick={() => open(result)}>
            <PageGlyph icon={result.icon} kind={result.kind} />
            <div><span className="found-title"><Marked text={titleOf(result)} words={words} />{result.parentTitle && <small>{result.parentTitle}</small>}</span>{result.excerpt && <small><Marked text={result.excerpt} words={words} /></small>}</div>
          </li>
        ))}
      </ul>
      {trimmed && found?.query === trimmed && found.results.length === 0 && <p className="hint">{t('Nothing found for “{trimmed}”.', { trimmed })}</p>}
    </dialog>
  );
}
