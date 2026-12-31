// Comments are plain text in which a person is written as @[user id]. People see and type names.
import type { Person } from './api.ts';
import { getMembers } from './pages.ts';
import { t } from './i18n.ts';

const TOKEN = /@\[([0-9a-f-]{36})\]/g;
const nameOf = (id: string) => getMembers().find((member) => member.id === id)?.name ?? t('Someone');

export type Piece = { type: 'text' | 'person' | 'link'; text: string; id?: string };

export function piecesOf(body: string): Piece[] {
  return body.split(/(@\[[0-9a-f-]{36}\]|https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/).filter(Boolean).map((text): Piece => {
    const id = /^@\[([0-9a-f-]{36})\]$/.exec(text)?.[1];
    return id ? { type: 'person', text: `@${nameOf(id)}`, id } : { type: /^https?:\/\//.test(text) ? 'link' : 'text', text };
  });
}

/** The text with names, as someone would type it. The end can be cut off in the middle of a person. */
export const membersIn = (body: string) => body.replace(TOKEN, (_all, id: string) => `@${nameOf(id)}`).replace(/@\[[0-9a-f-]*$/, '…');

/** The text with ids. `picked` decides between people with the same name. */
export function withIds(text: string, picked: Map<string, string>): string {
  const people = [...getMembers()].filter((member) => !member.disabled).sort((a, b) => b.name.length - a.name.length);
  let out = '';
  for (let at = 0; at < text.length;) {
    const person = text[at] === '@' && !/[\p{L}\p{N}]/u.test(text[at - 1] ?? '') && people.find(({ name }) => (
      text.slice(at + 1, at + 1 + name.length).toLowerCase() === name.toLowerCase() && !/[\p{L}\p{N}]/u.test(text[at + 1 + name.length] ?? '')
    ));
    if (person) { out += `@[${picked.get(person.name) ?? person.id}]`; at += 1 + person.name.length; } else out += text[at++];
  }
  return out;
}

/** The people that fit what is typed after an @ right in front of the cursor, and where that @ is. */
export function suggestPeople(text: string, cursor: number): { at: number; people: Person[] } | null {
  const before = text.slice(0, cursor);
  const at = before.lastIndexOf('@');
  if (at === -1 || /[\p{L}\p{N}]/u.test(before[at - 1] ?? '')) return null;
  const typed = before.slice(at + 1).toLowerCase();
  if (typed.length > 40 || typed.includes('\n')) return null;
  const people = getMembers().filter((member) => !member.disabled && (member.name.toLowerCase().startsWith(typed) || member.name.toLowerCase().split(' ').some((word) => word.startsWith(typed)))).slice(0, 6);
  return people.length > 0 ? { at, people } : null;
}
