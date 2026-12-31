import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { Hocuspocus, type Document } from '@hocuspocus/server';
import type pg from 'pg';
import { WebSocketServer, type WebSocket } from 'ws';
import * as Y from 'yjs';
import { SCHEMA_VERSION, WORKSPACE_CHANNEL } from '../shared/schema.ts';
import { blocksToText } from '../shared/text.ts';
import { colorOf } from '../shared/people.ts';
import { audience, pageLevel, type Level } from './access.ts';
import { currentUser } from './accounts.ts';
import { DAY, recordVisit } from './activity.ts';
import { address } from './address.ts';
import { blocksToUpdate, docToBlocks, replaceContent } from '../shared/content.ts';
import { jsonOf, transaction, type Queryable } from './db.ts';
import { filesIn, shareFiles } from './files.ts';
import { HttpError, isOwnSite, type User } from './http.ts';
import { newMentions, sendNews, type News } from './notifications.ts';

const PATH = '/collab';
/** Edits within this many minutes of each other become one entry in the page history. */
const VERSION_MINUTES = 10;
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const RECHECK_MS = 60_000;

type SocketContext = { user: User; socket: WebSocket; request: IncomingMessage };
/** Shown to the web app as the reason a page was refused. */
const refuse = (reason: string) => Object.assign(new Error(''), { reason });

/** A database has no text of its own: its live connection only carries news and who is there. */
const mayWrite = (access: { level: Level | null; kind: string }) => access.level === 'edit' && access.kind !== 'database';

type Spot = { type: unknown; tname: unknown; item: unknown; assoc?: unknown };
/** A place in the text, the way Yjs writes it down. Anything else could break the editors that draw it. */
function isSpot(value: unknown): value is Spot {
  const isId = (id: unknown) => id == null || (typeof id === 'object' && Number.isSafeInteger((id as { client: unknown }).client) && Number.isSafeInteger((id as { clock: unknown }).clock));
  const { type, tname, item, assoc } = (value ?? {}) as Spot;
  return typeof value === 'object' && value !== null && isId(type) && isId(item) && (tname == null || typeof tname === 'string') && (type != null || tname != null || item != null) && (assoc === undefined || typeof assoc === 'number');
}

/** What others get to see of someone on a page: who it is, as the server knows it, and where the cursor is. */
function presence(user: User, state: Record<string, unknown>): Record<string, unknown> {
  const { anchor, head } = (state.cursor ?? {}) as Record<string, unknown>;
  const spot = ({ type, tname, item, assoc }: Spot) => ({ type, tname, item, assoc });
  return { ...(state.user !== undefined && { user: { id: user.id, name: user.name, color: colorOf(user.id) } }), cursor: isSpot(anchor) && isSpot(head) ? { anchor: spot(anchor), head: spot(head) } : null };
}

export class Realtime {
  private pool: pg.Pool;
  private hub: Hocuspocus<SocketContext>;
  private sockets = new Set<SocketContext>();
  private wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  /** Who changed each open page since it was last saved. */
  private editors = new Map<string, Set<string>>();
  /** Pages that are being put back to an older version. The mentions in it are not news. */
  private restoring = new Set<string>();
  private timer: NodeJS.Timeout;

