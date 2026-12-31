// The menus, toolbars and panels that BlockNote asks its host app to draw. Building them
// here keeps the look consistent with the rest of NotedEh and avoids a separate UI kit.
import {
  autoUpdate, flip, FloatingFocusManager, FloatingList, FloatingNode, FloatingPortal, FloatingTree, offset, safePolygon, shift, useClick, useDismiss, useFloating,
  useFloatingNodeId, useFloatingParentNodeId, useFloatingTree, useHover, useInteractions, useListItem, useListNavigation, useMergeRefs, useRole, type Placement,
} from '@floating-ui/react';
import type { ComponentProps, Components } from '@blocknote/react';
import { cloneElement, createContext, useContext, useEffect, useRef, useState, type ComponentType, type HTMLProps, type ReactElement, type ReactNode, type Ref } from 'react';
import { CheckIcon, ChevronIcon } from '../icons.tsx';
import { language, t } from '../i18n.ts';

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();
type WithRef<P, E = HTMLElement> = P & { ref?: Ref<E> };

// --- Menus, including menus inside menus ---

type MenuState = {
  open: boolean; setOpen: (open: boolean) => void; nodeId: string | undefined; portalElement: HTMLElement | null; activeIndex: number | null; stealFocus: boolean;
  floating: ReturnType<typeof useFloating>; interactions: ReturnType<typeof useInteractions>; elements: React.RefObject<(HTMLElement | null)[]>;
};
const MenuContext = createContext<MenuState | null>(null);
type MenuProps = ComponentProps['Generic']['Menu'];

function MenuLevel({ children, onOpenChange, position, portalElement, sub, preventFocusOnOpen }: MenuProps['Root']) {
  const nodeId = useFloatingNodeId();
  const tree = useFloatingTree();
  const [open, setOpenState] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const elements = useRef<(HTMLElement | null)[]>([]);
  const setOpen = (next: boolean) => { setOpenState(next); onOpenChange?.(next); };
  const floating = useFloating({
    nodeId, open, onOpenChange: setOpen, placement: (position as Placement) ?? (sub ? 'right-start' : 'bottom-start'),
    middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8 })], whileElementsMounted: autoUpdate,
  });
  const interactions = useInteractions([
    useHover(floating.context, { enabled: !!sub, delay: { open: 60 }, handleClose: safePolygon({ blockPointerEvents: true }) }),
    useClick(floating.context, { toggle: !sub, ignoreMouse: !!sub }),
    useRole(floating.context, { role: 'menu' }),
    useDismiss(floating.context, { bubbles: true }),
    useListNavigation(floating.context, { listRef: elements, activeIndex, nested: !!sub, onNavigate: setActiveIndex }),
  ]);
  useEffect(() => {
    const close = () => setOpen(false);
    tree?.events.on('pick', close);
    return () => { tree?.events.off('pick', close); };
  });
  return (
    <FloatingNode id={nodeId}>
      <MenuContext.Provider value={{ open, setOpen, nodeId, portalElement, activeIndex, stealFocus: !preventFocusOnOpen, floating, interactions, elements }}>{children}</MenuContext.Provider>
    </FloatingNode>
  );
}

function MenuRoot(props: MenuProps['Root']) {
  const nested = useFloatingParentNodeId() !== null;
  return nested ? <MenuLevel {...props} /> : <FloatingTree><MenuLevel {...props} /></FloatingTree>;
}

function MenuTrigger({ children }: MenuProps['Trigger']) {
  const menu = useContext(MenuContext)!;
  const child = children as ReactElement<HTMLProps<HTMLElement> & { ref?: Ref<HTMLElement> }>;
  const ref = useMergeRefs([menu.floating.refs.setReference, child.props.ref]);
  return cloneElement(child, { ref, ...menu.interactions.getReferenceProps(child.props as HTMLProps<Element>) } as Partial<typeof child.props>);
}

