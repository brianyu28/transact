/**
 * Account balances over time.
 *
 * A balance snapshot means "at the start of `date`, the balance is `balance`" (before that
 * day's transactions). Between snapshots, balances follow the transactions. For each
 * account we keep its daily net changes sorted by date with prefix sums, so the balance on
 * any date is a binary search: O(log n).
 *
 * Where a snapshot disagrees with the balance implied by the previous snapshot plus the
 * transactions in between, the difference is an "adjustment": market change for an
 * investment account, or an unexplained discrepancy for a bank or card account.
 *
 * A snapshot recorded by finishing a statement is recalculated from the statement and the
 * transactions, so changing a transaction afterwards changes it too.
 */
import { addDays, type ISODate } from '@/lib/date';
import { getTransaction, type DocModel } from '../model';
import {
  LIABILITY_ACCOUNT_TYPES,
  type Account,
  type BalanceSnapshot,
  type Cents,
  type Id,
  type Transaction,
} from '../schema/types';
import { statementBalances } from '../statements/statementBalances';
import { idFromKey, sortKey, type DocIndex } from './docIndex';

export interface Anchor {
  /** The snapshot, with its current balance if it came from a statement. */
  snapshot: BalanceSnapshot;
  /** Balance the transactions alone imply at this date (from the previous anchor). */
  implied: Cents;
  /** snapshot.balance − implied. */
  adjustment: Cents;
}

export interface AccountLedger {
  accountId: Id;
  /** Dates with a non-zero net change, ascending. */
  dates: readonly ISODate[];
  /** cumulative[i] = sum of changes on dates[0..i]. */
  cumulative: readonly Cents[];
  /** Snapshots ascending by date, with how they compare to the transactions. */
  anchors: readonly Anchor[];
  /** Earliest date with any data (transaction or snapshot), if any. */
  firstDate: ISODate | null;
}

/** Index of the first element >= value. */
function lowerBound(arr: readonly string[], value: string): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((arr[mid] as string) < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sum of changes strictly before `date`. */
function sumBefore(ledger: Pick<AccountLedger, 'dates' | 'cumulative'>, date: ISODate): Cents {
  const i = lowerBound(ledger.dates, date) - 1;
  return i >= 0 ? (ledger.cumulative[i] as Cents) : 0;
}

export function buildLedger(
  accountId: Id,
  dailyDelta: ReadonlyMap<ISODate, Cents> | undefined,
  snapshots: readonly BalanceSnapshot[],
): AccountLedger {
  const dates = dailyDelta ? [...dailyDelta.keys()].sort() : [];
  const cumulative: Cents[] = new Array<Cents>(dates.length);
  let running = 0;
  for (let i = 0; i < dates.length; i++) {
    running += dailyDelta?.get(dates[i] as ISODate) ?? 0;
    cumulative[i] = running;
  }
  const base = { dates, cumulative };

  const sorted = [...snapshots].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1,
  );
  const anchors: Anchor[] = [];
  let prev: BalanceSnapshot | undefined;
  for (const snapshot of sorted) {
    // The first snapshot defines the opening balance, so it has no adjustment.
    const implied = prev
      ? prev.balance + sumBefore(base, snapshot.date) - sumBefore(base, prev.date)
      : snapshot.balance;
    anchors.push({ snapshot, implied, adjustment: snapshot.balance - implied });
    prev = snapshot;
  }

  const firstTxn = dates[0];
  const firstSnap = sorted[0]?.date;
  const firstDate =
    firstTxn && firstSnap
      ? firstTxn < firstSnap
        ? firstTxn
        : firstSnap
      : (firstTxn ?? firstSnap ?? null);
  return { accountId, dates, cumulative, anchors, firstDate };
}

/** Last anchor on or before `date`. */
function anchorAt(ledger: AccountLedger, date: ISODate): Anchor | undefined {
  let lo = 0;
  let hi = ledger.anchors.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((ledger.anchors[mid] as Anchor).snapshot.date <= date) lo = mid + 1;
    else hi = mid;
  }
  return ledger.anchors[lo - 1];
}

/**
 * Balance at the start of `date` (before that day's transactions). Before the first
 * snapshot, balances are derived backwards from it.
 */
export function balanceAtStart(ledger: AccountLedger, date: ISODate): Cents {
  const anchor = anchorAt(ledger, date) ?? ledger.anchors[0];
  const before = sumBefore(ledger, date);
  return anchor
    ? anchor.snapshot.balance + before - sumBefore(ledger, anchor.snapshot.date)
    : before;
}

/** Balance at the end of `date` (after that day's transactions). */
export function balanceAtEnd(ledger: AccountLedger, date: ISODate): Cents {
  return balanceAtStart(ledger, addDays(date, 1));
}

// ── Cached access ────────────────────────────────────────────────────────────

/** The document parts balances depend on, besides the index. */
export type BalanceSources = Pick<DocModel, 'balanceSnapshots' | 'statements'>;