  constructor(pool: pg.Pool) {
    this.pool = pool;
    this.hub = new Hocuspocus<SocketContext>({
      quiet: true,
      debounce: 500,
      maxDebounce: 3000,
      onAuthenticate: async ({ documentName, token, context, connectionConfig }) => {
        if (token !== SCHEMA_VERSION) throw refuse('outdated');
        if (documentName === WORKSPACE_CHANNEL) {
          connectionConfig.readOnly = true;
          return;
        }
        const access = /^[0-9a-f-]{36}$/.test(documentName) ? await pageLevel(pool, context.user, documentName) : null;
        if (!access?.level || access.trashed) throw refuse('no-access');
        connectionConfig.readOnly = !mayWrite(access);
        if (access.space === 'workspace') await recordVisit(pool, context.user, documentName, { again: DAY });
      },
      onLoadDocument: async ({ documentName }) => (documentName === WORKSPACE_CHANNEL ? undefined : this.load(documentName)),
      beforeHandleAwareness: async ({ context, document, states, removedClients }) => {
        if (!context) return;
        // Nobody speaks for the tab of someone else.
        for (const connection of document.getConnections()) {
          if ((connection.context as SocketContext).user.id === context.user.id) continue;
          for (const client of document.getClients(connection)) { states.delete(client); removedClients.delete(client); }
        }
        for (const [client, state] of states) if (state) states.set(client, presence(context.user, state));
      },
      onChange: async ({ documentName, context, update }) => {
        if (!context?.user) return;
        // Whoever wrote last is at the end.
        const editors = this.editors.get(documentName) ?? new Set();
        editors.delete(context.user.id);
        this.editors.set(documentName, editors.add(context.user.id));
        // Addresses are plain letters inside an update, so the files that this person put on the page can be found in it.
        const files = filesIn(Buffer.from(update).toString('latin1'));
        await shareFiles(pool, context.user, documentName, files).catch((error) => console.error('Could not share the files on a page:', error));
      },
      onStoreDocument: async ({ documentName, document }) => { if (documentName !== WORKSPACE_CHANNEL) await this.save(documentName, document); },
      afterUnloadDocument: async ({ documentName }) => { this.editors.delete(documentName); },
    });
    this.timer = setInterval(() => { this.recheck().catch((error) => console.error('Could not recheck access:', error)); }, RECHECK_MS);
    this.timer.unref();
  }

