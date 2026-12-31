// What an import is going to make: worked out from the export first, and saved by import.ts once all of it is known.
import type { ColumnType, Option, Values } from '../../shared/database.ts';
import { say, type Values as Words } from '../../shared/i18n.ts';
import type { Block } from './blocks.ts';

export type Archive = {
  /** Every file in the export, by its place in it. */
  names: string[];
  read: (name: string) => Promise<string>;
  size: (name: string) => number;
  /** Whether NotedEh made it. */
  ours?: boolean;
};

export type Planned<Source = unknown> = {
  id: string; kind: 'page' | 'database'; title: string; icon: string; parent: Planned<Source> | null; source: Source; cells: Values;
  columns: PlannedColumn[]; order: number;
  wide?: boolean;
  /** Who made the page where it is from, and when. */
  origin?: Origin;
  /** What everyone may do with the page and what is inside it, where that is less than changing it. */
  everyone?: 'view' | 'none';
};
/** `user` is the account here with the email address that the export gives for this person. */
export type Origin = { by: string; user: string | null; at: string | null; changed: string | null };
export type PlannedColumn = { id: string; name: string; type: ColumnType; options: Option[]; target: { id: string } | null; relationId: string | null; side: 'a' | 'b' | null };
export type PlannedLink = { relationId: string; a: string; b: string };
/** A file belongs to the first page that has it. It can be on others too, and whoever can open one of them can open the file. */
export type PlannedFile = { id: string; name: string; source: string; page: { id: string }; also: Set<{ id: string }> };

export type Plan = {
  from: 'Notion' | 'Outline' | 'NotedEh' | 'Markdown' | 'CSV';
  pages: Planned[]; databases: Planned[]; links: PlannedLink[]; files: PlannedFile[]; notes: Notes;
  /** Whether the pages at the top have an order of their own. Otherwise they go by name. */
  topInOrder?: boolean;
  /** What no export of this kind has in it. */
  never: string;
  contentOf(page: Planned): Promise<Block[]>;
  /** Called once the text of every page has been read. */
  finish?(): void;
};

/** What did not come along as it was, and where. */
export class Notes {
  readonly found = new Map<string, Map<{ id: string } | null, number>>();
  /** What goes into those texts. */
  readonly values = new Map<string, Words>();
  add(what: string, page: { id: string } | null, values?: Words): void {
    if (values) this.values.set(what, values);
    const pages = this.found.get(what) ?? new Map();
    this.found.set(what, pages.set(page, (pages.get(page) ?? 0) + 1));
  }
}

export const MISSING = say('Files that are not in the export');
export const oneLine = (text: string, max = 500) => text.replace(/\s+/g, ' ').trim().slice(0, max).trim();
export const fileName = (name: string) => name.replace(/[\x00-\x1f\x7f/\\]/g, '').slice(-150) || 'file';
export const urlOf = (file: { id: string; name: string }) => `/files/${file.id}/${encodeURIComponent(file.name)}`;

export type Member = { id: string; name: string; /** Only where the one who imports may know that it belongs to this person. */ email?: string };
/** Finds the account of someone by name. Two people with the same name cannot be told apart. */
export function byName(members: Member[]): (name: string) => Member | undefined {
  const people = new Map<string, Member | null>();
  for (const member of members) people.set(member.name.toLowerCase(), people.has(member.name.toLowerCase()) ? null : member);
  return (name) => people.get(name.toLowerCase()) ?? undefined;
}
