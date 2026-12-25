import { expect, it } from 'vitest';
import { docStore } from '@/store/docStore';
import { testDocument } from '@/test/documents';
import { registerActions, registerStore } from './registerStore';

it('selects only listed transactions', () => {
  registerActions.selectRange(['txn_a', 'snp_b', 'txn_c', 'txn_d'], 'txn_a', 'txn_c');
  expect(registerActions.targets()).toEqual(['txn_a', 'txn_c']);
  registerActions.limitSelection(['txn_c', 'txn_d']);
  expect(registerActions.targets()).toEqual(['txn_c']);
});

it('resets for another file but not when the same one reloads', () => {
  const file = testDocument();
  docStore.getState().load(file);
  registerActions.setQuery('cat:food');
  docStore.getState().load(file);
  expect(registerStore.getState().query).toBe('cat:food');
  docStore.getState().load(testDocument());
  expect(registerStore.getState()).toMatchObject({ query: '', selected: new Set() });
});
