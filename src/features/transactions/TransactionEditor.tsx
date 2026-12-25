import { ActionIcon, Autocomplete, Button, Select, TextInput, Tooltip } from '@mantine/core';
import {
  IconArrowsSplit,
  IconCheck,
  IconCircleCheck,
  IconCopy,
  IconEyeOff,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { clsx } from 'clsx';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  payeeIndex,
  sortedAccounts,
  sortedTags,
  type PayeeInfo,
} from '@/domain/aggregates/lookups';
import type { DocModel } from '@/domain/model';
import { LIMITS } from '@/domain/schema/limits';
import type { Id, Transaction } from '@/domain/schema/types';
import { CategorySelect } from '@/components/CategorySelect/CategorySelect';
import { parseCategoryValue } from '@/components/CategorySelect/categoryValue';
import { SignToggle } from '@/components/SignToggle/SignToggle';
import { toggleSignInput } from '@/lib/money';
import { docStore, useDocStore } from '@/store/docStore';
import { bulkActions } from './bulkActions';
import { editorActions } from './editorActions';
import { registerStore, useRegister } from './registerStore';
import { TagsField } from './TagsField';
import {
  changeAmount,
  changeCategory,
  completePayee,
  initialForm,
  type TransactionFormState,
} from './transactionForm';
import styles from './TransactionEditor.module.scss';

interface TransactionEditorProps {
  /** Transaction to edit, or undefined for a new one. */
  transaction?: Transaction | undefined;
  /** 'row' for the desktop grid, 'stack' for the phone sheet. */
  layout: 'row' | 'stack';
  defaultAccountId: Id | null;
}

/** True if a dropdown, popover or dialog is visible (Mantine keeps closed ones mounted but hidden). */
function isOverlayOpen(): boolean {
  return [...document.querySelectorAll('.mantine-Popover-dropdown, [role="dialog"]')].some(
    (el) => el.getClientRects().length > 0,
  );
}

/**
 * True if Enter belongs to the focused control rather than saving: a button, a dropdown
 * with a highlighted option (Enter picks it), or a tag being typed (Enter adds it).
 * An open dropdown with nothing highlighted, such as payee suggestions, doesn't count.
 */
function enterIsHandledByControl(target: HTMLElement): boolean {
  if (target.tagName === 'BUTTON') return true;
  // Inputs inside popovers (e.g. the tags popover) handle their own Enter.
  if (target.closest('.mantine-Popover-dropdown')) return true;
  if (
    target instanceof HTMLInputElement &&
    target.closest('.mantine-TagsInput-root') &&
    target.value.trim() !== ''
  ) {
    return true;
  }
  if (target.getAttribute('aria-expanded') !== 'true') return false;
  const listId = target.getAttribute('aria-controls');
  const list = listId ? document.getElementById(listId) : null;
  return list?.querySelector('[data-combobox-selected]') != null;
}

