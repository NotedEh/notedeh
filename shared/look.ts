// The colors of a workspace, worked out from the one that an admin picked. Text has to stay readable whatever that is, so it is
// made darker on a light page, and lighter on a dark one, until it stands out enough.

export type Look = { color: string | null; sidebar: boolean; /** Addresses. The dark one is for dark backgrounds. */ logo: string | null; logoDark: string | null };
export type Theme = 'light' | 'dark';
export const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value);

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
const mix = (from: string, to: string, share: number): string => {
  const [a, b] = [rgb(from), rgb(to)];
  return `#${a.map((part, index) => Math.round(part + (b[index] - part) * share).toString(16).padStart(2, '0')).join('')}`;
};
function brightness(hex: string): number {
  const [r, g, b] = rgb(hex).map((part) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** From 1, the same, to 21, black on white. */
export function contrast(a: string, b: string): number {
  const [low, high] = [brightness(a), brightness(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}
/** What WCAG asks for between text and what is behind it. */
export const READABLE = 4.5;

/** The first mix, in small steps, that passes. The last one is black or white itself. */
function until(passes: (color: string) => boolean, from: string, to: string): string {
  for (let step = 0; step < 50; step++) {
    const color = mix(from, to, step / 50);
    if (passes(color)) return color;
  }
  return to;
}

const PAPER = { light: '#ffffff', dark: '#161b1a' };
const INK = { light: '#1d2624', dark: '#e4eae8' };

export type Colors = Record<'--accent' | '--on-accent' | '--side' | '--code' | '--hover' | '--selected', string>;
export function pageColors(color: string, theme: Theme): Colors {
  const paper = PAPER[theme];
  const tint = (accent: string, share: number) => mix(paper, accent, share);
  const strong = theme === 'light' ? 0.15 : 0.22;
  // Links and mentions have this color, also on a tint of it.
  const accent = until((next) => contrast(next, paper) >= READABLE && contrast(next, tint(next, strong)) >= READABLE, color, theme === 'light' ? '#000000' : '#ffffff');
  const side = tint(accent, 0.045);
  return { '--accent': accent, '--on-accent': on(accent), '--side': side, '--code': side, '--hover': tint(accent, 0.1), '--selected': tint(accent, strong) };
}
/** Text on a color: white if that can be read, and dark if not. */
const on = (color: string) => (contrast('#ffffff', color) >= READABLE ? '#ffffff' : INK.light);

export type SidebarColors = Record<'--side' | '--ink' | '--soft' | '--faint' | '--line' | '--hover' | '--selected' | '--accent' | '--on-accent' | '--logo-neck' | '--logo-body' | '--logo-face', string>;
/** A sidebar in the color itself, the same in light and dark. A bright color such as yellow keeps its look and gets dark text. */
export function sidebarColors(color: string): SidebarColors {
  const ink = contrast('#ffffff', color) >= contrast('#111111', color) ? '#ffffff' : '#111111';
  // A color halfway between light and dark leaves little room for softer text, so it moves away from the text a bit.
  const side = until((next) => contrast(next, ink) >= 6.5, color, ink === '#ffffff' ? '#000000' : '#ffffff');
  const selected = until((next) => contrast(next, ink) >= READABLE + 0.6, mix(side, ink, 0.2), side);
  const soft = until((next) => contrast(next, side) >= READABLE, mix(side, ink, 0.7), ink);
  return {
    '--side': side, '--ink': ink, '--soft': soft, '--faint': mix(side, ink, 0.6), '--line': mix(side, ink, 0.2), '--hover': mix(side, ink, 0.1), '--selected': selected,
    '--accent': ink, '--on-accent': side, '--logo-neck': ink, '--logo-body': ink, '--logo-face': 'transparent',
  };
}

/** The style sheet for it. Only made of colors from here, never of what someone typed in. */
export function lookCss({ color, sidebar }: Pick<Look, 'color' | 'sidebar'>): string {
  if (!isColor(color)) return '';
  const rule = (selector: string, values: Record<string, string>) => `${selector} { ${Object.entries(values).map(([name, value]) => `${name}: ${value};`).join(' ')} }`;
  const light = pageColors(color, 'light');
  // Dialogs that open from the sidebar look like all others.
  return `@media screen { ${rule(':root, .sidebar dialog', light)} ${rule(':root[data-theme="dark"], :root[data-theme="dark"] .sidebar dialog', pageColors(color, 'dark'))} ${sidebar ? rule('.shell > .sidebar', { ...sidebarColors(color), color: 'var(--ink)' }) : ''} }
@media print { ${rule(':root, :root[data-theme="dark"]', { '--accent': light['--accent'] })} }`;
}
