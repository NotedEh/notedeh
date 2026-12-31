import type { Values } from '../shared/i18n.ts';
import { lookup } from 'node:dns';
import http, { type IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { address } from './address.ts';
import { stayInside } from './demo/inside.ts';
import { HANDLED, HttpError, readJson, text, type Router } from './http.ts';
import { RateLimit } from './ratelimit.ts';
import { settings } from './settings.ts';

const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 6000;
const MAX_PICTURE_BYTES = 25 * 1024 * 1024;
const PICTURE_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 4;
/** Longer tags are not read. */
const MAX_TAG = 5000;

// The server may sit in a network with things that are not meant for everyone who can sign in here, such as
// routers and cloud metadata services. So it only ever connects to public addresses.
const closed = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) closed.addSubnet(network, bits, 'ipv4');
const open6 = new BlockList();
open6.addSubnet('2000::', 3, 'ipv6');
// Ranges inside the public one that lead to, or stand for, IPv4 addresses, and the one for examples.
const closed6 = new BlockList();
for (const [network, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) closed6.addSubnet(network, bits, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !closed.check(address, 'ipv4');
  return family === 6 && open6.check(address, 'ipv6') && !closed6.check(address, 'ipv6');
}

/** Checks the address that is really connected to, so a name cannot point elsewhere between a check and the connection. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    const allowed = addresses.filter(({ address }) => isPublicAddress(address));
    if (allowed.length === 0) return callback(new Error('Not a public address'), '', 0);
    if (options.all) (callback as (error: null, found: typeof allowed) => void)(null, allowed);
    else callback(null, allowed[0].address, allowed[0].family);
  });
};

function parseAddress(value: string, base?: URL): URL | null {
  let url: URL;
  try { url = new URL(value, base); } catch { return null; }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.port !== '' || url.username || url.password) return null;
  // A literal address never goes through the lookup above.
  return isIP(host) && !isPublicAddress(host) ? null : url;
}

type Answer = { redirect: string } | { html: string; headers: IncomingHttpHeaders; picture?: Buffer };

/** Reads the top of a web page. With `pictures`, also a whole picture of at most that many bytes. */
function fetchPage(url: URL, signal: AbortSignal, pictures = 0): Promise<Answer> {
  stayInside();
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).get(url, {
      lookup: publicLookup, signal, agent: false, headers: { accept: pictures ? 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,text/html;q=0.5' : 'text/html', 'user-agent': 'Mozilla/5.0 (compatible; NotedEh link preview)', 'accept-encoding': 'identity' },
    }, (response) => {
      const { statusCode = 0, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location) { response.destroy(); resolve({ redirect: headers.location }); return; }
      if (statusCode === 200 && pictures && /^image\//i.test(headers['content-type'] ?? '')) {
        const parts: Buffer[] = [];
        let left = pictures;
        response.on('data', (chunk: Buffer) => { parts.push(chunk); left -= chunk.length; if (left < 0) response.destroy(new Error('That picture is too large')); });
        response.on('end', () => resolve({ html: '', headers, picture: Buffer.concat(parts) }));
        response.on('error', reject);
        return;
      }
      if (statusCode !== 200 || !/^(text\/html|application\/xhtml\+xml)/i.test(headers['content-type'] ?? '')) { response.destroy(); resolve({ html: '', headers }); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => {
        const bytes = Buffer.concat(chunks);
        const named = /charset=["']?([\w-]+)/i.exec(headers['content-type'] ?? '')?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1] ?? 'utf-8';
        let decoder: TextDecoder;
        try { decoder = new TextDecoder(named); } catch { decoder = new TextDecoder(); }
        resolve({ html: decoder.decode(bytes), headers });
      };
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        // What is needed sits at the top of a page, so the rest of a long one can stay where it is.
        if (size > MAX_BYTES) { finish(); response.destroy(); }
      });
      response.on('end', finish);
      response.on('error', reject);
    });
    request.on('error', reject);
  });
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
const decode = (value: string) => value.replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, name: string) => {
  if (!name.startsWith('#')) return ENTITIES[name.toLowerCase()] ?? whole;
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
const clean = (value: string | undefined, max: number) => decode(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export type Preview = { url: string; title: string; description: string; image: string; icon: string };

/** The tags with these names, and the words behind each. Goes through the page once, whatever is in it: a page made to be slow must not hold up the server. */
function* tagsOf(html: string, names: string[]): Generator<{ name: string; attributes: Map<string, string>; text: string }> {
  for (let at = html.indexOf('<'); at !== -1; at = html.indexOf('<', at + 1)) {
    const name = /^[a-z]+(?![\w:-])/i.exec(html.slice(at + 1, at + 12))?.[0].toLowerCase();
    if (!name || !names.includes(name)) continue;
    const end = html.indexOf('>', at);
    if (end === -1) return;
    const tag = end - at > MAX_TAG ? '' : html.slice(at + 1 + name.length, end);
    // An attribute only starts where a word does. Trying from every letter of a long word would take forever.
    const attributes = new Map([...tag.matchAll(/(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '']));
    const next = html.slice(end + 1, end + 2001);
    yield { name, attributes, text: next.includes('<') ? next.slice(0, next.indexOf('<')) : next };
    at = end;
  }
}

/** Reads the few things a bookmark shows. The answer is plain text and web addresses, never markup. */
export function readPreview(html: string, url: URL): Preview {
  const meta = new Map<string, string>();
  let icon = '';
  let title = '';
  for (const { name, attributes: found, text: words } of tagsOf(html, ['meta', 'link', 'title'])) {
    if (name === 'title') { title ||= words; continue; }
    if (name === 'link') {
      if (!icon && /(^|\s)icon(\s|$)/i.test(found.get('rel') ?? '')) icon = found.get('href') ?? '';
      continue;
    }
    const key = (found.get('property') ?? found.get('name') ?? '').toLowerCase();
    if (key && !meta.has(key)) meta.set(key, found.get('content') ?? '');
  }
  const address = (value: string | undefined) => {
    const found = value ? parseAddress(decode(value).trim(), url) : null;
    return found && found.href.length <= 2000 ? found.href : '';
  };
  return {
    url: url.href,
    title: clean(meta.get('og:title') || meta.get('twitter:title') || title, 300),
    description: clean(meta.get('og:description') || meta.get('description') || meta.get('twitter:description'), 500),
    image: address(meta.get('og:image') || meta.get('twitter:image')),
    icon: address(icon || '/favicon.ico'),
  };
}

/** Whether a site lets NotedEh show it in a frame. Browsers follow these two headers, and the newer one wins. */
export function allowsEmbedding(headers: IncomingHttpHeaders, own: URL): boolean {
  const rules = String(headers['content-security-policy'] ?? '').split(/[;,]/).map((rule) => rule.trim().toLowerCase().split(/\s+/)).filter(([name]) => name === 'frame-ancestors');
  if (rules.length === 0) return !/deny|sameorigin/i.test(String(headers['x-frame-options'] ?? ''));
  return rules.every(([, ...sources]) => sources.some((source) => {
    if (source === '*' || source === own.protocol) return true;
    const [, scheme, host, port] = /^(?:([a-z]+:)\/\/)?([^/:]+)(?::(\d+|\*))?/.exec(source) ?? [];
    if (!host || (scheme && scheme !== own.protocol) || (port && port !== '*' && port !== own.port)) return false;
    return host === own.hostname || (host.startsWith('*.') && own.hostname.endsWith(host.slice(1)));
  }));
}

/** Links from a search result, a mail or a chat app often lead through the site they were copied from. */
const PASSES_ON = /^(?:www\.)?google\.(?:com?\.)?[a-z]{2,3}$|^(?:l|lm)\.(?:facebook|instagram)\.com$|^(?:www\.)?youtube\.com$|^(?:t\.co|lnkd\.in|bit\.ly|tinyurl\.com|slack-redir\.net)$|\.safelinks\.protection\.outlook\.com$/;
export const isPassingOn = (url: URL) => PASSES_ON.test(url.hostname) && (!/google|youtube/.test(url.hostname) || /^\/(?:url|goto|redirect|imgres)$/.test(url.pathname));

/** Where such a link leads, when it says so itself. */
export function writtenTarget(url: URL): string | null {
  if (!isPassingOn(url)) return null;
  // The address of a picture found with Google holds the words that were searched for as `q`, and the page with the picture.
  for (const name of url.pathname === '/imgres' ? ['imgrefurl'] : ['q', 'url', 'u']) {
    const value = url.searchParams.get(name);
    if (value && /^https?:\/\//i.test(value)) return value;
  }
  return null;
}

/** The picture that a link from a search for pictures is about. The link itself leads to a page of the search engine. */
export function writtenPicture(url: URL): string | null {
  const host = url.hostname.replace(/^www\./, '');
  const name = /^google\.(?:com?\.)?[a-z]{2,3}$/.test(host) && url.pathname === '/imgres' ? 'imgurl'
    : /^(?:[\w-]+\.)?bing\.com$/.test(host) && url.pathname.startsWith('/images/') ? 'mediaurl'
    : host === 'external-content.duckduckgo.com' ? 'u' : '';
  const value = name && url.searchParams.get(name);
  return value && /^https?:\/\//i.test(value) ? value : null;
}

/** The kind of a picture by its first bytes, because a site can say anything about it. Only kinds that every browser shows and that cannot hold scripts. */
export function pictureKind(bytes: Buffer): 'png' | 'jpg' | 'gif' | 'webp' | 'avif' | null {
  const head = bytes.toString('latin1', 0, 12);
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (head.startsWith('\xff\xd8\xff')) return 'jpg';
  if (/^GIF8[79]a/.test(head)) return 'gif';
  if (/^RIFF[^]{4}WEBP/.test(head)) return 'webp';
  return /^[^]{4}ftypavi[fs]/.test(head) ? 'avif' : null;
}

/** Where a page sends people on to without a real redirect. */
export function refreshTarget(html: string): string | null {
  let content = '';
  for (const { attributes } of tagsOf(html, ['meta'])) if (attributes.get('http-equiv')?.toLowerCase() === 'refresh') { content = attributes.get('content') ?? ''; break; }
  const [, seconds, target] = /^\s*(\d+)[^;,]*[;,]\s*url\s*=\s*(.+?)\s*$/i.exec(decode(content)) ?? [];
  // One that waits longer is a page of its own, that only reloads or moves on in a while.
  return target && Number(seconds) <= 3 ? target.replace(/^(['"])(.*)\1$/, '$2') : null;
}

export function addLinkPreviewRoutes(router: Router): void {
  const limit = new RateLimit(60, 10 * 60_000);

  /** What a bookmark shows. A site that cannot be read still gives a bookmark, only without a title. */
  router.add('POST', '/api/link-preview', 'member', async (ctx) => {
    const body = await readJson(ctx);
    const given = parseAddress(text(body.url, 'Address', { min: 1, max: 2000 }));
    if (!given) throw new HttpError(400, 'That is not the address of a public web page.');
    const written = writtenTarget(given);
    let url = (written && parseAddress(written)) || given;
    // Everywhere the link led. Not only the end counts: a video can end at a question about cookies.
    const visited = [url];
    let isPicture = writtenPicture(given) !== null;
    const answerWith = (preview: Omit<Preview, 'url'>, embeds: boolean) => {
      // A bookmark keeps the address the person gave, unless that one only passes people on.
      const kept = visited.find((one) => !isPassingOn(one)) ?? given;
      // As long as it is unknown where such a link leads, a frame would only show an error.
      return { ...preview, url: isPassingOn(given) ? kept.href : given.href, embeds: embeds && !isPassingOn(kept), visited: visited.map((one) => one.href), isPicture };
    };
    const nothing = { title: '', description: '', image: '', icon: '' };
    if (!settings.linkPreviews) return answerWith(nothing, true);
    limit.take(ctx.user!.id);
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
      for (;;) {
        const answer = await fetchPage(url, signal);
        const onward = 'redirect' in answer ? answer.redirect : refreshTarget(answer.html);
        const next = onward ? parseAddress(onward, url) : null;
        if (next && visited.length <= MAX_REDIRECTS) {
          url = next;
          visited.push(url);
          continue;
        }
        if ('redirect' in answer) break;
        isPicture ||= /^image\/(?:png|jpeg|gif|webp|avif)/i.test(answer.headers['content-type'] ?? '');
        return answerWith(answer.html ? readPreview(answer.html, url) : nothing, allowsEmbedding(answer.headers, new URL(ctx.req.headers.origin ?? address.url)));
      }
    } catch { /* unreachable, too slow or not public: all look the same from outside */ }
    return answerWith(nothing, true);
  });

  /**
   * The picture that a link leads to, for the browser to upload like any other. That way it stays when the original goes
   * away, and in an encrypted Personal the browser can encrypt it first.
   */
  const pictureLimit = new RateLimit(60, 10 * 60_000);
  router.add('POST', '/api/picture', 'member', async (ctx) => {
    const body = await readJson(ctx);
    const given = parseAddress(text(body.url, 'Address', { min: 1, max: 4000 }));
    if (!given) throw new HttpError(400, 'That is not the address of a public web page.');
    const written = writtenPicture(given) ?? writtenTarget(given);
    let url = (written && parseAddress(written)) || given;
    // The browser may still be able to show it from there.
    const refuse = (message: string, values?: Values) => new HttpError(422, message, { address: url.href, ...(values && { values }) });
    if (!settings.linkPreviews) throw refuse('NotedEh does not contact other sites, because link previews are turned off.');
    pictureLimit.take(ctx.user!.id);
    const signal = AbortSignal.timeout(PICTURE_TIMEOUT_MS);
    let picture: Buffer | undefined;
    try {
      // A page about a picture, such as on a site for sharing them, names it. It is looked for on one page only.
      for (let step = 0, onPage = false; step <= MAX_REDIRECTS + 1; step++) {
        const answer = await fetchPage(url, signal, Math.min(MAX_PICTURE_BYTES, settings.maxUploadBytes));
        if ('picture' in answer) { picture = answer.picture; break; }
        const named = 'redirect' in answer ? answer.redirect : refreshTarget(answer.html) ?? (onPage || !answer.html ? '' : readPreview(answer.html, url).image);
        const next = named ? parseAddress(named, url) : null;
        if (!next) break;
        onPage ||= !('redirect' in answer);
        url = next;
      }
    } catch { /* unreachable, too slow, too large or not public: all look the same from outside */ }
    const kind = picture && pictureKind(picture);
    if (!picture || !kind) throw refuse('{site} did not give a picture.', { site: url.hostname.replace(/^www\./, '') });
    const last = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
    let name = last;
    try { name = decodeURIComponent(last); } catch { /* not written as UTF-8: stays as it is */ }
    name = name.replace(/\.\w{1,5}$/, '').replace(/[/\\]/g, ' ').slice(0, 100).trim() || 'picture';
    ctx.res.writeHead(200, {
      'content-type': 'application/octet-stream', 'content-length': picture.length, 'cache-control': 'no-store', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${name}.${kind}`)}`,
    });
    ctx.res.end(picture);
    return HANDLED;
  });
}
