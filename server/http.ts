import type { IncomingMessage, ServerResponse } from 'node:http';
import { Problem, type Language, type Values } from '../shared/i18n.ts';
import type { Permission, Role } from '../shared/permissions.ts';

export type User = { id: string; email: string; name: string; role: Role; /** Null: whatever the workspace speaks. */ language?: Language | null; /** For people from outside: when their account is turned off. */ endsAt?: Date | null; /** What their browser asks for, only while they are asking. */ browser?: Language | null };
/** Admins can open and change every page in the workspace. What else they may do is in permissions.ts. */
export const isAdmin = (user: { role: Role }): boolean => user.role === 'super' || user.role === 'admin';
/** People from outside the team, who only get what is shared with them by name or through a group. */
export const isOutside = (user: { role: Role }): boolean => user.role === 'external';

export type Context = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  ip: string;
  user: User | null;
};

/** An error that is safe to show to the person using the app. */
export class HttpError extends Problem {
  status: number;
  details: Record<string, unknown>;
  /** `values` go into the text, where it says so: "At most {max} pages". */
  constructor(status: number, text: string, { values, ...details }: Record<string, unknown> & { values?: Values } = {}) {
    super(text, values);
    this.status = status;
    this.details = details;
  }
}

export type Handler = (ctx: Context) => Promise<unknown>;
/** Everyone, everyone with an account, or whoever has this permission or one of these. */
type Access = 'public' | 'member' | Permission | Permission[];
type Route = { method: string; parts: string[]; access: Access; handler: Handler };

/** Whatever a handler returns is sent as JSON; a handler that answers by itself returns `HANDLED`. */
export const HANDLED = Symbol('handled');

export class Router {
  private routes: Route[] = [];

  add(method: string, path: string, access: Access, handler: Handler): void {
    this.routes.push({ method, parts: path.split('/'), access, handler });
  }

  match(method: string, pathname: string): { route: Route; params: Record<string, string> } | 'wrong-method' | null {
    const parts = pathname.split('/');
    let pathExists = false;
    for (const route of this.routes) {
      if (route.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      const fits = route.parts.every((part, index) => {
        if (!part.startsWith(':')) return part === parts[index];
        params[part.slice(1)] = parts[index];
        return parts[index] !== '';
      });
      if (!fits) continue;
      pathExists = true;
      if (route.method === method) return { route, params };
    }
    return pathExists ? 'wrong-method' : null;
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body ?? {});
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

const BODY_TIMEOUT_MS = 30_000;
export async function readJson(ctx: Context, limit = 64 * 1024): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(ctx.req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Send this request as JSON.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  // Uploads may take long, but this little text may not: someone could keep many of these open to use up the server.
  const slow = setTimeout(() => ctx.req.destroy(), BODY_TIMEOUT_MS);
  try {
    for await (const chunk of ctx.req) {
      size += chunk.length;
      if (size > limit) throw new HttpError(413, 'That is too large to save.');
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(slow);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'The request is not valid JSON.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'The request must be a JSON object.');
  return body as Record<string, unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uuid(value: unknown, label = 'id'): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(400, 'The {label} is not valid.', { values: { label: { text: label } } });
  return value.toLowerCase();
}

export function text(value: unknown, label: string, { min = 0, max = 200 } = {}): string {
  const values = { label: { text: label }, min, max };
  if (typeof value !== 'string') throw new HttpError(400, '{label} is missing.', { values });
  // Postgres cannot store NUL characters, or half of an emoji inside JSON.
  const clean = value.replaceAll('\0', '').toWellFormed().trim();
  if (clean.length < min) throw new HttpError(400, min === 1 ? '{label} is missing.' : '{label} needs at least {min} characters.', { values });
  if (clean.length > max) throw new HttpError(400, '{label} can be at most {max} characters.', { values });
  return clean;
}

/** Whether a browser request came from NotedEh's own pages. Requests without any sign of origin are not from a browser. */
export function isOwnSite(req: IncomingMessage, publicUrl: string): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site === 'same-origin') return true;
  const origin = req.headers.origin;
  // Browsers always send Origin where this is asked. Tools such as curl send neither, and carry no one's cookies.
  if (origin === undefined && site === undefined) return true;
  let host = '';
  try {
    host = new URL(origin ?? '').host;
  } catch { /* "null" or malformed: refused below */ }
  return host !== '' && (host === req.headers.host || host === new URL(publicUrl).host);
}

/** Refuses state-changing requests that another website made on the person's behalf. */
export function assertSameOrigin(req: IncomingMessage, publicUrl: string): void {
  if (req.method === 'GET' || req.method === 'HEAD' || isOwnSite(req, publicUrl)) return;
  throw new HttpError(403, 'This request came from another site, so it was refused.');
}

/** An IPv4 address as people write it. A server that also listens on IPv6 gets it as ::ffff:10.0.0.7. */
const plainAddress = (ip: string) => ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');

/** What to count attempts by. A single IPv6 connection comes with 2^64 addresses, so those count as one. */
export function network(ip: string): string {
  if (!ip.includes(':')) return ip;
  if (ip.includes('.')) return plainAddress(ip);
  const [start, end] = ip.toLowerCase().split('%')[0].split('::').map((part) => part.split(':').filter(Boolean));
  const groups = end ? [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end] : start;
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

/** With n trusted proxies, the client is the nth address from the right; anything further left can be forged. */
export function clientIp(req: IncomingMessage, trustedProxies: number): string {
  const direct = plainAddress(req.socket.remoteAddress ?? 'unknown');
  if (trustedProxies === 0) return direct;
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  return plainAddress(forwarded[Math.max(0, forwarded.length - trustedProxies)] ?? direct);
}
