import type { ReactNode } from 'react';

const icon = (children: ReactNode) => ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

export const ChevronIcon = icon(<path d="m9 6 6 6-6 6" />);
export const PlusIcon = icon(<path d="M12 5v14M5 12h14" />);
export const DotsIcon = icon(<><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>);
export const PageIcon = icon(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>);
export const TrashIcon = icon(<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />);
export const PeopleIcon = icon(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5a6.5 6.5 0 0 1 3.5 5.5" /></>);
export const AccountIcon = icon(<><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" /></>);
export const SignOutIcon = icon(<path d="M9 4H5v16h4M15 8l4 4-4 4M19 12H9" />);
export const MenuIcon = icon(<path d="M4 7h16M4 12h16M4 17h16" />);
export const CheckIcon = icon(<path d="m5 12 5 5 9-10" />);
/** Each kind of callout has a shape of its own, so that it does not take color to tell them apart. */
export const calloutIcons = {
  info: icon(<><circle cx="12" cy="12" r="9" /><path d="M12 11.5V16.5M12 7.8h.01" /></>),
  warning: icon(<path d="M12 4 21.5 20H2.5ZM12 10.2v4.3M12 17.2h.01" />),
  important: icon(<path d="M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3ZM12 7.8v5M12 16.2h.01" />),
};
export const LinkIcon = icon(<path d="M7 17 17 7M9 7h8v8" />);
export const CloseIcon = icon(<path d="m6 6 12 12M18 6 6 18" />);
export const ThemeIcon = icon(<><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17Z" fill="currentColor" /></>);

export const BesideIcon = icon(<><rect x="3.5" y="5" width="8" height="8" rx="1.5" /><path d="M15 6h5.5M15 11h5.5M3.5 17h17" /></>);
export const DiagramIcon = icon(<><rect x="8.5" y="3.5" width="7" height="5" rx="1" /><rect x="3" y="15.5" width="7" height="5" rx="1" /><rect x="14" y="15.5" width="7" height="5" rx="1" /><path d="M12 8.5V12M6.5 15.5V12h11v3.5" /></>);
export const BlockIcon = icon(<><circle cx="12" cy="12" r="8" /><path d="m6.5 6.5 11 11" /></>);
export const LockIcon = icon(<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>);
export const HistoryIcon = icon(<><path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5" /><path d="M4 4v4.5h4.5M12 8v4.5l3 1.8" /></>);
export const CommentIcon = icon(<path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17h-7l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 5 5Z" />);
export const GlobeIcon = icon(<><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c5 5 5 12 0 17M12 3.5c-5 5-5 12 0 17" /></>);
export const ActivityIcon = icon(<path d="M3.5 12h4l3-7 4 14 2.5-7h3.5" />);
export const BellIcon = icon(<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15ZM10 20.5h4" />);
export const WidthIcon = icon(<path d="M3 5v14M21 5v14M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3" />);
export const DownloadIcon = icon(<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14" />);
export const ImportIcon = icon(<path d="M13 4h6v16h-6M4 12h11M11 8l4 4-4 4" />);
export const CalendarIcon = icon(<><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M8 3v4M16 3v4" /></>);

export const DatabaseIcon = icon(<><rect x="4" y="5" width="16" height="14" rx="2" /><path d="M4 10h16M4 14.5h16M10 10v9" /></>);
export const BoardIcon = icon(<><rect x="4" y="5" width="6" height="14" rx="1.5" /><rect x="14" y="5" width="6" height="9" rx="1.5" /></>);
export const ListIcon = icon(<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />);
export const GalleryIcon = icon(<><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>);
export const FilterIcon = icon(<path d="M4 6h16M7 12h10M10 18h4" />);
export const SortIcon = icon(<path d="M8 5v14M4.5 15.5 8 19l3.5-3.5M16 19V5M12.5 8.5 16 5l3.5 3.5" />);
export const ColumnsIcon = icon(<><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>);
export const GripIcon = icon(<><circle cx="9" cy="6" r="1" /><circle cx="15" cy="6" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="9" cy="18" r="1" /><circle cx="15" cy="18" r="1" /></>);
export const SyncIcon = icon(<path d="M19 9a7.5 7.5 0 0 0-13.5-1.5L4 9M4 4.5V9h4.5M5 15a7.5 7.5 0 0 0 13.5 1.5L20 15M20 19.5V15h-4.5" />);
export const BookmarkIcon = icon(<path d="M7 4h10v16l-5-4-5 4Z" />);
export const EmbedIcon = icon(<path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4" />);
export const PdfIcon = icon(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5M9 17v-4h1.2a1.3 1.3 0 0 1 0 2.6H9M14 17v-4h2.5M14 15h2" /></>);
export const EquationIcon = icon(<path d="M17 5H7l5.5 7L7 19h10" />);
export const TabsIcon = icon(<><rect x="4" y="5" width="16" height="14" rx="2" /><path d="M4 10h16M10 5v5" /></>);
export const LayoutIcon = icon(<><rect x="4" y="5" width="16" height="14" rx="2" /><path d="M12 5v14" /></>);
export const OutlineIcon = icon(<path d="M4 6h16M8 12h12M8 18h12M4 12h.01M4 18h.01" />);
export const TrailIcon = icon(<path d="M4 7l4 5-4 5M11 7l4 5-4 5M19 12h1" />);
export const SearchIcon = icon(<><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>);
export const typeIcons = {
  title: icon(<path d="M5 7V5h14v2M12 5v14M9 19h6" />),
  text: icon(<path d="M4 7h16M4 12h16M4 17h9" />),
  number: icon(<path d="M9 4 7 20M17 4l-2 16M4 9h16M3.5 15h16" />),
  select: icon(<><circle cx="12" cy="12" r="8" /><path d="m9 11 3 3 3-3" /></>),
  multiselect: icon(<path d="M10 7h10M10 12h10M10 17h10M5 7h.01M5 12h.01M5 17h.01" />),
  date: CalendarIcon,
  person: icon(<><circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></>),
  checkbox: icon(<><rect x="4.5" y="4.5" width="15" height="15" rx="3" /><path d="m8.5 12 2.5 2.5 4.5-5" /></>),
  link: icon(<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />),
  file: icon(<path d="m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.8-7.7" />),
  reference: LinkIcon,
};

export function PageGlyph({ icon: glyph, kind = 'page' }: { icon: string; kind?: 'page' | 'database' | 'synced' }) {
  return <span className="glyph" aria-hidden="true">{glyph || (kind === 'database' ? <DatabaseIcon /> : <PageIcon />)}</span>;
}
