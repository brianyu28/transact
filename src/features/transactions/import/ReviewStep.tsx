import { Button, Checkbox, Group } from '@mantine/core';
import { useVirtualizer } from '@tanstack/react-virtual';
import { clsx } from 'clsx';
import { useMemo, useRef } from 'react';
import { VirtualList } from '@/components/VirtualList/VirtualList';
import { categoryTree } from '@/domain/aggregates/lookups';
import { unmatchedCategory, type ImportRow } from '@/domain/import/mapping';
import type { TransferPair } from '@/domain/import/transfers';
import type { Id } from '@/domain/schema/types';
import { useFormat } from '@/hooks/useFormat';
import { useDocStore } from '@/store/docStore';
import { DuplicateCard } from './DuplicateCard';
import { TransferPairCard } from './TransferPairCard';
import styles from './ReviewStep.module.scss';

interface ReviewStepProps {
  rows: readonly ImportRow[];
  /** Row position → the existing transaction it may duplicate. */
  duplicates: ReadonlyMap<number, Id>;
  /** Both sides of a transfer found in the file. */
  pairs: readonly TransferPair[];
  /** The pairs that will import as one linked transfer. */
  linked: readonly TransferPair[];
  /** Transfer rows → the existing transaction that becomes the other side. */
  counterparts: ReadonlyMap<number, Id>;
  /** Pairs (by first row) the person chose to keep separate. */
  unpaired: ReadonlySet<number>;
  onUnpairedChange: (unpaired: ReadonlySet<number>) => void;
  skipped: ReadonlySet<number>;
  onSkippedChange: (skipped: ReadonlySet<number>) => void;
  onBack: () => void;
  onImport: () => void;
}

