// Reads dates the way Notion writes them in an export: "January 5, 2024 3:00 PM (GMT+1) → January 7, 2024", in the person's own format and language.
import { isDate } from '../../shared/database.ts';

const LANGUAGES = ['en', 'fr', 'de', 'es', 'pt', 'it', 'nl', 'da', 'sv', 'nb', 'fi', 'pl', 'ru', 'tr', 'cs', 'id'];
const key = (name: string) => name.toLowerCase().replaceAll('.', '');
let names: Map<string, number> | null = null;

function monthNumber(name: string): number | undefined {
  if (!names) {
    names = new Map([['sept', 9]]);
    for (const language of LANGUAGES) for (const month of ['long', 'short'] as const) for (const day of [undefined, 'numeric'] as const) {
      const format = new Intl.DateTimeFormat(language, { month, day, timeZone: 'UTC' });
      for (let index = 0; index < 12; index++) {
        const found = format.formatToParts(Date.UTC(2024, index, 15)).find((part) => part.type === 'month')?.value;
        if (found && !names.has(key(found))) names.set(key(found), index + 1);
      }
    }
  }
  return names.get(key(name));
}

export type ReadDate = {
  /** The day it starts, or null when it cannot be read for certain. */
  date: string | null;
  /** Whether there is more to it than a day: a time, or an end. */
  more: boolean;
};

const ZONE = /\s*\((?:(?:GMT|UTC)[+-]?[\d:]*|[A-Z]{2,5})\)$/;
const TIME = /[ T,]+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?$/i;
const NUMERIC = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

export class DateReader {
  private dayFirst: boolean | null = null;

  /** 5/1/2024 can mean two days. One date in the export with a number above 12 tells which. */
  observe(text: string): void {
    for (const part of text.split('→')) {
      const [, first, second] = NUMERIC.exec(clean(part).day) ?? [];
      if (Number(first) > 12) this.dayFirst = true;
      else if (Number(second) > 12) this.dayFirst = false;
    }
  }

  read(text: string, machine?: string): ReadDate {
    const [start, ...rest] = text.split('→');
    const { day, timed } = clean(start);
    const more = timed || rest.length > 0;
    if (machine && isDate(machine.slice(0, 10))) return { date: machine.slice(0, 10), more: more || machine.length > 10 };
    return { date: this.day(day), more };
  }

  private day(text: string): string | null {
    const build = (year: string, month: number | undefined, day: string) => {
      const date = `${year}-${String(month ?? 0).padStart(2, '0')}-${day.padStart(2, '0')}`;
      return isDate(date) ? date : null;
    };
    const yearFirst = /^(\d{4})\s*[/.年년-]\s*(\d{1,2})\s*[/.月월-]\s*(\d{1,2})[日일.]?$/.exec(text);
    if (yearFirst) return build(yearFirst[1], Number(yearFirst[2]), yearFirst[3]);
    const numeric = NUMERIC.exec(text);
    if (numeric) {
      const [, first, second, year] = numeric;
      if (this.dayFirst === null && first !== second) return null;
      return this.dayFirst ? build(year, Number(second), first) : build(year, Number(first), second);
    }
    const plain = text.replaceAll(',', '').replace(/ de /g, ' ');
    const monthFirst = /^(\D+?) (\d{1,2}) (\d{4})$/.exec(plain);
    if (monthFirst) return build(monthFirst[3], monthNumber(monthFirst[1]), monthFirst[2]);
    const dayNumber = /^(\d{1,2})\.? (\D+?) (\d{4})$/.exec(plain);
    return dayNumber ? build(dayNumber[3], monthNumber(dayNumber[2]), dayNumber[1]) : null;
  }
}

function clean(text: string): { day: string; timed: boolean } {
  const whole = text.replace(/^\s*@/, '').replace(/\s+/g, ' ').trim().replace(ZONE, '');
  const day = whole.replace(TIME, '');
  return { day, timed: day !== whole };
}
