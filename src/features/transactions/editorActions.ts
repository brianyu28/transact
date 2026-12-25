/** Opening, saving and closing the register's transaction editor. */
import { parseCategoryValue } from '@/components/CategorySelect/categoryValue';
import { getTransaction } from '@/domain/model';
import { parseTypedDate } from '@/lib/date';
import { toastWithUndo, tryDispatch } from '@/store/actions';
import { docStore } from '@/store/docStore';
import { trackPendingEdit } from '@/store/pendingEdits';
import { toast } from '@/store/toastStore';
import { resolveAmount } from './amount';
import { NEW_ENTRY, registerStore } from './registerStore';
import { completePayee, hasChanges, type TransactionFormState } from './transactionForm';

const fail = (editorError: string) => {
  registerStore.setState({ editorError });
  return false;
};

/** The transaction being edited; undefined for a new one. */
function editedTransaction() {
  const { doc } = docStore.getState();
  const { editing } = registerStore.getState();
  return doc && editing ? getTransaction(doc, editing) : undefined;
}

export const editorActions = {
  /** Opens a transaction (or NEW_ENTRY), first saving changes to the one being edited. */
  open: (id: string) => {
    if (registerStore.getState().editing === id) return;
    const draft = registerStore.getState().draft;
    if (draft && hasChanges(docStore.getState().doc, editedTransaction(), draft)) {
      if (!editorActions.save(draft)) return;
      toastWithUndo(draft.payee.trim() ? `Saved ${draft.payee.trim()}` : 'Saved transaction');
    }
    registerStore.setState({
      editing: id,
      draft: null,
      editorError: null,
      focusEditor: true,
      ...(id === NEW_ENTRY ? {} : { activeId: id }),
    });
  },

  /** Closes the editor, dropping unsaved changes. */
  close: () => {
    registerStore.setState({ editing: null, draft: null, editorError: null });
  },

  /** Saves the form and closes the editor, or shows what's wrong and returns false. */
  save: (entered: TransactionFormState): boolean => {
    const { doc } = docStore.getState();
    if (!doc) return false;
    const transaction = editedTransaction();
    if (transaction && !hasChanges(doc, transaction, entered)) {
      editorActions.close();
      return true;
    }
    // Enter saves without leaving the payee field, so its category may not be filled in yet.
    const form = completePayee(doc, entered);
    if (!form.accountId) return fail('Choose an account.');
    const date = parseTypedDate(form.date);
    if (!date) return fail('Enter a valid date.');
    const { categoryId, transferAccountId } = parseCategoryValue(form.category);
    const amount = resolveAmount(form.amount, doc.settings.locale);
    if (amount === null) return fail('Enter an amount.');
    const id = tryDispatch('saveTransaction', {
      ...(transaction ? { id: transaction.id } : {}),
      accountId: form.accountId,
      date,
      payee: form.payee,
      amount,
      categoryId,
      transferAccountId,
      tagNames: form.tags,
      note: form.note,
    });
    if (id === undefined) return false;
    registerStore.setState({ activeId: id });
    editorActions.close();
    return true;
  },
};

// Saving or closing the file saves the transaction being edited first.
trackPendingEdit(() => {
  const { draft } = registerStore.getState();
  if (!draft || !hasChanges(docStore.getState().doc, editedTransaction(), draft)) return true;
  if (editorActions.save(draft)) return true;
  const { editorError } = registerStore.getState();
  if (editorError)
    toast(`The transaction being edited isn’t saved yet. ${editorError}`, { kind: 'error' });
  return false;
});
