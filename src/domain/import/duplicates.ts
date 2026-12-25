/**
 * Finding imported rows that are probably already in the file: same account and amount,
 * dated within a few days, with a payee that looks like the same merchant (or, when either
 * is a transfer, any payee).
 */
import type { DocIndex } from '../aggregates/docIndex';
import { getTransaction, type DocModel } from '../model';
import type { Id, Transaction } from '../schema/types';
import { addDays, diffDays } from '@/lib/date';
import type { ImportRow } from './mapping';

/** How many days apart a duplicate's date may be (banks post a few days after the purchase). */
export const DUPLICATE_DAYS = 3;

/** Words banks add to descriptions that say nothing about who was paid. */
const NOISE = new Set([
  'pos',
  'purchase',
  'debit',
  'credit',
  'card',
  'payment',
  'online',
  'recurring',
  'the',
  'and',
  'inc',
  'llc',
  'ltd',
  'com',
  'www',
]);

/** The payee's letters, without the bank's filler words. */
const letters = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => !NOISE.has(w))
    .join('');
const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !NOISE.has(w));

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

function dice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return 0;
  const ga = bigrams(a);
  let shared = 0;
  for (const [g, n] of bigrams(b)) {
    const m = ga.get(g);
    if (m) shared += Math.min(m, n);
  }
  return (2 * shared) / (a.length - 1 + b.length - 1);
}

/**
 * Whether two payees could name the same merchant: "SQ *BLUE BOTTLE 0123" and "Blue Bottle",
 * "TRADER JOE'S #552" and "Trader Joes", but not "Shell" and "Safeway". A blank payee says
 * nothing either way, so it counts as similar (the person decides).
 */
export function similarPayees(a: string, b: string): boolean {
  const la = letters(a);
  const lb = letters(b);
  if (!la || !lb) return true;
  const [short, long] = la.length <= lb.length ? [la, lb] : [lb, la];
  if (short.length >= 3 && long.includes(short)) return true;
  const wb = new Set(words(b));
  if (words(a).some((w) => w.length >= 4 && wb.has(w))) return true;
  return dice(la, lb) >= 0.5;
}

interface Candidates {
  /** Closest date first. */
  ids: Id[];
  /** Days between the row and the closest one. */
  gap: number;
}

/** The transactions in an account, dated near an importable row, that `accepts` allows for it. */
function candidates(
  doc: DocModel,
  index: DocIndex,
  row: ImportRow,
  accountId: Id | null | undefined,
  accepts: (t: Transaction) => boolean,
): Candidates {
  const { date } = row;
  if (row.problems.length || !date || row.amount === null || !accountId) return { ids: [], gap: 0 };
  const gap = (id: Id) => Math.abs(diffDays(getTransaction(doc, id)?.date ?? date, date));
  const ids = index
    .idsInRange(addDays(date, -DUPLICATE_DAYS), addDays(date, DUPLICATE_DAYS), accountId)
    .filter((id) => {
      const t = getTransaction(doc, id);
      return t !== undefined && accepts(t);
    })
    .sort((a, b) => gap(a) - gap(b));
  return { ids, gap: gap(ids[0] ?? '') };
}

/**
 * Gives each row at most one of its candidates and each candidate to at most one row, for as
 * many rows as possible; rows with a candidate on a closer date come first.
 */
function matchOnce(options: readonly Candidates[]): Map<number, Id> {
  const rowOf = new Map<Id, number>();
  const assign = (row: number, tried: Set<Id>): boolean => {
    for (const id of options[row]?.ids ?? []) {
      if (tried.has(id)) continue;
      tried.add(id);
      const other = rowOf.get(id);
      if (other === undefined || assign(other, tried)) {
        rowOf.set(id, row);
        return true;
      }
    }
    return false;
  };
  const order = [...options.keys()].filter((row) => options[row]?.ids.length);
  const gap = (row: number) => options[row]?.gap ?? 0;
  for (const row of order.sort((a, b) => gap(a) - gap(b))) assign(row, new Set());
  return new Map([...rowOf].map(([id, row]) => [row, id] as const).sort(([a], [b]) => a - b));
}

/**
 * The existing transaction each importable row probably duplicates, keyed by the row's
 * position in `rows`. One existing transaction stands for one row, so two equal purchases
 * aren't both taken for the one already there.
 */
export function findDuplicates(
  doc: DocModel,
  index: DocIndex,
  rows: readonly ImportRow[],
): Map<number, Id> {
  return matchOnce(
    rows.map((row) =>
      candidates(
        doc,
        index,
        row,
        row.accountId,
        (t) =>
          t.amount === row.amount &&
          // Banks describe transfers differently on each side, so payees don't decide those.
          (row.transferAccountId !== undefined ||
            t.transfer !== undefined ||
            similarPayees(t.payee, row.payee)),
      ),
    ),
  );
}

/**
 * For rows that are transfers, the existing transaction in the other account that is the
 * other side but isn't linked to anything yet.
 */
export function findCounterparts(
  doc: DocModel,
  index: DocIndex,
  rows: readonly ImportRow[],
): Map<number, Id> {
  return matchOnce(
    rows.map((row) =>
      candidates(
        doc,
        index,
        row,
        row.transferAccountId,
        (t) => t.amount === -(row.amount ?? 0) && !t.transfer && !t.splits,
      ),
    ),
  );
}
