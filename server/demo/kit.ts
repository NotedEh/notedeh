// What the sample workspace is written with: the routes of NotedEh as one of its people, and short ways to write blocks.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type pg from 'pg';
import * as Y from 'yjs';
import type { ColumnType, Filter, Option, Sort, View } from '../../shared/database.ts';
import { FRAGMENT } from '../../shared/schema.ts';
import type { Role } from '../../shared/permissions.ts';
import { cookieName } from '../accounts.ts';
import { createApp } from '../app.ts';
import type { User } from '../http.ts';
import { hashPassword, hashToken, newToken } from '../passwords.ts';

// --- Writing ---

type Inline = string | { type: string; [key: string]: unknown };
export type Block = { type: string; props?: Record<string, unknown>; content?: unknown; children?: Block[] };
type Inlines = Inline | Inline[];

const run = (words: string, styles = {}): Inline => ({ type: 'text', text: words, styles });
export const bold = (words: string) => run(words, { bold: true });
export const styled = (words: string, styles: Record<string, unknown>) => run(words, styles);
export const link = (words: string, href: string): Inline => ({ type: 'link', href, content: [run(words)] });
export const math = (tex: string): Inline => ({ type: 'math', content: [run(tex)] });
export const day = (date: string): Inline => ({ type: 'date', props: { date } });
export const who = (person: Person): Inline => ({ type: 'person', props: { userId: person.id, name: person.name } });
export const mention = (pageId: string): Inline => ({ type: 'pageMention', props: { pageId } });

const inline = (from: Inlines) => [from].flat().map((one) => (typeof one === 'string' ? run(one) : one));
export const block = (type: string, props: Record<string, unknown> = {}, content?: unknown, children?: Block[]): Block => ({ type, props, ...(content !== undefined && { content }), ...(children && { children }) });
const line = (type: string, props: Record<string, unknown> = {}) => (words: Inlines, children?: Block[]) => block(type, props, inline(words), children);
export const para = line('paragraph');
export const [h1, h2, h3] = [1, 2, 3].map((level) => line('heading', { level }));
export const bullet = line('bulletListItem');
export const numbered = line('numberedListItem');
export const toggle = line('toggleListItem');
export const todo = (words: Inlines, checked = false) => line('checkListItem', { checked })(words);
export const quote = line('quote');
export const callout = (kind: 'info' | 'warning' | 'important', words: Inlines) => line('callout', { kind })(words);
export const code = (language: string, source: string) => block('codeBlock', { language }, source);
export const diagram = (source: string) => block('diagram', {}, source);
export const table = (rows: Inlines[][], widths?: (number | null)[]) => block('table', {}, { type: 'tableContent', columnWidths: widths ?? rows[0].map(() => null), headerRows: 1, rows: rows.map((cells) => ({ cells: cells.map(inline) })) });
export const columns = (...sides: Block[][]) => block('columns', {}, undefined, sides.map((children) => block('column', {}, undefined, children)));
export const tabs = (named: Record<string, Block[]>) => block('tabs', {}, undefined, Object.entries(named).map(([title, children]) => block('tab', { title }, undefined, children)));

// --- Doing ---

export type Person = { id: string; name: string; email: string; role: Role; cookie: string };
export type NewPerson = { name: string; email: string; role: Role; bio?: string; timezone?: string };
type Cells = Record<string, unknown>;
/** `choices` makes a select or multiselect. `to` is the database that a reference points into. */
export type NewColumn = { type: ColumnType; choices?: Record<string, Option['color']>; to?: string; backName?: string };
export type NewView = { name: string; type: View['type']; filters?: [string, string, (string | number)?][]; sorts?: [string, 'asc' | 'desc'][]; hidden?: string[]; groupBy?: string; dateBy?: string; cover?: string; widths?: Record<string, number> };
export type Database = { id: string; views: Record<string, string>; add: (as: Person, title: string, icon: string, cells: Cells) => Promise<string>; change: (as: Person, row: string, cells: Cells) => Promise<void> };
type NewPage = { title: string; icon?: string; in?: string | null; space?: 'workspace' | 'work'; kind?: 'page' | 'database' | 'synced'; wide?: boolean; template?: boolean };

const DAY = 24 * 60 * 60_000;
const FILES = path.join(import.meta.dirname, 'files');

export type Kit = Awaited<ReturnType<typeof startKit>>;

/**
 * Makes the accounts, and then runs NotedEh for itself on a port that only this computer can reach. Everything after that goes through
 * the same routes that the web app uses, so the sample can never hold something that the app would not have made.
 */
