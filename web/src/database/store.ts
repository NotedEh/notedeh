import { HocuspocusProvider, type HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { SCHEMA_VERSION } from '../../../shared/schema.ts';
import { TITLE, type Column, type ColumnType, type DatabaseData, type Option, type Related, type Row, type Value, type Values, type View, type ViewConfig } from '../../../shared/database.ts';
import { api } from '../api.ts';
import { today } from '../dates.ts';
import { useConnected, useSocket } from '../live.ts';
import { isOnline, onSent, seenAt } from '../offline/offline.ts';
import { letGo } from '../offline/text.ts';
import { getMe, updatePageLocally, useMembers, usePage } from '../pages.ts';
import { notifyError } from '../ui.tsx';
import { onPersonalChange } from '../vault/vault.ts';
import type { Names } from '../../../shared/query.ts';
import { t } from '../i18n.ts';

/** One open database. Everything that shows it in this tab shares it. Changes show at once and are then saved. */
export class DatabaseStore {
  readonly id: string;
  readonly socket: HocuspocusProviderWebsocket | null;
  readonly sealed: boolean;
  /** Missing for an encrypted database, which does not go through the live connection. */
  readonly provider?: HocuspocusProvider;
  private stop = () => {};
  data: DatabaseData | null = null;
  error = '';
  users = 0;
  private listeners = new Set<() => void>();
  private stale = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(id: string, socket: HocuspocusProviderWebsocket | null, sealed: boolean) {
    this.id = id;
    this.socket = socket;
    this.sealed = sealed;
    if (sealed || !socket) { this.stop = onPersonalChange(() => this.load()); this.load(); return; }
    this.provider = new HocuspocusProvider({
      websocketProvider: socket, name: id, token: SCHEMA_VERSION,
      // Loading only after joining the channel means that no change can fall in between.
      onSynced: () => this.load(),
      onStateless: ({ payload }) => {
        if (payload === 'all') this.load();
        else if (payload.startsWith('rows:')) this.refresh(payload.slice(5).split(','));
      },
      onAuthenticationFailed: ({ reason }) => { if (reason !== 'outdated') this.fail(t('This database is in the trash or not shared with you.')); },
    });
    this.provider.attach();
    this.stop = onSent(() => this.load());
    if (!isOnline()) this.load();
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };

  private set(data: DatabaseData | null): void {
    this.data = data;
    this.listeners.forEach((listener) => listener());
  }
  private fail(message: string): void { this.error = message; this.set(null); }

  load(): void {
    api<DatabaseData>('GET', `/api/databases/${this.id}`).then((data) => { this.error = ''; this.set(data); }, (error) => {
      if (error.status === 404) this.fail(t('This database is in the trash or not shared with you.'));
      else if (error.status !== 0) notifyError(error);
      else if (!this.data) this.fail(t('This database is not on this device. It shows once you are online again.'));
    });
  }

  private refresh(ids: string[]): void {
    ids.forEach((id) => this.stale.add(id));
    this.timer ??= setTimeout(async () => {
      this.timer = undefined;
      const batch = [...this.stale].slice(0, 100);
      batch.forEach((id) => this.stale.delete(id));
      if (this.stale.size > 0) this.refresh([]);
      try {
        this.merge(batch, await api<{ rows: Row[]; related: Related }>('GET', `/api/databases/${this.id}/rows?ids=${batch.join(',')}`));
      } catch { /* a lost connection reloads everything when it is back */ }
    }, 40);
  }

  /** Takes over the given rows from the server. One that did not come back is gone; one that is new goes last. */
  private merge(ids: string[], { rows, related }: { rows: Row[]; related: Related }): void {
    if (!this.data) return;
    const fresh = new Map(rows.map((row) => [row.id, row]));
    const asked = new Set(ids);
    const kept = this.data.rows.flatMap((row) => {
      if (!asked.has(row.id)) return [row];
      const next = fresh.get(row.id);
      fresh.delete(row.id);
      return next ? [next] : [];
    });
    this.set({ ...this.data, rows: [...kept, ...fresh.values()], related: { ...this.data.related, ...related } });
  }

  /** Saves a change that is already on screen. If that fails, the screen goes back to what the server has. */
  private async save<T = unknown>(method: string, url: string, body?: unknown, more: { was?: Record<string, unknown>; about?: Record<string, unknown> } = {}): Promise<T | undefined> {
    try { return await api<T>(method, url, body, more); } catch (error) { notifyError(error); this.load(); return undefined; }
  }

  private changeRow(id: string, change: (row: Row) => Row): void {
    if (this.data) this.set({ ...this.data, rows: this.data.rows.map((row) => (row.id === id ? change(row) : row)) });
  }

  setValue(rowId: string, columnId: string, value: Value | null, related: Related = {}): void {
    if (this.data) this.data = { ...this.data, related: { ...this.data.related, ...related } };
    const row = this.data?.rows.find((one) => one.id === rowId);
    const { id, name, type, options } = this.data?.columns.find((column) => column.id === columnId) ?? { id: columnId };
    const more = { was: { value: row?.values[columnId] ?? null }, about: { title: row?.title, databaseId: this.id, column: { id, name, type, options } } };
    this.changeRow(rowId, (row) => {
      const values = { ...row.values };
      if (value === null || (Array.isArray(value) && value.length === 0)) delete values[columnId];
      else values[columnId] = value;
      return { ...row, values };
    });
    void this.save('PATCH', `/api/rows/${rowId}`, { values: { [columnId]: value } }, more);
  }

  setTitle(rowId: string, title: string): void {
    const was = this.data?.rows.find((row) => row.id === rowId)?.title;
    this.changeRow(rowId, (row) => ({ ...row, title }));
    updatePageLocally(rowId, { title });
    void this.save('PATCH', `/api/pages/${rowId}`, { title }, { was: { title: was }, about: { title } });
  }

  async addRow(values: Values = {}, title = ''): Promise<Row | undefined> {
    const added = await this.save<{ row: Row; related: Related }>('POST', `/api/databases/${this.id}/rows`, { title, values });
    if (added) this.merge([added.row.id], { rows: [added.row], related: added.related });
    return added?.row;
  }

  /** Copies a row with what is on its page. From a template, that makes a normal row. */
  async copyRow(rowId: string, { use = false } = {}): Promise<string | undefined> {
    const copy = await this.save<{ id: string }>('POST', `/api/pages/${rowId}/copy`, { use });
    // The copy is next to the original, and only the whole list says where that is.
    if (copy) this.load();
    return copy?.id;
  }

  async addTemplate(): Promise<string | undefined> {
    return (await this.save<{ row: Row }>('POST', `/api/databases/${this.id}/rows`, { template: true }))?.row.id;
  }

  moveRow(rowId: string, before: string | null): void {
    if (!this.data || rowId === before) return;
    const row = this.data.rows.find((candidate) => candidate.id === rowId);
    if (!row) return;
    const rows = this.data.rows.filter((other) => other !== row);
    const index = rows.findIndex((other) => other.id === before);
    rows.splice(index === -1 ? rows.length : index, 0, row);
    this.set({ ...this.data, rows });
    void this.save('POST', `/api/pages/${rowId}/move`, { parentId: this.id, before }, { was: { parentId: this.id }, about: { title: row.title } });
  }

  trashRow(rowId: string): void {
    const title = this.data?.rows.find((row) => row.id === rowId)?.title;
    if (this.data) this.set({ ...this.data, rows: this.data.rows.filter((row) => row.id !== rowId) });
    void this.save('DELETE', `/api/pages/${rowId}`, undefined, { was: { seen: seenAt() }, about: { title } });
  }

  addColumn(name: string, type: ColumnType, targetId?: string) { return this.save<{ id: string }>('POST', `/api/databases/${this.id}/columns`, { name, type, targetId }); }
  changeColumn(id: string, change: { name?: string; type?: ColumnType; before?: string | null; option?: Option; removeOption?: string }) {
    if (this.data && change.name) this.set({ ...this.data, columns: this.data.columns.map((column) => (column.id === id ? { ...column, name: change.name! } : column)) });
    return this.save('PATCH', `/api/columns/${id}`, change);
  }
  removeColumn(id: string) { return this.save('DELETE', `/api/columns/${id}`); }
  async addOption(column: Column, name: string): Promise<Option | undefined> {
    const option = (await this.save<{ option: Option }>('PATCH', `/api/columns/${column.id}`, { addOption: { name } }))?.option;
    if (option && this.data) {
      this.set({ ...this.data, columns: this.data.columns.map((other) => (other.id !== column.id || other.options.some((known) => known.id === option.id) ? other : { ...other, options: [...other.options, option] })) });
    }
    return option;
  }

  addView(name: string, type: View['type'], config: Partial<ViewConfig>) { return this.save<{ id: string }>('POST', `/api/databases/${this.id}/views`, { name, type, config }); }
  changeView(id: string, change: { name?: string; config?: Partial<ViewConfig> }): void {
    if (!this.data) return;
    this.set({ ...this.data, views: this.data.views.map((view) => (view.id === id ? { ...view, name: change.name ?? view.name, config: { ...view.config, ...change.config } } : view)) });
    void this.save('PATCH', `/api/views/${id}`, change);
  }
  removeView(id: string) { return this.save('DELETE', `/api/views/${id}`); }

  destroy(): void {
    clearTimeout(this.timer);
    this.stop();
    if (this.provider) { letGo(this.provider); this.provider.destroy(); }
  }
}

const stores = new Map<string, DatabaseStore>();
const nothing = () => () => {};

/** Opens a database for as long as the component is on screen. */
export function useDatabase(id: string | null): DatabaseStore | null {
  const socket = useSocket();
  const [store, setStore] = useState<DatabaseStore | null>(null);
  const page = usePage(id ?? '');
  const known = page !== undefined;
  const sealed = Boolean(page?.sealed);
  useEffect(() => {
    if (!id || (!socket && !sealed) || !known) return;
    const before = stores.get(id);
    const opened = before?.socket === socket && before.sealed === sealed ? before : new DatabaseStore(id, socket, sealed);
    stores.set(id, opened);
    opened.users++;
    setStore(opened);
    return () => {
      opened.users--;
      setStore(null);
      // Moving between a database and its rows should not close and reopen it.
      setTimeout(() => {
        if (opened.users > 0) return;
        if (stores.get(id) === opened) stores.delete(id);
        opened.destroy();
      }, 1000);
    };
  }, [id, socket, known, sealed]);
  // The live connection does not say anything while it is gone, so the copy on this device is asked for.
  const connected = useConnected();
  useEffect(() => { if (!connected && store && !store.data) store.load(); }, [connected, store]);
  useSyncExternalStore(store?.subscribe ?? nothing, () => store?.data ?? store?.error);
  // Sharing changes reach the page tree first. What this person may do here follows from it.
  const level = page?.level;
  useEffect(() => { if (store?.data && level && store.data.level !== level) store.load(); }, [store, level]);
  return store;
}

export function useNames(store: DatabaseStore | null): Names {
  const people = useMembers();
  return { related: store?.data?.related ?? {}, people, me: getMe().id, today: today(), untitled: t('Untitled') };
}

export const TITLE_COLUMN: Column = { id: TITLE, name: t('Name'), type: 'text', options: [], targetId: null };
