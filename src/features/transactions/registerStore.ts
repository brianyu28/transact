/** UI state of the transaction register (filter, cursor, selection, editor). */
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { Id } from '@/domain/schema/types';
import { getTransaction } from '@/domain/model';
import { docStore } from '@/store/docStore';
import type { TransactionFormState } from './transactionForm';

export type Dialog =
  { kind: 'category'; ids: Id[] } | { kind: 'tags'; ids: Id[] } | { kind: 'split'; id: Id } | null;

/** `editing` value for the new-transaction entry row. */
export const NEW_ENTRY = 'new';

export interface RegisterState {
  query: string;
  /** The row with the keyboard cursor. */
  activeId: Id | null;
  selected: ReadonlySet<Id>;
  /** Row being edited inline: a transaction id, NEW_ENTRY for the entry row, or null. */
  editing: string | null;
  /** The open editor's contents, once something in it has changed. */
  draft: TransactionFormState | null;
  /** Why the editor's contents couldn't be saved. */
  editorError: string | null;
  /** The editor was just opened, so it takes focus when it appears. */
  focusEditor: boolean;
  dialog: Dialog;
}

const initial: RegisterState = {
  query: '',
  activeId: null,
  selected: new Set(),
  editing: null,
  draft: null,
  editorError: null,
  focusEditor: false,
  dialog: null,
};

export const registerStore = createStore<RegisterState>()(() => initial);

docStore.subscribe(({ doc }, prev) => {
  // Another file (or none) starts afresh; reloading the same one keeps the filter.
  if (doc?.meta.fileId !== prev.doc?.meta.fileId) registerStore.setState(initial);
  // The transaction being edited was removed (e.g. by undo).
  const { editing } = registerStore.getState();
  if (doc && editing && editing !== NEW_ENTRY && !getTransaction(doc, editing))
    registerStore.setState({ editing: null, draft: null, editorError: null });
});

/** Balance updates (snp_…) are listed and can be the cursor, but aren't transactions. */
const isTransaction = (id: Id) => id.startsWith('txn_');

export function useRegister<T>(selector: (s: RegisterState) => T): T {
  return useStore(registerStore, selector);
}

export const registerActions = {
  setQuery: (query: string) => {
    registerStore.setState({ query });
  },
  toggleSelected: (id: Id) => {
    const selected = new Set(registerStore.getState().selected);
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    registerStore.setState({ selected });
  },
  selectRange: (ids: readonly Id[], from: Id, to: Id) => {
    const a = ids.indexOf(from);
    const b = ids.indexOf(to);
    if (a < 0 || b < 0) return;
    const selected = new Set(registerStore.getState().selected);
    for (const id of ids.slice(Math.min(a, b), Math.max(a, b) + 1))
      if (isTransaction(id)) selected.add(id);
    registerStore.setState({ selected });
  },
  /** Drops selected rows that are no longer listed, so actions only affect what's shown. */
  limitSelection: (ids: readonly Id[]) => {
    const { selected } = registerStore.getState();
    if (selected.size === 0) return;
    const shown = new Set(ids);
    const kept = [...selected].filter((id) => shown.has(id));
    if (kept.length < selected.size) registerStore.setState({ selected: new Set(kept) });
  },
  clearSelection: () => {
    registerStore.setState({ selected: new Set() });
  },
  /** Ids an action applies to: the selection, or else the active row. */
  targets: (): Id[] => {
    const { selected, activeId } = registerStore.getState();
    if (selected.size > 0) return [...selected];
    return activeId && isTransaction(activeId) ? [activeId] : [];
  },
};
