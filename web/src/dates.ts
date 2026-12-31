// Dates are kept as plain "2027-01-05" text: a due date is the same day for everyone, wherever they are.
import { language, t } from './i18n.ts';

const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const inDays = (days: number) => { const date = new Date(); date.setDate(date.getDate() + days); return date; };
const parse = (value: string) => new Date(`${value}T00:00:00`);
/** The names of the days or months in the language of the app, and in English, as people may type them. */
function namesOf(kind: 'weekday' | 'month'): string[][] {
  const dates = Array.from({ length: kind === 'weekday' ? 7 : 12 }, (_, index) => (kind === 'weekday' ? new Date(2023, 0, index + 1) : new Date(2023, index, 1)));
  return dates.map((date) => [language(), 'en'].flatMap((tag) => (['long', 'short'] as const).map((length) => date.toLocaleDateString(tag, { [kind]: length }).toLowerCase().replace(/\.$/, ''))));
}

/** A month as "2027-01". */
export const monthOf = (date: string) => date.slice(0, 7);

/** The day a week starts with where the reader lives: 0 for Sunday, 1 for Monday. */
export function firstDayOfWeek(tag = navigator.language.split('-')[0] === language().split('-')[0] ? navigator.language : language()): number {
  try {
    const locale = new Intl.Locale(tag) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    return (locale.getWeekInfo?.() ?? locale.weekInfo)!.firstDay % 7;
  } catch { return 0; } // Firefox does not know
}

/** The weeks that a month touches, each with its seven days. */
export function monthWeeks(month: string, firstDay: number): string[][] {
  const [year, index] = month.split('-').map(Number);
  const before = (new Date(year, index - 1, 1).getDay() - firstDay + 7) % 7;
  const days = new Date(year, index, 0).getDate();
  return Array.from({ length: Math.ceil((before + days) / 7) }, (_, week) => Array.from({ length: 7 }, (_, day) => iso(new Date(year, index - 1, week * 7 + day - before + 1))));
}

export const today = () => iso(new Date());

export function describeDate(value: string): string {
  const date = parse(value);
  if (Number.isNaN(date.getTime())) return t('No date');
  const days = Math.round((date.getTime() - parse(today()).getTime()) / 86_400_000);
  if (days === 0) return t('Today');
  if (days === 1) return t('Tomorrow');
  if (days === -1) return t('Yesterday');
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(language(), { weekday: 'short', month: 'short', day: 'numeric', ...(!sameYear && { year: 'numeric' }) });
}

/** Turns "tom", "friday", "jan 5" or "2027-01-05" into days to choose from. */
export function suggestDates(query: string): { label: string; date: string }[] {
  const words = query.trim().toLowerCase();
  const long = (date: Date) => date.toLocaleDateString(language(), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const named: [string, Date][] = [[t('Today'), inDays(0)], [t('Tomorrow'), inDays(1)], [t('Yesterday'), inDays(-1)]];
  if (!words) return named.slice(0, 2).map(([label, date]) => ({ label, date: iso(date) }));
  const found = named.filter(([label]) => label.toLowerCase().startsWith(words)).map(([label, date]) => ({ label, date: iso(date) }));
  if (words.length >= 2) {
    namesOf('weekday').forEach((names, index) => {
      if (!names.some((name) => name.startsWith(words))) return;
      const date = inDays((index - new Date().getDay() + 7) % 7 || 7);
      found.push({ label: long(date), date: iso(date) });
    });
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(words)) {
    // February 30 would become a day in March.
    if (!Number.isNaN(parse(words).getTime()) && iso(parse(words)) === words) found.push({ label: long(parse(words)), date: words });
    return found;
  }
  // "jan 5", "5 jan 2027", "5. Januar" or "5 de enero de 2027".
  const typed = /^(?:(\p{L}{3,})\.? (\d{1,2})|(\d{1,2})\.? (?:de )?(\p{L}{3,})\.?)(?:,? (?:de )?(\d{4}))?$/u.exec(words);
  const name = typed && (typed[1] ?? typed[4]);
  const month = name ? namesOf('month').findIndex((names) => names.some((one) => one.startsWith(name))) : -1;
  if (typed && month >= 0) {
    const year = typed[5];
    const date = new Date(Number(year ?? new Date().getFullYear()), month, Number(typed[2] ?? typed[3]));
    if (date.getMonth() === month) {
      // "Jan 5" typed in December means the coming January.
      if (!year && date < inDays(-180)) date.setFullYear(date.getFullYear() + 1);
      found.push({ label: long(date), date: iso(date) });
    }
  }
  return found;
}
