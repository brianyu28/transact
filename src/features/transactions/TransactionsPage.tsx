import { ActionIcon, Button, Modal } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconPlus } from '@tabler/icons-react';
import { useCallback, useEffect, useRef } from 'react';
import { sortedAccounts } from '@/domain/aggregates/lookups';
import { getTransaction } from '@/domain/model';
import type { Id } from '@/domain/schema/types';
import { useCommandHandlers } from '@/keyboard/useCommandHandlers';
import { docStore, useDocStore } from '@/store/docStore';
import { bulkActions } from './bulkActions';
import { FilterBar } from './FilterBar';
import { ImportButton } from './import/ImportButton';
import { EDITOR_SHEET_QUERY, PHONE_QUERY } from './media';
import { RegisterDialogs } from './RegisterDialogs';
import { editorActions } from './editorActions';
import { NEW_ENTRY, registerActions, registerStore, useRegister } from './registerStore';
import { TransactionEditor } from './TransactionEditor';
import { StatusBar } from './StatusBar';
import { TransactionGrid } from './TransactionGrid';
import { useFilteredIds } from './useFilteredIds';
import { isSnapshotRow, useRegisterRows } from './useRegisterRows';
import styles from './TransactionsPage.module.scss';

export function TransactionsPage() {
  const { ids, filter } = useFilteredIds();
  const editing = useRegister((s) => s.editing);
  const accounts = useDocStore((s) => s.doc?.accounts);
  const doc = useDocStore((s) => s.doc);
  const phone = useMediaQuery(PHONE_QUERY);
  const sheet = useMediaQuery(EDITOR_SHEET_QUERY);
  const filterRef = useRef<HTMLInputElement>(null);
  const scrollTo = useRef<(id: Id) => void>(() => undefined);
  const onScrollerReady = useCallback((fn: (id: Id) => void) => {
    scrollTo.current = fn;
  }, []);

  // New transactions start in the filtered account, else with no account so it can be typed.
  const filteredAccount =
    filter?.accountIds?.size === 1 ? ([...filter.accountIds][0] ?? null) : null;
  const rows = useRegisterRows(ids, filter, filteredAccount);
  const defaultAccountId =
    filteredAccount ??
    (accounts ? (sortedAccounts({ accounts }).find((a) => !a.closed)?.id ?? null) : null);

  // Keep the selection and the cursor on visible rows. When the cursor's row goes (deleted, or
  // no longer matching the filter), the cursor takes the nearest remaining row below, or above.
  const previousRows = useRef(rows);
  useEffect(() => {
    registerActions.limitSelection(rows);
    const before = previousRows.current;
    previousRows.current = rows;
    const { activeId } = registerStore.getState();
    if (!activeId || rows.includes(activeId)) return;
    const at = before.indexOf(activeId);
    const shown = new Set(rows);
    const nearest =
      before.slice(Math.max(at, 0)).find((id) => shown.has(id)) ??
      before.slice(0, Math.max(at, 0)).findLast((id) => shown.has(id));
    registerStore.setState({ activeId: nearest ?? rows[0] ?? null });
  }, [rows]);

  // Bring the cursor's row into view when it moves to a new row (e.g. a copy).
  const activeId = useRegister((s) => s.activeId);
  useEffect(() => {
    if (activeId) scrollTo.current(activeId);
  }, [activeId]);

  const move = (delta: number) => {
    const { activeId } = registerStore.getState();
    const i = activeId ? rows.indexOf(activeId) : -1;
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + delta))];
    if (next) {
      registerStore.setState({ activeId: next });
      scrollTo.current(next);
    }
  };
  const notEditing = () => registerStore.getState().editing === null;
  const activeIsTransaction = () => {
    const { activeId } = registerStore.getState();
    return activeId !== null && !isSnapshotRow(activeId);
  };
  const hasTargets = () => notEditing() && registerActions.targets().length > 0;
  const activeTransaction = () => {
    const { activeId } = registerStore.getState();
    const d = docStore.getState().doc;
    return activeId && d ? getTransaction(d, activeId) : undefined;
  };

  useCommandHandlers({
    'txn.new': {
      run: () => {
        editorActions.open(NEW_ENTRY);
      },
      enabled: () => defaultAccountId !== null,
    },
    'txn.filter': {
      run: () => {
        filterRef.current?.focus();
        filterRef.current?.select();
      },
    },
    'txn.next': {
      run: () => {
        move(1);
      },
      enabled: notEditing,
    },
    'txn.prev': {
      run: () => {
        move(-1);
      },
      enabled: notEditing,
    },
    'txn.select': {
      run: () => {
        const { activeId } = registerStore.getState();
        if (activeId) registerActions.toggleSelected(activeId);
      },
      enabled: () => notEditing() && activeIsTransaction(),
    },
    'txn.selectAll': {
      run: () => {
        registerStore.setState({ selected: new Set(ids) });
      },
      enabled: notEditing,
    },
    'txn.clear': {
      run: registerActions.clearSelection,
      enabled: () => notEditing() && registerStore.getState().selected.size > 0,
    },
    'txn.edit': {
      run: () => {
        const { activeId } = registerStore.getState();
        if (activeId) editorActions.open(activeId);
      },
      enabled: () => notEditing() && activeIsTransaction(),
    },
    'txn.category': {
      run: () => {
        registerStore.setState({ dialog: { kind: 'category', ids: registerActions.targets() } });
      },
      enabled: hasTargets,
    },
    'txn.tags': {
      run: () => {
        registerStore.setState({ dialog: { kind: 'tags', ids: registerActions.targets() } });
      },
      enabled: hasTargets,
    },
    'txn.reconcile': {
      run: () => {
        bulkActions.toggleReconciled(registerActions.targets());
      },
      enabled: hasTargets,
    },
    'txn.exclude': {
      run: () => {
        bulkActions.toggleExcluded(registerActions.targets());
      },
      enabled: hasTargets,
    },
    'txn.split': {
      run: () => {
        const t = activeTransaction();
        if (t) registerStore.setState({ dialog: { kind: 'split', id: t.id } });
      },
      enabled: () =>
        notEditing() &&
        activeTransaction()?.transfer === undefined &&
        activeTransaction() !== undefined,
    },
    'txn.copy': {
      run: () => {
        bulkActions.copy(registerActions.targets());
      },
      enabled: hasTargets,
    },
    'txn.delete': {
      run: () => {
        bulkActions.delete(registerActions.targets());
      },
      enabled: hasTargets,
    },
  });

  const editingTransaction =
    editing && editing !== NEW_ENTRY && doc ? getTransaction(doc, editing) : undefined;
  // A new transaction, or one that no longer matches the filter, is edited above the list.
  const editorAbove =
    !sheet &&
    (editing === NEW_ENTRY || (editingTransaction && !rows.includes(editingTransaction.id)));
  const noAccounts = defaultAccountId === null;

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <FilterBar filter={filter} inputRef={filterRef} />
        <ImportButton
          className={styles.importButton}
          defaultAccountId={filteredAccount}
          disabled={noAccounts}
        />
        <Button
          className={styles.newButton}
          leftSection={<IconPlus size={14} />}
          disabled={noAccounts}
          onClick={() => {
            editorActions.open(NEW_ENTRY);
          }}
        >
          New
        </Button>
      </div>
      <TransactionGrid
        ids={rows}
        balanceAccountId={filteredAccount}
        defaultAccountId={defaultAccountId}
        onScrollerReady={onScrollerReady}
        before={
          editorAbove ? (
            <TransactionEditor
              key={editing}
              layout="row"
              transaction={editingTransaction}
              defaultAccountId={filteredAccount}
            />
          ) : null
        }
        empty={
          noAccounts
            ? 'Add an account in Settings → Accounts to start entering transactions.'
            : filter?.terms.length
              ? 'No transactions match this filter.'
              : 'No transactions yet. Press N to add one.'
        }
      />
      <StatusBar ids={ids} />
      <RegisterDialogs />
      {phone && (
        <ActionIcon
          className={styles.fab}
          size={48}
          radius="xl"
          variant="filled"
          aria-label="New transaction"
          disabled={noAccounts}
          onClick={() => {
            editorActions.open(NEW_ENTRY);
          }}
        >
          <IconPlus size={22} />
        </ActionIcon>
      )}
      {sheet && (
        <Modal
          opened={editing !== null}
          onClose={editorActions.close}
          fullScreen={phone}
          size="lg"
          title={editing === NEW_ENTRY ? 'New transaction' : 'Edit transaction'}
        >
          {editing !== null && (
            <TransactionEditor
              key={editing}
              layout="stack"
              transaction={editingTransaction}
              defaultAccountId={filteredAccount}
            />
          )}
        </Modal>
      )}
    </div>
  );
}