export function TransactionEditor({
  transaction,
  layout,
  defaultAccountId,
}: TransactionEditorProps) {
  const accounts = useDocStore((s) => s.doc?.accounts);
  const tagsMap = useDocStore((s) => s.doc?.tags);
  const transactions = useDocStore((s) => s.doc?.transactions);
  const draft = useRegister((s) => s.draft);
  const error = useRegister((s) => s.editorError);
  const initial = useMemo(
    () => initialForm(docStore.getState().doc, transaction, defaultAccountId),
    [transaction, defaultAccountId],
  );
  const form = draft ?? initial;
  const isNew = transaction === undefined;
  const isSplit = transaction?.splits !== undefined;
  const compact = layout === 'row';
  /**
   * Touch screens open the date picker as soon as the date is focused, which gets in the
   * way when editing another field, so the date only takes focus with a mouse or keyboard.
   */
  const [touch] = useState(() => window.matchMedia('(pointer: coarse)').matches);

  // Only when just opened: not when it moves out of the list because a filter was typed.
  const [takeFocus] = useState(() => registerStore.getState().focusEditor);
  useEffect(() => {
    registerStore.setState({ focusEditor: false });
  }, []);

  // Escape closes the editor wherever focus is, except in another field (e.g. the filter).
  // If a dropdown or popover is open, that Escape closes it instead (Mantine handles it
  // first; it's still in the DOM here).
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!compact) return; // the phone sheet's modal handles Escape
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || isOverlayOpen()) return;
      if (e.target instanceof HTMLInputElement && !rootRef.current?.contains(e.target)) return;
      e.preventDefault();
      editorActions.close();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [compact]);

  /** Applies a change that depends on the document (categories, known payees). */
  const change = (recipe: (doc: DocModel, form: TransactionFormState) => TransactionFormState) => {
    const { doc } = docStore.getState();
    const current = registerStore.getState().draft ?? initial;
    const next = doc ? recipe(doc, current) : current;
    if (next !== current) registerStore.setState({ draft: next, editorError: null });
  };
  const set = (patch: Partial<TransactionFormState>) => {
    change((_, f) => ({ ...f, ...patch }));
  };

  const accountOptions = useMemo(
    () =>
      accounts
        ? sortedAccounts({ accounts })
            .filter((a) => !a.closed || a.id === form.accountId)
            .map((a) => ({ value: a.id, label: a.name }))
        : [],
    [accounts, form.accountId],
  );
  const payees = useMemo(
    () => (transactions ? payeeIndex(transactions) : new Map<string, PayeeInfo>()),
    [transactions],
  );
  // Suggestions appear only once you start typing, so focusing the field stays quiet.
  const payeeOptions = useMemo(() => {
    const q = form.payee.trim().toLowerCase();
    if (!q) return [];
    const out: string[] = [];
    for (const info of payees.values()) {
      const name = info.name.toLowerCase();
      if (name.includes(q) && name !== q) out.push(info.name);
      if (out.length >= 8) break;
    }
    return out;
  }, [payees, form.payee]);
  const tagOptions = useMemo(
    () =>
      tagsMap
        ? sortedTags({ tags: tagsMap })
            .filter((t) => !t.archived)
            .map((t) => t.name)
        : [],
    [tagsMap],
  );

  const save = () => editorActions.save(form);

  // Runs in the capture phase: controls change their state (e.g. clear the highlighted
  // option) while handling Enter, so the check must happen before they see the key.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    if (enterIsHandledByControl(e.target as HTMLElement)) return;
    e.preventDefault();
    save();
  };

  const openSplit = () => {
    if (transaction && save()) {
      registerStore.setState({ dialog: { kind: 'split', id: transaction.id } });
    }
  };

  const input = compact
    ? { size: 'xs' as const, classNames: { input: clsx(styles.input) } }
    : { size: 'xs' as const };
  /** Labels only in the stacked layout; the row relies on the grid header. */
  const label = (text: string) => (compact ? {} : { label: text });

  const fields = (
    <>
      <TextInput
        {...input}
        type="date"
        aria-label="Date"
        {...label('Date')}
        classNames={{ input: clsx(compact ? styles.input : styles.stackDate) }}
        value={form.date}
        onChange={(e) => {
          set({ date: e.currentTarget.value });
        }}
        autoFocus={takeFocus && !isNew && compact && !touch}
      />
      <TextInput
        {...input}
        aria-label="Amount"
        {...label('Amount')}
        placeholder="0.00"
        inputMode="decimal"
        // The ± button is for number pads; the dense desktop row has a keyboard and no room.
        leftSection={
          (!compact || touch) && !isSplit ? (
            <SignToggle
              onToggle={() => {
                set({ amount: toggleSignInput(form.amount), autoSign: false });
              }}
            />
          ) : undefined
        }
        // New entries start at the amount; the date usually stays as today.
        autoFocus={takeFocus && isNew && compact}
        value={form.amount}
        disabled={isSplit}
        onChange={(e) => {
          const amount = e.currentTarget.value;
          change((doc, f) => changeAmount(doc, f, amount));
        }}
        classNames={{ input: clsx(compact && [styles.input, styles.amountInput]) }}
      />
      <Autocomplete
        {...input}
        aria-label="Payee"
        {...label('Payee')}
        placeholder="Payee"
        maxLength={LIMITS.payee}
        data={payeeOptions}
        value={form.payee}
        onChange={(v) => {
          // Choosing a suggestion also reports a change, after it was already filled in.
          if (v !== form.payee) set({ payee: v, payeePending: isNew });
        }}
        onOptionSubmit={(payee) => {
          change((doc, f) => completePayee(doc, { ...f, payee, payeePending: isNew }));
        }}
        onBlur={() => {
          change(completePayee);
        }}
        filter={({ options }) => options}
      />
      <Select
        {...input}
        aria-label="Account"
        {...label('Account')}
        data={accountOptions}
        value={form.accountId}
        allowDeselect={false}
        searchable
        selectFirstOptionOnChange
        onChange={(v) => {
          set({ accountId: v });
        }}
        comboboxProps={{ width: 220, position: 'bottom-start' }}
      />
      {isSplit ? (
        <Button
          size="compact-xs"
          variant="light"
          leftSection={<IconArrowsSplit size={12} />}
          onClick={openSplit}
        >
          Split ({transaction.splits?.length})
        </Button>
      ) : (
        <CategorySelect
          {...input}
          aria-label="Category"
          {...label('Category')}
          value={form.category}
          onChange={(v) => {
            change((doc, f) => changeCategory(doc, f, v));
          }}
          transfersFrom={form.accountId}
        />
      )}
      <TagsField
        value={form.tags}
        options={tagOptions}
        onChange={(v) => {
          set({ tags: v });
        }}
        {...label('Tags')}
        compact={compact}
      />
    </>
  );

  const note = (
    <TextInput
      {...input}
      aria-label="Note"
      {...label('Note')}
      placeholder="Add a note"
      maxLength={LIMITS.note}
      value={form.note}
      onChange={(e) => {
        set({ note: e.currentTarget.value });
      }}
      className={clsx(compact && styles.note)}
    />
  );

  const isTransfer = parseCategoryValue(form.category).transferAccountId !== null;
  const splitButton = !isNew && !isTransfer && !isSplit && (
    <Button
      size="compact-xs"
      variant="subtle"
      color="gray"
      leftSection={<IconArrowsSplit size={12} />}
      onClick={openSplit}
    >
      Split…
    </Button>
  );

  const copyButton = !isNew && (
    <Button
      size="compact-xs"
      variant="subtle"
      color="gray"
      leftSection={<IconCopy size={12} />}
      onClick={() => {
        if (save()) bulkActions.copy([transaction.id]);
      }}
    >
      Copy to today
    </Button>
  );

  /** What the row's icons and the keyboard do on larger screens; these apply right away. */
  const sheetAction = (label: string, icon: ReactNode, run: () => void, color = 'gray') => (
    <Button size="compact-xs" variant="subtle" color={color} leftSection={icon} onClick={run}>
      {label}
    </Button>
  );

  if (!compact) {
    return (
      <div
        className={styles.stack}
        onKeyDownCapture={onKeyDown}
        // The sheet's modal focuses [data-autofocus] on open. Editing starts on the form
        // itself rather than a field, which on touch screens would open the keyboard or the
        // date picker; a new transaction goes to its first field as usual.
        {...(!isNew && { 'data-autofocus': true, tabIndex: -1 })}
        role="group"
        aria-label={isNew ? 'New transaction' : 'Edit transaction'}
      >
        {fields}
        {note}
        {!isNew && (
          <div className={styles.extraActions}>
            {splitButton}
            {copyButton}
            {sheetAction(
              transaction.reconciled ? 'Mark not reconciled' : 'Mark reconciled',
              <IconCircleCheck size={12} />,
              () => {
                bulkActions.toggleReconciled([transaction.id]);
              },
            )}
            {sheetAction(
              transaction.excluded ? 'Include in budgets' : 'Exclude from budgets',
              <IconEyeOff size={12} />,
              () => {
                bulkActions.toggleExcluded([transaction.id]);
              },
            )}
            {sheetAction(
              'Delete',
              <IconTrash size={12} />,
              () => {
                bulkActions.delete([transaction.id]);
              },
              'red',
            )}
          </div>
        )}
        {error && <span className={styles.error}>{error}</span>}
        <div className={styles.stackActions}>
          <Button variant="default" onClick={editorActions.close}>
            Cancel
          </Button>
          <Button onClick={save}>Save</Button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={styles.row}
      onKeyDownCapture={onKeyDown}
      role="group"
      aria-label={isNew ? 'New transaction' : 'Edit transaction'}
    >
      <span className={styles.marker} aria-hidden />
      {fields}
      <span className={styles.rowActions}>
        <Tooltip label="Save (Enter)">
          <ActionIcon variant="filled" size={22} onClick={save} aria-label="Save">
            <IconCheck size={14} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label="Cancel (Esc)">
          <ActionIcon size={22} color="gray" onClick={editorActions.close} aria-label="Cancel">
            <IconX size={14} />
          </ActionIcon>
        </Tooltip>
      </span>
      <span className={styles.secondLine}>
        {note}
        {splitButton}
        {copyButton}
        {error && <span className={styles.error}>{error}</span>}
      </span>
    </div>
  );
}
