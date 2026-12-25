/**
 * Statement reconciliation. A transaction is "on" a statement when its `statementId`
 * points at it (set as you check items off, so progress is saved); finishing the
 * statement marks those transactions reconciled.
 *
 * Candidates are the account's transactions dated within the statement period ± the
 * grace days (posting dates often lag), plus older transactions that were never
 * reconciled, minus anything already on another statement. Items marked reconciled by
 * hand (without a statement) are offered within the window so they can be assigned. A
 * statement's own items are always listed, whatever their date is now.
 */
import { addDays, type ISODate } from '@/lib/date';
import { balanceAtStart, getLedger } from '../aggregates/balances';
import { idFromKey, type DocIndex } from '../aggregates/docIndex';
import { getTransaction, iterateTransactions, type DocModel } from '../model';
import type { Cents, Id, Statement, Transaction } from '../schema/types';

export type CandidatePosition = 'earlier' | 'before' | 'in' | 'after';

export interface Candidate {
  transaction: Transaction;
  /** Where the date falls relative to the statement period. */
  position: CandidatePosition;
  checked: boolean;
}

export function reconcileCandidates(
  doc: Pick<DocModel, 'transactions'>,
  index: DocIndex,
  statement: Statement,
  graceDays: number,
): Candidate[] {
  const from = addDays(statement.startDate, -graceDays);
  const to = addDays(statement.endDate, graceDays);
  const out: Candidate[] = [];
  const push = (t: Transaction, date: ISODate) => {
    const position: CandidatePosition =
      date < from
        ? 'earlier'
        : date < statement.startDate
          ? 'before'
          : date > statement.endDate
            ? 'after'
            : 'in';
    out.push({ transaction: t, position, checked: t.statementId === statement.id });
  };

  // Older items: this statement's own, plus any never reconciled (both from the index).
  const older = new Set<string>();
  for (const key of index.byStatement.get(statement.id) ?? [])
    if (key.slice(0, 10) < from) older.add(key);
  for (const key of index.unreconciled.get(statement.accountId) ?? [])
    if (key.slice(0, 10) < from) older.add(key);
  // Sets keep insertion order, which changes as items are toggled; sort for a stable list.
  for (const key of [...older].sort()) {
    const t = getTransaction(doc, idFromKey(key));
    if (t && (t.statementId === undefined || t.statementId === statement.id))
      push(t, key.slice(0, 10));
  }
  const keys = index.byAccount.get(statement.accountId) ?? [];
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((keys[mid] as string) < from) lo = mid + 1;
    else hi = mid;
  }
  // The statement window (± grace).
  for (let i = lo; i < keys.length; i++) {
    const key = keys[i] as string;
    const date = key.slice(0, 10);
    if (date > to) break;
    const t = getTransaction(doc, idFromKey(key));
    if (!t) continue;
    // Never steal items from another statement.
    if (t.statementId !== undefined && t.statementId !== statement.id) continue;
    push(t, date);
  }
  // This statement's own items that were dated later since.
  for (const key of [...(index.byStatement.get(statement.id) ?? [])].sort()) {
    const t = key.slice(0, 10) > to ? getTransaction(doc, idFromKey(key)) : undefined;
    if (t) push(t, t.date);
  }
  // In sort-key order: older, then the window, then later.
  return out;
}

export interface StatementSummary {
  /** Sum of checked transactions. */
  clearedChange: Cents;
  clearedBalance: Cents;
  /** closing − cleared balance; 0 means reconciled. */
  difference: Cents;
  charges: Cents;
  credits: Cents;
  count: number;
}

/** Totals for the transactions currently on the statement. */
export function statementSummary(
  statement: Statement,
  members: readonly Transaction[],
): StatementSummary {
  let charges = 0;
  let credits = 0;
  for (const t of members) {
    if (t.amount < 0) charges += -t.amount;
    else credits += t.amount;
  }
  const clearedChange = credits - charges;
  const clearedBalance = statement.openingBalance + clearedChange;
  return {
    clearedChange,
    clearedBalance,
    difference: statement.closingBalance - clearedBalance,
    charges,
    credits,
    count: members.length,
  };
}

/**
 * The account's own balance at the end of the statement's last day. It differs from the
 * closing balance by what the bank and the account count on different days: outstanding
 * items (dated by then, but not on a statement by then) are added, and items on the
 * statement dated after it are left out.
 *
 * The opening balance is taken to include everything before the statement. Statements that
 * each open with the previous one's closing balance count as one, so an item stays
 * outstanding until some statement has it.
 */
export function balanceAfterStatement(
  doc: Pick<DocModel, 'transactions' | 'statements'>,
  statement: Statement,
): Cents {
  const earlier = Object.values(doc.statements)
    .filter((s) => s.accountId === statement.accountId && s.endDate < statement.startDate)
    .sort((a, b) => (a.endDate < b.endDate ? 1 : -1));
  const settled = new Set([statement.id, ...earlier.map((s) => s.id)]);
  let first = statement;
  for (const s of earlier) {
    if (s.closingBalance !== first.openingBalance) break;
    first = s;
  }
  let balance = statement.closingBalance;
  for (const t of iterateTransactions(doc)) {
    if (t.accountId !== statement.accountId) continue;
    const cleared = t.statementId !== undefined && settled.has(t.statementId);
    if (t.date > statement.endDate) {
      if (cleared) balance -= t.amount;
    } else if (!cleared && t.date >= first.startDate) balance += t.amount;
  }
  return balance;
}

/** All transactions on a statement (scans only that account). */
export function statementMembers(
  doc: Pick<DocModel, 'transactions'>,
  index: DocIndex,
  statement: Pick<Statement, 'id' | 'accountId'>,
): Transaction[] {
  const out: Transaction[] = [];
  for (const key of index.byStatement.get(statement.id) ?? []) {
    const t = getTransaction(doc, idFromKey(key));
    if (t) out.push(t);
  }
  return out;
}

export interface NewStatementDefaults {
  startDate: ISODate;
  openingBalance: Cents;
}

/**
 * Sensible defaults for the next statement of an account: it starts the day after the
 * previous statement ended, opening with that statement's closing balance (otherwise the
 * balance computed from transactions and balance updates).
 */
export function nextStatementDefaults(
  doc: Pick<DocModel, 'statements' | 'balanceSnapshots'>,
  index: DocIndex,
  accountId: Id,
  fallbackStart: ISODate,
): NewStatementDefaults {
  const previous = Object.values(doc.statements)
    .filter((s) => s.accountId === accountId)
    .sort((a, b) => (a.endDate < b.endDate ? 1 : -1))[0];
  if (previous)
    return { startDate: addDays(previous.endDate, 1), openingBalance: previous.closingBalance };
  return {
    startDate: fallbackStart,
    openingBalance: balanceAtStart(getLedger(doc, index, accountId), fallbackStart),
  };
}

/** Transactions grouped by statement, in one pass (memoized on the transactions object). */
const membersCache = new WeakMap<object, Map<Id, Transaction[]>>();
export function membersByStatement(
  doc: Pick<DocModel, 'transactions'>,
): ReadonlyMap<Id, Transaction[]> {
  let map = membersCache.get(doc.transactions);
  if (!map) {
    map = new Map();
    for (const t of iterateTransactions(doc)) {
      if (!t.statementId) continue;
      const list = map.get(t.statementId) ?? [];
      list.push(t);
      map.set(t.statementId, list);
    }
    membersCache.set(doc.transactions, map);
  }
  return map;
}
