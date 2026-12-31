import { useSyncExternalStore } from 'react';
import { contrast, lookCss, sidebarColors, type Look, type Theme } from '../../shared/look.ts';
import { LogoIcon, LogoName } from './logo.tsx';
import { useTheme } from './ui.tsx';
import { t } from './i18n.ts';

const STANDARD: Look = { color: null, sidebar: false, logo: null, logoDark: null };
let look = STANDARD;
const listeners = new Set<() => void>();
export const useLook = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => look);

const sheet = document.head.appendChild(document.createElement('style'));
const icons = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
const ownIcon = Object.assign(document.createElement('link'), { rel: 'icon', type: 'image/png' });

export function applyLook(next: Look): void {
  const before = look;
  look = next;
  sheet.textContent = lookCss(next);
  if ((before.logo ?? before.logoDark) !== (next.logo ?? next.logoDark)) void showIcon(next.logo ?? next.logoDark);
  listeners.forEach((listener) => listener());
}

/** The logo in the browser tab, on a square, because a wide one would be squeezed. */
async function showIcon(url: string | null): Promise<void> {
  if (!url) {
    ownIcon.remove();
    document.head.append(...icons);
    return;
  }
  const picture = new Image();
  picture.src = url;
  try { await picture.decode(); } catch { return; }
  if (url !== (look.logo ?? look.logoDark)) return;
  const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
  const scale = 64 / Math.max(picture.naturalWidth, picture.naturalHeight);
  const [width, height] = [picture.naturalWidth * scale, picture.naturalHeight * scale];
  canvas.getContext('2d')!.drawImage(picture, (64 - width) / 2, (64 - height) / 2, width, height);
  ownIcon.href = canvas.toDataURL();
  icons.forEach((icon) => icon.remove());
  document.head.append(ownIcon);
}

/** The one that goes with what is behind it. If there is only one, it is used everywhere. */
const logoOn = ({ logo, logoDark }: Look, dark: boolean) => (dark ? logoDark ?? logo : logo ?? logoDark);
const isDark = (color: string) => contrast('#ffffff', color) > contrast('#111111', color);

/** Next to the name of the workspace, which says enough for screen readers. */
export function WorkspaceIcon() {
  return <SidebarLogo look={useLook()} theme={useTheme()} />;
}
export function SidebarLogo({ look, theme }: { look: Look; theme: Theme }) {
  const logo = logoOn(look, look.sidebar && look.color ? isDark(sidebarColors(look.color)['--side']) : theme === 'dark');
  return logo ? <img className="own-icon" src={logo} alt="" /> : <LogoIcon />;
}

/** On the sign-in page. */
export function WorkspaceLogo({ name }: { name: string }) {
  const look = useLook();
  const logo = logoOn(look, useTheme() === 'dark');
  return logo ? <img className="own-logo" src={logo} alt={name} /> : <LogoName />;
}

/** Any picture the browser can show, as a small PNG without its empty edges. */
export async function toLogo(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const picture = new Image();
    picture.src = url;
    await picture.decode().catch(() => { throw new Error(t('That file is not a picture that this browser can read.')); });
    // An SVG does not have to say how large it is.
    const [width, height] = picture.naturalWidth && picture.naturalHeight ? [picture.naturalWidth, picture.naturalHeight] : [512, 512];
    // Drawn large first, so that an SVG or a logo with wide edges stays sharp after they are cut off.
    const scale = Math.min(1600 / Math.max(width, height), file.type === 'image/svg+xml' ? Infinity : 1);
    const whole = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
    const context = whole.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(picture, 0, 0, whole.width, whole.height);
    const { data } = context.getImageData(0, 0, whole.width, whole.height);
    let [left, top, right, bottom] = [whole.width, whole.height, -1, -1];
    for (let y = 0; y < whole.height; y++) for (let x = 0; x < whole.width; x++) if (data[(y * whole.width + x) * 4 + 3] > 8) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
    if (right < 0) throw new Error(t('That picture is empty.'));
    const [w, h] = [right - left + 1, bottom - top + 1];
    const fit = Math.min(1, 160 / h, 640 / w);
    const small = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w * fit)), height: Math.max(1, Math.round(h * fit)) });
    const drawing = small.getContext('2d')!;
    drawing.imageSmoothingQuality = 'high';
    drawing.drawImage(whole, left, top, w, h, 0, 0, small.width, small.height);
    return await new Promise((resolve, reject) => small.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t('That picture could not be read.')))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}
