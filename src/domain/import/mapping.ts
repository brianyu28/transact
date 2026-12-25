/**
 * Turning CSV rows into transactions: which column means what (guessed from headers and
 * values, then adjusted by the person), and the rows that mapping produces.
 */
import { categoryTree } from '../aggregates/lookups';
import type { EntityMap } from '../model';
import { LIMITS } from '../schema/limits';
import type { Account, Category, Cents, ISODate, Id } from '../schema/types';
import {
  inferDateOrder,
  inferDecimalSeparator,
  parseImportAmount,
  parseImportDate,
  type DateOrder,
} from './values';

export type ColumnRole =
  | 'ignore'
  | 'date'
  | 'payee'
  | 'amount'
  /** Money out of the account (a positive number here is a negative amount). */
  | 'debit'
  /** Money into the account. */
  | 'credit'
  /** Says "debit" or "credit" for an amount column without signs. */
  | 'direction'
  | 'category'
  | 'account'
  | 'note';

/** Roles at most one column can have. */
export const SINGLE_ROLES: readonly ColumnRole[] = [
  'date',
  'payee',
  'amount',
  'debit',
  'credit',
  'direction',
  'category',
  'account',
];

export interface ImportMapping {
  /** Whether the first row holds column names. */
  hasHeader: boolean;
  /** One role per column. */
  roles: ColumnRole[];
  dateOrder: DateOrder;
  /** Negates every amount (for exports that show charges as positive numbers). */
  flipSign: boolean;
}

/** Header patterns per role; within a role, earlier patterns win. */
const HEADER_RULES: readonly [ColumnRole, readonly RegExp[]][] = [
  ['date', [/^(transaction |trans\.? )?date$/i, /^(posted |post(ing)? )?date$/i, /date/i]],
  ['debit', [/debit|withdrawal|money out|paid out|outflow|spent/i]],
  ['credit', [/credit(?! card)|deposit|money in|paid in|inflow|received/i]],
  ['amount', [/amount|value|^sum$/i]],
  ['payee', [/payee|merchant/i, /description/i, /^name$|counterparty|narrative/i, /details/i]],
  ['category', [/category/i]],
  ['account', [/^account( name)?$/i]],
  ['note', [/memo|note|reference|comment/i]],
];

/** Which way money goes, as a debit/credit column says it: -1 out, 1 in, or null if it doesn't. */
function directionOf(text: string): 1 | -1 | null {
  if (/^(d|dr|db|dbit|debit|withdrawal|out|money out)$/i.test(text.trim())) return -1;
  if (/^(c|cr|crdt|credit|deposit|in|money in)$/i.test(text.trim())) return 1;
  return null;
}

/** Guesses the mapping from the first rows. */
export function inferMapping(rows: readonly (readonly string[])[]): ImportMapping {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const first = rows[0] ?? [];
  const body = rows.slice(1, 50);
  const looksLikeData = (cell: string) =>
    parseImportDate(cell, 'mdy') !== null || /^[-+($]*\d[\d,.]*\)?$/.test(cell.trim());
  const hasHeader =
    rows.length > 1 && !first.some(looksLikeData) && body.some((r) => r.some(looksLikeData));
  const samples = hasHeader ? body : rows.slice(0, 50);
  const column = (i: number) => samples.map((r) => r[i] ?? '').filter((c) => c.trim() !== '');

  const roles: ColumnRole[] = Array.from({ length: width }, () => 'ignore');
  const take = (role: ColumnRole, i: number) => {
    if (roles[i] === 'ignore' && !roles.includes(role)) roles[i] = role;
  };
  const share = (i: number, test: (c: string) => boolean) => {
    const values = column(i);
    return values.length ? values.filter(test).length / values.length : 0;
  };
  const directions = roles.map((_, i) => share(i, (v) => directionOf(v) !== null) > 0.8);
  if (hasHeader) {
    for (const [role, patterns] of HEADER_RULES) {
      for (const re of patterns) {
        first.forEach((name, i) => {
          // "Value date" isn't an amount, and "Debit/Credit" isn't when it holds those words.
          if (role !== 'date' && (/\bdate\b/i.test(name) || directions[i])) return;
          if (re.test(name.trim())) take(role, i);
        });
      }
    }
  }
  // Fill what the headers didn't name from the values.
  const free = () =>
    roles.map((r, i) => (r === 'ignore' && !directions[i] ? i : -1)).filter((i) => i !== -1);
  if (!roles.includes('date')) {
    const i = free().find((c) => share(c, (v) => parseImportDate(v, 'mdy') !== null) > 0.8);
    if (i !== undefined) take('date', i);
  }
  if (!roles.some((r) => r === 'amount' || r === 'debit' || r === 'credit')) {
    const i = free().find(
      (c) => share(c, (v) => parseImportAmount(v) !== null && /\d[.,]\d{2}\b/.test(v)) > 0.8,
    );
    if (i !== undefined) take('amount', i);
  }
  if (!roles.includes('payee')) {
    let best = -1;
    let bestLength = 0;
    for (const c of free()) {
      const values = column(c);
      if (share(c, (v) => /[a-z]/i.test(v)) < 0.8) continue;
      const avg = values.reduce((s, v) => s + v.length, 0) / (values.length || 1);
      if (avg > bestLength) {
        best = c;
        bestLength = avg;
      }
    }
    if (best !== -1) take('payee', best);
  }
  const all = (role: ColumnRole) => {
    const i = roles.indexOf(role);
    return i === -1 ? [] : rows.slice(hasHeader ? 1 : 0).map((r) => r[i] ?? '');
  };
  // Amounts that have signs of their own don't need the direction.
  const amounts = all('amount');
  if (amounts.length > 0 && !amounts.some((v) => (parseImportAmount(v) ?? 0) < 0)) {
    const i = directions.indexOf(true);
    if (i !== -1) take('direction', i);
  }
  return {
    hasHeader,
    roles,
    dateOrder: inferDateOrder(all('date')),
    flipSign: false,
  };
}

