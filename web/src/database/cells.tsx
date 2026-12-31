import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { OPTION_COLORS, TITLE, type Column, type Option, type Row, type StoredFile, type Value } from '../../../shared/database.ts';
import { api, type FoundPage } from '../api.ts';
import { describeDate, suggestDates } from '../dates.ts';
import { CheckIcon, CloseIcon, DotsIcon, PageGlyph, PlusIcon } from '../icons.tsx';
import { colorOf } from '../live.ts';
import { titleOf, useMembers } from '../pages.ts';
import { Outside } from '../person.tsx';
import { linkTo } from '../router.ts';
import { Anchored, Confirm, notifyError } from '../ui.tsx';
import type { DatabaseStore } from './store.ts';
import { useFileUrl } from '../vault/vault.ts';
import { language, t } from '../i18n.ts';

export function FilePicture({ file, className }: { file: StoredFile; className?: string }) {
  const url = useFileUrl(file.url);
  return url ? <img className={className} src={url} alt={file.name} loading="lazy" /> : null;
}

export const Chip = ({ option }: { option: Option }) => <span className="chip" data-color={option.color}>{option.name}</span>;

export const isImage = (file: StoredFile) => /\.(png|jpe?g|gif|webp|avif)$/i.test(file.name);

/** Only addresses that open a page or a mail program become links, never "javascript:" and the like. */
export function linkAddress(value: string): string | null {
  if (/^(https?:\/\/|mailto:|tel:)\S+$/i.test(value)) return value;
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(value)) return `mailto:${value}`;
  return /^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/.test(value) ? `https://${value}` : null;
}

/** Shows what a cell holds. Links inside it work, so a click on them must not start editing. */
export function CellValue({ column, value, store, links = true }: { column: Column; value: Value | undefined; store: DatabaseStore; links?: boolean }): ReactNode {
  const people = useMembers();
  const stop = { onClick: (event: { stopPropagation: () => void }) => event.stopPropagation() };
  if (column.type === 'checkbox') return <span className="check" data-on={value === true || undefined}>{value === true && <CheckIcon size={13} />}</span>;
  if (value === undefined) return null;
  switch (column.type) {
    case 'select': case 'multiselect': {
      const ids = Array.isArray(value) ? value : [value];
      return column.options.filter((option) => (ids as string[]).includes(option.id)).map((option) => <Chip key={option.id} option={option} />);
    }
    case 'date': return <time dateTime={String(value)}>{describeDate(String(value))}</time>;
    case 'number': return <span className="number">{(value as number).toLocaleString(language(), { maximumFractionDigits: 10 })}</span>;
    case 'person': return (value as string[]).map((id) => {
      const name = people.find((person) => person.id === id)?.name ?? t('Someone');
      return <span key={id} className="person"><span className="avatar" style={{ background: colorOf(id) }}>{name[0]}</span>{name}<Outside id={id} /></span>;
    });
    case 'reference': return (value as string[]).map((id) => {
      const page = store.data?.related[id];
      const inner = <><PageGlyph icon={page?.icon ?? ''} />{titleOf(page ?? { title: '' })}</>;
      return links ? <a key={id} className="reference" {...linkTo(`/page/${id}`, stop.onClick)}>{inner}</a> : <span key={id} className="reference">{inner}</span>;
    });
    case 'link': {
      const address = linkAddress(String(value));
      return address && links ? <a className="url" href={address} target="_blank" rel="noreferrer" {...stop}>{String(value)}</a> : <span className="plain">{String(value)}</span>;
    }
    case 'file': return (value as StoredFile[]).map((file) => {
      const inner = isImage(file) ? <FilePicture file={file} /> : file.name;
      return links ? <a key={file.url} className="attachment" href={file.url} target="_blank" rel="noreferrer" title={file.name} {...stop}>{inner}</a> : <span key={file.url} className="attachment">{inner}</span>;
    });
    default: return <span className="plain">{String(value)}</span>;
  }
}

// --- Editors ---

type Choice = { id: string; label: ReactNode; text: string; on: boolean; extra?: ReactNode };