  attach(server: Server): void {
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy());
      this.accept(req, socket, head).catch((error) => {
        console.error('Could not open a live connection:', error);
        socket.destroy();
      });
    });
  }

  private async accept(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (req.url?.split('?')[0] !== PATH) return void reject('404 Not Found');
    // Browsers let any site open a socket here with the person's cookies, so the origin decides.
    if (!isOwnSite(req, address.url)) return void reject('403 Forbidden');
    const user = await currentUser(this.pool, req);
    if (!user) return void reject('401 Unauthorized');

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const context: SocketContext = { user, socket: ws, request: req };
      this.sockets.add(context);
      const headers = new Headers();
      const connection = this.hub.handleConnection(ws as never, new Request('http://internal/', { headers }), context);
      ws.on('message', (data: Buffer) => connection.handleMessage(new Uint8Array(data)));
      ws.on('pong', () => connection.touch());
      ws.on('error', () => ws.terminate());
      ws.on('close', (code, reason) => {
        this.sockets.delete(context);
        connection.handleClose({ code, reason: reason.toString() } as never);
      });
    });
  }

  /** Tells every open tab that the page tree, the list of people or the name or look of the workspace changed. Each one then asks for what its user may see. */
  announce(what: 'pages' | 'members' | 'name' = 'pages'): void {
    this.hub.documents.get(WORKSPACE_CHANNEL)?.broadcastStateless(what);
  }

  /** The same for single pages that are not in the tree, such as the rows of a database. Only people who may open one hear about it. */
  async announcePages(ids: string[]): Promise<void> {
    const connections = this.hub.documents.get(WORKSPACE_CHANNEL)?.getConnections() ?? [];
    if (connections.length === 0 || ids.length === 0) return;
    const mayOpen = await audience(this.pool, ids);
    for (const connection of connections) {
      const { user } = connection.context as SocketContext;
      const open = ids.filter((id) => mayOpen(user, id));
      if (open.length > 0) connection.sendStateless(`pages:${open.join(',')}`);
    }
  }

  /** Tells everyone looking at a database which rows to fetch again, or that its columns or views changed. */
  tellDatabase(databaseId: string, rows: string[] | 'all'): void {
    this.hub.documents.get(databaseId)?.broadcastStateless(rows === 'all' || rows.length > 100 ? 'all' : `rows:${rows.join(',')}`);
  }

  /** Tells everyone who has a page open that something next to its text changed. */
  tellPage(pageId: string, what: 'comments'): void {
    this.hub.documents.get(pageId)?.broadcastStateless(what);
  }

  /** Tells these people, in every tab they have open, that there is news for them. */
  tellPeople(ids: string[], what: 'notifications' | 'vault' | 'reviews' = 'notifications'): void {
    for (const connection of this.hub.documents.get(WORKSPACE_CHANNEL)?.getConnections() ?? []) {
      if (ids.includes((connection.context as SocketContext).user.id)) connection.sendStateless(what);
    }
  }

  /**
   * Compares every open connection with what its user may do now, and drops the ones that no
   * longer match. The browser reconnects by itself and gets the new rights.
   */
  async recheck(): Promise<void> {
    const stale = new Set<SocketContext>();
    for (const context of this.sockets) {
      const user = await currentUser(this.pool, context.request);
      if (!user) stale.add(context);
      else context.user = user;
    }
    for (const [name, document] of this.hub.documents) {
      if (name === WORKSPACE_CHANNEL) continue;
      for (const connection of document.getConnections()) {
        const context = connection.context as SocketContext;
        if (stale.has(context)) continue;
        const access = await pageLevel(this.pool, context.user, name);
        if (!access?.level || access.trashed || connection.readOnly === mayWrite(access)) stale.add(context);
      }
    }
    for (const { socket } of stale) socket.close(4001, 'Access changed');
  }

  private async load(pageId: string): Promise<Uint8Array> {
    return transaction(this.pool, async (db) => {
      const { rows } = await db.query<{ ydoc: Buffer | null; content: unknown[]; title: string }>('SELECT ydoc, content, title FROM pages WHERE id = $1 FOR UPDATE', [pageId]);
      const page = rows[0];
      if (!page) throw refuse('no-access');
      if (page.ydoc) return new Uint8Array(page.ydoc);
      // New, written before live collaboration, or made by an import. The converted form is saved right away:
      // converting twice would give two copies of the text to anyone who had the first one open.
      const update = blocksToUpdate(page.content);
      await db.query('UPDATE pages SET ydoc = $2 WHERE id = $1', [pageId, Buffer.from(update)]);
      if (page.content.length > 0) await db.query('INSERT INTO page_versions (page_id, title, content, sealed) VALUES ($1, $2, $3, true)', [pageId, page.title, JSON.stringify(page.content)]);
      return update;
    });
  }

  private async save(pageId: string, document: Document): Promise<void> {
    const editors = [...(this.editors.get(pageId) ?? [])];
    this.editors.delete(pageId);
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    let content: string | null = null;
    let words: string | null = null;
    try {
      content = jsonOf(docToBlocks(document));
      words = blocksToText(JSON.parse(content));
    } catch (error) {
      // The live form is what matters. Losing the readable copy for now is better than losing the edit.
      console.error(`Could not read the content of page ${pageId}:`, error);
    }
    let news: News[] = [];
    try {
      await transaction(this.pool, async (db) => {
        if (content?.includes('"person"') && !this.restoring.has(pageId)) {
          const { rows: [before] } = await db.query<{ content: unknown[] }>('SELECT content FROM pages WHERE id = $1 FOR UPDATE', [pageId]);
          if (before) news = await newMentions(db, pageId, before.content, JSON.parse(content));
        }
        const { rows } = await db.query<{ title: string }>(
          `UPDATE pages SET ydoc = $2, content = coalesce($3::jsonb, content), body = coalesce($5, body), updated_at = now(), updated_by = coalesce($4, updated_by) WHERE id = $1 RETURNING title`,
          [pageId, state, content, editors.at(-1) ?? null, words],
        );
        if (rows[0] && content !== null) await addVersion(db, pageId, rows[0].title, content, editors);
      });
    } catch (error) {
      const since = this.editors.get(pageId) ?? new Set();
      this.editors.set(pageId, new Set([...editors.filter((id) => !since.has(id)), ...since]));
      throw error;
    }
    // The page is saved by now, so trouble here must not make it look as if it was not.
    await sendNews(this.pool, this, editors.at(-1) ?? null, news).catch((error) => console.error('Could not tell people about a mention:', error));
  }

  /** Whether someone has this page open. Then what is in the database can be a few seconds old. */
  isOpen(pageId: string): boolean { return this.hub.documents.has(pageId); }

  async restore(pageId: string, versionId: string, user: User): Promise<void> {
    const { rows } = await this.pool.query<{ content: unknown[] }>('SELECT content FROM page_versions WHERE id = $1 AND page_id = $2', [versionId, pageId]);
    if (!rows[0]) throw new HttpError(404, 'That version no longer exists.');
    await this.rewrite(pageId, user, async () => rows[0].content);
  }

  /** Replaces the text of a page, for everyone who has it open too. `make` gets what is there now, and can still refuse. */
  async rewrite(pageId: string, user: User, make: (now: unknown[]) => Promise<unknown[]>): Promise<void> {
    const direct = await this.hub.openDirectConnection(pageId, { user } as SocketContext);
    try {
      const document = direct.document!;
      const content = await make(docToBlocks(document));
      // Keep what is there now as its own entry, so that this can itself be undone.
      await document.saveMutex.runExclusive(() => this.save(pageId, document));
      await this.pool.query('UPDATE page_versions SET sealed = true WHERE page_id = $1 AND NOT sealed', [pageId]);
      this.restoring.add(pageId);
      await direct.transact((doc) => replaceContent(doc, content));
      await document.saveMutex.runExclusive(() => this.save(pageId, document));
    } finally {
      this.restoring.delete(pageId);
      await direct.disconnect();
    }
    await this.pool.query('UPDATE page_versions SET sealed = true WHERE page_id = $1 AND NOT sealed', [pageId]);
  }

  /** Writes down what someone wrote without a connection, and what the page says before that is added to it. Neither is changed again. */
  async keepOffline(pageId: string, user: User, content: unknown[]): Promise<{ before: string | null }> {
    try { blocksToUpdate(content); } catch { throw new HttpError(400, 'That text cannot be read.'); }
    const direct = await this.hub.openDirectConnection(pageId, { user } as SocketContext);
    try { await direct.document!.saveMutex.runExclusive(() => this.save(pageId, direct.document!)); } finally { await direct.disconnect(); }
    return transaction(this.pool, async (db) => {
      await db.query('UPDATE page_versions SET sealed = true WHERE page_id = $1 AND NOT sealed', [pageId]);
      const { rows: [last] } = await db.query<{ id: string }>('SELECT id FROM page_versions WHERE page_id = $1 AND NOT offline ORDER BY saved_at DESC LIMIT 1', [pageId]);
      await db.query(
        `INSERT INTO page_versions (page_id, title, content, authors, sealed, offline, saved_at)
         SELECT id, title, $2, ARRAY[$3::uuid], true, true, clock_timestamp() FROM pages WHERE id = $1
           AND NOT EXISTS (SELECT 1 FROM page_versions WHERE page_id = $1 AND offline AND authors = ARRAY[$3::uuid] AND content = $2::jsonb AND saved_at > now() - interval '1 day')`,
        [pageId, jsonOf(content), user.id],
      );
      return { before: last?.id ?? null };
    });
  }

  /** Saves everything still in memory and ends every connection. */
  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.hub.destroy();
    for (const { socket } of this.sockets) socket.close(1001, 'Restarting');
  }
}

async function addVersion(db: Queryable, pageId: string, title: string, content: string, authors: string[]): Promise<void> {
  const { rows } = await db.query<{ id: string; open: boolean; same: boolean }>(
    `SELECT id, NOT sealed AND started_at > now() - make_interval(mins => $2) AS open, content = $3::jsonb AS same
     FROM page_versions WHERE page_id = $1 AND NOT offline ORDER BY saved_at DESC LIMIT 1`,
    [pageId, VERSION_MINUTES, content],
  );
  const last = rows[0];
  if (last?.same) return;
  if (last?.open) {
    await db.query(
      `UPDATE page_versions SET title = $2, content = $3, saved_at = clock_timestamp(),
         authors = (SELECT coalesce(array_agg(DISTINCT a), '{}') FROM unnest(authors || $4::uuid[]) a) WHERE id = $1`,
      [last.id, title, content, authors],
    );
  } else {
    await db.query('INSERT INTO page_versions (page_id, title, content, authors, saved_at) VALUES ($1, $2, $3, $4, clock_timestamp())', [pageId, title, content, authors]);
  }
}
