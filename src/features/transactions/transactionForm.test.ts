import { beforeEach, expect, it } from 'vitest';
import type { DocModel } from '@/domain/model';
import { createDocStore } from '@/store/docStore';
import { testDocument } from '@/test/documents';
import { changeAmount, completePayee, initialForm } from './transactionForm';

let doc: DocModel;

beforeEach(() => {
  const store = createDocStore();
  store.getState().load(testDocument());
  const accountId = store.getState().dispatch('createAccount', { name: 'Cash', type: 'cash' });
  const groceries = Object.values(store.getState().doc!.categories).find(
    (c) => c.name === 'Groceries',
  )!;
  store.getState().dispatch('createTransaction', {
    accountId,
    date: '2026-11-01',
    payee: 'Corner Grocer',
    amount: -1000,
    categoryId: groceries.id,
  });
  doc = store.getState().doc!;
});

const amount45 = () => changeAmount(doc, initialForm(doc, undefined, null), '45');

it('makes a known payee an expense, also when typing over the amount', () => {
  const entered = { ...amount45(), payee: 'corner grocer', payeePending: true };
  const form = completePayee(doc, entered);
  expect(form.amount).toBe('-45');
  expect(form.category).toMatch(/^cat:/);
  expect(completePayee(doc, { ...form, category: '' }).category).toBe('');

  // Select all, then type "60": the field reports "6", then the sign it was given and "0".
  const retyped = changeAmount(doc, changeAmount(doc, form, '6'), '-60');
  expect(retyped.amount).toBe('-60');
});

it('keeps a sign the person chose', () => {
  const form = completePayee(doc, { ...amount45(), payee: 'Corner Grocer', payeePending: true });
  const refund = changeAmount(doc, form, '45');
  expect(refund.amount).toBe('45');
  expect(changeAmount(doc, refund, '450').amount).toBe('450');
  expect(changeAmount(doc, form, '+').autoSign).toBe(false);
});
