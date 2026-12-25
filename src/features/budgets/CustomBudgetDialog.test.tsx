import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { docStore } from '@/store/docStore';
import { testDocument } from '@/test/documents';
import { CustomBudgetDialog } from './CustomBudgetDialog';

it('doesn’t save a line without a readable amount', async () => {
  docStore.getState().load(testDocument());
  const id = docStore.getState().dispatch('createCustomBudget', {
    name: 'Trip',
    tagNames: ['trip'],
    mode: 'any',
    dateRange: null,
    lines: [{ name: 'Total', target: { kind: 'everythingElse' }, amount: 50000 }],
  });
  const budget = () => docStore.getState().doc!.budgets.custom[id]!;
  const before = budget();
  render(
    <MantineProvider env="test">
      <CustomBudgetDialog editing={before} onClose={() => undefined} />
    </MantineProvider>,
  );
  const amount = screen.getByLabelText('Line amount');
  const save = screen.getByRole('button', { name: 'Save' });
  for (const text of ['12.34.56', ' ']) {
    await userEvent.clear(amount);
    await userEvent.type(amount, text);
    await userEvent.click(save);
    expect(budget()).toBe(before);
  }
  await userEvent.type(amount, '1200');
  await userEvent.click(save);
  expect(budget().lines[0]!.amount).toBe(120000);
});
