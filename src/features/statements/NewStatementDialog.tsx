import { Button, Group, Modal, Select, Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { focusInvalidField } from '@/components/focusInvalidField';
import { MoneyInput } from '@/components/MoneyInput/MoneyInput';
import { SignToggle } from '@/components/SignToggle/SignToggle';
import { balanceAtStart, getLedger, isLiability } from '@/domain/aggregates/balances';
import { sortedAccounts } from '@/domain/aggregates/lookups';
import type { Cents, Id } from '@/domain/schema/types';
import { nextStatementDefaults } from '@/domain/statements/reconcile';
import { useFormat } from '@/hooks/useFormat';
import {
  addDays,
  addMonths,
  endOfMonth,
  parseTypedDate,
  startOfMonth,
  today,
  type ISODate,
} from '@/lib/date';
import { parseMoney, toggleSignInput } from '@/lib/money';
import { tryDispatch } from '@/store/actions';
import { docStore, useDocStore } from '@/store/docStore';

interface NewStatementDialogProps {
  opened: boolean;
  defaultAccountId: Id | null;
  onClose: () => void;
}

export function NewStatementDialog({ opened, defaultAccountId, onClose }: NewStatementDialogProps) {
  return (
    <Modal opened={opened} onClose={onClose} title="New statement" size="sm">
      {opened && <NewStatementForm defaultAccountId={defaultAccountId} onClose={onClose} />}
    </Modal>
  );
}

function defaultStart(accountId: Id | null): ISODate {
  const { doc, index } = docStore.getState();
  const fallbackStart = startOfMonth(addMonths(today(), -1));
  if (!doc || !index || !accountId) return fallbackStart;
  return nextStatementDefaults(doc, index, accountId, fallbackStart).startDate;
}

/**
 * The balance a statement starting on `start` opens with: the previous statement's closing
 * balance if it ended just before, otherwise the one calculated from transactions.
 */
function openingOn(
  accountId: Id | null,
  start: ISODate | null,
): { balance: Cents; fromPrevious: boolean } {
  const { doc, index } = docStore.getState();
  if (!doc || !index || !accountId || !start) return { balance: 0, fromPrevious: false };
  const previous = Object.values(doc.statements).find(
    (s) => s.accountId === accountId && s.endDate <= start && addDays(s.endDate, 1) >= start,
  );
  if (previous) return { balance: previous.closingBalance, fromPrevious: true };
  return { balance: balanceAtStart(getLedger(doc, index, accountId), start), fromPrevious: false };
}

function NewStatementForm({
  defaultAccountId,
  onClose,
}: {
  defaultAccountId: Id | null;
  onClose: () => void;
}) {
  const format = useFormat();
  const accounts = useDocStore((s) => s.doc?.accounts);
  const [, navigate] = useLocation();
  const list = accounts ? sortedAccounts({ accounts }).filter((a) => !a.closed) : [];
  // Only the account the list is filtered to; otherwise empty so it can be typed straight away.
  const initialAccount = defaultAccountId;
  const [accountId, setAccountId] = useState<Id | null>(initialAccount);
  const [start, setStart] = useState<string>(() => defaultStart(initialAccount));
  const [end, setEnd] = useState<string>(() => endOfMonth(defaultStart(initialAccount)));
  /** Follows the account and start date until it's edited. */
  const [editedOpening, setEditedOpening] = useState<Cents | null>(null);
  const [closing, setClosing] = useState('');
  const account = accountId ? accounts?.[accountId] : undefined;
  const liability = account ? isLiability(account) : false;
  const closingCents = parseMoney(closing, format.locale);
  const startDate = parseTypedDate(start);
  const endDate = parseTypedDate(end);
  const suggested = openingOn(accountId, startDate);
  const opening = editedOpening ?? suggested.balance;
  // Amounts owed are stored as negative balances, so an overpaid card's is positive.
  const closingBalance = closingCents === null ? null : liability ? 0 - closingCents : closingCents;

  const chooseAccount = (id: Id | null) => {
    setAccountId(id);
    const newStart = defaultStart(id);
    setStart(newStart);
    setEnd(endOfMonth(newStart));
    setEditedOpening(null);
  };

  const create = () => {
    if (!accountId || closingBalance === null || !startDate || !endDate) return;
    const id = tryDispatch('createStatement', {
      accountId,
      startDate,
      endDate,
      openingBalance: opening,
      closingBalance,
    });
    if (id) {
      onClose();
      navigate(`/statements/${id}`);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!focusInvalidField(e.currentTarget)) create();
      }}
    >
      <Select
        label="Account"
        data={list.map((a) => ({ value: a.id, label: a.name }))}
        value={accountId}
        onChange={chooseAccount}
        allowDeselect={false}
        searchable
        // Typing then Enter picks the best match.
        selectFirstOptionOnChange
        mb="sm"
      />
      <Group grow mb="sm">
        <TextInput
          type="date"
          label="Period start"
          value={start}
          onChange={(e) => {
            setStart(e.currentTarget.value);
          }}
        />
        <TextInput
          type="date"
          label="Period end"
          value={end}
          onChange={(e) => {
            setEnd(e.currentTarget.value);
          }}
        />
      </Group>
      <Group grow mb="sm" align="flex-start">
        <MoneyInput
          label="Opening balance"
          description={
            editedOpening !== null
              ? 'Balance at the start of the period'
              : suggested.fromPrevious
                ? 'From the previous statement'
                : 'Calculated from your transactions'
          }
          value={opening}
          onCommit={setEditedOpening}
          signToggle
        />
        <TextInput
          data-autofocus
          label={liability ? 'Statement balance owed' : 'Closing balance'}
          description={
            liability ? 'As printed on the statement' : 'Ending balance on the statement'
          }
          inputMode="decimal"
          placeholder="0.00"
          leftSection={
            <SignToggle
              onToggle={() => {
                setClosing(toggleSignInput(closing));
              }}
            />
          }
          value={closing}
          error={closing !== '' && closingCents === null ? 'Enter an amount' : undefined}
          onChange={(e) => {
            setClosing(e.currentTarget.value);
          }}
        />
      </Group>
      {liability && (
        <Text size="xs" c="dimmed" mb="sm">
          {closingBalance !== null && closingBalance > 0
            ? `Overpaid: the statement ends with a ${format.money(closingBalance)} credit.`
            : 'Enter the amount owed as printed; use a minus sign only if it’s overpaid.'}
        </Text>
      )}
      <Group justify="flex-end" gap="xs">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={!accountId || closingCents === null || !startDate || !endDate}
        >
          Start reconciling
        </Button>
      </Group>
    </form>
  );
}
