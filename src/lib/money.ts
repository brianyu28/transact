/**
 * Money is stored as an integer number of minor units (cents) to avoid floating-point
 * error. Conversion to/from human-readable strings happens only at the UI boundary.
 */
export type Cents = number;

export function isCents(value: unknown): value is Cents {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

export interface FormatMoneyOptions {
  currency?: string;
  locale?: string;
  /** Show a currency symbol (default true). */
  symbol?: boolean;
  /** 'auto' (default): minus sign for negatives; 'always': also '+' for positives; 'never'. */
  sign?: 'auto' | 'always' | 'never';
  /** 'compact' gives e.g. "$12K" (for chart axes and tight spaces). */
  notation?: 'standard' | 'compact';
  /** Compact notation only: decimals to show (default up to 1; 2+ pads, e.g. "$1.70M"). */
  fractionDigits?: number;
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(opts: Required<FormatMoneyOptions>): Intl.NumberFormat {
  const key = `${opts.locale}|${opts.currency}|${opts.symbol}|${opts.sign}|${opts.notation}|${opts.fractionDigits}`;
  let f = formatters.get(key);
  if (!f) {
    const signDisplay = opts.sign === 'always' ? 'exceptZero' : opts.sign;
    f = new Intl.NumberFormat(opts.locale, {
      ...(opts.symbol
        ? { style: 'currency', currency: opts.currency }
        : { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      signDisplay,
      ...(opts.notation === 'compact'
        ? {
            notation: 'compact',
            minimumFractionDigits: opts.fractionDigits > 1 ? opts.fractionDigits : 0,
            maximumFractionDigits: opts.fractionDigits,
          }
        : {}),
    });
    formatters.set(key, f);
  }
  return f;
}

/** Formats cents for display, e.g. -123456 → "-$1,234.56". */
export function formatMoney(cents: Cents, options: FormatMoneyOptions = {}): string {
  const opts: Required<FormatMoneyOptions> = {
    currency: options.currency ?? 'USD',
    locale: options.locale ?? 'en-US',
    symbol: options.symbol ?? true,
    sign: options.sign ?? 'auto',
    notation: options.notation ?? 'standard',
    fractionDigits: options.fractionDigits ?? 1,
  };
  return formatter(opts).format(cents / 100);
}

export type DecimalSeparator = '.' | ',';

const separators = new Map<string, DecimalSeparator>();

/** The character a locale puts before the cents ("1,234.56" or "1.234,56"). */
export function decimalSeparator(locale: string): DecimalSeparator {
  let separator = separators.get(locale);
  if (!separator) {
    const parts = new Intl.NumberFormat(locale).formatToParts(0.5);
    separator = parts.some((p) => p.type === 'decimal' && p.value === ',') ? ',' : '.';
    separators.set(locale, separator);
  }
  return separator;
}

/**
 * Plain editable representation with the locale's decimal separator, e.g. -123456 →
 * "-1234.56" or "-1234,56". Exact (no float math).
 */
export function centsToInput(cents: Cents, locale: string): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}${decimalSeparator(locale)}${frac}`;
}

/** Flips the sign of amount text as typed ("12" ↔ "-12"), leaving the rest of it alone. */
export function toggleSignInput(input: string): string {
  const s = input.trimStart();
  if (s.startsWith('-')) return s.slice(1);
  if (s.startsWith('+')) return `-${s.slice(1)}`;
  if (s.startsWith('(') && s.endsWith(')')) return s.slice(1, -1);
  return `-${s}`;
}

/** Currency symbols ("$", "CA$", "€") and codes at either end ("USD 5", "5 EUR"). */
const CURRENCY_RE = /(?:[A-Z]{1,2})?[$£€¥]|^([+-]?)[A-Z]{3}|[A-Z]{3}$/g;
const SPACES_RE = /[\s\u00a0\u202f'’]/g;

/**
 * Splits digits with separators into whole and fractional digits, or null if they don't
 * read as a number. `decimal` settles what a lone separator before three digits means.
 */
function splitNumber(text: string, decimal: DecimalSeparator): [string, string] | null {
  const last = text.search(/[.,]\d*$/);
  if (last === -1) return /^\d+$/.test(text) ? [text, ''] : null;
  const separator = text[last] as DecimalSeparator;
  const before = text.slice(0, last);
  const after = text.slice(last + 1);
  if (/^\d*$/.test(before)) {
    // One separator: the decimal one if it's the usual character or has cents after it.
    if (separator === decimal || after.length === 1 || after.length === 2)
      return before + after === '' ? null : [before, after];
    return /^[1-9]\d{0,2}$/.test(before) && after.length === 3 ? [before + after, ''] : null;
  }
  // Several: the last is the decimal separator if the others differ from it.
  const other = separator === '.' ? ',' : '.';
  const grouped = before.includes(separator) ? text : before;
  if (!new RegExp(`^\\d{1,3}(?:\\${grouped === text ? separator : other}\\d{2,3})+$`).test(grouped))
    return null;
  if (grouped === text && after.length !== 3) return null;
  return [grouped.replace(/[.,]/g, ''), grouped === text ? '' : after];
}

/** `parseMoney` for text whose decimal separator is known rather than its locale. */
export function parseAmount(input: string, decimal: DecimalSeparator): Cents | null {
  let s = input
    .replace(SPACES_RE, '')
    .replace(/\u2212/g, '-')
    .replace(CURRENCY_RE, '$1');
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-') || s.startsWith('+')) {
    if (s.startsWith('-')) negative = !negative;
    s = s.slice(1);
  }
  const parts = splitNumber(s, decimal);
  if (!parts) return null;
  const [wholeStr, fracStr] = parts;
  const cents2 = Number((fracStr + '00').slice(0, 2));
  const roundUp = fracStr.length > 2 && Number(fracStr[2]) >= 5 ? 1 : 0;
  const value = Number(wholeStr) * 100 + cents2 + roundUp;
  if (!Number.isSafeInteger(value)) return null;
  return negative && value !== 0 ? -value : value;
}

/**
 * Parses user input into cents without floating-point math, or null if it isn't an amount.
 * Accepts "1234.56", "$1,234.56", "-12.3", "+5", ".5", "(12.30)" (accounting negative), and
 * decimal commas ("12,50", "1.234,56") in any locale; the locale only decides what "1.234"
 * and "1,234" mean. Rounds half away from zero beyond two decimals.
 */
export function parseMoney(input: string, locale: string): Cents | null {
  return parseAmount(input, decimalSeparator(locale));
}
