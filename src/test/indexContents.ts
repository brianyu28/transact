import type { DocIndex } from '@/domain/aggregates/docIndex';

type Nested = ReadonlyMap<string, unknown> | ReadonlySet<string> | readonly string[] | number;

/** Everything in an index as sorted plain values, without empty entries, for comparing two. */
export function indexContents(index: DocIndex) {
  const plain = (value: Nested): unknown => {
    if (value instanceof Set) return [...(value as Set<string>)].sort();
    if (!(value instanceof Map)) return value;
    return [...(value as Map<string, Nested>)]
      .map(([key, v]) => [key, plain(v)] as const)
      .filter(([, v]) => !Array.isArray(v) || v.length > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1));
  };
  return {
    byDate: index.byDate,
    byAccount: plain(index.byAccount),
    categoryByMonth: plain(index.categoryByMonth),
    excludedByMonth: plain(index.excludedByMonth),
    accountDailyDelta: plain(index.accountDailyDelta),
    unreconciled: plain(index.unreconciled),
    byStatement: plain(index.byStatement),
    statementDailyDelta: plain(index.statementDailyDelta),
  };
}
