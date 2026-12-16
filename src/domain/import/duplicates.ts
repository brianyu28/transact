/**
 * Finding imported rows that are probably already in the file: same account and amount,
 * dated within a few days, with a payee that looks like the same merchant (or, when either
 * is a transfer, any payee).
 */
import type { DocIndex } from '../aggregates/docIndex';
import { getTransaction, type DocModel } from '../model';
import type { Id } from '../schema/types';
import { addDays } from '@/lib/date';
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

/**
 * For each importable row, the existing transactions it may duplicate (only rows with at
 * least one candidate are in the map), keyed by the row's position in `rows`.
 */
export function findDuplicates(
  doc: DocModel,
  index: DocIndex,
  rows: readonly ImportRow[],
): Map<number, Id[]> {
  const out = new Map<number, Id[]>();
  rows.forEach((row, i) => {
    if (row.problems.length || !row.date || row.amount === null || !row.accountId) return;
    const ids = index
      .idsInRange(
        addDays(row.date, -DUPLICATE_DAYS),
        addDays(row.date, DUPLICATE_DAYS),
        row.accountId,
      )
      .filter((id) => {
        const t = getTransaction(doc, id);
        if (t === undefined || t.amount !== row.amount) return false;
        // Banks describe transfers differently on each side, so payees don't decide those.
        return (
          row.transferAccountId !== undefined ||
          t.transfer !== undefined ||
          similarPayees(t.payee, row.payee)
        );
      });
    if (ids.length) out.set(i, ids);
  });
  return out;
}
