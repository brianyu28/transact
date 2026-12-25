import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it } from 'vitest';
import { getTransaction } from '@/domain/model';
import { docStore } from '@/store/docStore';
import { testDocument } from '@/test/documents';
import { SplitEditor } from './SplitEditor';

const doc = () => docStore.getState().doc!;
const run = () => docStore.getState().dispatch;

let account: string;

beforeEach(() => {
  docStore.getState().load(testDocument());
  account = run()('createAccount', { name: 'Checking', type: 'checking' });
});

it('leaves splits as they were when the split editor is saved unchanged', async () => {
  const tag = run()('createTag', { name: 'trip' });
  const id = run()('createTransaction', {
    accountId: account,
    date: '2026-11-01',
    payee: 'Costco',
    amount: -10000,
  });
  run()('setSplits', {
    id,
    splits: [
      { amount: -7000, tags: [tag], note: 'Food' },
      { amount: -3000, excluded: true },
    ],
  });
  const { splits } = getTransaction(doc(), id)!;
  render(
    <MantineProvider env="test">
      <SplitEditor id={id} onDone={() => undefined} />
    </MantineProvider>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(getTransaction(doc(), id)!.splits).toEqual(splits);
});