function MenuDropdown({ className, children }: MenuProps['Dropdown']) {
  const { open, floating, interactions, elements, portalElement, stealFocus, nodeId } = useContext(MenuContext)!;
  if (!open) return null;
  return (
    <FloatingPortal root={portalElement}>
      <FloatingFocusManager context={floating.context} modal={false} initialFocus={stealFocus ? 0 : -1}>
        <div ref={floating.refs.setFloating} style={floating.floatingStyles} className={cx('popover menu', className)} {...interactions.getFloatingProps()}>
          <MenuPanel.Provider value={nodeId ?? null}><FloatingList elementsRef={elements}>{children}</FloatingList></MenuPanel.Provider>
        </div>
      </FloatingFocusManager>
    </FloatingPortal>
  );
}
/** Which menu's panel an item is drawn in. A submenu's trigger sits in its parent's panel, not its own. */
const MenuPanel = createContext<string | null>(null);

function MenuItem({ className, children, icon, checked, disabled, subTrigger, onClick, ref, ...rest }: WithRef<MenuProps['Item'], HTMLButtonElement>) {
  const tree = useFloatingTree();
  const item = useListItem();
  const merged = useMergeRefs([ref, item.ref]);
  const props = rest as HTMLProps<HTMLButtonElement>;
  return (
    <button {...props} type="button" ref={merged} role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={checked} disabled={disabled} className={cx('bn-menu-item', className)}
      onClick={(event) => {
        props.onClick?.(event);
        onClick?.();
        if (!subTrigger) tree?.events.emit('pick');
      }}>
      {icon}<span className="grow">{children}</span>{checked && <CheckIcon />}{subTrigger && <ChevronIcon size={14} />}
    </button>
  );
}

// --- Popovers ---

type PopoverState = { open: boolean; floating: ReturnType<typeof useFloating>; interactions: ReturnType<typeof useInteractions>; portalElement: HTMLElement | null };
const PopoverContext = createContext<PopoverState | null>(null);
type PopoverProps = ComponentProps['Generic']['Popover'];

function PopoverRoot({ open: controlled, onOpenChange, position, portalElement, children }: PopoverProps['Root']) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const floating = useFloating({
    open, onOpenChange: (next) => { setOwn(next); onOpenChange?.(next); }, placement: position as Placement,
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })], whileElementsMounted: autoUpdate,
  });
  const interactions = useInteractions([useClick(floating.context, { enabled: controlled === undefined }), useDismiss(floating.context), useRole(floating.context)]);
  return <PopoverContext.Provider value={{ open, floating, interactions, portalElement }}>{children}</PopoverContext.Provider>;
}
function PopoverTrigger({ children }: PopoverProps['Trigger']) {
  const { floating, interactions } = useContext(PopoverContext)!;
  return <span className="contents-trigger" ref={floating.refs.setReference} {...interactions.getReferenceProps()}>{children}</span>;
}
function PopoverContent({ className, variant, children }: PopoverProps['Content']) {
  const { open, floating, interactions, portalElement } = useContext(PopoverContext)!;
  if (!open) return null;
  return (
    <FloatingPortal root={portalElement}>
      <div ref={floating.refs.setFloating} style={floating.floatingStyles} className={cx(variant === 'form-popover' && 'popover form-popover', className)} {...interactions.getFloatingProps()}>{children}</div>
    </FloatingPortal>
  );
}

// --- Toolbars ---

type ToolbarProps = ComponentProps['FormattingToolbar'];

function Toolbar({ className, children, onMouseEnter, onMouseLeave, ref, ...rest }: WithRef<ToolbarProps['Root'], HTMLDivElement>) {
  return <div ref={ref} role="toolbar" aria-label={rest['aria-label']} className={cx('popover toolbar bn-toolbar', className)} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>{children}</div>;
}