/** A search box above a list of things to pick. */
function Picker({ choices, placeholder, onPick, onQuery, create }: {
  choices: Choice[]; placeholder: string; onPick: (id: string) => void; onQuery?: (query: string) => void; create?: { label: (query: string) => string; run: (query: string) => void };
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const words = query.trim().toLowerCase();
  const shown = onQuery ? choices : choices.filter((choice) => choice.text.toLowerCase().includes(words));
  const canCreate = create && words !== '' && !choices.some((choice) => choice.text.toLowerCase() === words);
  const count = shown.length + (canCreate ? 1 : 0);
  const pick = (index: number) => {
    if (index < shown.length) onPick(shown[index].id);
    else if (canCreate) create.run(query.trim());
    else return;
    setQuery('');
    onQuery?.('');
    setActive(0);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setActive((active + (event.key === 'ArrowDown' ? 1 : count - 1)) % Math.max(1, count));
    else if (event.key === 'Enter' && !event.nativeEvent.isComposing) pick(active);
    else return;
    event.preventDefault();
  };
  return (
    <div className="picker">
      <input autoFocus value={query} placeholder={placeholder} aria-label={placeholder} onKeyDown={onKey} onChange={(event) => { setQuery(event.target.value); setActive(0); onQuery?.(event.target.value); }} />
      {/* Clicking a choice leaves the cursor in the search box, ready for the next one. */}
      <div className="menu" onMouseDown={(event) => event.preventDefault()}>
        {shown.map((choice, index) => (
          <div key={choice.id} className="choice" data-active={index === active || undefined}>
            <button type="button" aria-pressed={choice.on} onClick={() => pick(index)}><span className="grow">{choice.label}</span>{choice.on && <CheckIcon size={14} />}</button>{choice.extra}
          </div>
        ))}
        {canCreate && <div className="choice" data-active={active === shown.length || undefined}><button type="button" onClick={() => pick(shown.length)}><PlusIcon size={14} /> {create.label(query.trim())}</button></div>}
        {count === 0 && <p className="hint">{t('Nothing found.')}</p>}
      </div>
    </div>
  );
}

function OptionSettings({ column, option, store, onBack }: { column: Column; option: Option; store: DatabaseStore; onBack: () => void }) {
  const [name, setName] = useState(option.name);
  const [deleting, setDeleting] = useState(false);
  const save = (change: Partial<Option>) => { void store.changeColumn(column.id, { option: { ...option, ...change } }); };
  return (
    <div className="picker">
      <input autoFocus value={name} aria-label={t('Option name')} maxLength={100} onChange={(event) => setName(event.target.value)}
        onBlur={() => { if (name.trim() && name.trim() !== option.name) save({ name: name.trim() }); }} onKeyDown={(event) => { if (event.key === 'Enter') { event.currentTarget.blur(); onBack(); } }} />
      <div className="swatches">{OPTION_COLORS.map((color) => <button key={color} type="button" className="chip" data-color={color} aria-label={color} aria-pressed={color === option.color} onClick={() => save({ color })}>{color === option.color ? <CheckIcon size={12} /> : ''}</button>)}</div>
      <div className="menu">
        <button type="button" onClick={onBack}>{t('Back')}</button>
        <button type="button" className="danger" onClick={() => setDeleting(true)}>{t('Delete option')}</button>
      </div>
      {deleting && (
        <Confirm title={t('Delete “{name}”?', { name: option.name })} action={t('Delete')} onClose={() => setDeleting(false)} onConfirm={async () => { await store.changeColumn(column.id, { removeOption: option.id }); onBack(); }}>
          {t('It is removed from every row that has it. The history of each row still shows it, but the option cannot be brought back.')}
        </Confirm>
      )}
    </div>
  );
}

type EditorProps = { column: Column; row: Row; store: DatabaseStore; onDone: () => void };

function OptionEditor({ column, row, store, onDone }: EditorProps) {
  const [settings, setSettings] = useState<string | null>(null);
  const many = column.type === 'multiselect';
  const value = row.values[column.id];
  const current = (many ? value ?? [] : value ? [value] : []) as string[];
  const toggle = (id: string) => {
    if (many) store.setValue(row.id, column.id, current.includes(id) ? current.filter((other) => other !== id) : [...current, id]);
    else { store.setValue(row.id, column.id, current.includes(id) ? null : id); onDone(); }
  };
  const editing = column.options.find((option) => option.id === settings);
  if (editing) return <OptionSettings column={column} option={editing} store={store} onBack={() => setSettings(null)} />;
  return (
    <Picker placeholder={t('Find or add an option')} onPick={toggle}
      create={store.data?.level === 'edit' ? { label: (query) => t('Add “{query}”', { query }), run: (query) => { void store.addOption(column, query).then((option) => { if (option && !current.includes(option.id)) toggle(option.id); }); } } : undefined}
      choices={column.options.map((option) => ({
        id: option.id, text: option.name, label: <Chip option={option} />, on: current.includes(option.id),
        extra: store.data?.level === 'edit' && <button type="button" className="icon-button" aria-label={t('Change {name}', { name: option.name })} onClick={() => setSettings(option.id)}><DotsIcon size={14} /></button>,
      }))} />
  );
}

function PersonEditor({ column, row, store }: EditorProps) {
  const people = useMembers();
  const current = (row.values[column.id] ?? []) as string[];
  return (
    <Picker placeholder={t('Find a person')} onPick={(id) => store.setValue(row.id, column.id, current.includes(id) ? current.filter((other) => other !== id) : [...current, id])}
      choices={people.filter((person) => !person.disabled || current.includes(person.id)).map((person) => ({
        id: person.id, text: person.name, on: current.includes(person.id), label: <span className="person"><span className="avatar" style={{ background: colorOf(person.id) }}>{person.name[0]}</span>{person.name}<Outside id={person.id} /></span>,
      }))} />
  );
}

function ReferenceEditor({ column, row, store }: EditorProps) {
  const [found, setFound] = useState<FoundPage[] | null>(null);
  const [query, setQuery] = useState('');
  const current = (row.values[column.id] ?? []) as string[];
  const related = store.data?.related ?? {};
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      api<{ pages: FoundPage[] }>('GET', `/api/find?in=${column.targetId}&q=${encodeURIComponent(query)}`).then(({ pages }) => { if (active) setFound(pages); }, notifyError);
    }, query ? 150 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [query, column.targetId]);
  const set = (ids: string[], page?: { id: string; title: string; icon: string }) => store.setValue(row.id, column.id, ids, page && { [page.id]: { title: page.title, icon: page.icon } });
  const linked = query ? [] : current.map((id) => ({ id, title: related[id]?.title ?? '', icon: related[id]?.icon ?? '' }));
  const pages = [...linked, ...(found ?? []).filter((page) => query || !current.includes(page.id))];
  return (
    <Picker placeholder={t('Find a page to link')} onQuery={setQuery}
      onPick={(id) => { if (current.includes(id)) set(current.filter((other) => other !== id)); else set([...current, id], pages.find((page) => page.id === id)); }}
      create={{
        label: (title) => t('Add “{title}”', { title }),
        run: (title) => { api<{ row: Row }>('POST', `/api/databases/${column.targetId}/rows`, { title }).then(({ row: added }) => set([...current, added.id], added), notifyError); },
      }}
      choices={pages.map((page) => ({ id: page.id, text: titleOf(page), on: current.includes(page.id), label: <span className="reference"><PageGlyph icon={page.icon} />{titleOf(page)}</span> }))} />
  );
}

