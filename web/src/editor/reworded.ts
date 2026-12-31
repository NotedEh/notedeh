// On its own, because words.ts waits for the lists that use it.
type Swap = [find: RegExp, put: string];
/** The same dictionary with other words in it. BlockNote has one French and one Spanish, and writes some titles With Capitals. */
export function reworded<T>(words: T, swaps: Swap[]): T {
  if (typeof words === 'string') return swaps.reduce((text, [find, put]) => text.replace(find, put), words as string) as T;
  if (Array.isArray(words)) return words.map((one) => reworded(one, swaps)) as T;
  if (typeof words !== 'object' || words === null) return words;
  return Object.fromEntries(Object.entries(words).map(([key, one]) => [key, reworded(one, swaps)])) as T;
}
