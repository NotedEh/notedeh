// The door of the demo: node server/demo/door.ts
//
// Gives every visitor a copy of the sample workspace (copies.ts), hands on what their browser asks for, and ends the copy again. It is the
// only part that anyone can reach. It needs a Postgres of its own, because it makes and deletes databases and accounts in it.
import { timingSafeEqual } from 'node:crypto';
import http, { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { inEnglish, nearest, STANDARD } from '../../shared/i18n.ts';
import { config } from '../config.ts';
import { createPool, waitForDatabase } from '../db.ts';
import { clientIp, HttpError, isOwnSite, network, sendJson } from '../http.ts';
import { speakerFor } from '../language.ts';
import { hashToken } from '../passwords.ts';
import { RateLimit } from '../ratelimit.ts';
import { createStatic } from '../static.ts';
import { Copies, MOST_MB, type Copy, type Limits } from './copies.ts';
import { KEY_HEADER } from './mode.ts';
import { joinPage, privacyPage, startPage, type Trouble } from './pages.ts';

const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
/** For one copy, in ten seconds. The app itself stays far below. */
const REQUESTS = 600;
const SOCKETS = 40;
/** What only means something between two neighbours, and what a visitor could use to pretend. */
const NOT_HANDED_ON = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', KEY_HEADER]);

export type Settings = Limits & { startsPerHour: number; closed: boolean; publicUrl: string; databaseUrl: string; folder: string; webDir: string; trustedProxies: number };

const same = (given: string, wanted: string) => timingSafeEqual(hashToken(given), hashToken(wanted));

export async function openDoor(settings: Settings): Promise<{ server: Server; copies: Copies; close: (options?: { clean?: boolean }) => Promise<void> }> {
  const { publicUrl, databaseUrl, folder, webDir, trustedProxies } = settings;
  const db = createPool(databaseUrl);
  await waitForDatabase(db);
  const copies = new Copies(db, { databaseUrl, folder, publicUrl, webDir, limits: settings });
  await copies.clear();
  if (!settings.closed) await copies.prepare();
  const serveStatic = await createStatic(webDir);
  const starts = new RateLimit(settings.startsPerHour, 3600_000);
  const guesses = new RateLimit(60, 3600_000);
  // What the privacy page promises.
  const forgetting = setInterval(() => { starts.forget(); guesses.forget(); }, 60_000);
  const secure = publicUrl.startsWith('https:');
  // As in accounts.ts: other subdomains cannot plant this one, and browsers only take it over HTTPS.
  const cookieName = secure ? '__Host-notedeh-demo' : 'notedeh-demo';
  const setCookie = (res: ServerResponse, value: string) => { res.appendHeader('set-cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${value ? '' : '; Max-Age=0'}`); };
  const used = new Map<string, { count: number; until: number }>();

  const copyOf = (req: IncomingMessage): Copy | null => {
    const value = (req.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? '';
    const [id, secret = ''] = value.split('.');
    const copy = copies.get(id);
    return copy && same(secret, copy.secret) ? copy : null;
  };
  /** Too much at once from the browsers of one copy. */
  const isBusy = (copy: Copy): boolean => {
    const now = Date.now();
    const entry = used.get(copy.id);
    if (!entry || entry.until <= now) {
      if (used.size > 1000) for (const [id, { until }] of used) if (until <= now) used.delete(id);
      used.set(copy.id, { count: 1, until: now + 10_000 });
      return false;
    }
    return ++entry.count > REQUESTS;
  };
  const headersFor = (req: IncomingMessage, copy: Copy) => {
    const named = new Set(String(req.headers.connection ?? '').toLowerCase().split(',').map((name) => name.trim()));
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !NOT_HANDED_ON.has(name) && !named.has(name)));
    if (typeof headers.cookie === 'string') headers.cookie = headers.cookie.split(';').filter((part) => !part.trim().startsWith(`${cookieName}=`)).join(';');
    return { ...headers, [KEY_HEADER]: copy.key };
  };

  const handOn = (req: IncomingMessage, res: ServerResponse, copy: Copy): void => {
    if (Number(req.headers['content-length'] ?? 0) > MOST_MB * 1024 * 1024) {
      res.setHeader('connection', 'close');
      return void sendJson(res, 413, { error: inEnglish('Files can be at most {mb} MB.', { mb: MOST_MB }), text: 'Files can be at most {mb} MB.', values: { mb: MOST_MB } });
    }
    copy.usedAt = Date.now();
    // The app asks for this once it runs in a browser.
    copy.entered ||= req.url === '/api/pages';
    const headers = headersFor(req, copy);
    const onward = http.request({ socketPath: copy.socket, method: req.method, path: req.url, agent: copy.agent, headers: { ...headers, ...(req.headers['transfer-encoding'] && { 'transfer-encoding': 'chunked' }) } }, (answer) => {
      const sent = Object.fromEntries(Object.entries(answer.headers).filter(([name]) => name !== 'connection' && name !== 'keep-alive' && name !== 'transfer-encoding'));
      res.writeHead(answer.statusCode ?? 500, { ...sent, 'x-robots-tag': 'noindex, nofollow' });
      answer.on('error', () => res.destroy()).pipe(res);
    });
    onward.on('error', () => { if (res.headersSent) res.destroy(); else if (copy.ended) sendEnded(res); else sendJson(res, 500, { error: 'Something went wrong on the server. Try again in a moment.' }); });
    res.on('close', () => { if (!res.writableFinished) onward.destroy(); });
    req.pipe(onward);
  };
  const sendEnded = (res: ServerResponse) => sendJson(res, 410, { error: 'This demo has ended', demo: 'ended' });

  /** Signs the browser in as someone in the copy, and leads it there. */
  const enter = async (res: ServerResponse, copy: Copy, role: string): Promise<void> => {
    const cookies = await new Promise<string[]>((resolve, reject) => {
      const body = JSON.stringify({ role });
      http.request({ socketPath: copy.socket, method: 'POST', path: '/api/demo/person', agent: copy.agent, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), [KEY_HEADER]: copy.key } }, (answer) => {
        answer.resume();
        if (answer.statusCode === 200) resolve(answer.headers['set-cookie'] ?? []); else reject(new Error(`A copy did not let someone in: ${answer.statusCode}`));
      }).on('error', reject).end(body);
    });
    setCookie(res, `${copy.id}.${copy.secret}`);
    for (const cookie of cookies) res.appendHeader('set-cookie', cookie);
    res.writeHead(303, { location: '/', 'cache-control': 'no-store' }).end();
  };

  const server = createServer(async (req, res) => {
    const speaker = speakerFor(nearest(String(req.headers['accept-language'] ?? '').slice(0, 500).split(',').map((one) => one.split(';')[0].trim()).filter((tag) => /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(tag))) ?? STANDARD);
    const page = (html: string, status = 200) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_POLICY, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-robots-tag': 'noindex, nofollow' });
      res.end(req.method === 'HEAD' ? undefined : html);
    };
    // Not 503: the app would take that for a server that is away for a moment, and open what it kept.
    const trouble = (what: Trouble) => page(startPage(speaker, settings, { trouble: what }), what === 'enough' ? 429 : what === 'failed' ? 500 : 200);
    try {
      let url: URL;
      try { url = new URL(req.url ?? '/', 'http://internal'); } catch { return void sendJson(res, 400, { error: 'That address is not valid.' }); }
      const at = url.pathname;
      if (at === '/robots.txt') return void res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nDisallow: /\n');
      if (at === '/api/health') return void sendJson(res, 200, { ok: true });
      const copy = copyOf(req);
      if (!at.startsWith('/demo/')) {
        if (copy && isBusy(copy)) return void sendJson(res, 429, { error: 'Too many attempts. Try again in a minute.' });
        if (copy) return void handOn(req, res, copy);
        if (at.startsWith('/api/') || at.startsWith('/files/')) return void sendEnded(res);
        // Only the icon and the like. Everything else is the page where a demo starts.
        if (/^\/[\w.-]+\.(svg|png|ico|webmanifest)$/.test(at) && await serveStatic(req, res, at)) return;
        return void (settings.closed ? trouble('closed') : page(startPage(speaker, settings)));
      }

      if (at === '/demo/status') return void sendJson(res, 200, { open: !settings.closed, copies: copies.count, most: settings.copies });
      if (at === '/demo/privacy') return void page(privacyPage(speaker, settings));
      if (at === '/demo/ended') { if (!copy) setCookie(res, ''); return void page(startPage(speaker, settings, { ended: true })); }
      const from = network(clientIp(req, trustedProxies));
      const invited = /^\/demo\/join\/([0-9a-f]{16})\.([\w-]{10,100})$/.exec(at);
      if (invited) {
        guesses.take(from);
        const joined = copies.get(invited[1]);
        if (!joined || !same(invited[2], joined.invite)) return void page(startPage(speaker, settings, { ended: true }), 404);
        if (req.method !== 'POST') return void page(joinPage(speaker, `${invited[1]}.${invited[2]}`));
        if (!isOwnSite(req, publicUrl)) return void trouble('failed');
        return void await enter(res, joined, 'member');
      }
      if ((at === '/demo/start' || at === '/demo/again') && req.method === 'POST') {
        if (!isOwnSite(req, publicUrl)) return void trouble('failed');
        if (settings.closed) return void trouble('closed');
        // Whoever starts over gives one back. When they may not start another, they keep the one they have.
        const back = at === '/demo/again' && copy ? 1 : 0;
        if (copies.countFrom(from) - (copy?.from === from ? back : 0) >= settings.perAddress) return void trouble('enough');
        if (copies.count - back >= settings.copies) return void trouble('full');
        try { starts.take(from); } catch { return void trouble('enough'); }
        if (back) await copies.end(copy!);
        return void await enter(res, await copies.start(from), 'super');
      }
      res.writeHead(303, { location: '/' }).end();
    } catch (error) {
      if (!(error instanceof HttpError)) console.error('The demo could not answer:', error);
      if (res.headersSent) res.destroy(); else trouble(error instanceof HttpError ? 'enough' : 'failed');
    }
  });
  server.requestTimeout = 120_000;

  // Live editing. The first answer comes from the copy too, and after that it is only passed on.
  server.on('upgrade', (req, socket: Duplex, head) => {
    socket.on('error', () => socket.destroy());
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    const copy = copyOf(req);
    if (!copy) return void refuse('410 Gone');
    if (copy.open.size >= SOCKETS || isBusy(copy)) return void refuse('429 Too Many Requests');
    copy.open.add(socket);
    socket.on('close', () => { copy.open.delete(socket); copy.usedAt = Date.now(); });
    const onward = http.request({ socketPath: copy.socket, path: req.url, headers: { ...headersFor(req, copy), connection: 'Upgrade', upgrade: req.headers.upgrade ?? 'websocket' } });
    onward.on('upgrade', (answer, inner, first) => {
      inner.on('error', () => socket.destroy()).on('close', () => socket.destroy());
      socket.on('close', () => inner.destroy());
      const lines = [`HTTP/1.1 101 Switching Protocols`];
      for (let at = 0; at < answer.rawHeaders.length; at += 2) lines.push(`${answer.rawHeaders[at]}: ${answer.rawHeaders[at + 1]}`);
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (first.length > 0) socket.write(first);
      if (head.length > 0) inner.write(head);
      inner.pipe(socket).pipe(inner);
    });
    onward.on('response', (answer) => { answer.resume(); refuse(`${answer.statusCode} ${answer.statusMessage}`); });
    onward.on('error', () => socket.destroy());
    onward.end();
  });

  return {
    server, copies,
    close: async (options) => {
      clearInterval(forgetting);
      server.close();
      server.closeAllConnections();
      await copies.close(options);
      await db.end();
    },
  };
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const number = (name: string, usual: number, least = 0): number => {
    const value = process.env[name] ? Number(process.env[name]) : usual;
    if (!Number.isInteger(value) || value < least) throw new Error(`${name} must be a whole number from ${least}, got "${process.env[name]}"`);
    return value;
  };
  const closed = /^(on|true|yes|1)$/i.test(process.env.DEMO_CLOSED ?? '');
  const door = await openDoor({
    copies: number('DEMO_COPIES', 20, 1), perAddress: number('DEMO_PER_ADDRESS', 3, 1), startsPerHour: number('DEMO_STARTS_PER_HOUR', 10, 1), idleMinutes: number('DEMO_IDLE_MINUTES', 30), hours: number('DEMO_HOURS', 3), copyMb: number('DEMO_COPY_MB', 150, 50),
    closed, publicUrl: config.publicUrl, databaseUrl: config.databaseUrl, folder: path.join(config.dataDir, 'copies'), webDir: config.webDir, trustedProxies: config.trustedProxies,
  });
  door.server.listen(config.port, () => console.log(`The demo of NotedEh is ${closed ? 'closed' : 'running'} at ${config.publicUrl}`));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void door.close().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
}
