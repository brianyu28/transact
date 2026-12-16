/**
 * Finding both sides of a transfer within one import: a row categorized as a transfer to
 * account Y, and a row in Y for the opposite amount a few days apart. Imported as one linked
 * transfer instead of two.
 */
import { diffDays } from '@/lib/date';
import { DUPLICATE_DAYS } from './duplicates';
import type { ImportRow } from './mapping';

/** Two row positions that are the two sides of one transfer, the transfer row first. */
export type TransferPair = readonly [number, number];

const importable = (r: ImportRow | undefined): r is ImportRow & { amount: number; date: string } =>
  r !== undefined && r.problems.length === 0 && r.amount !== null && r.date !== null;

/**
 * Pairs each transfer row with the closest-dated matching row in the other account. That row
 * may name the transfer too, or have no transfer of its own; each row joins one pair at most.
 */
export function pairTransfers(rows: readonly ImportRow[]): TransferPair[] {
  const paired = new Set<number>();
  const pairs: TransferPair[] = [];
  rows.forEach((row, i) => {
    if (paired.has(i) || !importable(row) || !row.transferAccountId) return;
    let best = -1;
    let bestGap = Infinity;
    rows.forEach((other, j) => {
      if (j === i || paired.has(j) || !importable(other)) return;
      if (other.accountId !== row.transferAccountId || other.amount !== -row.amount) return;
      if (other.transferAccountId !== undefined && other.transferAccountId !== row.accountId)
        return;
      const gap = Math.abs(diffDays(other.date, row.date));
      if (gap <= DUPLICATE_DAYS && gap < bestGap) {
        best = j;
        bestGap = gap;
      }
    });
    if (best !== -1) {
      paired.add(i);
      paired.add(best);
      pairs.push([i, best]);
    }
  });
  return pairs;
}
