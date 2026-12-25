/**
 * Finding both sides of a transfer within one import: a row categorized as a transfer to
 * account Y, and a row in Y for the opposite amount a few days apart. Imported as one linked
 * transfer instead of two. Also decides what an import finally adds.
 */
import { diffDays } from '@/lib/date';
import type { NewTransaction } from '../commands';
import type { Id } from '../schema/types';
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

export interface ImportPlan {
  rows: NewTransaction[];
  /** Positions in `rows` that become one transfer. */
  transfers: (readonly [number, number])[];
  /** Positions in `rows` that become a transfer with a transaction already there. */
  links: (readonly [number, Id])[];
}

/**
 * What to import. A transfer row gets a new other side only when nothing else is that side:
 * not another row, imported or not, nor an existing transaction (`counterparts`).
 */
export function planImport(
  rows: readonly ImportRow[],
  choices: {
    skipped: ReadonlySet<number>;
    pairs: readonly TransferPair[];
    /** The pairs to import as one transfer. */
    linked: readonly TransferPair[];
    /** Pairs (by first row) to import as separate transactions. */
    unpaired: ReadonlySet<number>;
    counterparts: ReadonlyMap<number, Id>;
  },
): ImportPlan {
  const { skipped, pairs, linked, unpaired, counterparts } = choices;
  const separate = new Set(pairs.filter(([a]) => unpaired.has(a)).flat());
  const inFile = new Set(pairs.flat());
  const joined = new Set(linked.flat());
  const position = new Map<number, number>();
  const plan: ImportPlan = { rows: [], transfers: [], links: [] };
  rows.forEach((r, i) => {
    if (r.problems.length || skipped.has(i) || !r.accountId || !r.date || r.amount === null) return;
    const at = plan.rows.length;
    position.set(i, at);
    const isJoined = joined.has(i);
    const counterpart = isJoined || separate.has(i) ? undefined : counterparts.get(i);
    if (counterpart !== undefined) plan.links.push([at, counterpart]);
    plan.rows.push({
      accountId: r.accountId,
      date: r.date,
      payee: r.payee,
      amount: r.amount,
      ...(r.note ? { note: r.note } : {}),
      ...(r.categoryId && !isJoined ? { categoryId: r.categoryId } : {}),
      ...(r.transferAccountId && counterpart === undefined && !inFile.has(i)
        ? { transferAccountId: r.transferAccountId }
        : {}),
    });
  });
  for (const [a, b] of linked)
    plan.transfers.push([position.get(a) as number, position.get(b) as number]);
  return plan;
}
