// The languages of the app. Texts are written in American English where they are used, and that English text is what every
// other language is looked up by, so a missing translation shows in English. The lists are in shared/i18n, one per
// language; those of the other Englishes hold only what differs. Nothing that people write is ever translated.

export const LANGUAGES = { 'en-CA': 'English (Canada)', 'en-US': 'English (United States)', 'en-GB': 'English (United Kingdom)', 'fr-CA': 'Français (Canada)', 'es-419': 'Español (Latinoamérica)', de: 'Deutsch' } as const;
export type Language = keyof typeof LANGUAGES;
export const STANDARD: Language = 'en-CA';
export const isLanguage = (value: unknown): value is Language => typeof value === 'string' && Object.hasOwn(LANGUAGES, value);

/** Translations by their English text. Where a number decides about the words, there are two: for one, and for the rest. */
export type Texts = Record<string, string | [one: string, other: string]>;
export type Said = { text: string; values?: Values };
/** Numbers are written the way the language does it. A value can be a text of the app itself. */
export type Values = Record<string, string | number | Said>;

/** Marks a text that is translated where it is shown, and not where it is written. */
export const say = <T extends string>(text: T): T => text;

/** The first of these languages that the app has, or one close to it: French from France gets that of Canada. */
export function nearest(wanted: readonly string[]): Language | null {
  const known = Object.keys(LANGUAGES) as Language[];
  for (const tag of wanted) {
    const [base] = tag.toLowerCase().split('-');
    const found = known.find((one) => one.toLowerCase() === tag.toLowerCase()) ?? (base === 'en' ? (/^en-(au|nz|ie|in|za|sg|hk|gb)/i.test(tag) ? 'en-GB' : tag.toLowerCase() === 'en' ? 'en-US' : 'en-CA') : known.find((one) => one.split('-')[0] === base));
    if (found) return found;
  }
  return null;
}

/** A text in English, for the log of the server and for programs. */
export const inEnglish = (text: string, values?: Values): string => english.t(text, values);
/** Something that went wrong, with the text that is looked up in other languages. */
export class Problem extends Error {
  readonly said: Said;
  constructor(text: string, values?: Values) { super(inEnglish(text, values)); this.said = { text, ...(values && { values }) }; }
}

export type Speaker = {
  language: Language;
  t: (text: string, values?: Values) => string;
  /** For texts with a number in them, which is `{count}`. */
  tn: (count: number, one: string, other: string, values?: Values) => string;
  /** The words of the language, before the values go in. */
  raw: (text: string, count?: number) => string;
};

export function speaker(language: Language, texts: Texts = {}): Speaker {
  const plural = new Intl.PluralRules(language);
  const numbers = new Intl.NumberFormat(language, { maximumFractionDigits: 10 });
  const raw = (text: string, count?: number): string => {
    const found = Object.hasOwn(texts, text) ? texts[text] : undefined;
    // What follows two bars tells apart words that are the same in English, such as "Open||a verb".
    if (found === undefined) return text.split('||')[0];
    return typeof found === 'string' ? found : found[count === undefined || plural.select(count) === 'one' ? 0 : 1];
  };
  const fill = (text: string, values?: Values): string => (values ? text.replace(/\{(\w+)\}/g, (all, name: string) => {
    const value = values[name];
    return value === undefined ? all : typeof value === 'number' ? numbers.format(value) : typeof value === 'object' ? t(value.text, value.values) : value;
  }) : text);
  const t = (text: string, values?: Values) => fill(raw(text), values);
  return {
    language, t, raw,
    tn: (count, one, other, values) => fill(Object.hasOwn(texts, other) ? raw(other, count) : raw(count === 1 ? one : other), { count, ...values }),
  };
}
const english = speaker('en-US');

/** What someone reads: their own choice, or else what was chosen for the workspace. Only without both, whatever their browser speaks. */
export const languageFor = (own: Language | null | undefined, workspace: Language | null, browser: Language | null): Language => own ?? workspace ?? browser ?? STANDARD;
