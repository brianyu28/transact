/** Reading the dates and amounts banks put in CSV exports. */
import { makeDate, daysInMonth, type ISODate } from '@/lib/date';
import { parseMoney, type Cents } from '@/lib/money';

/** Order of day, month and year in dates that don't start with a four-digit year. */
export type DateOrder = 'mdy' | 'dmy';

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
] as const;

function monthFromName(word: string): number | null {
  const i = MONTHS.indexOf(word.slice(0, 3).toLowerCase() as (typeof MONTHS)[number]);
  return i === -1 ? null : i + 1;
}

function valid(year: number, month: number, day: number): ISODate | null {
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return makeDate(year, month, day);
}

/**
 * Parses "2026-03-05", "3/5/2026", "05.03.26", "5 Mar 2026", "Mar 5, 2026" and the like,
 * ignoring a trailing time. `order` settles numeric dates like 03/05/2026.
 */
export function parseImportDate(text: string, order: DateOrder): ISODate | null {
  const s = text.trim().replace(/[T ]\d{1,2}:\d{2}.*$/, '');
  const parts = s.split(/[\s/.,-]+/).filter(Boolean);
  if (parts.length !== 3) return null;
  const [a, b, c] = parts as [string, string, string];
  const named = [a, b].findIndex((p) => /^[a-z]/i.test(p));
  if (named !== -1) {
    const month = monthFromName(parts[named] as string);
    const day = Number(named === 0 ? b : a);
    if (month === null || !/^\d+$/.test(c)) return null;
    return valid(Number(c), month, day);
  }
  if (![a, b, c].every((p) => /^\d+$/.test(p))) return null;
  if (a.length === 4) return valid(Number(a), Number(b), Number(c));
  return order === 'mdy'
    ? valid(Number(c), Number(a), Number(b))
    : valid(Number(c), Number(b), Number(a));
}

/** Guesses the day/month order from sample values (a part over 12 must be the day). */
export function inferDateOrder(samples: readonly string[]): DateOrder {
  for (const text of samples) {
    const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/.exec(text);
    if (!m) continue;
    if (Number(m[1]) > 12) return 'dmy';
    if (Number(m[2]) > 12) return 'mdy';
  }
  return 'mdy';
}

/**
 * Parses an amount as banks write it: "$1,234.56", "-12.30", "(12.30)", "12.30-",
 * "12.30 CR" / "12.30 DR", or "1.234,56" with a decimal comma. Blank is null.
 */
export function parseImportAmount(text: string): Cents | null {
  let s = text.trim().replace(/[£€¥\u00a0]/g, '');
  if (s === '') return null;
  let sign = 1;
  const suffix = /\s*(CR|DR)$/i.exec(s);
  if (suffix) {
    if (suffix[1]?.toUpperCase() === 'DR') sign = -1;
    s = s.slice(0, suffix.index);
  }
  if (s.endsWith('-')) {
    sign = -sign;
    s = s.slice(0, -1);
  }
  // A decimal comma: "1.234,56" or "12,5".
  if (/^[-+(]?\$?\d{1,3}(\.\d{3})*,\d{1,2}\)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  const cents = parseMoney(s);
  return cents === null ? null : cents * sign || 0;
}
