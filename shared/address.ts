// Page addresses that people can read, such as /page/holiday-plan-7k3x9q2mf. Only the code at the end counts, so an address keeps working when the page gets another title.

const LETTERS = '0123456789abcdefghjkmnpqrstvwxyz';
const CODE = `[${LETTERS}]{9}`;
export const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';

/** The first 45 bits of an id. The database does the same with `page_code`. Ids are random, so two pages with the same code are not to be expected, even with a million of them. */
export function codeOf(id: string): string {
  let rest = Math.floor(Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16) / 8);
  let code = '';
  for (let at = 0; at < 9; at++) { code = LETTERS[rest % 32] + code; rest = Math.floor(rest / 32); }
  return code;
}

/** The title in an address: small letters and digits, without accents, cut after a whole word. */
export function slugOf(title: string): string {
  const words = title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  let slug = '';
  for (const word of words) {
    if (slug && slug.length + word.length >= 60) break;
    slug += `${slug && '-'}${[...word].slice(0, 60).join('')}`;
  }
  return slug.normalize('NFC');
}

/** What the path of an address leads to: the id of a page, or the code of one. */
export function readPath(path: string): { id: string } | { code: string } | null {
  const last = /^\/page\/([^/]+)\/?$/.exec(path)?.[1].toLowerCase() ?? '';
  if (new RegExp(`^${ID}$`).test(last)) return { id: last };
  const code = new RegExp(`(?:^|-)(${CODE})$`).exec(last)?.[1];
  return code ? { code } : null;
}

/** The codes in the addresses that are typed in blocks. The database does the same with `link_codes_in`. */
export const codesIn = (json: string): string[] => [...json.matchAll(new RegExp(`"(?:href|url)":"[^"]*/page/(?:[^"/?#]*-)?(${CODE})(?=["/?#])`, 'g'))].map((match) => match[1]);

/** Gives addresses in `json` that lead to a page of `ids` its new id. */
export function moveAddresses(json: string, ids: Map<string, string>): string {
  if (!json.includes('/page/')) return json;
  const codes = new Map([...ids].map(([from, to]) => [codeOf(from), to]));
  return json.replace(new RegExp(`/page/(?:[^"/?#\\s]*-)?(${CODE})(?=["/?#])`, 'g'), (address, code) => (codes.has(code) ? `/page/${codes.get(code)}` : address));
}
