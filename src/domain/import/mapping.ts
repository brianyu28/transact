/**
 * Turning CSV rows into transactions: which column means what (guessed from headers and
 * values, then adjusted by the person), and the rows that mapping produces.
 */
import { categoryTree } from '../aggregates/lookups';
import type { EntityMap } from '../model';
import type { Account, Category, Cents, ISODate, Id } from '../schema/types';
import { inferDateOrder, parseImportAmount, parseImportDate, type DateOrder } from './values';

export type ColumnRole =
  | 'ignore'
  | 'date'
  | 'payee'
  | 'amount'
  /** Money out of the account (a positive number here is a negative amount). */
  | 'debit'
  /** Money into the account. */
  | 'credit'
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
  if (hasHeader) {
    for (const [role, patterns] of HEADER_RULES) {
      for (const re of patterns) {
        first.forEach((name, i) => {
          if (re.test(name.trim())) take(role, i);
        });
      }
    }
  }
  // Fill what the headers didn't name from the values.
  const share = (i: number, test: (c: string) => boolean) => {
    const values = column(i);
    return values.length ? values.filter(test).length / values.length : 0;
  };
  const free = () => roles.map((r, i) => (r === 'ignore' ? i : -1)).filter((i) => i !== -1);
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
  const dateColumn = roles.indexOf('date');
  return {
    hasHeader,
    roles,
    dateOrder: inferDateOrder(dateColumn === -1 ? [] : column(dateColumn)),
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

/** "Transfer ↔ Savings", "Transfer > Savings", "Transfer: Savings", "Transfer to Savings" → that account. */
function transferMatcher(accounts: EntityMap<Account>) {
  const byName = new Map(Object.values(accounts).map((a) => [a.name.trim().toLowerCase(), a.id]));
  return (text: string): Id | undefined => {
    const m = /^\s*transfer\s*(?:↔|<->|->|>|›|:|-|–|to\b|from\b)?\s*(.+)$/i.exec(text);
    return m?.[1] ? byName.get(m[1].trim().toLowerCase()) : undefined;
  };
}

/**
 * Builds a row per data line. `accountId` is the account chosen for the whole file, used
 * when there's no account column (or a row leaves it blank).
 */
export function buildRows(
  rows: readonly (readonly string[])[],
  mapping: ImportMapping,
  accountId: Id | null,
  lookups: ImportLookups,
): ImportRow[] {
  const col = (role: ColumnRole) => mapping.roles.indexOf(role);
  const c = {
    date: col('date'),
    payee: col('payee'),
    amount: col('amount'),
    debit: col('debit'),
    credit: col('credit'),
    category: col('category'),
    account: col('account'),
    note: col('note'),
  };
  const cell = (r: readonly string[], i: number) => (i === -1 ? '' : (r[i] ?? '').trim());
  const accountByName = new Map(
    Object.values(lookups.accounts).map((a) => [a.name.trim().toLowerCase(), a.id]),
  );
  const matchCategory = categoryMatcher(lookups.categories);
  const matchTransfer = transferMatcher(lookups.accounts);
  const start = mapping.hasHeader ? 1 : 0;

  return rows.slice(start).map((r, i): ImportRow => {
    const problems: string[] = [];
    const dateText = cell(r, c.date);
    const date = parseImportDate(dateText, mapping.dateOrder);
    if (!date) problems.push(dateText ? `Unreadable date “${dateText}”` : 'No date');

    let amount: Cents | null = null;
    if (c.amount !== -1) amount = parseImportAmount(cell(r, c.amount));
    const debit = c.debit === -1 ? null : parseImportAmount(cell(r, c.debit));
    const credit = c.credit === -1 ? null : parseImportAmount(cell(r, c.credit));
    if (amount === null && (debit !== null || credit !== null))
      amount = Math.abs(credit ?? 0) - Math.abs(debit ?? 0);
    if (amount !== null && mapping.flipSign) amount = -amount || 0;
    if (amount === null) problems.push('No amount');

    const accountText = cell(r, c.account);
    const rowAccount = accountText ? accountByName.get(accountText.toLowerCase()) : accountId;
    if (!rowAccount)
      problems.push(accountText ? `No account named “${accountText}”` : 'No account');

    const categoryText = cell(r, c.category);
    const row: ImportRow = {
      line: start + i + 1,
      date,
      payee: cell(r, c.payee),
      amount,
      accountId: rowAccount ?? null,
      categoryText,
      note: cell(r, c.note),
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