/** Sets a column's role, clearing it from any other column when only one may have it. */
export function withRole(mapping: ImportMapping, column: number, role: ColumnRole): ImportMapping {
  const roles = mapping.roles.map((r, i) =>
    i === column ? role : SINGLE_ROLES.includes(role) && r === role ? 'ignore' : r,
  );
  return { ...mapping, roles };
}

/** What a mapping still needs before it can produce transactions. */
export function mappingProblems(mapping: ImportMapping, accountChosen: boolean): string[] {
  const { roles } = mapping;
  const problems: string[] = [];
  if (!roles.includes('date')) problems.push('Choose the date column.');
  if (!roles.some((r) => r === 'amount' || r === 'debit' || r === 'credit'))
    problems.push('Choose the amount column (or debit and credit columns).');
  if (!roles.includes('account') && !accountChosen) problems.push('Choose the account.');
  return problems;
}

export interface ImportRow {
  /** Line number in the file (1-based), for pointing at problems. */
  line: number;
  date: ISODate | null;
  payee: string;
  amount: Cents | null;
  accountId: Id | null;
  /** The category column's text ('' when there is none). */
  categoryText: string;
  categoryId?: Id;
  transferAccountId?: Id;
  note: string;
  /** Why the row can't be imported; empty when it can. */
  problems: string[];
}

export interface ImportLookups {
  accounts: EntityMap<Account>;
  categories: EntityMap<Category>;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s*[›>:/|]\s*/g, ' › ')
    .replace(/\s+/g, ' ')
    .trim();

/** Matches category text to a category ("Food › Groceries", "Food: Groceries" or a unique leaf). */
function categoryMatcher(categories: EntityMap<Category>) {
  const byPath = new Map<string, Id>();
  const byLeaf = new Map<string, Id | null>();
  for (const node of categoryTree(categories).nodes) {
    const { category } = node;
    byPath.set(norm(node.path), category.id);
    const leaf = norm(category.name);
    const seen = byLeaf.get(leaf);
    if (seen === undefined) byLeaf.set(leaf, category.id);
    else if (seen !== null && !category.archived) {
      // Prefer the one category that isn't archived; two live ones are ambiguous.
      byLeaf.set(leaf, categories[seen]?.archived ? category.id : null);
    }
  }
  return (text: string): Id | undefined => {
    const key = norm(text);
    return byPath.get(key) ?? byLeaf.get(key) ?? undefined;
  };
}

/** Finds accounts by name: null when several have it (open ones come before closed ones). */
function accountMatcher(accounts: EntityMap<Account>) {
  const byName = new Map<string, Account | null>();
  for (const account of Object.values(accounts)) {
    const key = account.name.trim().toLowerCase();
    const seen = byName.get(key);
    if (seen === undefined || (seen?.closed && !account.closed)) byName.set(key, account);
    else if (!account.closed || seen?.closed) byName.set(key, null);
  }
  return (name: string): Id | null | undefined => {
    const account = byName.get(name.trim().toLowerCase());
    return account ? account.id : account;
  };
}

