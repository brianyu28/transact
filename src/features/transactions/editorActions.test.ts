import { expect, it } from 'vitest';
import { getTransaction } from '@/domain/model';
import { docStore } from '@/store/docStore';
import { commitPendingEdits } from '@/store/pendingEdits';
import { testDocument } from '@/test/documents';
import { editorActions } from './editorActions';
import { registerStore } from './registerStore';
import { initialForm } from './transactionForm';

it('saves a changed transaction before editing another or saving the file, or stays on it', () => {
  const store = docStore.getState();
  store.load(testDocument());
  const accountId = store.dispatch('createAccount', { name: 'Cash', type: 'cash' });
  const [a, b] = ['A', 'B'].map((payee) =>
    store.dispatch('createTransaction', { accountId, date: '2026-11-01', payee, amount: -100 }),
  ) as [string, string];
  const saved = () => getTransaction(docStore.getState().doc!, a)!;
  const type = (changes: object) => {
    const { doc } = docStore.getState();
    registerStore.setState({ draft: { ...initialForm(doc, saved(), null), ...changes } });
  };

  editorActions.open(a);
  type({ note: 'Split with Sam' });
  editorActions.open(b);
  expect(saved().note).toBe('Split with Sam');
  expect(registerStore.getState()).toMatchObject({ editing: b, draft: null });

  editorActions.open(a);
  type({ amount: '1.2.3' });
  editorActions.open(b);
  expect(registerStore.getState()).toMatchObject({
    editing: a,
    draft: { amount: '1.2.3' },
    editorError: 'Enter an amount.',
  });
  // Saving the file does the same.
  expect(commitPendingEdits()).toBe(false);
  expect(registerStore.getState().draft).not.toBeNull();
  type({ amount: '-2.00' });
  expect(commitPendingEdits()).toBe(true);
  expect(saved().amount).toBe(-200);
});
