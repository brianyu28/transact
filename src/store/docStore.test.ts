import { beforeEach, describe, expect, it } from 'vitest';
import { DocIndex } from '@/domain/aggregates/docIndex';
import { generateDemoDocument } from '@/domain/demo/generate';
import { getTransaction, iterateTransactions } from '@/domain/model';
import { createEmptyDocument } from '@/domain/schema/defaults';
import { CommandError } from '@/domain/commands';
import { indexContents } from '@/test/indexContents';
import { createDocStore, selectIsDirty } from './docStore';

let store: ReturnType<typeof createDocStore>;

beforeEach(() => {
  store = createDocStore();
  store.getState().load(createEmptyDocument({ appVersion: 'test' }));
});

function addAccountAndTxn() {
  const { dispatch } = store.getState();
  const accountId = dispatch('createAccount', { name: 'Checking', type: 'checking' });
  const txnId = dispatch('createTransaction', {
    accountId,
    date: '2026-11-20',
    payee: 'Corner Grocer',
    amount: -4210,
  });
  return { accountId, txnId };
}

describe('docStore', () => {
  it('applies commands and returns their results', () => {
    const { accountId, txnId } = addAccountAndTxn();
    const { doc, index } = store.getState();
    expect(doc?.accounts[accountId]?.name).toBe('Checking');
    expect(getTransaction(doc!, txnId)).toMatchObject({ payee: 'Corner Grocer', amount: -4210 });
    expect(index?.idsInRange('2026-11-01', '2026-11-30')).toEqual([txnId]);
  });

  it('tracks dirty state against the last save', () => {
    expect(selectIsDirty(store.getState())).toBe(false);
    addAccountAndTxn();
    expect(selectIsDirty(store.getState())).toBe(true);
    store.getState().markSaved(store.getState().contentId);
    expect(selectIsDirty(store.getState())).toBe(false);
  });

  it('is clean again after undoing back to the saved state, and dirty when redone', () => {
    const { txnId } = addAccountAndTxn();
    const { dispatch } = store.getState();
    store.getState().markSaved(store.getState().contentId);
    dispatch('updateTransaction', { id: txnId, changes: { amount: -1 } });
    dispatch('updateTransaction', { id: txnId, changes: { amount: -2 } });
    expect(selectIsDirty(store.getState())).toBe(true);
    store.getState().undo();
    expect(selectIsDirty(store.getState())).toBe(true);
    store.getState().undo();
    expect(selectIsDirty(store.getState())).toBe(false);
    store.getState().undo(); // before the save: unsaved again
    expect(selectIsDirty(store.getState())).toBe(true);
    store.getState().redo();
    expect(selectIsDirty(store.getState())).toBe(false);
    store.getState().redo();
    expect(selectIsDirty(store.getState())).toBe(true);
  });

  it('stays dirty after undo when the file never matched (markDirty, dirty loads)', () => {
    const { txnId } = addAccountAndTxn();
    store.getState().markSaved(store.getState().contentId);
    store.getState().markDirty();
    store.getState().dispatch('updateTransaction', { id: txnId, changes: { amount: -1 } });
    store.getState().undo();
    expect(selectIsDirty(store.getState())).toBe(true);
    store.getState().load(store.getState().doc!, { dirty: true });
    expect(selectIsDirty(store.getState())).toBe(true);
  });

  it('undoes and redoes, keeping the index in sync', () => {
    const { txnId } = addAccountAndTxn();
    const { dispatch } = store.getState();
    dispatch('updateTransaction', { id: txnId, changes: { date: '2026-10-05', amount: -999 } });
    expect(store.getState().undoLabel).toBe('Edit transaction');

    store.getState().undo();
    expect(getTransaction(store.getState().doc!, txnId)?.date).toBe('2026-11-20');
    expect(store.getState().index?.idsInRange('2026-11-01', '2026-11-30')).toEqual([txnId]);
    expect(store.getState().index?.idsInRange('2026-10-01', '2026-10-31')).toEqual([]);

    store.getState().redo();
    expect(getTransaction(store.getState().doc!, txnId)?.amount).toBe(-999);
    expect(store.getState().index?.idsInRange('2026-10-01', '2026-10-31')).toEqual([txnId]);
  });

  it('removes fields set to undefined rather than storing defaults', () => {
    const { txnId } = addAccountAndTxn();
    const { dispatch } = store.getState();
    dispatch('updateTransaction', { id: txnId, changes: { reconciled: true, note: 'hi' } });
    dispatch('updateTransaction', {
      id: txnId,
      changes: { reconciled: undefined, note: undefined },
    });
    const t = getTransaction(store.getState().doc!, txnId);
    expect(t && 'reconciled' in t).toBe(false);
    expect(t && 'note' in t).toBe(false);
  });

  it('keeps the index equal to a rebuilt one through small and large edits and undo', () => {
    store
      .getState()
      .load(generateDemoDocument({ endDate: '2026-06-30', years: 1, appVersion: 't' }));
    const { dispatch, undo, redo } = store.getState();
    const all = [...iterateTransactions(store.getState().doc!)];
    const ids = all.map((t) => t.id);
    expect(ids.length).toBeGreaterThan(700);
    const [plain, payee] = all.filter((t) => !t.transfer && !t.splits && !t.statementId);
    const steps = [
      () => dispatch('updateTransactions', { ids: ids.slice(0, 700), changes: { excluded: true } }),
      () => dispatch('updateTransactions', { ids: ids.slice(5, 9), changes: { reconciled: true } }),
      () => {
        dispatch('updateTransaction', { id: plain!.id, changes: { amount: -7 } });
      },
      () => {
        dispatch('updateTransaction', { id: payee!.id, changes: { payee: 'Zed' } });
      },
      () => {
        dispatch('deleteTransactions', { ids: ids.slice(20, 25) });
      },
      undo,
      undo,
      () =>
        dispatch('updateTransactions', { ids: ids.slice(0, 700), changes: { categoryId: null } }),
      undo,
      redo,
    ];
    for (const step of steps) {
      step();
      const { doc, index } = store.getState();
      expect(indexContents(index!)).toEqual(indexContents(DocIndex.build(doc!)));
    }
  });

  it('deletes both sides of a transfer and leaves tombstones', () => {
    store
      .getState()
      .load(generateDemoDocument({ endDate: '2026-03-31', years: 0.25, appVersion: 't' }));
    const doc = store.getState().doc!;
    const transfer = [...iterateTransactions(doc)].find((t) => t.transfer)!;
    store.getState().dispatch('deleteTransactions', { ids: [transfer.id] });
    const after = store.getState().doc!;
    expect(getTransaction(after, transfer.id)).toBeUndefined();
    expect(getTransaction(after, transfer.transfer!.peerId)).toBeUndefined();
    expect(after.tombstones.map((t) => t.id)).toEqual(
      expect.arrayContaining([transfer.id, transfer.transfer!.peerId]),
    );
  });

  it('rejects invalid commands without changing the document', () => {
    const before = store.getState().doc;
    expect(() =>
      store.getState().dispatch('createTransaction', {
        accountId: 'acc_missing00000',
        date: '2026-01-01',
        payee: 'x',
        amount: 1,
      }),
    ).toThrow(CommandError);
    expect(store.getState().doc).toBe(before);
    expect(store.getState().undoLabel).toBeNull();
  });
});
