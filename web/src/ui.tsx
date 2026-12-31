import { autoUpdate, flip, FloatingFocusManager, FloatingPortal, offset, shift, useClick, useDismiss, useFloating, useInteractions, useRole, type Placement } from '@floating-ui/react';
import { cloneElement, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { emoji, findEmoji } from './emoji.ts';
import { t } from './i18n.ts';

/** A button that opens a small panel next to it. `children` receives a function that closes the panel. */
export function Popover({ trigger, children, placement = 'bottom-start', label }: {
  trigger: ReactElement<Record<string, unknown>>; children: (close: () => void) => ReactNode; placement?: Placement; label: string;
}) {
  const [open, setOpen] = useState(false);
  const { refs, floatingStyles, context } = useFloating({
    open, onOpenChange: setOpen, placement, middleware: [offset(4), flip(), shift({ padding: 8 })], whileElementsMounted: autoUpdate,
  });
  const { getReferenceProps, getFloatingProps } = useInteractions([useClick(context), useDismiss(context), useRole(context, { role: 'dialog' })]);
  return (
    <>
      {cloneElement(trigger, { ref: refs.setReference, 'data-open': open || undefined, ...getReferenceProps(trigger.props) })}
      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false}>
            <div ref={refs.setFloating} style={floatingStyles} className="popover" aria-label={label} {...getFloatingProps()}>{children(() => setOpen(false))}</div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}

/** The same panel, opened by something other than a click on its trigger. */
export function Anchored({ anchor, onClose, children, label, placement = 'bottom-start' }: { anchor: Element | null; onClose: () => void; children: ReactNode; label: string; placement?: Placement }) {
  const { refs, floatingStyles, context } = useFloating({
    open: true, onOpenChange: (open) => { if (!open) onClose(); }, placement, elements: { reference: anchor }, middleware: [offset(2), flip(), shift({ padding: 8 })], whileElementsMounted: autoUpdate,
  });
  const { getFloatingProps } = useInteractions([useDismiss(context), useRole(context, { role: 'dialog' })]);
  return (
    <FloatingPortal>
      <FloatingFocusManager context={context} modal={false}>
        <div ref={refs.setFloating} style={floatingStyles} className="popover" aria-label={label} {...getFloatingProps()}>{children}</div>
      </FloatingFocusManager>
    </FloatingPortal>
  );
}

export function EmojiGrid({ onPick }: { onPick: (char: string) => void }) {
  const [query, setQuery] = useState('');
  const matches = query ? findEmoji(query) : emoji;
  return (
    <div className="emoji-picker">
      <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('Find an icon')} aria-label={t('Find an icon')}
        onKeyDown={(event) => { if (event.key === 'Enter' && matches[0]) onPick(matches[0].char); }} />
      <div className="emoji-grid">
        {matches.map(({ char, words }) => <button key={char} type="button" aria-label={words} title={words} onClick={() => onPick(char)}>{char}</button>)}
      </div>
      {matches.length === 0 && <p className="hint">{t('No icon matches “{query}”.', { query })}</p>}
    </div>
  );
}

// --- Short messages at the bottom of the screen ---

type Notice = { id: number; text: string; tone: 'info' | 'error' };
let notices: Notice[] = [];
let nextNotice = 1;
const noticeListeners = new Set<() => void>();
const setNotices = (next: Notice[]) => { notices = next; noticeListeners.forEach((listener) => listener()); };

export function notify(text: string, tone: Notice['tone'] = 'info'): void {
  if (notices.some((notice) => notice.text === text)) return;
  const id = nextNotice++;
  setNotices([...notices, { id, text, tone }]);
  setTimeout(() => setNotices(notices.filter((notice) => notice.id !== id)), tone === 'error' ? 8000 : 4000);
}
export const notifyError = (error: unknown) => notify(error instanceof Error ? error.message : String(error), 'error');

export function Notices() {
  const current = useSyncExternalStore((listener) => { noticeListeners.add(listener); return () => noticeListeners.delete(listener); }, () => notices);
  return <div className="notices" role="status">{current.map((notice) => <div key={notice.id} data-tone={notice.tone}>{notice.text}</div>)}</div>;
}

/** A question with a clear yes and no, in the browser's own modal dialog element. */
export function Confirm({ title, children, action, danger = true, onConfirm, onClose }: { title: string; children: ReactNode; action: string; danger?: boolean; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="confirm-title">
      <h2 id="confirm-title">{title}</h2>
      <p>{children}</p>
      <div className="row end">
        <button type="button" className="button" onClick={() => ref.current?.close()}>{t('Cancel')}</button>
        <button type="button" className={`button ${danger ? 'danger' : 'primary'}`} disabled={busy} onClick={() => {
          setBusy(true);
          onConfirm().catch(notifyError).finally(() => ref.current?.close());
        }}>{action}</button>
      </div>
    </dialog>
  );
}

/** Something to look at or work with, in the browser's own modal dialog element. */
export function Dialog({ title, children, action, onClose }: { title: string; children: ReactNode; /** A button next to Close. */ action?: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  // A question asked from inside this one closes with the same event, which React passes up.
  return (
    <dialog ref={ref} className="wide" aria-labelledby={id} onClose={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <h2 id={id}>{title}</h2>
      {children}
      <div className="row end"><button type="button" className="button" onClick={() => ref.current?.close()}>{t('Close')}</button>{action}</div>
    </dialog>
  );
}

// --- Light and dark ---

export type Theme = 'light' | 'dark';
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
const themeListeners = new Set<() => void>();
const readTheme = (): Theme => (localStorage.getItem('theme') as Theme | null) ?? (systemDark.matches ? 'dark' : 'light');
function applyTheme() { document.documentElement.dataset.theme = readTheme(); themeListeners.forEach((listener) => listener()); }
systemDark.addEventListener('change', applyTheme);
applyTheme();

export const useTheme = () => useSyncExternalStore((listener) => { themeListeners.add(listener); return () => themeListeners.delete(listener); }, readTheme);
export function toggleTheme(): void {
  localStorage.setItem('theme', readTheme() === 'dark' ? 'light' : 'dark');
  applyTheme();
}