function ToolbarButton({ className, children, mainTooltip, secondaryTooltip, icon, isSelected, isDisabled, onClick, label, variant: _variant, ref, ...rest }: WithRef<ToolbarProps['Button'], HTMLButtonElement>) {
  const tip = [mainTooltip, secondaryTooltip].filter(Boolean).join(' · ');
  return (
    <button {...(rest as HTMLProps<HTMLButtonElement>)} type="button" ref={ref} className={cx('bn-toolbar-button', className)} aria-label={label ?? mainTooltip} title={tip || undefined}
      aria-pressed={isSelected} disabled={isDisabled} onMouseDown={keepFocus} onClick={onClick}>{icon}{children}</button>
  );
}

function ToolbarSelect({ className, items, isDisabled, portalElement, preventFocusOnOpen, onTriggerClick }: ToolbarProps['Select']) {
  const selected = items.find((item) => item.isSelected);
  if (!selected) return null;
  return (
    <MenuRoot portalElement={portalElement} preventFocusOnOpen={preventFocusOnOpen}>
      <MenuTrigger>
        <button type="button" className="bn-toolbar-button select" disabled={isDisabled} onMouseDown={keepFocus} onClickCapture={onTriggerClick}>{selected.icon}<span>{selected.text}</span><ChevronIcon size={12} /></button>
      </MenuTrigger>
      <MenuDropdown className={cx('bn-toolbar-select', className)}>
        {items.map((item) => <MenuItem key={item.text} icon={item.icon} checked={item.isSelected} disabled={item.isDisabled} onClick={item.onClick}>{item.text}</MenuItem>)}
      </MenuDropdown>
    </MenuRoot>
  );
}

// --- Small pieces ---

function IconButton({ className, children, icon, label, onClick, onDragStart, onDragEnd, draggable, ref, ...rest }: WithRef<ComponentProps['SideMenu']['Button'], HTMLButtonElement>) {
  return <button {...(rest as HTMLProps<HTMLButtonElement>)} type="button" ref={ref} className={cx('icon-button', className)} aria-label={label} draggable={draggable} onClick={onClick} onDragStart={onDragStart} onDragEnd={onDragEnd}>{icon}{children}</button>;
}

function Block({ className, children, ref }: WithRef<{ className?: string; children?: ReactNode }, HTMLDivElement>) {
  return <div ref={ref} className={className}>{children}</div>;
}
const Spinner = ({ className }: { className?: string }) => <div className={cx('spinner', className)} role="status" aria-label={t('Loading')} />;

/** The names of keys, as they are printed on the keyboards of the language. */
const keys = (badge: string) => badge.split('-').map((key) => (key === 'Ctrl' ? t('Ctrl||a key') : key === 'Shift' ? t('Shift||a key') : key)).join('-');

function SuggestionItem({ className, id, isSelected, onClick, item }: ComponentProps['SuggestionMenu']['Item']) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (isSelected) ref.current?.scrollIntoView({ block: 'nearest' }); }, [isSelected]);
  return (
    <button type="button" ref={ref} id={id} role="option" aria-selected={isSelected} tabIndex={-1} className={cx('suggestion', className)} onMouseDown={keepFocus} onClick={onClick}>
      {item.icon}<span className="grow">{item.title}{item.subtext && <small>{item.subtext}</small>}</span>{item.badge && <kbd>{keys(item.badge)}</kbd>}
    </button>
  );
}

type FormInput = WithRef<ComponentProps['Generic']['Form']['TextInput'], HTMLInputElement>;
function TextInput({ className, name, dir, label, icon, rightSection, autoFocus, placeholder, disabled, value, onKeyDown, onChange, autoComplete, ref, variant: _variant, ...rest }: FormInput) {
  return (
    <label className={cx('field', className)}>
      {label && <span>{label}</span>}{icon}
      <input ref={ref} name={name} dir={dir} autoFocus={autoFocus} placeholder={placeholder} aria-label={label ?? placeholder} disabled={disabled} value={value} onKeyDown={onKeyDown} onChange={onChange} autoComplete={autoComplete} aria-activedescendant={rest['aria-activedescendant']} />
      {rightSection}
    </label>
  );
}