/** "Transfer ↔ Savings", "Transfer > Savings", "Transfer: Savings", "Transfer to Savings" → that account. */
function transferMatcher(matchAccount: ReturnType<typeof accountMatcher>) {
  return (text: string): Id | undefined => {
    const m = /^\s*transfer\s*(?:↔|<->|->|>|›|:|-|–|to\b|from\b)?\s*(.+)$/i.exec(text);
    return m?.[1] ? (matchAccount(m[1]) ?? undefined) : undefined;
  };
}

/**
 * Builds a row per data line. `accountId` is the account chosen for the whole file, used
 * when there's no account column (or a row leaves it blank); `lines` are the rows' lines in it.
 */
export function buildRows(
  rows: readonly (readonly string[])[],
  mapping: ImportMapping,
  accountId: Id | null,
  lookups: ImportLookups,
  lines?: readonly number[],
): ImportRow[] {
  const col = (role: ColumnRole) => mapping.roles.indexOf(role);
  const c = {
    date: col('date'),
    payee: col('payee'),
    amount: col('amount'),
    debit: col('debit'),
    credit: col('credit'),
    direction: col('direction'),
    category: col('category'),
    account: col('account'),
    note: col('note'),
  };
  const cell = (r: readonly string[], i: number) => (i === -1 ? '' : (r[i] ?? '').trim());
  const matchAccount = accountMatcher(lookups.accounts);
  const matchCategory = categoryMatcher(lookups.categories);
  const matchTransfer = transferMatcher(matchAccount);
  const start = mapping.hasHeader ? 1 : 0;
  const body = rows.slice(start);
  const decimal = inferDecimalSeparator(
    [c.amount, c.debit, c.credit].flatMap((i) => (i === -1 ? [] : body.map((r) => cell(r, i)))),
  );
  const money = (r: readonly string[], i: number) =>
    i === -1 ? null : parseImportAmount(cell(r, i), decimal);

  return body.map((r, i): ImportRow => {
    const problems: string[] = [];
    const dateText = cell(r, c.date);
    const date = parseImportDate(dateText, mapping.dateOrder);
    if (!date) problems.push(dateText ? `Unreadable date “${dateText}”` : 'No date');

    let amount = money(r, c.amount);
    const debit = money(r, c.debit);
    const credit = money(r, c.credit);
    if (amount === null && (debit !== null || credit !== null))
      amount = Math.abs(credit ?? 0) - Math.abs(debit ?? 0);
    const directionText = cell(r, c.direction);
    if (amount !== null && directionText) {
      const direction = directionOf(directionText);
      if (direction) amount = Math.abs(amount) * direction || 0;
      else problems.push(`“${directionText}” is neither debit nor credit`);
    }
    if (amount !== null && mapping.flipSign) amount = -amount || 0;
    if (amount === null) problems.push('No amount');

    const accountText = cell(r, c.account);
    const rowAccount = accountText ? matchAccount(accountText) : accountId;
    if (!rowAccount)
      problems.push(
        !accountText
          ? 'No account'
          : rowAccount === null
            ? `More than one account is named “${accountText}”`
            : `No account named “${accountText}”`,
      );

    const payee = cell(r, c.payee);
    if (payee.length > LIMITS.payee)
      problems.push(`Payee longer than ${LIMITS.payee.toLocaleString('en-US')} characters`);
    const note = cell(r, c.note);
    if (note.length > LIMITS.note)
      problems.push(`Note longer than ${LIMITS.note.toLocaleString('en-US')} characters`);

    const categoryText = cell(r, c.category);
    const row: ImportRow = {
      line: lines?.[start + i] ?? start + i + 1,
      date,
      payee,
      amount,
      accountId: rowAccount ?? null,
      categoryText,
      note,
      problems,
    };
    if (categoryText) {
      const transfer = matchTransfer(categoryText);
      if (transfer && transfer !== rowAccount) row.transferAccountId = transfer;
      else {
        const category = matchCategory(categoryText);
        if (category) row.categoryId = category;
      }
    }
    return row;
  });
}

/** Whether the row's category text was given but matched nothing (it imports uncategorized). */
export const unmatchedCategory = (row: ImportRow): boolean =>
  row.categoryText !== '' && !row.categoryId && !row.transferAccountId;
