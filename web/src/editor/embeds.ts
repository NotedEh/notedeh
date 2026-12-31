/**
 * Many sites refuse to be shown inside another one, but offer an address that is made for it.
 * This turns the address people copy from their browser into that one.
 */
const time = (value: string | null) => {
  const [, hours, minutes, seconds] = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value ?? '') ?? [];
  return Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0);
};

const isYoutube = (host: string) => /^(?:(?:www|m|music|gaming)\.)?youtube(?:-nocookie)?\.com$/.test(host);

/** The id of the video, from any of the kinds of links that YouTube has given out over the years. */
function youtubeVideo(address: URL): string | null {
  const { hostname: host, pathname: path, searchParams: query } = address;
  const id = /^(www\.)?youtu\.be$/.test(host) ? path.split('/')[1]
    : !isYoutube(host) ? null
    : /^\/watch\/?$/.test(path) ? query.get('v')
    : path === '/attribution_link' ? new URLSearchParams(query.get('u')?.split('?')[1]).get('v')
    : /^\/(?:watch|shorts|live|embed|v|e)\/([^/]+)/.exec(path)?.[1];
  return id && id !== 'videoseries' && /^[\w-]{6,}$/.test(id) ? id : null;
}

export function embedAddress(address: URL): string {
  const host = address.hostname.replace(/^(www|m)\./, '');
  const { pathname: path, searchParams: query } = address;
  const at = (pattern: RegExp) => pattern.exec(path)?.[1];
  const youtube = youtubeVideo(address);
  if (youtube) {
    const start = time(query.get('t') ?? query.get('start'));
    return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtube)}${start ? `?start=${start}` : ''}`;
  }
  if (isYoutube(host) && (path === '/playlist' || path === '/embed/videoseries') && query.get('list')) return `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(query.get('list')!)}`;
  const vimeo = host === 'vimeo.com' ? /^\/(\d+)(?:\/(\w+))?/.exec(path) : null;
  if (vimeo) return `https://player.vimeo.com/video/${vimeo[1]}${vimeo[2] ? `?h=${vimeo[2]}` : ''}`;
  const loom = host === 'loom.com' ? at(/^\/share\/(\w+)/) : null;
  if (loom) return `https://www.loom.com/embed/${loom}`;
  if (host === 'figma.com' && /^\/(file|design|proto|board|slides)\//.test(path)) return `https://embed.figma.com${path}${address.search ? `${address.search}&` : '?'}embed-host=noteit`;
  if (host === 'open.spotify.com' && !path.startsWith('/embed')) return `https://open.spotify.com/embed${path.replace(/^\/intl-\w+/, '')}`;
  const pen = host === 'codepen.io' ? /^\/([^/]+)\/(?:pen|full|details)\/(\w+)/.exec(path) : null;
  if (pen) return `https://codepen.io/${pen[1]}/embed/${pen[2]}?default-tab=result`;
  const drive = host === 'drive.google.com' ? at(/^\/file\/d\/([\w-]+)/) : null;
  if (drive) return `https://drive.google.com/file/d/${drive}/preview`;
  const office = host === 'docs.google.com' ? /^\/(document|spreadsheets|presentation)\/d\/([\w-]+)\/(?:edit|view)?/.exec(path) : null;
  if (office && !path.includes('/d/e/')) return `https://docs.google.com/${office[1]}/d/${office[2]}/${office[1] === 'presentation' ? 'embed' : 'preview'}`;
  return address.href;
}

/** Videos look best in their own shape; everything else gets room to scroll. */
export const embedHeight = (address: string) => (/youtube-nocookie|player\.vimeo|loom\.com\/embed/.test(address) ? 400 : /open\.spotify/.test(address) ? 352 : 480);
