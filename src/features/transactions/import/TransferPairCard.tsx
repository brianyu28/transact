import { SegmentedControl } from '@mantine/core';
import type { ImportRow } from '@/domain/import/mapping';
import { useFormat } from '@/hooks/useFormat';
import { useDocStore } from '@/store/docStore';
import styles from './TransferPairCard.module.scss';

interface TransferPairCardProps {
  /** The row that named the transfer. */
  from: ImportRow;
  /** The matching row in the other account. */
  to: ImportRow;
  linked: boolean;
  /** One side is skipped, so the pair can't be linked. */
  sideSkipped: boolean;
  onLinkedChange: (linked: boolean) => void;
}

/** Both sides of a transfer found in one import, with link / keep separate. */
export function TransferPairCard({
  from,
  to,
  linked,
  sideSkipped,
  onLinkedChange,
}: TransferPairCardProps) {
  const format = useFormat();
  const accounts = useDocStore((s) => s.doc?.accounts);
  const line = (r: ImportRow) => (
    <div className={styles.line}>
      <span className={styles.label}>Line {r.line}</span>
      <span className={styles.account}>{r.accountId ? accounts?.[r.accountId]?.name : ''}</span>
      <span className={styles.date}>{r.date && format.date(r.date)}</span>
      <span className={styles.payee}>{r.payee || '—'}</span>
      <span className={styles.amount}>{r.amount !== null && format.money(r.amount)}</span>
    </div>
  );

  return (
    <div className={styles.root}>
      <div className={styles.lines}>
        {line(from)}
        {line(to)}
      </div>
      {sideSkipped ? (
        <span className={styles.hint}>Not linked while skipped</span>
      ) : (
        <SegmentedControl
          size="xs"
          className={styles.choice}
          data={[
            { value: 'linked', label: 'One transfer' },
            { value: 'separate', label: 'Separate' },
          ]}
          value={linked ? 'linked' : 'separate'}
          onChange={(v) => {
            onLinkedChange(v === 'linked');
          }}
        />
      )}
    </div>
  );
}