const ROW_HEIGHT = 26;
/** Of a duplicate or transfer card, before it's measured. */
const CARD_HEIGHT = 48;

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** Second step: settle possible duplicates, see what won't import, and import the rest. */
export function ReviewStep({
  rows,
  duplicates,
  pairs,
  linked,
  counterparts,
  unpaired,
  onUnpairedChange,
  skipped,
  onSkippedChange,
  onBack,
  onImport,
}: ReviewStepProps) {
  const format = useFormat();
  const accounts = useDocStore((s) => s.doc?.accounts);
  const categories = useDocStore((s) => s.doc?.categories);
  const listRef = useRef<HTMLDivElement>(null);

  /** Row → the other side of its linked transfer. */
  const partner = useMemo(() => {
    const out = new Map<number, number>();
    for (const [a, b] of linked) {
      out.set(a, b);
      out.set(b, a);
    }
    return out;
  }, [linked]);

  const separate = new Set(pairs.filter(([a]) => unpaired.has(a)).flat());
  const inPair = new Set(pairs.flat());
  const linkedToExisting = (i: number) => counterparts.has(i) && !separate.has(i);

  const { importable, problems, unmatched, multiAccount } = useMemo(() => {
    const importable: number[] = [];
    const problems: ImportRow[] = [];
    const unmatched = new Map<string, number>();
    const accountIds = new Set<Id>();
    rows.forEach((r, i) => {
      if (r.problems.length) {
        problems.push(r);
        return;
      }
      importable.push(i);
      if (r.accountId) accountIds.add(r.accountId);
      if (unmatchedCategory(r) && !partner.has(i))
        unmatched.set(r.categoryText, (unmatched.get(r.categoryText) ?? 0) + 1);
    });
    return { importable, problems, unmatched, multiAccount: accountIds.size > 1 };
  }, [rows, partner]);

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns unstable functions by design.
  const virtualizer = useVirtualizer({
    count: importable.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  const tree = categories ? categoryTree(categories) : null;
  const categoryLabel = (r: ImportRow, i: number) => {
    const other = partner.get(i);
    if (other !== undefined) {
      const id = rows[other]?.accountId;
      return `Transfer ↔ ${id ? (accounts?.[id]?.name ?? '') : ''}`;
    }
    // The other side is a row of its own, so this one isn't a transfer.
    if (inPair.has(i) && !linkedToExisting(i)) return '';
    if (r.transferAccountId) return `Transfer ↔ ${accounts?.[r.transferAccountId]?.name ?? ''}`;
    if (r.categoryId) return tree?.byId.get(r.categoryId)?.path ?? '';
    return '';
  };
  const setSkip = (indices: readonly number[], skip: boolean) => {
    const next = new Set(skipped);
    for (const i of indices) {
      if (skip) next.add(i);
      else next.delete(i);
    }
    onSkippedChange(next);
  };
  const duplicateRows = [...duplicates.keys()];
  const count = importable.filter((i) => !skipped.has(i)).length;
  const unmatchedRows = [...unmatched.values()].reduce((s, n) => s + n, 0);

  return (
    <div className={styles.root}>
      <p className={styles.summary}>
        <strong>{count}</strong> of {rows.length} rows will be imported
        {linked.length > 0 && <> · {plural(linked.length, 'matched transfer')}</>}
        {duplicateRows.length > 0 && <> · {plural(duplicateRows.length, 'possible duplicate')}</>}
        {unmatchedRows > 0 && <> · {unmatchedRows} with unknown categories</>}
        {problems.length > 0 && <> · {problems.length} can’t be read</>}
      </p>

      {duplicateRows.length > 0 && (
        <section>
          <div className={styles.sectionHead}>
            <h3 className={styles.heading}>Possible duplicates ({duplicateRows.length})</h3>
            <Group gap={4} wrap="nowrap">
              <Button
                size="compact-xs"
                variant="subtle"
                onClick={() => {
                  setSkip(duplicateRows, true);
                }}
              >
                All duplicates
              </Button>
              <Button
                size="compact-xs"
                variant="subtle"
                onClick={() => {
                  setSkip(duplicateRows, false);
                }}
              >
                Import all
              </Button>
            </Group>
          </div>
          <VirtualList
            className={styles.duplicates}
            count={duplicateRows.length}
            estimatedHeight={CARD_HEIGHT}
            renderItem={(n) => {
              const i = duplicateRows[n] as number;
              const match = duplicates.get(i);
              const row = rows[i];
              return row && match ? (
                <DuplicateCard
                  row={row}
                  match={match}
                  skip={skipped.has(i)}
                  onSkipChange={(skip) => {
                    setSkip([i], skip);
                  }}
                />
              ) : null;
            }}
          />
        </section>
      )}

      {pairs.length > 0 && (
        <section>
          <h3 className={styles.heading}>
            Matched transfers ({pairs.length}): both sides are in this file, so they import as one
            transfer
          </h3>
          <VirtualList
            className={styles.duplicates}
            count={pairs.length}
            estimatedHeight={CARD_HEIGHT}
            renderItem={(n) => {
              const [a, b] = pairs[n] as TransferPair;
              const from = rows[a];
              const to = rows[b];
              return from && to ? (
                <TransferPairCard
                  from={from}
                  to={to}
                  linked={!unpaired.has(a)}
                  sideSkipped={skipped.has(a) || skipped.has(b)}
                  onLinkedChange={(link) => {
                    const next = new Set(unpaired);
                    if (link) next.delete(a);
                    else next.add(a);
                    onUnpairedChange(next);
                  }}
                />
              ) : null;
            }}
          />
        </section>
      )}

      {unmatched.size > 0 && (
        <section>
          <h3 className={styles.heading}>Categories not found: these rows import uncategorized</h3>
          <p className={styles.note}>
            {[...unmatched].map(([name, n]) => `${name} (${n})`).join(', ')}
          </p>
        </section>
      )}

      {problems.length > 0 && (
        <section>
          <h3 className={styles.heading}>Rows that can’t be read (skipped)</h3>
          <ul className={styles.problems}>
            {problems.slice(0, 20).map((r) => (
              <li key={r.line}>
                Line {r.line}: {r.problems.join('; ')}
              </li>
            ))}
            {problems.length > 20 && <li>…and {problems.length - 20} more</li>}
          </ul>
        </section>
      )}

      <h3 className={styles.heading}>Transactions</h3>
      <div
        ref={listRef}
        className={styles.list}
        // As tall as its rows, up to the stylesheet's max-height.
        style={{ height: virtualizer.getTotalSize() + 2 }}
        role="table"
        aria-label="Transactions to import"
      >
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {virtualizer.getVirtualItems().map((item) => {
            const i = importable[item.index] as number;
            const r = rows[i] as ImportRow;
            const skip = skipped.has(i);
            const amount = r.amount ?? 0;
            return (
              <div
                key={i}
                role="row"
                className={clsx(styles.row, skip && styles.skipped)}
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <Checkbox
                  size="xs"
                  aria-label={`Import line ${r.line}`}
                  checked={!skip}
                  onChange={(e) => {
                    setSkip([i], !e.currentTarget.checked);
                  }}
                />
                <span className={styles.date}>{r.date && format.date(r.date)}</span>
                {multiAccount && (
                  <span className={styles.account}>
                    {r.accountId ? accounts?.[r.accountId]?.name : ''}
                  </span>
                )}
                <span className={styles.payee}>
                  {r.payee || '—'}
                  {duplicates.has(i) && <span className={styles.tag}>Possible duplicate</span>}
                  {(partner.has(i) || linkedToExisting(i)) && (
                    <span className={styles.pairTag}>
                      {partner.has(i) ? 'Matched transfer' : 'Links to existing transaction'}
                    </span>
                  )}
                </span>
                <span
                  className={clsx(
                    styles.category,
                    unmatchedCategory(r) && !partner.has(i) && styles.unmatched,
                  )}
                >
                  {unmatchedCategory(r) && !partner.has(i) ? r.categoryText : categoryLabel(r, i)}
                </span>
                <span className={clsx(styles.amount, amount < 0 ? styles.out : styles.in)}>
                  {format.money(amount)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <Group justify="space-between" mt="md" gap="xs">
        <Button variant="default" onClick={onBack}>
          Back
        </Button>
        <Button disabled={count === 0} onClick={onImport}>
          Import {count} transaction{count === 1 ? '' : 's'}
        </Button>
      </Group>
    </div>
  );
}
