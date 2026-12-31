const COLORS = ['#b4412f', '#a35a00', '#5f7000', '#1f7a4d', '#00758a', '#2f62b5', '#6d4fc2', '#a83d86'];
/** The same person has the same color for everyone. */
export function colorOf(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return COLORS[hash % COLORS.length];
}

/** A name as it is stored: without characters that cannot be seen, or that turn the text around them. */
export const cleanName = (name: string): string => name.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u115f\u1160\u3164\uffa0]/gu, '').replace(/\s+/g, ' ').trim();
/** Two names with the same key look the same, or nearly so. */
export const nameKey = (name: string): string => cleanName(name.normalize('NFKC')).toLowerCase();
/** Whether a word mixes letters that look alike, such as a Cyrillic о between Latin ones. */
export const mixesAlphabets = (name: string): boolean => name.split(/[\s-]/).some((word) => [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u].filter((letters) => letters.test(word)).length > 1);