export async function startKit(pool: pg.Pool, workspace: string, people: NewPerson[], password: string | null) {
  await pool.query('INSERT INTO workspace (name) VALUES ($1)', [workspace]);
  const crew: Person[] = [];
  for (const { name, email, role, bio = '', timezone = '' } of people) {
    const { rows: [{ id }] } = await pool.query<{ id: string }>(
      // Always the same id, because the color that stands for someone comes from it.
      `INSERT INTO users (id, name, email, role, bio, timezone, ends_at, created_at) VALUES (md5($2)::uuid, $1, $2, $3, $4, $5, CASE WHEN $3 = 'external' THEN now() + interval '60 days' END, now() - interval '80 days') RETURNING id`, [name, email, role, bio, timezone]);
    if (password) await pool.query(`INSERT INTO identities (provider, subject, user_id, secret) VALUES ('password', $1::uuid::text, $1::uuid, $2)`, [id, await hashPassword(password)]);
    const token = newToken();
    await pool.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [hashToken(token), id]);
    crew.push({ id, name, email, role, cookie: `${cookieName()}=${token}` });
  }

  const { server, realtime } = await createApp(pool);
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const times = new Map<string, { made: number; changed: number }>();

  const send = async (as: Person, method: string, route: string, body?: unknown, raw?: Buffer) => {
    const response = await fetch(base + route, { method, headers: { cookie: as.cookie, ...(!raw && body !== undefined && { 'content-type': 'application/json' }) }, body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body) });
    const answer = await response.json();
    if (!response.ok) throw new Error(`The sample workspace could not be made: ${method} ${route} answered ${response.status}, ${answer.error}`);
    return answer;
  };

  const page = async (as: Person, { title, icon, in: parentId = null, space = 'workspace', kind = 'page', wide, template }: NewPage, days = 30): Promise<string> => {
    const { page: { id } } = await send(as, 'POST', '/api/pages', { title, parentId, space, kind });
    const more = { ...(icon && { icon }), ...(wide && { wide }), ...(template && { template }) };
    if (Object.keys(more).length > 0) await send(as, 'PATCH', `/api/pages/${id}`, more);
    times.set(id, { made: days, changed: days });
    return id;
  };

  return {
    crew, send, page,

    /** Puts text on a page. `days` is how long ago that was. Doing it again leaves the earlier text in the history. */
    async write(as: Person, id: string, blocks: Block[], days?: number): Promise<void> {
      const { rows: before } = await pool.query<{ id: string }>('SELECT id FROM page_versions WHERE page_id = $1', [id]);
      await realtime.rewrite(id, { id: as.id, email: as.email, name: as.name, role: as.role } as User, async () => blocks);
      const time = times.get(id)!;
      const at = days ?? time.made;
      time.changed = at;
      await pool.query(`UPDATE page_versions SET started_at = $3, saved_at = $3 WHERE page_id = $1 AND NOT (id = ANY ($2::uuid[]))`, [id, before.map((row) => row.id), new Date(Date.now() - at * DAY)]);
    },

    /** Puts one of the files from the folder next to this one on a page. */
    async file(as: Person, pageId: string, name: string, shown = name): Promise<{ url: string; name: string }> {
      const { url } = await send(as, 'POST', `/api/files?page=${pageId}&name=${encodeURIComponent(shown)}`, undefined, await readFile(path.join(FILES, name)));
      return { url, name: shown };
    },

    async database(as: Person, about: NewPage, fields: Record<string, NewColumn>, views: NewView[], days = 60): Promise<Database> {
      const id = await page(as, { ...about, kind: 'database' }, days);
      const start = await send(as, 'GET', `/api/databases/${id}`);
      for (const column of start.columns) { await send(as, 'DELETE', `/api/columns/${column.id}`); await send(as, 'DELETE', `/api/deleted-columns/${column.id}`); }
      const known = new Map<string, { id: string; type: ColumnType; choices: Map<string, string> }>();
      for (const [name, { type, choices = {}, to, backName }] of Object.entries(fields)) {
        const { id: column } = await send(as, 'POST', `/api/databases/${id}/columns`, { name, type, ...(to && { targetId: to, backName }) });
        const options = new Map<string, string>();
        for (const [label, color] of Object.entries(choices)) options.set(label, (await send(as, 'PATCH', `/api/columns/${column}`, { addOption: { name: label, color } })).option.id);
        known.set(name, { id: column, type, choices: options });
      }
      const columnOf = (name: string) => (name === 'title' ? 'title' : known.get(name)!.id);
      const valueOf = (name: string, value: unknown): unknown => {
        const { type, choices } = known.get(name)!;
        if (type === 'select') return choices.get(value as string);
        if (type === 'multiselect') return (value as string[]).map((one) => choices.get(one));
        return value;
      };
      const made: Record<string, string> = {};
      for (const { name, type, filters = [], sorts = [], hidden = [], groupBy, dateBy, cover, widths = {} } of views) {
        const config = {
          filters: filters.map(([column, op, value]): Filter => ({ column: columnOf(column), op, ...(value !== undefined && { value: valueOf(column, value) as string }) })), sorts: sorts.map(([column, direction]): Sort => ({ column: columnOf(column), direction })),
          hidden: hidden.map(columnOf), widths: Object.fromEntries(Object.entries(widths).map(([column, width]) => [columnOf(column), width])), groupBy: groupBy ? columnOf(groupBy) : null, dateBy: dateBy ? columnOf(dateBy) : null, cover: cover ? columnOf(cover) : 'page',
        };
        made[name] = (await send(as, 'POST', `/api/databases/${id}/views`, { name, type, config })).id;
      }
      // There is always a view, so the ones that every new database starts with only go now.
      for (const view of start.views) await send(as, 'DELETE', `/api/views/${view.id}`);
      const cellsOf = (cells: Cells) => Object.fromEntries(Object.entries(cells).map(([name, value]) => [known.get(name)!.id, valueOf(name, value)]));
      return {
        id, views: made,
        async add(by, title, icon, cells) {
          const { row } = await send(by, 'POST', `/api/databases/${id}/rows`, { title, values: cellsOf(cells) });
          if (icon) await send(by, 'PATCH', `/api/pages/${row.id}`, { icon });
          times.set(row.id, { made: days - 5, changed: days - 5 });
          return row.id;
        },
        async change(by, row, cells) { await send(by, 'PATCH', `/api/rows/${row}`, { values: cellsOf(cells) }); },
      };
    },

    /** Starts a conversation, about the page or about some words on it, and gives back what to answer to. */
    async comment(as: Person, pageId: string, body: string, days: number, about?: string): Promise<string> {
      const { id } = await send(as, 'POST', `/api/pages/${pageId}/comments`, { body, ...(about && { quote: about, anchor: await anchorOf(pool, pageId, about) }) });
      await pool.query('UPDATE comment_threads SET created_at = $2 WHERE id = $1', [id, new Date(Date.now() - days * DAY)]);
      await pool.query('UPDATE comments SET created_at = $2 WHERE thread_id = $1', [id, new Date(Date.now() - days * DAY)]);
      return id;
    },
    async answer(as: Person, thread: string, body: string, days: number, { resolve = false } = {}): Promise<void> {
      const id = randomUUID();
      await send(as, 'POST', `/api/threads/${thread}/comments`, { id, body });
      await pool.query('UPDATE comments SET created_at = $2 WHERE id = $1', [id, new Date(Date.now() - days * DAY)]);
      if (resolve) await send(as, 'PATCH', `/api/threads/${thread}`, { resolved: true });
    },

    /** Everything was made just now. This moves it to when it is supposed to have happened, and ends the sessions. */
    async finish(): Promise<void> {
      await realtime.close();
      await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
      const now = Date.now();
      const list = [...times].map(([id, { made, changed }]) => ({ id, made: new Date(now - made * DAY), changed: new Date(now - changed * DAY) }));
      const moved = (sql: string) => pool.query(sql, [JSON.stringify(list)]);
      const FROM = `FROM jsonb_to_recordset($1::jsonb) AS t (id uuid, made timestamptz, changed timestamptz)`;
      await moved(`UPDATE pages p SET created_at = t.made, updated_at = t.changed ${FROM} WHERE p.id = t.id`);
      await moved(`UPDATE activity a SET at = t.changed ${FROM} WHERE a.page_id = t.id`);
      await moved(`UPDATE row_changes c SET started_at = t.changed, changed_at = t.changed ${FROM} WHERE c.page_id = t.id`);
      await moved(`UPDATE files f SET created_at = t.changed ${FROM} WHERE f.page_id = t.id`);
      // News is as old as what it is about.
      await moved(`UPDATE notifications n SET created_at = t.changed ${FROM} WHERE n.page_id = t.id`);
      await pool.query('UPDATE notifications n SET created_at = c.created_at FROM comments c WHERE c.id = n.comment_id');
      await pool.query(`UPDATE notifications SET read_at = created_at + interval '2 hours' WHERE created_at < now() - interval '5 days'`);
      await pool.query(`UPDATE activity SET at = now() - interval '80 days', ip = NULL WHERE page_id IS NULL`);
      await pool.query('UPDATE activity SET ip = NULL');
      await pool.query('DELETE FROM sessions');
    },
  };
}

/** The place of some words on a page, the way the editor writes it down (web/src/editor/commented.ts). */
async function anchorOf(pool: pg.Pool, pageId: string, words: string): Promise<{ start: unknown; end: unknown }> {
  const { rows: [{ ydoc }] } = await pool.query<{ ydoc: Buffer }>('SELECT ydoc FROM pages WHERE id = $1', [pageId]);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(ydoc));
  const find = (parent: Y.XmlFragment): Y.XmlText | null => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) { if (plain(child).includes(words)) return child; } else if (child instanceof Y.XmlElement) { const found = find(child); if (found) return found; }
    }
    return null;
  };
  const plain = (from: Y.XmlText) => (from.toDelta() as { insert: unknown }[]).map((part) => (typeof part.insert === 'string' ? part.insert : '\uFFFC')).join('');
  const holder = find(doc.getXmlFragment(FRAGMENT));
  if (!holder) throw new Error(`The sample workspace has a comment about words that are not there: ${words}`);
  const from = plain(holder).indexOf(words);
  return { start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(holder, from)), end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(holder, from + words.length, -1)) };
}
