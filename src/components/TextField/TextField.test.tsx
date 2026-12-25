import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { TextField } from './TextField';

it('follows a value changed elsewhere, and commits only real edits', async () => {
  const onCommit = vi.fn();
  const field = (value: string) => (
    <MantineProvider env="test">
      <TextField aria-label="Name" value={value} onCommit={onCommit} />
    </MantineProvider>
  );
  const { rerender } = render(field('November'));
  const input = screen.getByLabelText('Name');
  await userEvent.type(input, ' trip');
  rerender(field('October'));
  expect(input).toHaveValue('October');
  await userEvent.tab();
  expect(onCommit).not.toHaveBeenCalled();

  await userEvent.type(input, ' 2 {Tab}');
  expect(onCommit).toHaveBeenCalledExactlyOnceWith('October 2');
});
