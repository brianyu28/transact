import { Checkbox } from '@mantine/core';
import { useVirtualizer } from '@tanstack/react-virtual';
import { clsx } from 'clsx';
import { useEffect, useRef, useState } from 'react';
import type { DocModel } from '@/domain/model';
import type { Id } from '@/domain/schema/types';
import type { Candidate } from '@/domain/statements/reconcile';
import { rowLabels } from '@/features/transactions/rowLabels';
import { useFormat } from '@/hooks/useFormat';
import { useCommandHandlers } from '@/keyboard/useCommandHandlers';
import styles from './ReconcileList.module.scss';

const POSITION_LABEL: Record<Candidate['position'], string | null> = {
  earlier: 'Older, uncleared',
  before: 'Before period',
  in: null,
  after: 'After period',
};

const ROW_HEIGHT = 26;

interface ReconcileListProps {
  doc: DocModel;
  candidates: readonly Candidate[];
  /** For a finished statement, which has to be reopened to change. */
  readOnly: boolean;
  onToggle: (id: Id, member: boolean) => void;
}

/** The transactions that may be on a statement; only the rows in view are rendered. */
export function ReconcileList({ doc, candidates, readOnly, onToggle }: ReconcileListProps) {
  const format = useFormat();
  const [cursor, setCursor] = useState(0);
  const active = Math.min(cursor, candidates.length - 1);
  const listRef = useRef<HTMLDivElement>(null);
  /** Where the list starts within the page, which is what scrolls. */
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    const list = listRef.current;
    const page = list?.closest('main');
    if (!list?.parentElement || !page) return;
    const observer = new ResizeObserver(() => {
      setOffset(
        list.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop,
      );
    });
    observer.observe(list.parentElement);
    return () => {
      observer.disconnect();
    };
  }, []);

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns unstable functions by design.
  const virtualizer = useVirtualizer({
    count: candidates.length,
    getScrollElement: () => listRef.current?.closest('main') ?? null,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (i) => candidates[i]?.transaction.id ?? i,
    scrollMargin: offset,
    overscan: 16,
  });

  const move = (to: number) => {
    if (to < 0 || to >= candidates.length) return;
    setCursor(to);
    virtualizer.scrollToIndex(to, { align: 'auto' });
  };
  useCommandHandlers({
    'txn.next': {
      run: () => {
        move(active + 1);
      },
    },
    'txn.prev': {
      run: () => {
        move(active - 1);
      },
    },
    'txn.select': {
      run: () => {
        const c = candidates[active];
        if (c) onToggle(c.transaction.id, !c.checked);
      },
      enabled: () => !readOnly && candidates.length > 0,
    },
  });

  return (
    <div
      className={styles.list}
      ref={listRef}
      role="grid"
      aria-label="Transactions to reconcile"
      aria-rowcount={candidates.length}
    >
      {candidates.length === 0 && (
        <p className={styles.empty}>No transactions to reconcile in this period.</p>
      )}
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((item) => {
          const c = candidates[item.index];
          if (!c) return null;
          const t = c.transaction;
          return (
            <div
              key={item.key}
              data-index={item.index}
              ref={virtualizer.measureElement}
              role="row"
              aria-rowindex={item.index + 1}
              aria-selected={c.checked}
              className={clsx(
                styles.row,
                item.index === active && styles.active,
                c.checked && styles.checked,
                c.position !== 'in' && styles.outside,
                readOnly && styles.readOnly,
              )}
              style={{ transform: `translateY(${item.start - offset}px)` }}
              onClick={() => {
                setCursor(item.index);
                if (!readOnly) onToggle(t.id, !c.checked);
              }}
            >
              <Checkbox
                size="xs"
                checked={c.checked}
                readOnly
                disabled={readOnly}
                tabIndex={-1}
                aria-label={c.checked ? 'Cleared' : 'Not cleared'}
              />
              <span className={styles.date}>{format.date(t.date)}</span>
              <span className={clsx(styles.amount, t.amount > 0 && styles.positive)}>
                {format.money(t.amount)}
              </span>
              <span className={styles.payee}>{t.payee}</span>
              <span className={styles.category}>{rowLabels(t, doc).category}</span>
              <span className={styles.tag}>{POSITION_LABEL[c.position]}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
