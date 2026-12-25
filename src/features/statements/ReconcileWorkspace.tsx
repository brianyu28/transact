import { Anchor, Badge, Button, Group, Menu, Switch } from '@mantine/core';
import {
  IconArrowLeft,
  IconChecks,
  IconDots,
  IconLockOpen,
  IconScale,
  IconTrash,
} from '@tabler/icons-react';
import { clsx } from 'clsx';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { StatTile } from '@/components/StatTile/StatTile';
import type { Id } from '@/domain/schema/types';
import { useFormat } from '@/hooks/useFormat';
import { toastWithUndo, tryDispatch, tryRun } from '@/store/actions';
import { useDocStore } from '@/store/docStore';
import { ReconcileList } from './ReconcileList';
import { useReconcile } from './useReconcile';
import styles from './ReconcileWorkspace.module.scss';

/** Check transactions off against a statement until the difference is zero. */
export function ReconcileWorkspace({ id }: { id: Id }) {
  const statement = useDocStore((s) => s.doc?.statements[id]);
  const doc = useDocStore((s) => s.doc);
  const data = useReconcile(id);
  const format = useFormat();
  const [, navigate] = useLocation();
  const [recordBalance, setRecordBalance] = useState(true);

  // A finished statement lists just its own transactions.
  const candidates = (data?.candidates ?? []).filter(
    (c) => statement?.status !== 'reconciled' || c.checked,
  );
  const toggle = (ids: Id[], member: boolean) => {
    tryRun('setStatementMembership', { statementId: id, ids, member });
  };

  if (!statement || !doc || !data) {
    return (
      <p className={styles.root}>
        Statement not found.{' '}
        <Anchor component={Link} href="/statements">
          Back to statements
        </Anchor>
      </p>
    );
  }

  const { summary } = data;
  const account = doc.accounts[statement.accountId];
  const reconciled = statement.status === 'reconciled';
  const balanced = summary.difference === 0;
  const inPeriodUnchecked = candidates
    .filter((c) => c.position === 'in' && !c.checked)
    .map((c) => c.transaction.id);

  return (
    <div className={styles.root}>
      <Link href="/statements" className={styles.back}>
        <IconArrowLeft size={14} /> Statements
      </Link>
      <header className={styles.header}>
        <div>
          <h2 className={styles.title}>
            {account?.name ?? 'Unknown account'}{' '}
            {reconciled && (
              <Badge size="sm" variant="light" color="green" ml={4}>
                Reconciled
              </Badge>
            )}
          </h2>
          <p className={styles.subtitle}>
            {format.date(statement.startDate)} – {format.date(statement.endDate)}
          </p>
        </div>
        <Menu position="bottom-end">
          <Menu.Target>
            <Button variant="subtle" color="gray" px={6} aria-label="Statement actions">
              <IconDots size={16} />
            </Button>
          </Menu.Target>
          <Menu.Dropdown>
            {reconciled && (
              <Menu.Item
                leftSection={<IconLockOpen size={14} />}
                onClick={() => tryRun('reopenStatement', { id })}
              >
                Reopen to make changes
              </Menu.Item>
            )}
            <Menu.Item
              color="red"
              leftSection={<IconTrash size={14} />}
              onClick={() => {
                if (tryRun('deleteStatement', { id })) {
                  toastWithUndo('Deleted statement');
                  navigate('/statements');
                }
              }}
            >
              Delete statement
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </header>

      <div className={styles.summary}>
        <StatTile label="Opening balance" value={format.money(statement.openingBalance)} />
        <StatTile
          label={`Cleared (${summary.count})`}
          value={format.money(summary.clearedChange, { sign: 'always' })}
        />
        <StatTile label="Cleared balance" value={format.money(summary.clearedBalance)} />
        <StatTile label="Statement balance" value={format.money(statement.closingBalance)} />
        <div
          className={clsx(styles.difference, balanced ? styles.balanced : styles.unbalanced)}
          role="status"
        >
          <span className={styles.differenceLabel}>Difference</span>
          <span className={styles.differenceValue}>
            {balanced ? 'Balanced' : format.money(summary.difference, { sign: 'always' })}
          </span>
        </div>
      </div>

      {!reconciled && (
        <div className={styles.actions}>
          <Group gap="xs">
            <Button
              size="xs"
              variant="default"
              leftSection={<IconChecks size={14} />}
              disabled={inPeriodUnchecked.length === 0}
              onClick={() => {
                toggle(inPeriodUnchecked, true);
              }}
            >
              Check all in period ({inPeriodUnchecked.length})
            </Button>
            {!balanced && (
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                leftSection={<IconScale size={14} />}
                onClick={() => {
                  tryDispatch('addReconcileAdjustment', {
                    statementId: id,
                    amount: summary.difference,
                  });
                }}
              >
                Add {format.money(summary.difference, { sign: 'always' })} adjustment
              </Button>
            )}
          </Group>
          <Group gap="sm">
            <Switch
              size="xs"
              label="Record statement balance"
              checked={recordBalance}
              onChange={(e) => {
                setRecordBalance(e.currentTarget.checked);
              }}
            />
            <Button
              disabled={!balanced}
              onClick={() => {
                if (tryRun('finishStatement', { id, recordBalance }))
                  toastWithUndo('Statement reconciled');
              }}
            >
              Finish
            </Button>
          </Group>
        </div>
      )}

      <ReconcileList
        doc={doc}
        candidates={candidates}
        readOnly={reconciled}
        onToggle={(transactionId, member) => {
          toggle([transactionId], member);
        }}
      />
      <p className={styles.hint}>
        {reconciled
          ? 'Reopen the statement to change what’s on it'
          : 'Click a row or press X to check it off · J/K to move'}
      </p>
    </div>
  );
}
