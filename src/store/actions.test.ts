import { expect, it } from 'vitest';
import { createEmptyDocument } from '@/domain/schema/defaults';
import { toastWithUndo, tryRun } from './actions';
import { docStore } from './docStore';
import { toastStore } from './toastStore';

const add = (name: string) =>
  docStore.getState().dispatch('createAccount', { name, type: 'checking' });
const names = () => Object.values(docStore.getState().doc!.accounts).map((x) => x.name);

it('offers Undo on a toast only while its own change is the latest', () => {
  docStore.getState().load(createEmptyDocument({ appVersion: 'test' }));
  add('One');
  toastWithUndo('Added one');
  const first = toastStore.getState().toasts.at(-1)!;
  add('Two');
  expect(toastStore.getState().toasts.at(-1)).not.toHaveProperty('action');
  first.action!.run();
  expect(names()).toEqual(['One', 'Two']);

  toastWithUndo('Added two');
  toastStore.getState().toasts.at(-1)!.action!.run();
  expect(names()).toEqual(['One']);
});

it('says when an edit reopens a finished statement, and undoes both together', () => {
  docStore.getState().load(createEmptyDocument({ appVersion: 'test' }));
  const { dispatch } = docStore.getState();
  const accountId = add('Checking');
  const [startDate, endDate] = ['2026-10-01', '2026-10-31'];
  const t = dispatch('createTransaction', { accountId, date: startDate, payee: 'P', amount: -500 });
  const balances = { openingBalance: 0, closingBalance: -500 };
  const id = dispatch('createStatement', { accountId, startDate, endDate, ...balances });
  dispatch('setStatementMembership', { statementId: id, ids: [t], member: true });
  dispatch('finishStatement', { id, recordBalance: true });
  toastStore.setState({ toasts: [] });
  const status = () => docStore.getState().doc!.statements[id]!.status;

  tryRun('updateTransaction', { id: t, changes: { note: 'Lunch' } });
  expect(toastStore.getState().toasts).toEqual([]);
  tryRun('updateTransaction', { id: t, changes: { amount: -600 } });
  expect(status()).toBe('open');
  const [shown] = toastStore.getState().toasts;
  expect(shown?.message).toBe('Checking statement reopened');
  shown!.action!.run();
  expect(status()).toBe('reconciled');

  tryRun('reopenStatement', { id });
  expect(status()).toBe('open');
  expect(toastStore.getState().toasts).toHaveLength(1);
});
