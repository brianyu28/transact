import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { docStore } from '@/store/docStore';
import { sessionStore } from '@/store/sessionStore';
import { testDocument } from '@/test/documents';
import { CategoriesSettings } from './CategoriesSettings';

it('doesn’t carry the last replacement over to an unused category', async () => {
  docStore.getState().load(testDocument());
  sessionStore.setState({ status: 'ready' });
  const { dispatch } = docStore.getState();
  const category = (name: string) =>
    dispatch('createCategory', { name, parentId: null, kind: 'expense' });
  const [used, kept, unused] = [category('Used'), category('Kept'), category('Unused')];
  const accountId = dispatch('createAccount', { name: 'Bank', type: 'checking' });
  dispatch('createTransaction', {
    accountId,
    date: '2026-12-01',
    amount: -500,
    payee: 'Shop',
    categoryId: used,
  });
  dispatch('createTemplateLine', {
    cadence: 'monthly',
    target: { kind: 'categories', categoryIds: [unused] },
    defaultAmount: 5000,
  });
  render(
    <MantineProvider env="test">
      <CategoriesSettings />
    </MantineProvider>,
  );
  const openDelete = async (name: string) => {
    await userEvent.click(screen.getByLabelText(`Actions for ${name}`));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Delete/ }));
  };
  const confirm = () => userEvent.click(screen.getByRole('button', { name: 'Delete' }));

  await openDelete('Used');
  await userEvent.click(screen.getByLabelText('Move its transactions to', { selector: 'input' }));
  await userEvent.click(screen.getByRole('option', { name: 'Kept' }));
  await confirm();
  await openDelete('Unused');
  await confirm();

  const doc = docStore.getState().doc!;
  expect(doc.categories[unused]).toBeUndefined();
  expect(JSON.stringify(doc.budgets.template)).not.toContain(kept);
});