function DateEditor({ column, row, store, onDone }: EditorProps) {
  const value = row.values[column.id] as string | undefined;
  const [words, setWords] = useState('');
  const suggestions = suggestDates(words);
  const set = (date: string | null) => { store.setValue(row.id, column.id, date); onDone(); };
  return (
    <div className="picker">
      <input autoFocus value={words} placeholder={t('Friday, Jan 5…')} aria-label={t('Type a date')} onChange={(event) => setWords(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && suggestions[0]) set(suggestions[0].date); }} />
      <div className="menu">{suggestions.map(({ label, date }) => <button key={label} type="button" onClick={() => set(date)}>{label}</button>)}</div>
      <input type="date" aria-label={t('Date')} value={value ?? ''} onChange={(event) => { if (event.target.value) store.setValue(row.id, column.id, event.target.value); }} />
      {value && <div className="menu"><button type="button" onClick={() => set(null)}>{t('Clear')}</button></div>}
    </div>
  );
}

function FileEditor({ column, row, store }: EditorProps) {
  const files = (row.values[column.id] ?? []) as StoredFile[];
  const [busy, setBusy] = useState(false);
  const upload = async (list: FileList | null) => {
    setBusy(true);
    try {
      const added: StoredFile[] = [];
      for (const file of list ?? []) {
        const { url, name } = await api<StoredFile>('POST', `/api/files?page=${row.id}&name=${encodeURIComponent(file.name)}`, file);
        added.push({ url, name });
      }
      const now = store.data?.rows.find((other) => other.id === row.id)?.values[column.id] ?? files;
      if (added.length > 0) store.setValue(row.id, column.id, [...(now as StoredFile[]), ...added]);
    } catch (error) { notifyError(error); }
    setBusy(false);
  };
  return (
    <div className="picker">
      {files.map((file) => (
        <div key={file.url} className="choice"><a className="grow" href={file.url} target="_blank" rel="noreferrer">{file.name}</a>
          <button type="button" className="icon-button" aria-label={t('Remove {name}', { name: file.name })} onClick={() => store.setValue(row.id, column.id, files.filter((other) => other !== file))}><CloseIcon size={14} /></button></div>
      ))}
      <label className="button upload">{busy ? t('Uploading…') : t('Choose files')}<input type="file" multiple disabled={busy} onChange={(event) => { void upload(event.target.files); event.target.value = ''; }} /></label>
    </div>
  );
}

