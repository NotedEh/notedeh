import { createReactBlockSpec, useEditorSelectionChange } from '@blocknote/react';
import { useState } from 'react';
import { columnConfig, columnsConfig, tabConfig, tabsConfig } from '../../../shared/schema.ts';
import { ChevronIcon, PlusIcon } from '../icons.tsx';
import { Confirm, Popover } from '../ui.tsx';
import { dragPointer } from './apart.tsx';
import { t } from '../i18n.ts';

type Child = { id: string; type: string; props: Record<string, unknown> };

export const createColumns = createReactBlockSpec(columnsConfig, { renderFrame: ({ slotRef }) => <div className="columns" ref={slotRef} /> });

export const createColumn = createReactBlockSpec(columnConfig, {
  renderFrame: ({ block, editor, slotRef }) => {
    const [frame, setFrame] = useState<HTMLElement | null>(null);
    const width = Math.max(0.1, block.props.width);
    return (
      <div className="column" ref={setFrame} style={{ ['--width' as string]: width }}>
        <div ref={slotRef} />
        {editor.isEditable && (
          <div className="column-edge" contentEditable={false} aria-hidden="true" onPointerDown={(event) => {
            const parent = editor.getParentBlock(block.id);
            const siblings = (parent?.children ?? []) as unknown as Child[];
            const next = siblings[siblings.findIndex((child) => child.id === block.id) + 1];
            const other = next && frame?.closest('.columns')?.querySelector<HTMLElement>(`[data-id="${next.id}"] .column, .column[data-id="${next.id}"]`);
            if (!frame || !next || !other) return;
            const [mine, theirs] = [frame.getBoundingClientRect().width, other.getBoundingClientRect().width];
            const total = width + Number(next.props.width);
            let share = width;
            dragPointer(event, (x) => {
              share = (total * Math.min(mine + theirs - 80, Math.max(80, mine + x))) / (mine + theirs);
              frame.style.setProperty('--width', String(share));
              other.style.setProperty('--width', String(total - share));
            }, () => {
              if (share === width) return;
              const round = (value: number) => Math.round(value * 1000) / 1000;
              editor.transact(() => {
                editor.updateBlock(block.id, { props: { width: round(share) } });
                editor.updateBlock(next.id, { props: { width: round(total - share) } } as never);
              });
            });
          }} />
        )}
      </div>
    );
  },
});

function TabName({ title, last, onRename, onMove, onDelete, close }: { title: string; last: boolean; onRename: (title: string) => void; onMove: ((by: -1 | 1) => void)[]; onDelete: () => void; close: () => void }) {
  const [name, setName] = useState(title);
  const [deleting, setDeleting] = useState(false);
  const rename = () => { if (name.trim() !== title) onRename(name.trim()); };
  return (
    <div className="picker">
      <input autoFocus value={name} placeholder={t('Tab name')} aria-label={t('Tab name')} maxLength={100} onChange={(event) => setName(event.target.value)} onBlur={rename} onKeyDown={(event) => { if (event.key === 'Enter') { rename(); close(); } }} />
      <div className="menu">
        {onMove[0] && <button type="button" onClick={() => { onMove[0](-1); close(); }}>{t('Move left')}</button>}
        {onMove[1] && <button type="button" onClick={() => { onMove[1](1); close(); }}>{t('Move right')}</button>}
        {!last && <button type="button" className="danger" onClick={() => setDeleting(true)}>{t('Delete tab')}</button>}
      </div>
      {deleting && <Confirm title={t('Delete “{title}”?', { title: title || t('Untitled') })} action={t('Delete')} onClose={() => setDeleting(false)} onConfirm={async () => { onDelete(); close(); }}>{t('Everything in this tab goes with it.')}</Confirm>}
    </div>
  );
}

export const createTabs = createReactBlockSpec(tabsConfig, {
  renderFrame: ({ block, editor, slotRef }) => {
    // Which tab is open is up to each reader, so it is not part of the page.
    const [chosen, setChosen] = useState('');
    const tabs = block.children as unknown as Child[];
    const active = Math.max(0, tabs.findIndex((tab) => tab.id === chosen));
    // The cursor can walk into the next tab, for example with the arrow keys, and must stay in sight.
    useEditorSelectionChange(() => {
      let at: Child | undefined;
      try { at = editor.getTextCursorPosition().block as unknown as Child; } catch { return; }
      while (at) {
        const id: string = at.id;
        if (tabs.some((tab) => tab.id === id)) { setChosen(id); return; }
        at = editor.getParentBlock(id) as unknown as Child | undefined;
      }
    }, editor as never);
    const open = (id: string, focus = false) => {
      setChosen(id);
      const first = editor.getBlock(id)?.children[0];
      if (focus && first) setTimeout(() => { editor.setTextCursorPosition(first.id, 'start'); editor.focus(); });
    };
    const add = () => {
      const used = new Set(tabs.map((tab) => tab.props.title));
      let number = tabs.length + 1;
      while (used.has(`Tab ${number}`)) number++;
      const [tab] = editor.insertBlocks([{ type: 'tab', props: { title: t('Tab {number}', { number }) }, children: [{ type: 'paragraph' }] } as never], tabs[tabs.length - 1].id, 'after');
      open(tab.id, true);
    };
    const move = (index: number, by: -1 | 1) => {
      const whole = editor.getBlock(tabs[index].id)!;
      const beside = tabs[index + by].id;
      editor.transact(() => { editor.removeBlocks([whole.id]); editor.insertBlocks([whole as never], beside, by === -1 ? 'before' : 'after'); });
      setChosen(whole.id);
    };
    return (
      <div className="tab-set" data-tabs={block.id}>
        <style>{`[data-tabs="${block.id}"] > .tab-panels > * > :not(:nth-child(${active + 1})) { display: none; }`}</style>
        <div className="tabs" role="tablist" contentEditable={false}>
          {tabs.map((tab, index) => {
            const title = String(tab.props.title);
            return (
              <span key={tab.id} className="tab" data-active={index === active || undefined}>
                <button type="button" role="tab" aria-selected={index === active} onClick={() => open(tab.id)}>{title || t('Tab {index}', { index: index + 1 })}</button>
                {index === active && editor.isEditable && (
                  <Popover label={t('Tab')} trigger={<button type="button" className="icon-button more" aria-label={t('Options for the tab {title}', { title: title || index + 1 })}><ChevronIcon size={12} /></button>}>
                    {(close) => (
                      <TabName title={title} last={tabs.length === 1} close={close} onRename={(name) => { editor.updateBlock(tab.id, { props: { title: name } } as never); }}
                        onMove={[index > 0 && ((by: -1 | 1) => move(index, by)), index < tabs.length - 1 && ((by: -1 | 1) => move(index, by))] as ((by: -1 | 1) => void)[]}
                        onDelete={() => { editor.removeBlocks([tab.id]); }} />
                    )}
                  </Popover>
                )}
              </span>
            );
          })}
          {editor.isEditable && <button type="button" className="icon-button" aria-label={t('Add a tab')} title={t('Add a tab')} onClick={add}><PlusIcon size={14} /></button>}
        </div>
        <div className="tab-panels" ref={slotRef} />
      </div>
    );
  },
});

export const createTab = createReactBlockSpec(tabConfig, {
  renderFrame: ({ slotRef }) => <div className="tab-panel" role="tabpanel" ref={slotRef} />,
});