function FilePanel({ className, tabs, openTab, setOpenTab, loading }: ComponentProps['FilePanel']['Root']) {
  return (
    <div className={cx('popover file-panel', className)}>
      <div role="tablist">
        {tabs.map((tab) => <button key={tab.name} type="button" role="tab" aria-selected={tab.name === openTab} onClick={() => setOpenTab(tab.name)}>{tab.name}</button>)}
      </div>
      {loading ? <Spinner /> : tabs.find((tab) => tab.name === openTab)?.tabPanel}
    </div>
  );
}

/** Parts that belong to comments and version history. They arrive with step 2, and nothing opens them until then. */
const later: ComponentType<any> = () => null;

const toolbar = { Root: Toolbar, Button: ToolbarButton, Select: ToolbarSelect };

export const components = {
  FormattingToolbar: toolbar,
  LinkToolbar: toolbar,
  SideMenu: { Root: ({ className, children }) => <div className={cx('side-menu', className)}>{children}</div>, Button: IconButton },
  SuggestionMenu: {
    Root: ({ id, className, children, ref }: WithRef<ComponentProps['SuggestionMenu']['Root'], HTMLDivElement>) => <div ref={ref} id={id} role="listbox" className={cx('popover suggestions', className)}>{children}</div>,
    EmptyItem: ({ children }) => <p className="hint">{children}</p>,
    Item: SuggestionItem,
    Label: ({ className, children }) => <div className={cx('menu-label', className)}>{children}</div>,
    Loader: Spinner,
  },
  FilePanel: {
    Root: FilePanel,
    Button: ({ className, children, onClick, label, type }) => <button type={type} className={cx('button primary', className)} aria-label={label} onClick={onClick}>{children}</button>,
    FileInput: ({ className, accept, placeholder, onChange }) => <input type="file" className={className} accept={accept} aria-label={placeholder} onChange={(event) => onChange(event.target.files?.[0] ?? null)} />,
    TabPanel: Block,
    TextInput: ({ className, autoFocus, value, placeholder, onChange, onKeyDown }) => <input className={className} autoFocus={autoFocus} value={value} placeholder={placeholder} aria-label={placeholder} onChange={onChange} onKeyDown={onKeyDown} />,
  },
  TableHandle: {
    Root: ({ className, children, draggable, onDragStart, style, label, ref, ...rest }: WithRef<ComponentProps['TableHandle']['Root'], HTMLButtonElement>) => (
      <button {...(rest as HTMLProps<HTMLButtonElement>)} type="button" ref={ref} className={cx('table-handle', className)} aria-label={label} draggable={draggable} onDragStart={onDragStart} style={style}>{children}</button>
    ),
    ExtendButton: ({ className, children, onClick, onMouseDown }) => <button type="button" className={cx('table-extend', className)} onClick={onClick} onMouseDown={onMouseDown}>{children}</button>,
  },
  Comments: { Card: later, CardSection: later, ExpandSectionsPrompt: later, Editor: later, Comment: later },
  Versioning: { Sidebar: later, Header: later, Name: later, Snapshot: later, Loader: later },
  AttributionTooltip: { Root: later },
  Generic: {
    Timestamp: ({ timestamp }) => <time dateTime={timestamp.toISOString()}>{timestamp.toLocaleString(language())}</time>,
    Badge: { Root: later, Group: later },
    Form: {
      Root: ({ children, onSubmit, submitButton }) => <form className="bn-form" onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); onSubmit?.(); }}>{children}{submitButton === 'none' ? null : submitButton}</form>,
      TextInput,
    },
    Menu: {
      Root: MenuRoot, Trigger: MenuTrigger, Dropdown: MenuDropdown, Item: MenuItem, Button: IconButton,
      Divider: ({ className }) => <hr className={className} />,
      Label: ({ className, children }) => <div className={cx('menu-label', className)}>{children}</div>,
    },
    Popover: { Root: PopoverRoot, Trigger: PopoverTrigger, Content: PopoverContent },
    Toolbar: toolbar,
  },
} satisfies Components;