const PANELS: Partial<Record<Column['type'], (props: EditorProps) => ReactNode>> = {
  select: OptionEditor, multiselect: OptionEditor, person: PersonEditor, reference: ReferenceEditor, date: DateEditor, file: FileEditor,
};

/** Accepts "1,234.5" and "1 234.5", and a comma as the decimal mark where nothing else is. */
function parseNumber(text: string): number | null | undefined {
  const plain = text.replace(/\s/g, '');
  if (!plain) return null;
  const value = Number(/^-?\d+,\d{1,2}$/.test(plain) ? plain.replace(',', '.') : plain.replaceAll(',', ''));
  return Number.isFinite(value) ? value : undefined;
}

function TextEditor({ column, initial, start, onSave, onDone }: { column: Column; initial: string; start?: string; onSave: (text: string) => void; onDone: () => void }) {
  const [text, setText] = useState(start ?? initial);
  const finished = useRef(false);
  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    if (save && text.trim() !== initial) onSave(text.trim());
    onDone();
  };
  return (
    <textarea className="cell-input" autoFocus rows={1} value={text} aria-label={column.name} inputMode={column.type === 'number' ? 'decimal' : column.type === 'link' ? 'url' : undefined}
      maxLength={column.id === TITLE ? 500 : 5000}
      onFocus={(event) => event.target.setSelectionRange(start === undefined ? 0 : text.length, text.length)} onChange={(event) => setText(event.target.value)} onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        event.stopPropagation();
        if (event.key === 'Escape') finish(false);
        else if ((event.key === 'Enter' && !(event.shiftKey && column.type === 'text' && column.id !== TITLE)) || event.key === 'Tab') { event.preventDefault(); finish(true); }
      }} />
  );
}

/** A cell that shows its value and turns into the fitting editor. Used in tables and at the top of a row's own page. */
export function Cell({ column, row, store, editable, children, ...rest }: { column: Column; row: Row; store: DatabaseStore; editable: boolean; children?: ReactNode; [attribute: `data-${string}`]: unknown; tabIndex?: number; role?: string }) {
  const [editing, setEditing] = useState<false | { start?: string }>(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const isTitle = column.id === TITLE;
  const value = isTitle ? row.title || undefined : row.values[column.id];
  const Panel = isTitle ? undefined : PANELS[column.type];
  const typed = !Panel && column.type !== 'checkbox';
  const done = () => { setEditing(false); anchor?.focus({ preventScroll: true }); };
  const activate = (start?: string) => {
    if (!editable) return;
    if (column.type === 'checkbox') store.setValue(row.id, column.id, value === true ? null : true);
    else setEditing({ start });
  };
  const save = (text: string) => {
    if (isTitle) { store.setTitle(row.id, text.replace(/\s+/g, ' ')); return; }
    const next = column.type === 'number' ? parseNumber(text) : text || null;
    if (next === undefined) notifyError(new Error(t('“{text}” is not a number.', { text })));
    else store.setValue(row.id, column.id, next);
  };
  return (
    <div ref={setAnchor} className="cell" data-type={isTitle ? 'title' : column.type} data-editable={editable || undefined} tabIndex={0} aria-label={column.name} {...rest}
      onClick={() => { if (!editing) activate(); }}
      onKeyDown={(event) => {
        if (editing || event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || (event.key === ' ' && column.type === 'checkbox')) { event.preventDefault(); activate(); }
        else if ((event.key === 'Backspace' || event.key === 'Delete') && editable && !isTitle && value !== undefined) { event.preventDefault(); store.setValue(row.id, column.id, null); }
        else if (typed && event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); activate(event.key); }
      }}>
      {editing && typed ? <TextEditor column={column} initial={String(value ?? '')} start={editing.start} onSave={save} onDone={done} />
        : isTitle ? <span className="plain">{row.title || <span className="untitled">{t('Untitled')}</span>}</span> : <CellValue column={column} value={value} store={store} />}
      {!editing && children}
      {editing && Panel && <Anchored anchor={anchor} label={column.name} onClose={done}><Panel column={column} row={row} store={store} onDone={done} /></Anchored>}
    </div>
  );
}
