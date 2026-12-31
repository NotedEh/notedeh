/** Reads a column of numbers, with a currency or percent sign that is the same everywhere. Null when one of them is something else. */
export function readNumbers(texts: string[]): { unit: string; numbers: number[] } | null {
  const parts = texts.map((text) => /^(-?)([^\d\s.,-]{0,4}) ?(-?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s?(%|[^\d\s.,-]{0,4})$/.exec(text));
  const units = new Set(parts.map((match) => match && (match[2] || match[6])));
  if (units.size > 1 || !parts.every((match) => match !== null)) return null;
  return { unit: [...units][0] ?? '', numbers: parts.map((match) => Number(`${match[1] || match[3]}${match[4].replaceAll(',', '')}${match[5] ?? ''}`)) };
}

/** A column of numbers has no currency or percent sign of its own, so its name says it. */
export const withUnit = (name: string, unit: string) => (unit && !name.includes(unit) ? `${name.slice(0, 90)} (${unit})` : name);
