import { Button, Checkbox, Group, Select, Switch } from '@mantine/core';
import { clsx } from 'clsx';
import { sortedAccounts } from '@/domain/aggregates/lookups';
import {
  mappingProblems,
  withRole,
  type ColumnRole,
  type ImportMapping,
  type ImportRow,
} from '@/domain/import/mapping';
import type { DateOrder } from '@/domain/import/values';
import type { Id } from '@/domain/schema/types';
import { useFormat } from '@/hooks/useFormat';
import { useDocStore } from '@/store/docStore';
import styles from './MappingStep.module.scss';

const ROLE_OPTIONS: { value: ColumnRole; label: string }[] = [
  { value: 'ignore', label: 'Don’t import' },
  { value: 'date', label: 'Date' },
  { value: 'payee', label: 'Payee' },
  { value: 'amount', label: 'Amount (signed)' },
  { value: 'debit', label: 'Money out (debit)' },
  { value: 'credit', label: 'Money in (credit)' },
  { value: 'direction', label: 'Debit or credit' },
  { value: 'category', label: 'Category' },
  { value: 'account', label: 'Account' },
  { value: 'note', label: 'Note' },
];

const DATE_ORDERS: { value: DateOrder; label: string }[] = [
  { value: 'mdy', label: 'Month/Day/Year' },
  { value: 'dmy', label: 'Day/Month/Year' },
];

const PREVIEW_ROWS = 6;

interface MappingStepProps {
  rows: readonly (readonly string[])[];
  built: readonly ImportRow[];
  mapping: ImportMapping;
  onMappingChange: (mapping: ImportMapping) => void;
  accountId: Id | null;
  onAccountChange: (id: Id | null) => void;
  onCancel: () => void;
  onNext: () => void;
}

/** First step: what each column means, the account, and which way amounts point. */
export function MappingStep({
  rows,
  built,
  mapping,
  onMappingChange,
  accountId,
  onAccountChange,
  onCancel,
  onNext,
}: MappingStepProps) {
  const format = useFormat();
  const accounts = useDocStore((s) => s.doc?.accounts);
  const accountOptions = accounts
    ? sortedAccounts({ accounts })
        .filter((a) => !a.closed)
        .map((a) => ({ value: a.id, label: a.name }))
    : [];
  const hasAccountColumn = mapping.roles.includes('account');
  const problems = mappingProblems(mapping, accountId !== null);
  const header = mapping.hasHeader ? (rows[0] ?? []) : [];
  const body = rows.slice(mapping.hasHeader ? 1 : 0);
  const samples = (column: number) =>
    body
      .map((r) => r[column]?.trim() ?? '')
      .filter(Boolean)
      .slice(0, 3);
  const preview = built.slice(0, PREVIEW_ROWS);

  return (
    <div className={styles.root}>
      <div className={styles.settings}>
        <Select
          label="Account"
          description={hasAccountColumn ? 'For rows with no account' : undefined}
          placeholder={hasAccountColumn ? 'From the Account column' : 'Choose an account'}
          data={accountOptions}
          value={accountId}
          onChange={onAccountChange}
          searchable
          clearable
          // Typing then Enter picks the best match.
          selectFirstOptionOnChange
          data-autofocus
        />
        <Select
          label="Dates"
          data={DATE_ORDERS}
          value={mapping.dateOrder}
          allowDeselect={false}
          onChange={(v) => {
            if (v) onMappingChange({ ...mapping, dateOrder: v });
          }}
        />
        <Checkbox
          className={styles.headerToggle}
          label="First row is column names"
          checked={mapping.hasHeader}
          onChange={(e) => {
            onMappingChange({ ...mapping, hasHeader: e.currentTarget.checked });
          }}
        />
      </div>

      <h3 className={styles.heading}>Columns</h3>
      <div className={styles.columns} role="table" aria-label="Columns">
        {mapping.roles.map((role, i) => (
          <div key={i} className={styles.column} role="row">
            <span className={styles.columnName} role="cell">
              {header[i]?.trim() || `Column ${i + 1}`}
            </span>
            <Select
              size="xs"
              aria-label={`Use of ${header[i]?.trim() || `column ${i + 1}`}`}
              data={ROLE_OPTIONS}
              value={role}
              allowDeselect={false}
              onChange={(v) => {
                if (v) onMappingChange(withRole(mapping, i, v));
              }}
            />
            <span className={styles.samples} role="cell">
              {samples(i).join(' · ')}
            </span>
          </div>
        ))}
      </div>

      <div className={styles.previewHead}>
        <h3 className={styles.heading}>Preview</h3>
        <Switch
          size="xs"
          label="Flip signs"
          checked={mapping.flipSign}
          onChange={(e) => {
            onMappingChange({ ...mapping, flipSign: e.currentTarget.checked });
          }}
        />
      </div>
      <p className={styles.hint}>
        Purchases and withdrawals should show as money out. If they show as money in, flip the
        signs.
      </p>
      <div className={styles.preview} role="table" aria-label="Preview">
        {preview.map((r) => (
          <div key={r.line} className={styles.previewRow} role="row">
            <span className={styles.dim}>{r.date ? format.date(r.date) : '—'}</span>
            <span className={styles.payee}>{r.payee || '—'}</span>
            {r.amount === null ? (
              <span className={styles.dim}>—</span>
            ) : (
              <>
                <span className={clsx(styles.direction, r.amount < 0 ? styles.out : styles.in)}>
                  {r.amount < 0 ? 'Money out' : 'Money in'}
                </span>
                <span className={clsx(styles.amount, r.amount < 0 ? styles.out : styles.in)}>
                  {format.money(r.amount)}
                </span>
              </>
            )}
          </div>
        ))}
      </div>

      <Group justify="space-between" mt="md" gap="xs" wrap="nowrap">
        <span className={styles.problems}>{problems.join(' ')}</span>
        <Group gap="xs" wrap="nowrap">
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={problems.length > 0} onClick={onNext}>
            Review
          </Button>
        </Group>
      </Group>
    </div>
  );
}
