/** Reading the dates and amounts banks put in CSV exports. */
import { isISODate, makeDate, type ISODate } from '@/lib/date';
import { parseAmount, type Cents, type DecimalSeparator } from '@/lib/money';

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
  if (year < 100) year += year < 70 ? 2000 : 1900;
  const date = makeDate(year, month, day);
  return year >= 1000 && isISODate(date) ? date : null;
}

/**
 * Parses "2026-03-05", "3/5/2026", "05.03.26", "5 Mar 2026", "Mar 5th, 2026" and the
 * like, ignoring a trailing time. `order` settles numeric dates like 03/05/2026.
 */
export function parseImportDate(text: string, order: DateOrder): ISODate | null {
  const s = text.trim().replace(/[T ]\d{1,2}:\d{2}.*$/, '');
  const parts = s.split(/[\s/.,-]+/).filter(Boolean);
  if (parts.length !== 3) return null;
  const [a, b, c] = parts as [string, string, string];
  const named = [a, b].findIndex((p) => /^[a-z]/i.test(p));
  if (named !== -1) {
    const month = monthFromName(parts[named] as string);
    const day = /^(\d{1,2})(st|nd|rd|th)?$/i.exec(named === 0 ? b : a)?.[1];
    if (month === null || day === undefined || !/^\d+$/.test(c)) return null;
    return valid(Number(c), month, Number(day));
  }
  if (![a, b, c].every((p) => /^\d+$/.test(p))) return null;
  if (a.length === 4) return valid(Number(a), Number(b), Number(c));
  return order === 'mdy'
    ? valid(Number(c), Number(a), Number(b))
    : valid(Number(c), Number(b), Number(a));
}

/**
 * Guesses the day/month order from sample values: a part over 12 must be the day, and
 * otherwise dates with dots ("05.03.2026") put the day first.
 */
export function inferDateOrder(samples: readonly string[]): DateOrder {
  for (const text of samples) {
    const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/.exec(text);
    if (!m) continue;
    if (Number(m[1]) > 12) return 'dmy';
    if (Number(m[2]) > 12) return 'mdy';
  }
  return samples.some((text) => /^\s*\d{1,2}\.\d{1,2}\.\d/.test(text)) ? 'dmy' : 'mdy';
}

/**
 * Guesses which character comes before the cents in an amount column. "1.234" alone could be
 * either, so other values decide ("12,50", "1.234.567"); if none do, it's a thousands
 * separator, since amounts rarely have three decimals.
 */
export function inferDecimalSeparator(samples: readonly string[]): DecimalSeparator {
  const other = (c: string | undefined): DecimalSeparator => (c === ',' ? '.' : ',');
  let fallback: DecimalSeparator = '.';
  for (const text of samples) {
    const number = /[\d.,]*\d/.exec(text)?.[0] ?? '';
    const separators = number.match(/[.,]/g) ?? [];
    const last = separators.at(-1);
    if (last === undefined) continue;
    if (separators.some((c) => c !== last)) return last as DecimalSeparator;
    if (separators.length > 1) return other(last);
    const [before = '', after = ''] = number.split(last);
    if (after.length !== 3 || !/^[1-9]\d{0,2}$/.test(before)) return last as DecimalSeparator;
    fallback = other(last);
  }
  return fallback;
}

/**
 * Parses an amount as banks write it: "$1,234.56", "-12.30", "(12.30)", "12.30-",
 * "12.30 CR" / "12.30 DR", or "1.234,56" with a decimal comma. Blank is null.
 */
export function parseImportAmount(text: string, decimal: DecimalSeparator = '.'): Cents | null {
  let s = text.trim();
  const suffix = /\s*(CR|DR)$/i.exec(s);
  if (suffix) s = s.slice(0, suffix.index);
  let sign = 1;
  if (s.endsWith('-')) {
    sign = -1;
    s = s.slice(0, -1);
  }
  const cents = parseAmount(s, decimal);
  if (cents === null) return null;
  // DR always means money out, whether or not the number has a minus too.
  return (suffix?.[1]?.toUpperCase() === 'DR' ? -Math.abs(cents) : cents * sign) || 0;
}
