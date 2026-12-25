import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { docStore } from '@/store/docStore';
import { testDocument } from '@/test/documents';
import { UpdateBalanceDialog } from './UpdateBalanceDialog';

it.each([
  ['25', -2500],
  ['-25', 2500],
])('stores %s owed on a card as a balance of %i', async (text, balance) => {
  docStore.getState().load(testDocument());
  const id = docStore.getState().dispatch('createAccount', { name: 'Card', type: 'credit' });
  render(
    <MantineProvider env="test">
      <UpdateBalanceDialog
        account={docStore.getState().doc!.accounts[id]!}
        onClose={() => undefined}
      />
    </MantineProvider>,
  );
  await userEvent.type(screen.getByLabelText('Amount owed'), text);
  await userEvent.click(screen.getByRole('button', { name: 'Save balance' }));
  const snapshots = Object.values(docStore.getState().doc!.balanceSnapshots);
  expect(snapshots.filter((s) => s.accountId === id).map((s) => s.balance)).toEqual([balance]);
});
