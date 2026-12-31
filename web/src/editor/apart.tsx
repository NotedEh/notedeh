import { pageAt } from '../address.ts';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PlusIcon } from '../icons.tsx';
import { t } from '../i18n.ts';

/**
 * Keeps typing, dragging and pasting inside a block away from the text editor around it. The editor listens on
 * an element between this one and the page, so React's own listeners have to sit further in, which a portal does.
 */
const EVENTS = ['keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'copy', 'cut', 'paste', 'dragstart', 'dragover', 'dragenter', 'dragleave', 'drop', 'dragend', 'compositionstart', 'compositionend', 'touchstart', 'touchmove'];
export function Apart({ children }: { children: ReactNode }) {
  const [inner, setInner] = useState<HTMLElement | null>(null);
  const outer = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const stop = (event: Event) => event.stopPropagation();
    for (const name of EVENTS) element.addEventListener(name, stop, { passive: true });
    return () => { for (const name of EVENTS) element.removeEventListener(name, stop); };
  }, []);
  return <div ref={outer} className="apart" contentEditable={false}><div ref={setInner} />{inner && createPortal(children, inner)}</div>;
}

/** The id of the page whose editor this tab shows. */
export const pageInView = () => pageAt(window.location.pathname);

/** Follows the pointer from a press until it is let go. */
export function dragPointer(event: React.PointerEvent, onMove: (x: number, y: number) => void, onEnd: () => void): void {
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget as HTMLElement;
  const { clientX, clientY, pointerId } = event;
  // Frames of other sites swallow the pointer otherwise.
  handle.setPointerCapture(pointerId);
  const move = (next: PointerEvent) => onMove(next.clientX - clientX, next.clientY - clientY);
  const end = () => { handle.removeEventListener('pointermove', move); onEnd(); };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('lostpointercapture', end, { once: true });
}

/** A box whose lower edge can be dragged, for content that has no height of its own. */
export function Resizable({ height, onResize, children }: { height: number; onResize?: (height: number) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const clamp = (value: number) => Math.round(Math.min(2000, Math.max(120, value)));
  return (
    <div ref={box} className="resizable" style={{ height }}>
      {children}
      {onResize && (
        <div className="resize-height" role="separator" aria-orientation="horizontal" aria-label={t('Height')} aria-valuenow={height} tabIndex={0}
          onKeyDown={(event) => { const step = event.key === 'ArrowDown' ? 40 : event.key === 'ArrowUp' ? -40 : 0; if (step) { event.preventDefault(); onResize(clamp(height + step)); } }}
          onPointerDown={(event) => {
            let next = height;
            dragPointer(event, (_x, y) => { next = clamp(height + y); box.current!.style.height = `${next}px`; }, () => { if (next !== height) onResize(next); });
          }} />
      )}
    </div>
  );
}

/** Asks for the web address a block needs, with room for another way to fill it. */
export function AskAddress({ label, action, onSubmit, children }: { label: string; action: string; onSubmit: (address: string) => Promise<void> | void; children?: ReactNode }) {
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form className="ask" onSubmit={(event) => {
      event.preventDefault();
      if (!address.trim() || busy) return;
      setBusy(true);
      void Promise.resolve(onSubmit(address.trim())).finally(() => setBusy(false));
    }}>
      {children}
      <input autoFocus value={address} inputMode="url" placeholder={label} aria-label={label} onChange={(event) => setAddress(event.target.value)} />
      <button type="submit" className="button" disabled={busy}><PlusIcon size={14} /> {busy ? t('One moment…') : action}</button>
    </form>
  );
}

/** A web address as someone may type it, or null when it is not one. */
export function webAddress(value: string): URL | null {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
    return (url.protocol === 'https:' || url.protocol === 'http:') && (url.hostname.includes('.') || url.hostname === 'localhost') ? url : null;
  } catch { return null; }
}
