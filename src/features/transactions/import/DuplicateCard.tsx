import { SegmentedControl } from '@mantine/core';
import { categoryTree } from '@/domain/aggregates/lookups';
import type { ImportRow } from '@/domain/import/mapping';
import { getTransaction } from '@/domain/model';
import type { Id, Transaction } from '@/domain/schema/types';
import { useFormat } from '@/hooks/useFormat';
import { useDocStore } from '@/store/docStore';
import styles from './DuplicateCard.module.scss';

interface DuplicateCardProps {
  row: ImportRow;
  /** The existing transaction it may duplicate. */
  match: Id;
  skip: boolean;
  onSkipChange: (skip: boolean) => void;
}

/** An imported row next to the transaction it may duplicate, with skip / import. */
export function DuplicateCard({ row, match, skip, onSkipChange }: DuplicateCardProps) {
  const format = useFormat();
  const doc = useDocStore((s) => s.doc);
  if (!doc) return null;
  const tree = categoryTree(doc.categories);
  const t = getTransaction(doc, match);
  const categoryOf = (t: Transaction) => {
    if (t.transfer) {
      const peer = getTransaction(doc, t.transfer.peerId);
      return peer ? `Transfer ↔ ${doc.accounts[peer.accountId]?.name ?? ''}` : 'Transfer';
    }
    if (t.splits) return 'Split';
    return t.categoryId ? (tree.byId.get(t.categoryId)?.path ?? '') : 'Uncategorized';
  };

  return (
    <div className={styles.root}>
      <div className={styles.lines}>
        <div className={styles.line}>
          <span className={styles.label}>CSV line {row.line}</span>
          <span className={styles.date}>{row.date && format.date(row.date)}</span>
          <span className={styles.payee}>{row.payee || '—'}</span>
          <span className={styles.amount}>{row.amount !== null && format.money(row.amount)}</span>
        </div>
        {t && (
          <div className={styles.line}>
            <span className={styles.label}>In your file</span>
            <span className={styles.date}>{format.date(t.date)}</span>
            <span className={styles.payee}>
              {t.payee || '—'}
              <span className={styles.category}>{categoryOf(t)}</span>
            </span>
            <span className={styles.amount}>{format.money(t.amount)}</span>
          </div>
        )}
      </div>
      <SegmentedControl
        size="xs"
        className={styles.choice}
        data={[
          { value: 'skip', label: 'Duplicate' },
          { value: 'import', label: 'Import' },
        ]}
        value={skip ? 'skip' : 'import'}
        onChange={(v) => {
          onSkipChange(v === 'skip');
        }}
      />
    </div>
  );
}