interface CacheEntry {
  version: number;
  snapshots: DocModel['balanceSnapshots'];
  statements: DocModel['statements'];
  ledger: AccountLedger;
}
const caches = new WeakMap<DocIndex, Map<Id, CacheEntry>>();

/** An account's snapshots, with the ones recorded by finished statements brought up to date. */
function currentSnapshots(doc: BalanceSources, index: DocIndex, accountId: Id): BalanceSnapshot[] {
  const snapshots = Object.values(doc.balanceSnapshots).filter((s) => s.accountId === accountId);
  if (!snapshots.some((s) => s.source === 'statement')) return snapshots;
  const statements = Object.values(doc.statements).filter((s) => s.accountId === accountId);
  const balances = statementBalances(
    statements,
    index.accountDailyDelta.get(accountId),
    index.statementDailyDelta,
  );
  const finished = new Map(
    statements
      .filter((s) => s.status === 'reconciled')
      .map((s) => [addDays(s.endDate, 1), s] as const),
  );
  return snapshots.map((snapshot) => {
    const statement = snapshot.source === 'statement' ? finished.get(snapshot.date) : undefined;
    // Earlier versions kept the source when a balance was typed over it; keep what was typed.
    if (!statement || snapshot.updatedAt > (statement.reconciledAt ?? '')) return snapshot;
    return { ...snapshot, balance: balances.get(statement.id) ?? snapshot.balance };
  });
}

/** The account's ledger, rebuilt only when its transactions, snapshots or statements change. */
export function getLedger(doc: BalanceSources, index: DocIndex, accountId: Id): AccountLedger {
  let cache = caches.get(index);
  if (!cache) {
    cache = new Map();
    caches.set(index, cache);
  }
  const version = index.accountVersions.get(accountId) ?? 0;
  const hit = cache.get(accountId);
  if (
    hit &&
    hit.version === version &&
    hit.snapshots === doc.balanceSnapshots &&
    hit.statements === doc.statements
  )
    return hit.ledger;
  const ledger = buildLedger(
    accountId,
    index.accountDailyDelta.get(accountId),
    currentSnapshots(doc, index, accountId),
  );
  cache.set(accountId, {
    version,
    snapshots: doc.balanceSnapshots,
    statements: doc.statements,
    ledger,
  });
  return ledger;
}

export function isLiability(account: Pick<Account, 'type'>): boolean {
  return LIABILITY_ACCOUNT_TYPES.has(account.type);
}

// ── Net worth ────────────────────────────────────────────────────────────────

export interface NetWorthPoint {
  date: ISODate;
  assets: Cents;
  /** Sum of liability balances (negative when money is owed). */
  liabilities: Cents;
  net: Cents;
}

/** Net worth at the end of each sample date. Cost: O(accounts × samples × log n). */
export function netWorthSeries(
  doc: BalanceSources & Pick<DocModel, 'accounts'>,
  index: DocIndex,
  sampleDates: readonly ISODate[],
): NetWorthPoint[] {
  const accounts = Object.values(doc.accounts).map((a) => ({
    liability: isLiability(a),
    ledger: getLedger(doc, index, a.id),
  }));
  return sampleDates.map((date) => {
    let assets = 0;
    let liabilities = 0;
    for (const { liability, ledger } of accounts) {
      const balance = balanceAtEnd(ledger, date);
      if (liability) liabilities += balance;
      else assets += balance;
    }
    return { date, assets, liabilities, net: assets + liabilities };
  });
}

/** Earliest date with any balance data across all accounts. */
export function firstDataDate(
  doc: BalanceSources & Pick<DocModel, 'accounts'>,
  index: DocIndex,
): ISODate | null {
  let first: ISODate | null = null;
  for (const a of Object.values(doc.accounts)) {
    const d = getLedger(doc, index, a.id).firstDate;
    if (d && (!first || d < first)) first = d;
  }
  return first;
}

/** Sum of snapshot adjustments (market change / discrepancies) with dates in (from, to]. */
export function adjustmentsBetween(ledger: AccountLedger, from: ISODate, to: ISODate): Cents {
  let total = 0;
  for (const a of ledger.anchors) {
    if (a.snapshot.date > from && a.snapshot.date <= to) total += a.adjustment;
  }
  return total;
}

/** Balance of the transaction's account right after this transaction (same-day order: `sortKey`). */
export function balanceAfterTransaction(
  doc: BalanceSources & Pick<DocModel, 'transactions'>,
  index: DocIndex,
  t: Transaction,
): Cents {
  const ledger = getLedger(doc, index, t.accountId);
  let balance = balanceAtStart(ledger, t.date);
  const keys = index.byAccount.get(t.accountId) ?? [];
  const own = sortKey(t);
  for (let i = lowerBound(keys, `${t.date}|`); i < keys.length; i++) {
    const key = keys[i] as string;
    if (key > own) break;
    const id = idFromKey(key);
    balance += id === t.id ? t.amount : (getTransactionAmount(doc, id) ?? 0);
  }
  return balance;
}

function getTransactionAmount(doc: Pick<DocModel, 'transactions'>, id: Id): Cents | undefined {
  return getTransaction(doc, id)?.amount;
}
