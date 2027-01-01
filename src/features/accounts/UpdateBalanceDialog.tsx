import { Button, Group, Modal, Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import { balanceAtStart, getLedger, isLiability } from '@/domain/aggregates/balances';
import type { Account } from '@/domain/schema/types';
import { useFormat } from '@/hooks/useFormat';
import { parseTypedDate, today } from '@/lib/date';
import { SignToggle } from '@/components/SignToggle/SignToggle';
import { parseMoney, toggleSignInput } from '@/lib/money';
import { tryRun } from '@/store/actions';
import { useDocStore } from '@/store/docStore';
import { INVESTMENT_TYPES } from './accountGroups';
import styles from './UpdateBalanceDialog.module.scss';

interface UpdateBalanceDialogProps {
  account: Account | null;
  onClose: () => void;
}

/**
 * Records the account's real balance on a date. For liabilities the user enters the
 * amount owed (stored as a negative balance), negative if it's overpaid. Shows how it differs from what the
 * transactions imply, and what that difference will be recorded as.
 */
export function UpdateBalanceDialog({ account, onClose }: UpdateBalanceDialogProps) {
  return (
    <Modal
      opened={account !== null}
      onClose={onClose}
      title={account ? `Update balance · ${account.name}` : ''}
      size="sm"
    >
      {account && <UpdateBalanceForm account={account} onClose={onClose} />}
    </Modal>
  );
}

function UpdateBalanceForm({ account, onClose }: { account: Account; onClose: () => void }) {
  const index = useDocStore((s) => s.index);
  const snapshots = useDocStore((s) => s.doc?.balanceSnapshots);
  const statements = useDocStore((s) => s.doc?.statements);
  const format = useFormat();
  const [dateText, setDateText] = useState(today());
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const liability = isLiability(account);

  const date = parseTypedDate(dateText);
  const implied =
    index && snapshots && statements && date
      ? balanceAtStart(
          getLedger({ balanceSnapshots: snapshots, statements }, index, account.id),
          date,
        )
      : null;
  const parsed = parseMoney(amount, format.locale);
  const balance = parsed === null ? null : liability ? 0 - parsed : parsed;
  const difference = balance !== null && implied !== null ? balance - implied : null;
  const kind = INVESTMENT_TYPES.has(account.type) ? 'market change' : 'balance adjustment';

  const save = () => {
    if (balance === null || !date) return;
    if (tryRun('createSnapshot', { accountId: account.id, date, balance, note })) onClose();
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <TextInput
        type="date"
        label="Balance at the start of"
        value={dateText}
        onChange={(e) => {
          setDateText(e.currentTarget.value);
        }}
        mb="sm"
      />
      <TextInput
        data-autofocus
        label={liability ? 'Amount owed' : 'Balance'}
        inputMode="decimal"
        placeholder="0.00"
        description={
          liability && balance !== null && balance > 0
            ? `Overpaid: you have a ${format.money(balance)} credit`
            : undefined
        }
        leftSection={
          <SignToggle
            onToggle={() => {
              setAmount(toggleSignInput(amount));
            }}
          />
        }
        value={amount}
        onChange={(e) => {
          setAmount(e.currentTarget.value);
        }}
        error={amount !== '' && parsed === null ? 'Enter an amount' : undefined}
        mb="sm"
      />
      <TextInput
        label="Note"
        placeholder="Optional"
        value={note}
        onChange={(e) => {
          setNote(e.currentTarget.value);
        }}
        mb="sm"
      />
      {implied !== null && (
        <dl className={styles.summary}>
          <dt>From transactions</dt>
          <dd>{format.money(implied)}</dd>
          {difference !== null && (
            <>
              <dt>Difference</dt>
              <dd
                className={difference === 0 ? undefined : difference > 0 ? styles.up : styles.down}
              >
                {difference === 0
                  ? 'None'
                  : `${format.money(difference, { sign: 'always' })} ${kind}`}
              </dd>
            </>
          )}
        </dl>
      )}
      <Text size="xs" c="dimmed" mb="sm">
        Balance updates don’t affect budgets. Later transactions continue from this balance.
      </Text>
      <Group justify="flex-end" gap="xs">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={balance === null || !date}>
          Save balance
        </Button>
      </Group>
    </form>
  );
}
